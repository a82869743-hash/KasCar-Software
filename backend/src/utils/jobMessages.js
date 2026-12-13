/**
 * WhatsApp messages at each stage of a job card, sent through the WhatsApp agent (Baileys).
 *
 *   job_received     car checked in (job card / quick job card created) — with the live tracking link
 *   job_work_started work started (status → wip)                        — off by default
 *   job_ready        car ready for delivery (status → ready)
 *   job_completed    job ended (delivered / invoiced)                     — thank-you with bill amount
 *   inspection_pre   pre-inspection report (photos, ticks) once it is finished — customer can approve it
 *   inspection_post  post-inspection report before delivery                  — customer gives final approval
 *
 * Templates and on/off switches live in the settings table (edited on the WhatsApp page).
 * Each event is sent at most once per job card (logged in status_notifications).
 * Nothing here ever throws into the caller: messaging must never break a job card save.
 */
const BRAND = require('../config/brand');
const db = require('../config/db');
const { agentConfigured } = require('./automation');
const { sendWhatsAppMessage } = require('./whatsapp');

const EVENTS = {
  job_received: {
    label: 'Car received (job card opened)',
    enabled: true,
    template:
      'Hi {name}, we have received your {car} ({reg_no}) at {garage}. Job card: {job_no}.\n' +
      'Track the live status here: {tracking_link}\nWe will update you when it is ready.',
  },
  job_work_started: {
    label: 'Work started (status Work-In-Progress)',
    enabled: false,
    template: 'Hi {name}, work has started on your {car} ({reg_no}). Live status: {tracking_link}',
  },
  job_ready: {
    label: 'Car ready for delivery',
    enabled: true,
    template:
      'Hi {name}, good news! Your {car} ({reg_no}) is ready for delivery at {garage}. ' +
      'Details and bill: {tracking_link}\nCall us on {garage_phone} for pickup timing.',
  },
  job_completed: {
    label: 'Job completed (delivered / invoiced)',
    enabled: true,
    template:
      'Thank you {name} for choosing {garage}! Your {car} ({reg_no}) job {job_no} is complete{amount_text}.\n' +
      'Bill and details: {tracking_link}\nWe would love your feedback.{review_text}',
  },
  inspection_pre: {
    label: 'Pre-inspection report (car received)',
    enabled: true,
    template:
      'Hi {name}, we have inspected your {car} ({reg_no}) on arrival at {garage}. Job card: {job_no}.\n' +
      'See the inspection report with photos and video, and approve it here: {report_link}',
  },
  inspection_post: {
    label: 'Post-inspection report (before delivery)',
    enabled: true,
    template:
      'Hi {name}, your {car} ({reg_no}) has passed our final inspection before delivery.\n' +
      'See the after-service photos and report, and give your final approval here: {report_link}',
  },
};

const STATUS_EVENT = { wip: 'job_work_started', ready: 'job_ready', delivered: 'job_completed', invoiced: 'job_completed' };

const settingKey = (event, part) => `wa_${event}_${part}`; // wa_job_ready_enabled, wa_job_ready_template

async function loadSettings() {
  const keys = ['business_name', 'business_phone', 'wa_review_link'];
  for (const e of Object.keys(EVENTS)) keys.push(settingKey(e, 'enabled'), settingKey(e, 'template'));
  const [rows] = await db.query('SELECT setting_key, setting_value FROM settings WHERE setting_key IN (?)', [keys]);
  return Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
}

/** Current templates and switches, merged with the defaults (for the WhatsApp page). */
async function getTemplates() {
  const s = await loadSettings();
  return {
    review_link: s.wa_review_link || '',
    events: Object.entries(EVENTS).map(([key, def]) => ({
      key,
      label: def.label,
      enabled: s[settingKey(key, 'enabled')] === undefined ? def.enabled : s[settingKey(key, 'enabled')] === 'true',
      template: s[settingKey(key, 'template')] || def.template,
      default_template: def.template,
    })),
  };
}

async function saveTemplates({ events = [], review_link }, userId) {
  const put = (k, v) => db.query(
    'INSERT INTO settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)',
    [k, v, userId || null]
  );
  for (const e of events) {
    if (!EVENTS[e.key]) continue;
    await put(settingKey(e.key, 'enabled'), e.enabled ? 'true' : 'false');
    const t = String(e.template || '').trim().slice(0, 1500);
    await put(settingKey(e.key, 'template'), t && t !== EVENTS[e.key].template ? t : '');
  }
  if (review_link !== undefined) await put('wa_review_link', String(review_link || '').trim().slice(0, 300));
  return getTemplates();
}

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

function fill(template, vars) {
  return String(template)
    .replace(/\{(\w+)\}/g, (m, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''))
    .replace(/[ \t]+([,.!])/g, '$1')
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function firstName(raw) {
  const w = String(raw || '').replace(/\b(mr|mrs|ms|dr|shri|smt)\.?\s+/gi, '').trim().split(/\s+/)[0] || '';
  return w.length >= 2 ? w[0].toUpperCase() + w.slice(1).toLowerCase() : '';
}

async function buildMessage(event, job, s) {
  const tpls = await getTemplates();
  const t = tpls.events.find((e) => e.key === event);
  const base = (process.env.BASE_URL || 'http://localhost:5173').replace(/\/$/, '');
  const amount = Number(job.final_amount || 0);
  const vars = {
    name: firstName(job.owner_name) || 'there',
    full_name: job.owner_name || '',
    car: job.car_name || [job.vehicle_make, job.vehicle_model].filter(Boolean).join(' ') || 'car',
    reg_no: job.reg_no || '',
    job_no: job.job_no || '',
    work: job.service_type || job.job_category || '',
    garage: s.business_name || BRAND.name,
    garage_phone: s.business_phone || BRAND.phone || '',
    tracking_link: job.public_token ? `${base}/track/${job.public_token}` : '',
    report_link: job.public_token ? `${base}/inspection/${job.public_token}/${event === 'inspection_post' ? 'post' : 'pre'}` : '',
    amount: amount > 0 ? money(amount) : '',
    amount_text: amount > 0 ? ` (bill ${money(amount)})` : '',
    delivery_date: job.estimated_delivery || '',
    review_link: s.wa_review_link || '',
    review_text: s.wa_review_link ? ` Please rate us: ${s.wa_review_link}` : '',
  };
  return { enabled: t.enabled, text: fill(t.template, vars) };
}

// Automatic sends in progress (job|event): two saves at the same moment must not both send
const inFlight = new Set();

/** Send the message for one event, once per job card. Returns a short result object. */
async function sendJobEvent(jobId, event, opts = {}) {
  if (opts.force) return sendJobEventNow(jobId, event, opts);
  const key = `${jobId}|${event}`;
  if (inFlight.has(key)) return { skipped: 'already sending' };
  inFlight.add(key);
  try {
    return await sendJobEventNow(jobId, event, opts);
  } finally {
    inFlight.delete(key);
  }
}

async function sendJobEventNow(jobId, event, { userId = null, force = false } = {}) {
  try {
    if (!EVENTS[event]) return { skipped: 'unknown event' };
    // Only automatic with the WhatsApp agent; without it the old MSG91 / manual flow is unchanged
    if (!agentConfigured() && !force) return { skipped: 'whatsapp agent not set up' };
    const [[job]] = await db.query('SELECT * FROM job_cards WHERE id = ?', [jobId]);
    if (!job || job.is_deleted) return { skipped: 'job not found' };
    if (!job.mobile_no || String(job.mobile_no).replace(/\D/g, '').length < 10) return { skipped: 'no mobile number' };
    if (!force) {
      // A failed send is tried again on the next chance, up to 3 times
      const [done] = await db.query(
        "SELECT dispatch_status FROM status_notifications WHERE job_card_id = ? AND status = ? AND dispatch_type = 'whatsapp_agent'",
        [jobId, event]
      );
      if (done.some((d) => d.dispatch_status !== 'failed') || done.length >= 3) return { skipped: 'already sent' };
    }
    const s = await loadSettings();
    const { enabled, text } = await buildMessage(event, job, s);
    if (!enabled && !force) return { skipped: 'switched off' };
    const result = await sendWhatsAppMessage(job.mobile_no, text, { source: event });
    await db.query(
      `INSERT INTO status_notifications (job_card_id, status, message, recipient_no, provider_ref, dispatch_type, dispatch_status, error_message, created_by)
       VALUES (?, ?, ?, ?, ?, 'whatsapp_agent', ?, ?, ?)`,
      [jobId, event, text, job.mobile_no, result.messageId || null, result.success ? 'queued' : (result.skipped ? 'skipped' : 'failed'),
       result.success ? null : String(result.error || '').slice(0, 500), userId]
    );
    return { sent: !!result.success, ...result, text };
  } catch (err) {
    console.warn(`Job WhatsApp (${event}) for job ${jobId} failed:`, err.message);
    return { error: err.message };
  }
}

/** Fire-and-forget hook for status changes. */
function onJobStatus(jobId, status, userId = null) {
  const event = STATUS_EVENT[status];
  if (!event) return;
  setImmediate(() => sendJobEvent(jobId, event, { userId }).catch(() => {}));
}

/** Fire-and-forget hook for a new job card. */
function onJobCreated(jobId, userId = null) {
  setImmediate(() => sendJobEvent(jobId, 'job_received', { userId }).catch(() => {}));
}

module.exports = { EVENTS, getTemplates, saveTemplates, sendJobEvent, onJobStatus, onJobCreated, buildMessage, loadSettings };

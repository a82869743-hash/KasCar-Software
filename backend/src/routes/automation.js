// WhatsApp automation page: talks to the WhatsApp agent (Baileys) and builds campaign audiences
// from KasCar's own customers, job cards, warranties and reminders.
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { agentConfigured, agentRequest } = require('../utils/automation');
const jobMessages = require('../utils/jobMessages');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);

const manage = requirePerm('perm_settings'); // connection, AI settings, campaigns, templates
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  res.status(err.status && err.status >= 400 && err.status < 600 ? err.status : 500).json({ error: err.message });
});
const pass = (method, path) => wrap(async (req, res) => {
  res.json(await agentRequest(method, typeof path === 'function' ? path(req) : path, method === 'GET' ? undefined : req.body));
});
const id = (req) => parseInt(req.params.id, 10);

// ── Connection and status ──
router.get('/status', wrap(async (req, res) => {
  if (!agentConfigured()) return res.json({ agent: false, configured: false, error: 'AUTOMATION_SECRET is not set in backend/.env' });
  try {
    res.json({ agent: true, configured: true, ...(await agentRequest('GET', '/status', undefined, { timeout: 8000 })) });
  } catch (err) {
    res.json({ agent: false, configured: true, error: err.message });
  }
}));
router.post('/connect', manage, pass('POST', '/whatsapp/connect'));
router.post('/disconnect', manage, pass('POST', '/whatsapp/disconnect'));
router.post('/logout', manage, pass('POST', '/whatsapp/logout'));
router.get('/settings', manage, pass('GET', '/settings'));
router.put('/settings', manage, pass('PUT', '/settings'));
router.get('/events', manage, pass('GET', '/events'));
router.get('/alerts', pass('GET', (req) => `/alerts${req.query.unread === '1' ? '?unread=1' : ''}`));
router.post('/alerts/read', pass('POST', '/alerts/read'));
router.post('/simulate', manage, pass('POST', '/simulate'));
router.get('/report', manage, pass('GET', (req) => `/report${req.query.day ? `?day=${encodeURIComponent(req.query.day)}` : ''}`));

// ── Inbox (any non-technician staff can answer customers) ──
router.get('/inbox', pass('GET', (req) => `/inbox${req.query.status ? `?status=${encodeURIComponent(req.query.status)}` : ''}`));
router.post('/inbox/:id(\\d+)/done', pass('POST', (req) => `/inbox/${id(req)}/done`));
router.post('/inbox/reply', pass('POST', '/inbox/reply'));
router.get('/conversations', pass('GET', (req) => `/conversations${req.query.status ? `?status=${encodeURIComponent(req.query.status)}` : ''}`));
router.get('/conversations/:id(\\d+)/messages', pass('GET', (req) => `/conversations/${id(req)}/messages`));

// ── Campaign audiences ──
const PHONE = (col) => `RIGHT(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '+', ''), 10)`;
const validMobile = (p) => /^[6-9]\d{9}$/.test(p);
const days = (v, d) => Math.min(3650, Math.max(1, parseInt(v, 10) || d));

/**
 * audience = { type, days, keyword, numbers }
 *   all             every customer and job card owner
 *   visited         had a job card in the last N days
 *   lapsed          last job card older than N days (no visit since)
 *   service         a job card whose work matches the keyword (optionally in the last N days)
 *   warranty_expiring  warranty ending in the next N days
 *   maintenance_due    maintenance / service reminder due in the next N days
 *   leads           open enquiries (optionally from the last N days)
 *   manual          pasted numbers, one per line: "9876543210" or "9876543210, Name"
 */
async function buildAudience(a = {}) {
  const type = String(a.type || 'all');
  let rows = [];
  if (type === 'manual') {
    rows = String(a.numbers || '').split(/\r?\n/).map((line) => {
      const [p, ...rest] = line.split(/[,\t]/);
      return { phone: String(p || '').replace(/\D/g, '').slice(-10), name: rest.join(' ').trim() || null };
    });
  } else if (type === 'leads') {
    // enquiries not yet converted or lost (optionally only those from the last N days)
    const recent = a.days ? 'AND created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)' : '';
    [rows] = await db.query(
      `SELECT ${PHONE('mobile_no')} AS phone, MAX(customer_name) AS name, MAX(service_interest) AS info
       FROM crm_leads WHERE lead_status IN ('new','contacted','quoted','scheduled') ${recent} GROUP BY phone`,
      a.days ? [days(a.days, 30)] : []);
  } else if (type === 'warranty_expiring') {
    [rows] = await db.query(
      `SELECT ${PHONE('customer_mobile')} AS phone, MAX(customer_name) AS name, MIN(end_date) AS info
       FROM job_warranties WHERE end_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)
         AND customer_mobile IS NOT NULL GROUP BY phone`, [days(a.days, 30)]);
  } else if (type === 'maintenance_due') {
    [rows] = await db.query(
      `SELECT ${PHONE('customer_mobile')} AS phone, MAX(customer_name) AS name, MIN(reminder_date) AS info
       FROM service_reminders WHERE is_done = 0 AND reminder_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)
         AND customer_mobile IS NOT NULL GROUP BY phone`, [days(a.days, 14)]);
  } else {
    const where = ['jc.is_deleted = 0', 'jc.mobile_no IS NOT NULL', "jc.status <> 'cancelled'"];
    const params = [];
    let having = '';
    if (type === 'visited') { where.push('jc.job_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)'); params.push(days(a.days, 90)); }
    if (type === 'service') {
      const kw = `%${String(a.keyword || '').trim()}%`;
      if (kw === '%%') { const e = new Error('Enter a service keyword, e.g. ceramic'); e.status = 400; throw e; }
      where.push(`(jc.service_type LIKE ? OR jc.job_category LIKE ? OR EXISTS (SELECT 1 FROM job_card_services s WHERE s.job_card_id = jc.id AND s.service_name LIKE ?))`);
      params.push(kw, kw, kw);
      if (a.days) { where.push('jc.job_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)'); params.push(days(a.days, 365)); }
    }
    if (type === 'lapsed') { having = 'HAVING MAX(jc.job_date) < DATE_SUB(CURDATE(), INTERVAL ? DAY)'; }
    [rows] = await db.query(
      `SELECT ${PHONE('jc.mobile_no')} AS phone,
              SUBSTRING_INDEX(GROUP_CONCAT(jc.owner_name ORDER BY jc.id DESC SEPARATOR '\\n'), '\\n', 1) AS name,
              DATE(MAX(jc.job_date)) AS info
       FROM job_cards jc WHERE ${where.join(' AND ')} GROUP BY phone ${having}`,
      type === 'lapsed' ? [...params, days(a.days, 180)] : params);
    if (type === 'all') {
      const [cust] = await db.query(`SELECT ${PHONE('mobile_no')} AS phone, customer_name AS name, NULL AS info FROM customers WHERE mobile_no IS NOT NULL`);
      rows = rows.concat(cust);
    }
  }
  const seen = new Map();
  let invalid = 0;
  for (const r of rows) {
    const phone = String(r.phone || '');
    if (!validMobile(phone)) { invalid += 1; continue; }
    if (!seen.has(phone)) seen.set(phone, { phone, name: r.name || null, info: r.info || null });
  }
  return { recipients: [...seen.values()], invalid };
}

function describe(a = {}) {
  const d = a.days ? ` ${a.days} days` : '';
  return ({
    all: 'All customers',
    visited: `Visited in the last${d}`,
    lapsed: `Not visited for${d}`,
    service: `Service "${a.keyword || ''}"${a.days ? ` in the last${d}` : ''}`,
    warranty_expiring: `Warranty ending in the next${d}`,
    maintenance_due: `Maintenance due in the next${d}`,
    leads: a.days ? `Open enquiries from the last${d}` : 'Open enquiries',
    manual: 'Pasted numbers',
  })[a.type] || String(a.type || '');
}

router.post('/campaigns/preview', manage, wrap(async (req, res) => {
  const { recipients, invalid } = await buildAudience(req.body?.audience);
  res.json({ count: recipients.length, invalid, sample: recipients.slice(0, 25), description: describe(req.body?.audience) });
}));

router.post('/campaigns/looks', manage, pass('POST', '/campaigns/looks'));
router.get('/campaigns', manage, pass('GET', '/campaigns'));
router.post('/campaigns', manage, wrap(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const message = String(req.body?.message || '').trim();
  if (!name || !message) return res.status(400).json({ error: 'Campaign name and message are required' });
  const { recipients } = await buildAudience(req.body?.audience);
  if (!recipients.length) return res.status(400).json({ error: 'Nobody matches this audience' });
  res.json(await agentRequest('POST', '/campaigns', {
    name, message, audience: describe(req.body?.audience),
    created_by: req.user?.username || null,
    recipients: recipients.map((r) => ({ phone: r.phone, name: r.name })),
  }));
}));
router.get('/campaigns/:id(\\d+)/progress', manage, pass('GET', (req) => `/campaigns/${id(req)}/progress`));
router.post('/campaigns/:id(\\d+)/pause', manage, pass('POST', (req) => `/campaigns/${id(req)}/pause`));
router.post('/campaigns/:id(\\d+)/resume', manage, pass('POST', (req) => `/campaigns/${id(req)}/resume`));
router.post('/campaigns/:id(\\d+)/cancel', manage, pass('POST', (req) => `/campaigns/${id(req)}/cancel`));

// ── Job card messages (templates live in the CRM settings table) ──
router.get('/job-messages', manage, wrap(async (req, res) => {
  const [r] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'wa_auto_reminders'");
  res.json({ ...(await jobMessages.getTemplates()), auto_reminders: !r.length || r[0].setting_value !== 'false' });
}));
router.put('/job-messages', manage, wrap(async (req, res) => {
  const out = await jobMessages.saveTemplates(req.body || {}, req.user?.id);
  if (req.body?.auto_reminders !== undefined) {
    await db.query(
      "INSERT INTO settings (setting_key, setting_value, updated_by) VALUES ('wa_auto_reminders', ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)",
      [req.body.auto_reminders ? 'true' : 'false', req.user?.id || null]
    );
  }
  const [r] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'wa_auto_reminders'");
  res.json({ ...out, auto_reminders: !r.length || r[0].setting_value !== 'false' });
}));
// Preview the message for a job card (no sending)
router.get('/job-messages/preview', manage, wrap(async (req, res) => {
  const event = String(req.query.event || 'job_received');
  if (!jobMessages.EVENTS[event]) return res.status(400).json({ error: 'Unknown message' });
  const jobId = parseInt(req.query.job_card_id, 10);
  const [[job]] = jobId
    ? await db.query('SELECT * FROM job_cards WHERE id = ?', [jobId])
    : await db.query('SELECT * FROM job_cards WHERE is_deleted = 0 ORDER BY id DESC LIMIT 1');
  if (!job) return res.status(404).json({ error: 'No job card to preview with' });
  const s = await jobMessages.loadSettings();
  const { text, enabled } = await jobMessages.buildMessage(event, job, s);
  res.json({ text, enabled, job_no: job.job_no });
}));
// Send (or re-send) one message for a job card now
router.post('/job-messages/send', wrap(async (req, res) => {
  const event = String(req.body?.event || '');
  const jobId = parseInt(req.body?.job_card_id, 10);
  if (!jobMessages.EVENTS[event] || !jobId) return res.status(400).json({ error: 'event and job_card_id are required' });
  res.json(await jobMessages.sendJobEvent(jobId, event, { userId: req.user?.id, force: true }));
}));
router.get('/job-messages/log', wrap(async (req, res) => {
  const jobId = parseInt(req.query.job_card_id, 10);
  const [rows] = await db.query(
    `SELECT sn.id, sn.job_card_id, jc.job_no, jc.reg_no, sn.status AS event, sn.message, sn.recipient_no, sn.dispatch_status, sn.error_message, sn.created_at
     FROM status_notifications sn LEFT JOIN job_cards jc ON jc.id = sn.job_card_id
     WHERE sn.dispatch_type = 'whatsapp_agent' ${jobId ? 'AND sn.job_card_id = ?' : ''}
     ORDER BY sn.id DESC LIMIT 100`, jobId ? [jobId] : []);
  res.json({ data: rows });
}));

module.exports = router;
module.exports.buildAudience = buildAudience;

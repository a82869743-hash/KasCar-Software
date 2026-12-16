// Vehicle checks for a job card: pre-inspection (arrival) and post-inspection (handover),
// job opening and closing checklists, the 4 required photos + walk-around video, photos and
// videos on any inspection item, belongings, and the customer's approval of each inspection report.
// `jobCheckStatus` says what is still missing; `gateError` blocks status changes until it is done.
const db = require('../config/db');
const { getSettings, bool } = require('./appSettings');

const STAGES = ['arrival', 'job_open', 'job_close', 'handover'];
const CONDITION_STAGES = ['arrival', 'handover'];
const TEMPLATE_STAGES = [...STAGES, 'belongings'];
const PHOTO_SLOTS = ['front', 'back', 'left', 'right'];
const VIDEO_SLOT = 'walkaround';
const SLOTS = [...PHOTO_SLOTS, VIDEO_SLOT];
// Photos / videos on one inspection item: slot 'item_<checklist item id>' (many files allowed)
const ITEM_SLOT = /^item_(\d{1,12})$/;
// Inspection reports sent to the customer: pre = arrival, post = handover
const REPORT_STAGE = { pre: 'arrival', post: 'handover' };

const STAGE_LABEL = {
  arrival: 'Pre-inspection (vehicle receiving)',
  job_open: 'Job opening checklist',
  job_close: 'Job closing checklist',
  handover: 'Post-inspection (before delivery)',
};

// Inspection answers (arrival / handover): ok = ✓ OK, damaged = Issue, na = N/A.
// 'missing' is kept only so jobs checked before the tick lists still read correctly.
// Tick answers (job open / close): done / na.
const CONDITION_ANSWERS = ['ok', 'damaged', 'missing', 'na'];
const ISSUE_ANSWERS = ['damaged', 'missing'];
const TICK_ANSWERS = ['done', 'na'];
const answersFor = (stage) => (CONDITION_STAGES.includes(stage) ? CONDITION_ANSWERS : TICK_ANSWERS);

async function templates(stage) {
  const [rows] = await db.query(
    `SELECT id, stage, group_name, label, sort_order FROM checklist_items
     WHERE is_active = 1 ${stage ? 'AND stage = ?' : ''} ORDER BY stage, sort_order, id`,
    stage ? [stage] : []
  );
  return rows;
}

function parseAnswers(text) {
  try {
    const a = JSON.parse(text || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

/**
 * Clean the answers sent for one stage. Each answer keeps a copy of the label and group.
 * Returns { answers, complete, problems }.
 */
function cleanAnswers(stage, raw, items) {
  const allowed = answersFor(stage);
  const byId = new Map((Array.isArray(raw) ? raw : []).map((a) => [String(a.item_id ?? a.label), a]));
  const answers = [];
  for (const it of items) {
    const a = byId.get(String(it.id)) || byId.get(it.label) || {};
    const answer = allowed.includes(a.answer) ? a.answer : null;
    answers.push({
      item_id: it.id,
      group: it.group_name || '',
      label: it.label,
      answer,
      note: String(a.note || '').trim().slice(0, 200) || null,
    });
  }
  const unanswered = answers.filter((a) => !a.answer).map((a) => a.label);
  return { answers, complete: unanswered.length === 0, unanswered };
}

/**
 * Issues found at the post-inspection. A line that is also on the pre-inspection only counts when
 * it was OK there (damage the car came in with is not new).
 */
function newDamage(arrival, handover) {
  const before = new Map(arrival.map((a) => [`${a.group}|${a.label}`, a.answer]));
  return handover
    .filter((h) => ISSUE_ANSWERS.includes(h.answer))
    .filter((h) => { const b = before.get(`${h.group}|${h.label}`); return b === undefined || b === 'ok'; })
    .map((h) => ({ label: h.label, group: h.group, answer: h.answer, note: h.note }));
}

async function jobRow(jobId, conn = db) {
  const [[job]] = await conn.query(
    `SELECT id, job_no, reg_no, car_name, owner_name, mobile_no, status, is_quick_job, checks_required,
            checks_waived_by, checks_waived_reason, checks_waived_at, belongings_saved_at,
            belongings_confirmed_at, belongings_confirmed_via, public_token, odometer, fuel_level,
            invoice_approved_at, invoice_approved_by, invoice_approval_note,
            invoice_returned_at, invoice_returned_by, invoice_returned_note
     FROM job_cards WHERE id = ?`,
    [jobId]
  );
  return job || null;
}

/** Everything about a job's checks, plus what is still missing for each step. */
async function jobCheckStatus(jobId, conn = db) {
  const job = await jobRow(jobId, conn);
  if (!job) return null;
  const s = await getSettings('chk_');
  const [lists] = await conn.query('SELECT * FROM job_checklists WHERE job_card_id = ?', [jobId]);
  const [media] = await conn.query(
    "SELECT id, media_type, stage, slot, file_path, created_at, removed_at FROM job_card_media WHERE job_card_id = ? AND slot IS NOT NULL ORDER BY id",
    [jobId]
  );
  const [belongings] = await conn.query('SELECT * FROM job_belongings WHERE job_card_id = ? ORDER BY id', [jobId]);

  const checklists = {};
  for (const st of STAGES) {
    const row = lists.find((l) => l.stage === st);
    checklists[st] = row
      ? {
        answers: parseAnswers(row.answers), note: row.note, complete: !!row.is_complete, completed_at: row.completed_at, completed_by: row.completed_by, completed_by_staff: row.completed_by_staff || null,
        approved_at: row.customer_approved_at || null, approved_via: row.customer_approved_via || null,
      }
      : { answers: [], note: null, complete: false, completed_at: null, completed_by: null, approved_at: null, approved_via: null };
  }

  const slotFile = (stage, slot) => media.find((m) => m.stage === stage && m.slot === slot) || null;
  const arrivalShots = Object.fromEntries(SLOTS.map((sl) => [sl, slotFile('before', sl)]));
  const handoverShots = Object.fromEntries(SLOTS.map((sl) => [sl, slotFile('after', sl)]));
  // Item photos / videos: { arrival: { <item id>: [files] }, handover: { ... } }
  const itemMedia = { arrival: {}, handover: {} };
  for (const m of media) {
    const hit = ITEM_SLOT.exec(m.slot || '');
    if (!hit) continue;
    const list = itemMedia[m.stage === 'after' ? 'handover' : 'arrival'];
    (list[hit[1]] = list[hit[1]] || []).push(m);
  }

  const needVideo = bool(s.chk_require_video);
  const missingStart = [];
  if (!checklists.arrival.complete) missingStart.push(STAGE_LABEL.arrival);
  if (!checklists.job_open.complete) missingStart.push(STAGE_LABEL.job_open);
  const missingPhotos = PHOTO_SLOTS.filter((sl) => !arrivalShots[sl]);
  if (missingPhotos.length) missingStart.push(`Pre-inspection photos: ${missingPhotos.join(', ')}`);
  if (needVideo && !arrivalShots[VIDEO_SLOT]) missingStart.push('Walk-around video');
  if (!job.belongings_saved_at) missingStart.push('Belongings list');

  const missingClose = checklists.job_close.complete ? [] : [STAGE_LABEL.job_close];

  const missingHandover = [];
  if (!checklists.handover.complete) missingHandover.push(STAGE_LABEL.handover);
  const missingAfter = PHOTO_SLOTS.filter((sl) => !handoverShots[sl]);
  if (bool(s.chk_require_after_photos) && missingAfter.length) missingHandover.push(`After-service photos: ${missingAfter.join(', ')}`);
  if (bool(s.chk_require_post_approval) && !checklists.handover.approved_at) missingHandover.push("Customer's final approval");
  const notReturned = belongings.filter((b) => !b.is_returned);
  if (notReturned.length) missingHandover.push(`Belongings not returned: ${notReturned.map((b) => b.item).join(', ')}`);

  const applies = !!job.checks_required && (!job.is_quick_job || bool(s.chk_quick_jobs));
  const enforced = applies && !job.checks_waived_at;
  const postReady = checklists.handover.complete && (!bool(s.chk_require_after_photos) || missingAfter.length === 0);

  return {
    job,
    settings: s,
    applies,
    enforced,
    waived: job.checks_waived_at ? { at: job.checks_waived_at, by: job.checks_waived_by, reason: job.checks_waived_reason } : null,
    checklists,
    shots: { arrival: arrivalShots, handover: handoverShots },
    item_media: itemMedia,
    reports: {
      pre: { ready: missingPhotos.length === 0 && checklists.arrival.complete && (!needVideo || !!arrivalShots[VIDEO_SLOT]) && !!job.belongings_saved_at },
      post: { ready: postReady },
    },
    // Approval for invoicing (admin / manager / accountant), after the post-inspection
    invoice_approval: {
      required: bool(s.chk_require_invoice_approval) && applies,
      approved_at: job.invoice_approved_at || null,
      approved_by: job.invoice_approved_by || null,
      note: job.invoice_approval_note || null,
      returned_at: job.invoice_returned_at || null,
      returned_by: job.invoice_returned_by || null,
      returned_note: job.invoice_returned_note || null,
      // It can be approved once the post-inspection is done (or the checks were waived)
      can_approve: postReady || !enforced,
    },
    belongings,
    new_damage: newDamage(checklists.arrival.answers, checklists.handover.answers),
    missing: {
      start: bool(s.chk_req_start) ? missingStart : [],
      close: bool(s.chk_req_close) ? missingClose : [],
      handover: bool(s.chk_req_handover) ? missingHandover : [],
    },
    all_missing: { start: missingStart, close: missingClose, handover: missingHandover },
  };
}

/** Which steps a target status needs. */
function stepsFor(target) {
  const t = String(target || '').toLowerCase();
  if (t === 'wip') return ['start'];
  if (t === 'ready') return ['start', 'close'];
  if (['delivered', 'invoiced', 'done'].includes(t)) return ['start', 'close', 'handover'];
  return [];
}

/**
 * Error text when a job may not move to `target`, else null.
 * Moving a job that is already closed (delivered / invoiced) is never blocked.
 */
async function gateError(jobId, target, conn = db) {
  const steps = stepsFor(target);
  if (!steps.length) return null;
  const st = await jobCheckStatus(jobId, conn);
  if (!st || !st.enforced) return null;
  if (['delivered', 'invoiced', 'done'].includes(String(st.job.status))) return null;
  const missing = steps.flatMap((k) => st.missing[k]);
  if (!missing.length) return null;
  return { error: `Finish the vehicle checks first: ${missing.join('; ')}.`, code: 'checks_missing', missing };
}

/** Error when a job may not be billed yet because no admin / manager / accountant approved it, else null. */
async function approvalError(jobId, conn = db) {
  const st = await jobCheckStatus(jobId, conn);
  if (!st || !st.invoice_approval.required || st.invoice_approval.approved_at) return null;
  const a = st.invoice_approval;
  const fixedAfter = a.returned_at && st.checklists.handover.completed_at && new Date(st.checklists.handover.completed_at) > new Date(a.returned_at);
  const msg = a.returned_at && !fixedAfter
    ? `Sent back by ${a.returned_by || 'the approver'}: ${a.returned_note || 'see the job card'}. Fix it, then ask for approval again.`
    : a.can_approve
      ? 'Waiting for approval: an admin, manager or accountant must check the post-inspection and approve this car for invoicing.'
      : 'Finish the post-inspection first, then an admin, manager or accountant approves the car for invoicing.';
  return { error: msg, code: 'approval_needed' };
}

/** Express middleware: block a bill until the car is approved for invoicing. */
function approvalGate() {
  return async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return next(); // the route answers "not found"
      const e = await approvalError(id);
      if (e) return res.status(409).json(e);
      next();
    } catch (err) {
      // A bill must never go out unapproved because the check itself failed: refuse and ask to retry
      console.error('invoice approval gate error:', err.message);
      res.status(503).json({ error: 'Could not check the invoice approval. Please try again.', code: 'approval_check_failed' });
    }
  };
}

/** Express middleware for routes with :id that close or move a job. */
function gate(target) {
  return async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) return next(); // the route answers "not found"
      const t = typeof target === 'function' ? target(req) : target;
      const e = await gateError(id, t);
      if (e) return res.status(409).json(e);
      next();
    } catch (err) {
      console.error('vehicle check gate error:', err.message);
      res.status(503).json({ error: 'Could not check the vehicle checks. Please try again.', code: 'checks_check_failed' });
    }
  };
}

module.exports = {
  STAGES, CONDITION_STAGES, TEMPLATE_STAGES, PHOTO_SLOTS, VIDEO_SLOT, SLOTS, STAGE_LABEL, ITEM_SLOT, REPORT_STAGE, ISSUE_ANSWERS,
  answersFor, templates, parseAnswers, cleanAnswers, newDamage, jobCheckStatus, gateError, gate, stepsFor,
  approvalError, approvalGate,
};

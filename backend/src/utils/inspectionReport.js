// Pre- and post-inspection reports for the customer.
//
//   pre  = the pre-inspection (vehicle receiving): sent on WhatsApp once the inspection is
//          ticked, the 4 photos (and walk-around video, when required) are in and belongings saved
//   post = the post-inspection (before delivery): sent once it is ticked and the after-service
//          photos are in; invoicing waits for it (see vehicleChecks.gateError)
//
// The customer opens the report from the WhatsApp link (/inspection/<token>/<pre|post>) and can
// approve it there; the counter can also mark it approved when the customer signs in person.
const db = require('../config/db');
const vc = require('./vehicleChecks');

const EVENT = { pre: 'inspection_pre', post: 'inspection_post' };
const TITLE = { pre: 'Pre-inspection report', post: 'Post-inspection report' };

// A video removed after the keep period (see mediaCleanup.js) is left out
const fileOut = (m) => (m && !m.removed_at ? { url: m.file_path, type: m.media_type } : null);

/** What the customer sees for one report, or null when the job is not found. */
async function buildReport(jobId, which) {
  const stage = vc.REPORT_STAGE[which];
  if (!stage) return null;
  const st = await vc.jobCheckStatus(jobId);
  if (!st) return null;
  const [[job]] = await db.query(
    `SELECT jc.job_no, jc.reg_no, jc.car_name, jc.vehicle_make, jc.vehicle_model, jc.owner_name, jc.job_date,
            jc.odometer, jc.fuel_level, jc.status, jc.service_type
     FROM job_cards jc WHERE jc.id = ?`,
    [jobId]
  );
  const list = st.checklists[stage];
  let inspector = null;
  if (list.completed_by) {
    const [[u]] = await db.query('SELECT full_name, username FROM admin_users WHERE id = ?', [list.completed_by]);
    inspector = u ? u.full_name || u.username : null;
  } else if (list.completed_by_staff) {
    // Done on the staff link
    const [[sm]] = await db.query('SELECT full_name FROM staff WHERE id = ?', [list.completed_by_staff]);
    inspector = sm ? sm.full_name : null;
  }
  const media = st.item_media[stage] || {};
  const items = list.answers.map((a) => ({
    group: a.group || '',
    label: a.label,
    answer: a.answer,
    note: a.note,
    media: (media[String(a.item_id)] || []).map(fileOut).filter(Boolean),
  }));
  const shots = (s) => Object.fromEntries(vc.SLOTS.map((sl) => [sl, fileOut(s[sl])]));
  return {
    which,
    title: TITLE[which],
    stage_label: vc.STAGE_LABEL[stage],
    ready: st.reports[which].ready,
    job: {
      job_no: job.job_no,
      reg_no: job.reg_no,
      car_name: job.car_name,
      make: job.vehicle_make,
      model: job.vehicle_model,
      owner_name: job.owner_name,
      job_date: job.job_date,
      odometer: job.odometer,
      fuel_level: job.fuel_level,
      service_type: job.service_type,
      closed: ['delivered', 'invoiced', 'cancelled'].includes(job.status),
    },
    completed_at: list.completed_at,
    inspector,
    note: list.note,
    items,
    counts: {
      ok: items.filter((i) => i.answer === 'ok').length,
      issue: items.filter((i) => vc.ISSUE_ANSWERS.includes(i.answer)).length,
      na: items.filter((i) => i.answer === 'na').length,
    },
    shots: shots(which === 'pre' ? st.shots.arrival : st.shots.handover),
    // The post report shows the car as it came in next to how it leaves
    before_shots: which === 'post' ? shots(st.shots.arrival) : null,
    new_damage: which === 'post' ? st.new_damage : [],
    belongings: st.belongings.map((b) => ({ item: b.item, qty: b.qty, note: b.note, returned: !!b.is_returned })),
    belongings_saved: !!st.job.belongings_saved_at,
    approved_at: list.approved_at,
    approved_via: list.approved_via,
  };
}

/** Record the customer's approval (once). via: 'link' (customer on the report) or 'counter'. */
async function approve(jobId, which, via) {
  const stage = vc.REPORT_STAGE[which];
  const st = await vc.jobCheckStatus(jobId);
  if (!st) return { status: 404, error: 'Job card not found' };
  if (!st.reports[which].ready) return { status: 400, error: `The ${TITLE[which].toLowerCase()} is not finished yet` };
  if (!st.checklists[stage].approved_at) {
    await db.query(
      'UPDATE job_checklists SET customer_approved_at = NOW(), customer_approved_via = ? WHERE job_card_id = ? AND stage = ? AND customer_approved_at IS NULL',
      [via, jobId, stage]
    );
  }
  return { ok: true };
}

/**
 * Send each report on WhatsApp the first time it is ready (once per job).
 * Called after anything that can finish a report: checklist saved, photo / video uploaded,
 * belongings saved. Never throws.
 */
async function maybeSendReports(jobId, userId = null) {
  try {
    const st = await vc.jobCheckStatus(jobId);
    if (!st || !st.applies) return;
    const { sendJobEvent } = require('./jobMessages');
    for (const which of ['pre', 'post']) {
      if (st.reports[which].ready) await sendJobEvent(jobId, EVENT[which], { userId });
    }
  } catch (err) {
    console.warn(`Inspection report send for job ${jobId} failed:`, err.message);
  }
}

/** Fire-and-forget version for request handlers. */
function queueReports(jobId, userId = null) {
  setImmediate(() => { maybeSendReports(jobId, userId).catch(() => {}); });
}

module.exports = { EVENT, TITLE, buildReport, approve, maybeSendReports, queueReports };

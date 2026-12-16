// /api/vehicle-checks — checklists, arrival photos status, belongings, admin waiver,
// and the editable lists (Super Admin).
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { requireAdmin } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { getSettings, saveSettings } = require('../utils/appSettings');
const vc = require('../utils/vehicleChecks');
const reports = require('../utils/inspectionReport');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);

const fail = (status, message) => Object.assign(new Error(message), { status });
function sendErr(res, err, where) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: 'Something went wrong' });
}

// ───── Settings and editable lists ─────
router.get('/settings', async (req, res) => {
  try {
    res.json({ settings: await getSettings('chk_') });
  } catch (err) { sendErr(res, err, 'GET /vehicle-checks/settings'); }
});

router.put('/settings', requirePerm('perm_settings'), async (req, res) => {
  try {
    const patch = {};
    for (const [k, v] of Object.entries(req.body || {})) patch[k] = v === true ? 'true' : v === false ? 'false' : v;
    if ('chk_video_keep_days' in patch) {
      const d = Number(patch.chk_video_keep_days);
      if (!Number.isInteger(d) || d < 0 || d > 3650) return res.status(400).json({ error: 'Keep videos for 0 to 3650 days (0 = keep for ever)' });
      patch.chk_video_keep_days = String(d);
    }
    await saveSettings(patch, req.user.id, 'chk_');
    res.json({ settings: await getSettings('chk_') });
  } catch (err) { sendErr(res, err, 'PUT /vehicle-checks/settings'); }
});

router.get('/templates', async (req, res) => {
  try {
    const rows = await vc.templates();
    const out = Object.fromEntries(vc.TEMPLATE_STAGES.map((s) => [s, []]));
    for (const r of rows) if (out[r.stage]) out[r.stage].push(r);
    res.json({ templates: out, labels: vc.STAGE_LABEL });
  } catch (err) { sendErr(res, err, 'GET /vehicle-checks/templates'); }
});

// Replace one stage's list. Items keep their id when edited; removed items are hidden, not deleted.
router.put('/templates/:stage', requirePerm('perm_settings'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { stage } = req.params;
    if (!vc.TEMPLATE_STAGES.includes(stage)) throw fail(400, 'Unknown list');
    const items = (Array.isArray(req.body?.items) ? req.body.items : [])
      .map((i) => ({ id: Number(i.id) || null, label: String(i.label || '').trim().slice(0, 120), group: String(i.group_name || '').trim().slice(0, 60) }))
      .filter((i) => i.label);
    if (!items.length && stage !== 'belongings') throw fail(400, 'The list needs at least one item');
    const seen = new Set();
    for (const i of items) {
      const k = `${i.group}|${i.label}`.toLowerCase();
      if (seen.has(k)) throw fail(400, `"${i.label}" is in the list twice`);
      seen.add(k);
    }
    await conn.beginTransaction();
    const [have] = await conn.query('SELECT id FROM checklist_items WHERE stage = ? AND is_active = 1', [stage]);
    const keep = new Set();
    let sort = 0;
    for (const i of items) {
      sort += 1;
      if (i.id && have.some((h) => h.id === i.id)) {
        await conn.query('UPDATE checklist_items SET label = ?, group_name = ?, sort_order = ? WHERE id = ?', [i.label, i.group || null, sort, i.id]);
        keep.add(i.id);
      } else {
        await conn.query('INSERT INTO checklist_items (stage, group_name, label, sort_order) VALUES (?, ?, ?, ?)', [stage, i.group || null, i.label, sort]);
      }
    }
    const drop = have.filter((h) => !keep.has(h.id)).map((h) => h.id);
    if (drop.length) await conn.query('UPDATE checklist_items SET is_active = 0 WHERE id IN (?)', [drop]);
    await conn.commit();
    res.json({ items: await vc.templates(stage) });
  } catch (err) {
    await conn.rollback().catch(() => {});
    sendErr(res, err, 'PUT /vehicle-checks/templates');
  } finally { conn.release(); }
});

// ───── One job ─────
async function loadJob(id) {
  const st = await vc.jobCheckStatus(id);
  if (!st) throw fail(404, 'Job card not found');
  return st;
}

router.get('/job/:id(\\d+)', async (req, res) => {
  try {
    const st = await loadJob(Number(req.params.id));
    const rows = await vc.templates();
    const templates = Object.fromEntries(vc.TEMPLATE_STAGES.map((s) => [s, rows.filter((r) => r.stage === s)]));
    const { settings, ...rest } = st;
    // Latest WhatsApp send of each inspection report
    const [sends] = await db.query(
      `SELECT status AS event, dispatch_status, error_message, created_at FROM status_notifications
       WHERE job_card_id = ? AND dispatch_type = 'whatsapp_agent' AND status IN (?) ORDER BY id`,
      [st.job.id, Object.values(reports.EVENT)]
    );
    for (const [which, event] of Object.entries(reports.EVENT)) {
      const last = sends.filter((x) => x.event === event).pop();
      rest.reports[which].sent = last ? { status: last.dispatch_status, error: last.error_message, at: last.created_at } : null;
    }
    res.json({ ...rest, settings, templates, labels: vc.STAGE_LABEL, slots: vc.SLOTS });
  } catch (err) { sendErr(res, err, 'GET /vehicle-checks/job'); }
});

router.put('/job/:id(\\d+)/checklist/:stage', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const { stage } = req.params;
    if (!vc.STAGES.includes(stage)) throw fail(400, 'Unknown checklist');
    const st = await loadJob(id);
    const items = await vc.templates(stage);
    // Items answered before an item was removed from the list stay on this job
    const old = st.checklists[stage].answers.filter((a) => !items.some((i) => i.id === a.item_id) && a.answer);
    const merged = [...items, ...old.map((a) => ({ id: a.item_id, group_name: a.group, label: a.label }))];
    const { answers, complete, unanswered } = vc.cleanAnswers(stage, req.body?.answers, merged);
    const wantComplete = !!req.body?.complete;
    if (wantComplete && !complete) throw fail(400, `Still to answer: ${unanswered.join(', ')}`);
    if (stage === 'handover' && wantComplete) {
      const noNote = answers.filter((a) => vc.ISSUE_ANSWERS.includes(a.answer) && !a.note);
      if (noNote.length) throw fail(400, `Write what the issue is for: ${noNote.map((d) => d.label).join(', ')}`);
    }
    const note = String(req.body?.note || '').trim().slice(0, 500) || null;
    // A changed inspection needs the customer's approval again
    const before = st.checklists[stage];
    const sig = (list, n) => JSON.stringify([list.map((a) => [a.item_id, a.answer, a.note || null]), n || null]);
    const changed = sig(before.answers, before.note) !== sig(answers, note) || before.complete !== wantComplete;
    await db.query(
      `INSERT INTO job_checklists (job_card_id, stage, answers, note, is_complete, completed_by, completed_by_staff, completed_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${wantComplete ? 'NOW()' : 'NULL'}, ?)
       ON DUPLICATE KEY UPDATE answers = VALUES(answers), note = VALUES(note), is_complete = VALUES(is_complete),
         completed_by = VALUES(completed_by), completed_by_staff = VALUES(completed_by_staff), completed_at = VALUES(completed_at), updated_by = VALUES(updated_by)
         ${changed ? ', customer_approved_at = NULL, customer_approved_via = NULL' : ''}`,
      [id, stage, JSON.stringify(answers), note, wantComplete ? 1 : 0, wantComplete ? req.user.id : null,
        wantComplete ? req.user.staff_id || null : null, req.user.id]
    );
    // A changed post-inspection must be approved for invoicing again
    if (stage === 'handover' && changed && st.invoice_approval.approved_at) {
      await db.query('UPDATE job_cards SET invoice_approved_at = NULL, invoice_approved_by = NULL, invoice_approval_note = NULL WHERE id = ?', [id]);
      await logEdit(req, id, 'invoice_approval_cleared', 'Post-inspection changed after approval');
    }
    if (wantComplete) reports.queueReports(id, req.user.id);
    res.json({ message: wantComplete ? `${vc.STAGE_LABEL[stage]} done` : 'Saved', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'PUT /vehicle-checks/checklist'); }
});

// Replace the belongings list. An empty list with none:true means "nothing left in the car".
router.put('/job/:id(\\d+)/belongings', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    await loadJob(id);
    const items = (Array.isArray(req.body?.items) ? req.body.items : [])
      .map((i) => ({
        id: Number(i.id) || null,
        item: String(i.item || '').trim().slice(0, 120),
        qty: Math.min(99, Math.max(1, parseInt(i.qty, 10) || 1)),
        note: String(i.note || '').trim().slice(0, 255) || null,
      }))
      .filter((i) => i.item);
    if (!items.length && !req.body?.none) throw fail(400, 'Add the belongings, or tick "Nothing left in the car"');
    await conn.beginTransaction();
    const [have] = await conn.query('SELECT * FROM job_belongings WHERE job_card_id = ?', [id]);
    const sig = (list) => list.map((b) => `${b.item}|${b.qty}|${b.note || ''}`).sort().join('\n');
    const changed = sig(have) !== sig(items);
    const keep = new Set();
    for (const i of items) {
      const old = i.id && have.find((h) => h.id === i.id);
      if (old) {
        await conn.query('UPDATE job_belongings SET item = ?, qty = ?, note = ? WHERE id = ?', [i.item, i.qty, i.note, i.id]);
        keep.add(i.id);
      } else {
        await conn.query('INSERT INTO job_belongings (job_card_id, item, qty, note) VALUES (?, ?, ?, ?)', [id, i.item, i.qty, i.note]);
      }
    }
    const drop = have.filter((h) => !keep.has(h.id)).map((h) => h.id);
    if (drop.length) await conn.query('DELETE FROM job_belongings WHERE id IN (?)', [drop]);
    // A changed list needs the customer's confirmation again
    await conn.query(
      `UPDATE job_cards SET belongings_saved_at = NOW()
       ${changed ? ', belongings_confirmed_at = NULL, belongings_confirmed_via = NULL' : ''} WHERE id = ?`,
      [id]
    );
    await conn.commit();
    reports.queueReports(id, req.user.id);
    res.json({ message: 'Belongings saved', status: await vc.jobCheckStatus(id) });
  } catch (err) {
    await conn.rollback().catch(() => {});
    sendErr(res, err, 'PUT /vehicle-checks/belongings');
  } finally { conn.release(); }
});

router.post('/job/:id(\\d+)/belongings/confirm', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const st = await loadJob(id);
    if (!st.job.belongings_saved_at) throw fail(400, 'Save the belongings list first');
    await db.query("UPDATE job_cards SET belongings_confirmed_at = NOW(), belongings_confirmed_via = 'counter' WHERE id = ?", [id]);
    res.json({ message: 'Marked as confirmed by the customer', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/belongings/confirm'); }
});

router.post('/job/:id(\\d+)/belongings/returned', async (req, res) => {
  try {
    const id = Number(req.params.id);
    await loadJob(id);
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
    const returned = req.body?.returned !== false;
    if (req.body?.all) {
      await db.query(`UPDATE job_belongings SET is_returned = ?, returned_at = ${returned ? 'NOW()' : 'NULL'} WHERE job_card_id = ?`, [returned ? 1 : 0, id]);
    } else if (ids.length) {
      await db.query(`UPDATE job_belongings SET is_returned = ?, returned_at = ${returned ? 'NOW()' : 'NULL'} WHERE job_card_id = ? AND id IN (?)`, [returned ? 1 : 0, id, ids]);
    } else throw fail(400, 'Nothing selected');
    res.json({ message: 'Saved', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/belongings/returned'); }
});

// ───── Inspection reports (pre = arrival, post = handover) ─────
function reportWhich(req) {
  const which = req.params.which;
  if (!vc.REPORT_STAGE[which]) throw fail(400, 'Unknown report');
  return which;
}

// The customer approved the report in person at the counter
router.post('/job/:id(\\d+)/report/:which/approve', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const which = reportWhich(req);
    const r = await reports.approve(id, which, 'counter');
    if (r.error) throw fail(r.status, r.error);
    res.json({ message: 'Marked as approved by the customer', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/report/approve'); }
});

// Send (or send again) the report on WhatsApp now
router.post('/job/:id(\\d+)/report/:which/send', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const which = reportWhich(req);
    const st = await loadJob(id);
    if (!st.reports[which].ready) throw fail(400, `Finish the ${reports.TITLE[which].toLowerCase()} first`);
    const { sendJobEvent } = require('../utils/jobMessages');
    const r = await sendJobEvent(id, reports.EVENT[which], { userId: req.user.id, force: true });
    if (r.sent) return res.json({ message: 'Report sent on WhatsApp' });
    throw fail(502, `Could not send on WhatsApp: ${r.error || r.skipped || 'unknown error'}`);
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/report/send'); }
});

// ───── Approval for invoicing (admin / manager / accountant) ─────
async function logEdit(req, jobId, action, details) {
  try {
    await db.execute('INSERT INTO job_edit_log (job_card_id, user_id, user_name, action, details) VALUES (?, ?, ?, ?, ?)',
      [jobId, req.user?.id || null, req.user?.username || null, action, String(details || '').slice(0, 4000)]);
  } catch (e) { console.error('job_edit_log:', e.message); }
}

// Approve the car for invoicing, or send it back with what to fix
router.post('/job/:id(\\d+)/invoice-approval', requirePerm('perm_approve_invoice'), async (req, res) => {
  try {
    const id = Number(req.params.id);
    const st = await loadJob(id);
    const action = req.body?.action;
    const note = String(req.body?.note || '').trim().slice(0, 300) || null;
    const who = req.user.username || `user ${req.user.id}`;
    if (action === 'approve') {
      if (!st.invoice_approval.can_approve) throw fail(400, 'Finish the post-inspection first');
      await db.query(
        `UPDATE job_cards SET invoice_approved_at = NOW(), invoice_approved_by = ?, invoice_approval_note = ?,
           invoice_returned_at = NULL, invoice_returned_by = NULL, invoice_returned_note = NULL WHERE id = ?`, [who, note, id]);
      await logEdit(req, id, 'invoice_approved', note ? `Approved for invoicing: ${note}` : 'Approved for invoicing');
      return res.json({ message: 'Approved for invoicing', status: await vc.jobCheckStatus(id) });
    }
    if (action === 'send_back') {
      if (!note || note.length < 3) throw fail(400, 'Write what has to be fixed');
      await db.query(
        `UPDATE job_cards SET invoice_approved_at = NULL, invoice_approved_by = NULL, invoice_approval_note = NULL,
           invoice_returned_at = NOW(), invoice_returned_by = ?, invoice_returned_note = ? WHERE id = ?`, [who, note, id]);
      await logEdit(req, id, 'invoice_sent_back', `Sent back: ${note}`);
      return res.json({ message: 'Sent back to the workshop', status: await vc.jobCheckStatus(id) });
    }
    throw fail(400, 'Unknown action');
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/invoice-approval'); }
});

// Jobs waiting for approval (post-inspection done, not billed yet) and approved ones not billed yet
router.get('/invoice-approvals', requirePerm('perm_approve_invoice'), async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT jc.id FROM job_cards jc
       WHERE jc.is_deleted = 0 AND jc.status NOT IN ('invoiced', 'cancelled')
         AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.job_card_id = jc.id)
         AND NOT EXISTS (SELECT 1 FROM invoices_non_gst n WHERE n.job_card_id = jc.id AND n.deleted_at IS NULL)
         AND (EXISTS (SELECT 1 FROM job_checklists c WHERE c.job_card_id = jc.id AND c.stage = 'handover' AND c.is_complete = 1)
              OR jc.invoice_approved_at IS NOT NULL OR jc.invoice_returned_at IS NOT NULL)
       ORDER BY jc.id DESC LIMIT 200`);
    const out = { waiting: [], approved: [], sent_back: [] };
    for (const { id } of rows) {
      const st = await vc.jobCheckStatus(id);
      if (!st || !st.invoice_approval.required) continue;
      const j = st.job;
      const [[sum]] = await db.query(
        'SELECT COALESCE(SUM(amount), 0) v FROM job_card_services WHERE job_card_id = ? AND (is_selected IS NULL OR is_selected = 1)', [id]);
      const issues = st.checklists.handover.answers.filter((a) => vc.ISSUE_ANSWERS.includes(a.answer))
        .map((a) => ({ label: a.label, answer: a.answer, note: a.note || null }));
      const row = {
        id, job_no: j.job_no, reg_no: j.reg_no, car_name: j.car_name, owner_name: j.owner_name, status: j.status,
        value: Number(sum.v), public_token: j.public_token,
        post_done_at: st.checklists.handover.completed_at, post_ready: st.reports.post.ready,
        issues, new_damage: st.new_damage, waived: !!st.waived,
        approval: st.invoice_approval,
      };
      if (st.invoice_approval.approved_at) out.approved.push(row);
      else if (st.invoice_approval.returned_at && !(st.checklists.handover.completed_at > st.invoice_approval.returned_at)) out.sent_back.push(row);
      else if (st.invoice_approval.can_approve) out.waiting.push(row);
    }
    res.json(out);
  } catch (err) { sendErr(res, err, 'GET /vehicle-checks/invoice-approvals'); }
});

// Admin can let a job skip the checks (e.g. towing, insurance surveyor job), with a reason
router.post('/job/:id(\\d+)/waive', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    await loadJob(id);
    const reason = String(req.body?.reason || '').trim().slice(0, 255);
    if (reason.length < 3) throw fail(400, 'Write why the checks are skipped');
    await db.query('UPDATE job_cards SET checks_waived_at = NOW(), checks_waived_by = ?, checks_waived_reason = ? WHERE id = ?', [req.user.id, reason, id]);
    res.json({ message: 'Checks skipped for this job', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'POST /vehicle-checks/waive'); }
});

router.delete('/job/:id(\\d+)/waive', requireAdmin, async (req, res) => {
  try {
    const id = Number(req.params.id);
    await db.query('UPDATE job_cards SET checks_waived_at = NULL, checks_waived_by = NULL, checks_waived_reason = NULL WHERE id = ?', [id]);
    res.json({ message: 'Checks are required again', status: await vc.jobCheckStatus(id) });
  } catch (err) { sendErr(res, err, 'DELETE /vehicle-checks/waive'); }
});

module.exports = router;

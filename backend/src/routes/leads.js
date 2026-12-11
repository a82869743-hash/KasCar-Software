// Leads (enquiries): walk-in, call, WhatsApp, Instagram… with stages, follow-up dates, history,
// one-click booking or job card, lost reasons and a conversion report.
// Leads made by the WhatsApp agent land in the same table (crm_leads).
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician, requireAdmin } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { todayLocal } = require('../utils/dates');
const { getSettings, saveSettings } = require('../utils/appSettings');
const {
  OPEN_STATUSES, SOURCES, ACTIVITY_TYPES, LOST_REASONS, normMobile, MOBILE_SQL, logActivity,
} = require('../utils/leads');
const { LEAD_STATUSES } = require('../utils/schemaPhase3');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);
router.use(requirePerm('perm_leads'));

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const isTime = (t) => /^\d{2}:\d{2}(:\d{2})?$/.test(String(t || ''));
const txt = (v, n) => (String(v ?? '').trim().slice(0, n) || null);
const day = (d) => new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const money = (v) => (v === '' || v === null || v === undefined ? null : Math.round((Number(v) || 0) * 100) / 100);
const fail = (status, message, extra = {}) => Object.assign(new Error(message), { status, extra });
const wrap = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(label, err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong', ...(err.extra || {}) });
  }
};

const LEAD_SELECT = `SELECT l.*, s.full_name AS assigned_name, jc.job_no, b.booking_no, b.booking_date, b.booking_time,
    (SELECT MAX(f.created_at) FROM crm_followups f WHERE f.lead_id = l.id) AS last_activity_at,
    (SELECT COUNT(*) FROM crm_followups f WHERE f.lead_id = l.id) AS activity_count
  FROM crm_leads l
  LEFT JOIN staff s ON s.id = l.assigned_staff_id
  LEFT JOIN job_cards jc ON jc.id = l.job_card_id
  LEFT JOIN advance_bookings b ON b.id = l.booking_id`;

async function getLead(id) {
  const [[lead]] = await db.query(`${LEAD_SELECT} WHERE l.id = ?`, [id]);
  if (!lead) throw fail(404, 'Lead not found');
  return lead;
}

/** Fields shared by create and edit. Only keys present in the body are returned. */
function readLead(body, { creating }) {
  const out = {};
  if (creating || body.customer_name !== undefined) {
    out.customer_name = txt(body.customer_name, 150);
    if (!out.customer_name) throw fail(400, 'Enter the customer name');
  }
  if (creating || body.mobile_no !== undefined) {
    out.mobile_no = normMobile(body.mobile_no);
    if (!out.mobile_no) throw fail(400, 'Enter a valid 10-digit mobile number');
  }
  if (body.reg_no !== undefined) out.reg_no = txt(String(body.reg_no || '').toUpperCase().replace(/\s+/g, ''), 20);
  if (body.car_model !== undefined) out.car_model = txt(body.car_model, 100);
  if (body.service_interest !== undefined) out.service_interest = txt(body.service_interest, 150);
  if (body.notes !== undefined) out.notes = txt(body.notes, 2000);
  if (creating || body.source !== undefined) {
    const src = String(body.source || 'walk_in');
    if (!SOURCES.includes(src) && !(src === 'manual' && !creating)) throw fail(400, 'Pick where the enquiry came from');
    out.source = src;
  }
  if (body.quoted_amount !== undefined) {
    out.quoted_amount = money(body.quoted_amount);
    if (out.quoted_amount !== null && out.quoted_amount < 0) throw fail(400, 'Quoted amount cannot be negative');
  }
  if (body.assigned_staff_id !== undefined) out.assigned_staff_id = Number(body.assigned_staff_id) || null;
  if (body.offer_id !== undefined) out.offer_id = Number(body.offer_id) || null;
  if (body.next_followup_date !== undefined) {
    if (body.next_followup_date && !isDate(body.next_followup_date)) throw fail(400, 'Follow-up date is not valid');
    out.next_followup_date = body.next_followup_date || null;
  }
  return out;
}

// ─── Options for the form ───
router.get('/options', wrap('GET /leads/options', async (req, res) => {
  const [staff] = await db.query('SELECT id, full_name FROM staff WHERE is_active = 1 ORDER BY full_name');
  let offers = [];
  try {
    [offers] = await db.query(
      'SELECT id, title, code FROM offers WHERE is_active = 1 AND (valid_to IS NULL OR valid_to >= ?) ORDER BY title', [todayLocal()]);
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  res.json({ sources: SOURCES, statuses: LEAD_STATUSES, activity_types: ACTIVITY_TYPES, lost_reasons: LOST_REASONS, staff, offers });
}));

// ─── List ───
// ?status=open|all|<status> &source= &q= &due=overdue|today|upcoming|none &staff= &from= &to=
router.get('/', wrap('GET /leads', async (req, res) => {
  const today = todayLocal();
  const where = ['1=1'];
  const params = [];
  const status = String(req.query.status || 'open');
  if (status === 'open') { where.push('l.lead_status IN (?)'); params.push(OPEN_STATUSES); }
  else if (LEAD_STATUSES.includes(status)) { where.push('l.lead_status = ?'); params.push(status); }
  if (req.query.source) { where.push('l.source = ?'); params.push(String(req.query.source)); }
  if (req.query.staff) { where.push('l.assigned_staff_id = ?'); params.push(Number(req.query.staff) || 0); }
  if (isDate(req.query.from)) { where.push('DATE(l.created_at) >= ?'); params.push(req.query.from); }
  if (isDate(req.query.to)) { where.push('DATE(l.created_at) <= ?'); params.push(req.query.to); }
  const due = String(req.query.due || '');
  if (due === 'overdue') { where.push('l.next_followup_date < ?', 'l.lead_status IN (?)'); params.push(today, OPEN_STATUSES); }
  if (due === 'today') { where.push('l.next_followup_date = ?', 'l.lead_status IN (?)'); params.push(today, OPEN_STATUSES); }
  if (due === 'upcoming') { where.push('l.next_followup_date > ?'); params.push(today); }
  if (due === 'none') { where.push('l.next_followup_date IS NULL', 'l.lead_status IN (?)'); params.push(OPEN_STATUSES); }
  const q = String(req.query.q || '').trim();
  if (q) {
    const like = `%${q}%`;
    where.push('(l.customer_name LIKE ? OR l.mobile_no LIKE ? OR l.reg_no LIKE ? OR l.car_model LIKE ? OR l.service_interest LIKE ?)');
    params.push(like, like, like, like, like);
  }
  const [rows] = await db.query(
    `${LEAD_SELECT} WHERE ${where.join(' AND ')}
     ORDER BY (l.lead_status IN ('converted','lost')), (l.next_followup_date IS NULL), l.next_followup_date, l.id DESC
     LIMIT 500`, params);

  const [counts] = await db.query('SELECT lead_status s, COUNT(*) n FROM crm_leads GROUP BY lead_status');
  const [[dueRow]] = await db.query(
    `SELECT SUM(next_followup_date < ?) overdue, SUM(next_followup_date = ?) today,
            SUM(next_followup_date IS NULL) no_date, SUM(DATE(created_at) = ?) new_today
     FROM crm_leads WHERE lead_status IN (?)`, [today, today, today, OPEN_STATUSES]);
  res.json({
    data: rows,
    counts: Object.fromEntries(counts.map((c) => [c.s, Number(c.n)])),
    due: { overdue: Number(dueRow.overdue || 0), today: Number(dueRow.today || 0), no_date: Number(dueRow.no_date || 0), new_today: Number(dueRow.new_today || 0) },
  });
}));

// ─── Follow-ups due (dashboard card) ───
router.get('/due', wrap('GET /leads/due', async (req, res) => {
  const today = todayLocal();
  const [rows] = await db.query(
    `SELECT id, customer_name, mobile_no, car_model, service_interest, lead_status, next_followup_date
     FROM crm_leads WHERE lead_status IN (?) AND next_followup_date <= ?
     ORDER BY next_followup_date, id LIMIT 20`, [OPEN_STATUSES, today]);
  const [[n]] = await db.query(
    'SELECT COUNT(*) n, SUM(next_followup_date < ?) overdue FROM crm_leads WHERE lead_status IN (?) AND next_followup_date <= ?',
    [today, OPEN_STATUSES, today]);
  res.json({ data: rows, count: Number(n.n || 0), overdue: Number(n.overdue || 0) });
}));

// ─── Conversion report ───
router.get('/report', wrap('GET /leads/report', async (req, res) => {
  const today = todayLocal();
  const from = isDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
  const to = isDate(req.query.to) ? req.query.to : today;
  if (from > to) throw fail(400, 'From date is after the to date');
  const range = [from, to];
  const base = 'FROM crm_leads l WHERE DATE(l.created_at) BETWEEN ? AND ?';
  const sums = `COUNT(*) total,
      SUM(l.lead_status = 'converted') converted,
      SUM(l.lead_status = 'lost') lost,
      SUM(l.lead_status IN ('new','contacted','quoted','scheduled')) open_count`;
  const [[totals]] = await db.query(
    `SELECT ${sums},
       AVG(CASE WHEN l.lead_status = 'converted' THEN DATEDIFF(l.converted_at, l.created_at) END) avg_days,
       COALESCE(SUM(CASE WHEN l.lead_status = 'converted' THEN (SELECT jc.final_amount FROM job_cards jc WHERE jc.id = l.job_card_id) END), 0) revenue
     ${base}`, range);
  const [bySource] = await db.query(`SELECT COALESCE(l.source, 'other') source, ${sums} ${base} GROUP BY COALESCE(l.source, 'other') ORDER BY total DESC`, range);
  const [byStaff] = await db.query(
    `SELECT COALESCE(s.full_name, 'Not assigned') staff, ${sums}
     FROM crm_leads l LEFT JOIN staff s ON s.id = l.assigned_staff_id
     WHERE DATE(l.created_at) BETWEEN ? AND ? GROUP BY COALESCE(s.full_name, 'Not assigned') ORDER BY total DESC`, range);
  const [lostReasons] = await db.query(
    `SELECT COALESCE(NULLIF(l.lost_reason, ''), 'No reason given') reason, COUNT(*) n ${base} AND l.lead_status = 'lost' GROUP BY reason ORDER BY n DESC`, range);
  const [byMonth] = await db.query(`SELECT DATE_FORMAT(l.created_at, '%Y-%m') month, ${sums} ${base} GROUP BY month ORDER BY month`, range);
  const num = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v === null ? 0 : v]));
  res.json({
    from, to,
    totals: { ...num(totals), avg_days: totals.avg_days === null ? null : Math.round(Number(totals.avg_days) * 10) / 10 },
    by_source: bySource.map(num), by_staff: byStaff.map(num), lost_reasons: lostReasons.map(num), by_month: byMonth.map(num),
  });
}));

// ─── Daily follow-up WhatsApp alert ───
router.get('/alert-settings', wrap('GET /leads/alert-settings', async (req, res) => {
  res.json(await getSettings('lead_'));
}));

router.put('/alert-settings', requireAdmin, wrap('PUT /leads/alert-settings', async (req, res) => {
  const patch = {};
  if (req.body.lead_alert_enabled !== undefined) patch.lead_alert_enabled = req.body.lead_alert_enabled ? 'true' : 'false';
  if (req.body.lead_alert_mobile !== undefined) {
    const m = req.body.lead_alert_mobile ? normMobile(req.body.lead_alert_mobile) : '';
    if (req.body.lead_alert_mobile && !m) throw fail(400, 'Enter a valid 10-digit mobile number');
    patch.lead_alert_mobile = m;
  }
  await saveSettings(patch, req.user.id, 'lead_');
  res.json(await getSettings('lead_'));
}));

router.post('/alert-settings/test', requireAdmin, wrap('POST /leads/alert-settings/test', async (req, res) => {
  const s = await getSettings('lead_');
  if (!s.lead_alert_mobile) throw fail(400, 'Save the mobile number for the alert first');
  res.json(await require('../utils/leadAlerts').sendLeadAlert({ force: true }));
}));

// ─── One lead with its history ───
router.get('/:id(\\d+)', wrap('GET /leads/:id', async (req, res) => {
  const lead = await getLead(req.params.id);
  const [activity] = await db.query(
    `SELECT f.id, f.followup_date, f.followup_type, f.notes, f.status, f.created_at, u.username AS by_user
     FROM crm_followups f LEFT JOIN admin_users u ON u.id = f.created_by
     WHERE f.lead_id = ? ORDER BY f.created_at DESC, f.id DESC`, [lead.id]);
  // earlier visits by the same number, so staff can see it is a returning customer
  const [visits] = await db.query(
    `SELECT id, job_no, job_date, reg_no, status, final_amount FROM job_cards
     WHERE is_deleted = 0 AND ${MOBILE_SQL('mobile_no')} = ? ORDER BY id DESC LIMIT 5`, [normMobile(lead.mobile_no) || '-']);
  res.json({ ...lead, activity, visits });
}));

// ─── Create ───
router.post('/', wrap('POST /leads', async (req, res) => {
  const f = readLead(req.body || {}, { creating: true });
  if (!req.body.allow_duplicate) {
    const [[dup]] = await db.query(
      `SELECT id, customer_name FROM crm_leads WHERE ${MOBILE_SQL('mobile_no')} = ? AND lead_status IN (?) ORDER BY id DESC LIMIT 1`,
      [f.mobile_no, OPEN_STATUSES]);
    if (dup) throw fail(409, `${dup.customer_name} already has an open enquiry with this number`, { existing_id: dup.id });
  }
  if (f.next_followup_date === undefined) f.next_followup_date = todayLocal();
  f.lead_status = 'new';
  f.created_by = req.user.id;
  const cols = Object.keys(f);
  const [r] = await db.query(`INSERT INTO crm_leads (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map((c) => f[c]));
  await logActivity(null, r.insertId, 'note', `Enquiry added (${f.source.replace('_', ' ')})${f.service_interest ? `: ${f.service_interest}` : ''}`, req.user.id);
  res.status(201).json(await getLead(r.insertId));
}));

// ─── Edit details ───
router.put('/:id(\\d+)', wrap('PUT /leads/:id', async (req, res) => {
  await getLead(req.params.id);
  const f = readLead(req.body || {}, { creating: false });
  const cols = Object.keys(f);
  if (!cols.length) throw fail(400, 'Nothing to save');
  await db.query(`UPDATE crm_leads SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => f[c]), req.params.id]);
  res.json(await getLead(req.params.id));
}));

// ─── Log a call / message / visit / note, and set the next follow-up ───
router.post('/:id(\\d+)/activity', wrap('POST /leads/:id/activity', async (req, res) => {
  const lead = await getLead(req.params.id);
  const type = String(req.body.type || 'call');
  if (!ACTIVITY_TYPES.includes(type)) throw fail(400, 'Pick what was done');
  const notes = txt(req.body.notes, 2000);
  if (!notes) throw fail(400, 'Write what was said or done');
  const next = req.body.next_followup_date;
  if (next && !isDate(next)) throw fail(400, 'Next follow-up date is not valid');
  if (next && next < todayLocal()) throw fail(400, 'Next follow-up date cannot be in the past');
  const open = OPEN_STATUSES.includes(lead.lead_status);

  const sets = ['last_contact_at = NOW()'];
  const params = [];
  if (req.body.next_followup_date !== undefined) { sets.push('next_followup_date = ?'); params.push(open ? (next || null) : null); }
  // the first real contact moves a new lead on
  if (lead.lead_status === 'new' && type !== 'note') sets.push("lead_status = 'contacted'");
  if (req.body.quoted_amount !== undefined && req.body.quoted_amount !== '' && req.body.quoted_amount !== null) {
    const q = money(req.body.quoted_amount);
    if (q < 0) throw fail(400, 'Quoted amount cannot be negative');
    sets.push('quoted_amount = ?'); params.push(q);
    if (['new', 'contacted'].includes(lead.lead_status)) sets.push("lead_status = 'quoted'");
  }
  await db.query(`UPDATE crm_leads SET ${sets.join(', ')} WHERE id = ?`, [...params, lead.id]);
  const extra = [];
  if (req.body.quoted_amount) extra.push(`Quoted ₹${money(req.body.quoted_amount)}`);
  if (next && open) extra.push(`Next follow-up ${day(next)}`);
  await logActivity(null, lead.id, type, [notes, ...extra].join(' · '), req.user.id);
  res.json(await getLead(lead.id));
}));

// ─── Change stage (lost needs a reason) ───
router.post('/:id(\\d+)/status', wrap('POST /leads/:id/status', async (req, res) => {
  const lead = await getLead(req.params.id);
  const status = String(req.body.status || '');
  if (!LEAD_STATUSES.includes(status)) throw fail(400, 'Unknown stage');
  if (status === lead.lead_status) return res.json(lead);
  const reason = txt(req.body.lost_reason, 255);
  if (status === 'lost' && !reason) throw fail(400, 'Pick why the enquiry was lost');
  const sets = ['lead_status = ?'];
  const params = [status];
  if (status === 'lost') { sets.push('lost_reason = ?', 'next_followup_date = NULL'); params.push(reason); }
  else sets.push('lost_reason = NULL');
  if (status === 'converted') { sets.push('converted_at = COALESCE(converted_at, NOW())', 'next_followup_date = NULL'); }
  else sets.push('converted_at = NULL');
  // reopening a lead puts it back on today's follow-up list
  if (OPEN_STATUSES.includes(status) && !OPEN_STATUSES.includes(lead.lead_status)) sets.push(`next_followup_date = '${todayLocal()}'`);
  await db.query(`UPDATE crm_leads SET ${sets.join(', ')} WHERE id = ?`, [...params, lead.id]);
  const label = { new: 'New', contacted: 'Contacted', quoted: 'Quoted', scheduled: 'Visit booked', converted: 'Converted', lost: 'Lost' };
  await logActivity(null, lead.id, 'status', `Stage: ${label[lead.lead_status] || lead.lead_status} → ${label[status]}${reason && status === 'lost' ? ` (${reason})` : ''}${txt(req.body.notes, 500) ? `. ${txt(req.body.notes, 500)}` : ''}`, req.user.id);
  res.json(await getLead(lead.id));
}));

// ─── Book a garage visit (creates an Advance Booking) ───
async function newBookingNo(conn, i) {
  const d = todayLocal().replace(/-/g, '').slice(2);
  const [[row]] = await conn.query('SELECT COUNT(*) n FROM advance_bookings WHERE booking_no LIKE ?', [`GMS-BK-${d}-%`]);
  return `GMS-BK-${d}-${String(Number(row.n) + 1 + i).padStart(3, '0')}`;
}

router.post('/:id(\\d+)/book', wrap('POST /leads/:id/book', async (req, res) => {
  const lead = await getLead(req.params.id);
  if (!OPEN_STATUSES.includes(lead.lead_status)) throw fail(400, 'This enquiry is already closed');
  const date = req.body.booking_date;
  if (!isDate(date)) throw fail(400, 'Pick the visit date');
  if (date < todayLocal()) throw fail(400, 'The visit date cannot be in the past');
  const time = req.body.booking_time ? String(req.body.booking_time) : null;
  if (time && !isTime(time)) throw fail(400, 'Visit time is not valid');
  const service = txt(req.body.service_type, 150) || lead.service_interest || null;
  const notes = txt(req.body.notes, 1000);

  let bookingId = null;
  let bookingNo = null;
  for (let i = 0; i < 20 && !bookingId; i++) {
    bookingNo = await newBookingNo(db, i);
    try {
      const [r] = await db.query(
        `INSERT INTO advance_bookings (booking_no, customer_name, mobile_no, reg_no, car_name, service_type, booking_date, booking_time, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [bookingNo, lead.customer_name, lead.mobile_no, lead.reg_no || null, lead.car_model || null, service, date, time, `From enquiry #${lead.id}${notes ? `. ${notes}` : ''}`, req.user.id]);
      bookingId = r.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
    }
  }
  if (!bookingId) throw fail(500, 'Could not make a booking number, try again');
  await db.query(
    "UPDATE crm_leads SET booking_id = ?, lead_status = 'scheduled', next_followup_date = ?, last_contact_at = NOW() WHERE id = ?",
    [bookingId, date, lead.id]);
  await logActivity(null, lead.id, 'visit_booked', `Visit booked for ${day(date)}${time ? ` ${time.slice(0, 5)}` : ''} (${bookingNo})`, req.user.id);
  res.json({ ...(await getLead(lead.id)), booking_no: bookingNo });
}));

// ─── Delete (admin) ───
router.delete('/:id(\\d+)', requireAdmin, wrap('DELETE /leads/:id', async (req, res) => {
  await getLead(req.params.id);
  await db.query('DELETE FROM crm_followups WHERE lead_id = ?', [req.params.id]);
  await db.query('DELETE FROM crm_leads WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

module.exports = router;

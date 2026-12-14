// Admin side of attendance: today's board, month grid, manual marking (with audit),
// approval of out-of-rule punches and face registrations, staff shifts / PINs, settings, holidays.
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { requirePerm } = require('../middleware/permissions');
const { getSettings, saveSettings, num } = require('../utils/appSettings');
const { lateMinutes, checkoutStats, toMin } = require('../utils/attendanceCore');
const { photoPath, staffShift, applyPunch } = require('../utils/attendanceStore');
const { todayLocal, nowLocalDateTime, monthEnd } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(requirePerm('perm_attendance'));

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const isMonth = (m) => /^\d{4}-\d{2}$/.test(String(m || ''));
const isTime = (t) => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(String(t || ''));
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const hm = (dt) => (dt ? String(dt).slice(11, 16) : null);
const STATUSES = ['present', 'absent', 'half', 'leave'];

async function audit(conn, req, staffId, date, action, before, after, reason) {
  await conn.query(
    `INSERT INTO attendance_audit (staff_id, attendance_date, action, before_value, after_value, reason, user_id, user_name)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [staffId, date, action, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null,
      reason ? String(reason).slice(0, 250) : null, req.user?.id || null, req.user?.username || null]
  );
}

const pick = (r) => r && {
  status: r.status, check_in_at: r.check_in_at, check_out_at: r.check_out_at, note: r.note, method: r.method,
};

async function activeStaff(date) {
  const [rows] = await db.query(
    `SELECT * FROM staff WHERE is_active = 1 AND (date_of_joining IS NULL OR date_of_joining <= ?)
       AND (date_of_leaving IS NULL OR date_of_leaving >= ?) ORDER BY full_name`, [date, date.slice(0, 7) + '-01']);
  return rows;
}

// ───── Today / any single day board ─────
router.get('/board', async (req, res) => {
  try {
    const date = isDate(req.query.date) ? req.query.date : todayLocal();
    const s = await getSettings('att_');
    const staff = await activeStaff(date);
    const [rows] = await db.query('SELECT * FROM attendance WHERE attendance_date = ?', [date]);
    const byStaff = Object.fromEntries(rows.map((r) => [r.staff_id, r]));
    const [[hol]] = await db.query('SELECT name FROM holidays WHERE holiday_date = ?', [date]);
    const [pend] = await db.query("SELECT staff_id, COUNT(*) n FROM attendance_events WHERE result = 'pending' GROUP BY staff_id");
    const pendBy = Object.fromEntries(pend.map((p) => [p.staff_id, Number(p.n)]));
    const now = nowLocalDateTime();
    const isToday = date === now.slice(0, 10);
    const list = staff.map((st) => {
      const sh = staffShift(st, s);
      const r = byStaff[st.id];
      let state;
      if (r?.check_in_at && !r.check_out_at) state = 'in';
      else if (r?.check_in_at && r.check_out_at) state = 'done';
      else if (r) state = r.status; // manual present / absent / half / leave
      else if (hol) state = 'holiday';
      else if (sh.weeklyOff.includes(dow(date))) state = 'off';
      else if (isToday && toMin(now.slice(11, 16)) <= toMin(sh.start) + sh.grace) state = 'not_yet';
      else state = 'missing';
      return {
        staff_id: st.id, name: st.full_name, code: st.staff_code, role: st.role, mobile: st.mobile_no,
        shift_start: sh.start, shift_end: sh.end, state, status: r?.status || null,
        check_in: hm(r?.check_in_at) || (r?.check_in_time ? String(r.check_in_time).slice(0, 5) : null),
        check_out: hm(r?.check_out_at) || (r?.check_out_time ? String(r.check_out_time).slice(0, 5) : null),
        late_minutes: r?.late_minutes || 0, early_minutes: r?.early_minutes || 0, overtime_minutes: r?.overtime_minutes || 0,
        in_distance: r?.in_distance ?? null, in_face: r?.in_face ?? null, in_photo: r?.in_photo || null, out_photo: r?.out_photo || null,
        method: r?.method || null, note: r?.note || null, pending: pendBy[st.id] || 0,
      };
    });
    const count = (f) => list.filter(f).length;
    res.json({
      date, holiday: hol?.name || null, location_set: s.att_lat !== '' && s.att_lng !== '',
      summary: {
        total: list.length,
        in: count((x) => x.state === 'in'),
        present: count((x) => ['in', 'done', 'present'].includes(x.state) || x.status === 'present'),
        half: count((x) => x.status === 'half'),
        late: count((x) => x.late_minutes > 0),
        absent: count((x) => x.state === 'absent' || x.state === 'missing'),
        leave: count((x) => x.state === 'leave'),
        off: count((x) => x.state === 'off' || x.state === 'holiday'),
        pending: Object.values(pendBy).reduce((a, b) => a + b, 0),
      },
      staff: list,
    });
  } catch (err) {
    console.error('GET /attendance-admin/board error:', err);
    res.status(500).json({ error: 'Failed to load attendance' });
  }
});

// ───── Month grid ─────
router.get('/month', async (req, res) => {
  try {
    const month = isMonth(req.query.month) ? req.query.month : todayLocal().slice(0, 7);
    const [y, m] = month.split('-');
    const first = `${month}-01`;
    const last = monthEnd(y, m);
    const s = await getSettings('att_');
    const [staff] = await db.query(
      `SELECT * FROM staff WHERE (is_active = 1 OR EXISTS (SELECT 1 FROM attendance a WHERE a.staff_id = staff.id AND a.attendance_date BETWEEN ? AND ?))
         AND (date_of_joining IS NULL OR date_of_joining <= ?) ORDER BY full_name`, [first, last, last]);
    const [rows] = await db.query(
      `SELECT staff_id, attendance_date, status, check_in_at, check_out_at, check_in_time, check_out_time, late_minutes, overtime_minutes, method, note
       FROM attendance WHERE attendance_date BETWEEN ? AND ?`, [first, last]);
    const [hols] = await db.query('SELECT holiday_date, name FROM holidays WHERE holiday_date BETWEEN ? AND ?', [first, last]);
    const days = Number(last.slice(8));
    const today = todayLocal();
    const grid = staff.map((st) => {
      const sh = staffShift(st, s);
      const mine = rows.filter((r) => r.staff_id === st.id);
      const cells = {};
      for (const r of mine) {
        cells[r.attendance_date] = {
          s: r.status, in: hm(r.check_in_at) || (r.check_in_time ? String(r.check_in_time).slice(0, 5) : null),
          out: hm(r.check_out_at) || (r.check_out_time ? String(r.check_out_time).slice(0, 5) : null),
          late: r.late_minutes || 0, ot: r.overtime_minutes || 0, m: r.method || null, note: r.note || null,
        };
      }
      const t = { present: 0, half: 0, absent: 0, leave: 0, late: 0, off: 0, unmarked: 0 };
      for (let d = 1; d <= days; d++) {
        const date = `${month}-${String(d).padStart(2, '0')}`;
        const c = cells[date];
        if (c) {
          t[c.s] = (t[c.s] || 0) + 1;
          if (c.late > 0) t.late += 1;
        } else if (hols.some((h) => h.holiday_date === date) || sh.weeklyOff.includes(dow(date))) t.off += 1;
        else if (date < today && (!st.date_of_joining || date >= st.date_of_joining)) t.unmarked += 1;
      }
      return { staff_id: st.id, name: st.full_name, code: st.staff_code, weekly_off: sh.weeklyOff, joined: st.date_of_joining, cells, totals: t };
    });
    res.json({ month, days, holidays: hols, staff: grid });
  } catch (err) {
    console.error('GET /attendance-admin/month error:', err);
    res.status(500).json({ error: 'Failed to load month' });
  }
});

// ───── One staff member, one day: punches, attempts and change history ─────
router.get('/day/:id(\\d+)/:date', async (req, res) => {
  try {
    const staffId = Number(req.params.id);
    const { date } = req.params;
    if (!isDate(date)) return res.status(400).json({ error: 'Bad date' });
    const [[row]] = await db.query('SELECT * FROM attendance WHERE staff_id = ? AND attendance_date = ?', [staffId, date]);
    const [events] = await db.query(
      'SELECT * FROM attendance_events WHERE staff_id = ? AND DATE(event_at) = ? ORDER BY event_at, id', [staffId, date]);
    const [history] = await db.query(
      'SELECT * FROM attendance_audit WHERE staff_id = ? AND attendance_date = ? ORDER BY id DESC', [staffId, date]);
    res.json({ record: row || null, events, history });
  } catch (err) {
    console.error('GET /attendance-admin/day error:', err);
    res.status(500).json({ error: 'Failed to load day' });
  }
});

// ───── Manual marking (one person or many) ─────
async function manualMark(conn, req, staff, date, body) {
  const status = body.status;
  const reason = String(body.reason || '').trim();
  const [[before]] = await conn.query('SELECT * FROM attendance WHERE staff_id = ? AND attendance_date = ?', [staff.id, date]);

  if (status === 'clear') {
    if (!before) return;
    await conn.query('DELETE FROM attendance WHERE id = ?', [before.id]);
    await audit(conn, req, staff.id, date, 'clear', pick(before), null, reason);
    return;
  }
  if (!STATUSES.includes(status)) throw Object.assign(new Error('Pick present, half day, absent or leave'), { status: 400 });

  const s = await getSettings('att_');
  const sh = staffShift(staff, s);
  const inT = isTime(body.check_in) ? String(body.check_in).slice(0, 5) : null;
  const outT = isTime(body.check_out) ? String(body.check_out).slice(0, 5) : null;
  if (inT && outT && toMin(outT) <= toMin(inT)) throw Object.assign(new Error('Check-out must be after check-in'), { status: 400 });
  const inAt = inT ? `${date} ${inT}:00` : null;
  const outAt = outT ? `${date} ${outT}:00` : null;
  const works = status === 'present' || status === 'half';
  const late = works && inAt ? lateMinutes(inAt, sh.start, sh.grace) : 0;
  const st = works && inAt && outAt
    ? checkoutStats(inAt, outAt, sh.start, sh.end, { otAfter: sh.otAfter, halfBelowPct: sh.halfBelowPct })
    : { early: 0, overtime: 0 };
  const note = body.note !== undefined ? (String(body.note || '').trim().slice(0, 250) || null) : before?.note || null;
  const vals = [status, works ? inAt : null, works && inT ? `${inT}:00` : null, works ? outAt : null, works && outT ? `${outT}:00` : null,
    late, st.early, st.overtime, Math.round((st.overtime / 60) * 100) / 100, note, req.user?.id || null];

  if (before) {
    await conn.query(
      `UPDATE attendance SET status = ?, check_in_at = ?, check_in_time = ?, check_out_at = ?, check_out_time = ?,
         entry_time = check_in_time, exit_time = check_out_time,
         late_minutes = ?, early_minutes = ?, overtime_minutes = ?, overtime_hours = ?, note = ?, marked_by = ?,
         method = CASE WHEN method = 'app' AND ? = 0 THEN 'app' ELSE 'manual' END, updated_at = NOW()
       WHERE id = ?`,
      [...vals, before.check_in_at === (works ? inAt : null) && before.check_out_at === (works ? outAt : null) ? 0 : 1, before.id]);
  } else {
    await conn.query(
      `INSERT INTO attendance (staff_id, attendance_date, status, check_in_at, check_in_time, check_out_at, check_out_time,
         late_minutes, early_minutes, overtime_minutes, overtime_hours, note, marked_by, method, entry_time, exit_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
      [staff.id, date, ...vals, vals[2], vals[4]]);
  }
  const [[after]] = await conn.query('SELECT * FROM attendance WHERE staff_id = ? AND attendance_date = ?', [staff.id, date]);
  await audit(conn, req, staff.id, date, before ? 'edit' : 'mark', pick(before), pick(after), reason);
}

router.post('/mark', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { date } = req.body || {};
    const ids = (Array.isArray(req.body?.staff_ids) ? req.body.staff_ids : [req.body?.staff_id]).map(Number).filter(Boolean);
    if (!isDate(date) || !ids.length) return res.status(400).json({ error: 'Pick a date and staff' });
    if (date > todayLocal()) return res.status(400).json({ error: 'Cannot mark a future date' });
    const [staff] = await conn.query('SELECT * FROM staff WHERE id IN (?)', [ids]);
    await conn.beginTransaction();
    for (const st of staff) await manualMark(conn, req, st, date, req.body);
    await conn.commit();
    res.json({ message: `Saved for ${staff.length} staff` });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    if (!err.status) console.error('POST /attendance-admin/mark error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed to save attendance' });
  } finally {
    conn.release();
  }
});

// ───── Requests: out-of-rule punches + face registrations waiting for approval ─────
router.get('/requests', async (req, res) => {
  try {
    const [punches] = await db.query(
      `SELECT e.*, s.full_name AS name, s.staff_code AS code FROM attendance_events e JOIN staff s ON s.id = e.staff_id
       WHERE e.result = 'pending' ORDER BY e.event_at DESC`);
    const [faces] = await db.query(
      `SELECT f.staff_id, s.full_name AS name, s.staff_code AS code, MAX(f.photo) AS photo, MAX(f.created_at) AS created_at, COUNT(*) AS samples
       FROM staff_faces f JOIN staff s ON s.id = f.staff_id WHERE f.status = 'pending' GROUP BY f.staff_id, s.full_name, s.staff_code`);
    const [recent] = await db.query(
      `SELECT e.id, e.staff_id, s.full_name AS name, e.event, e.result, e.reason, e.distance, e.accuracy, e.face_distance, e.photo, e.event_at
       FROM attendance_events e JOIN staff s ON s.id = e.staff_id
       WHERE e.result IN ('rejected','approved','declined') ORDER BY e.id DESC LIMIT 50`);
    res.json({ punches, faces, recent });
  } catch (err) {
    console.error('GET /attendance-admin/requests error:', err);
    res.status(500).json({ error: 'Failed to load requests' });
  }
});

router.post('/requests/:id(\\d+)/:action', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    const approve = req.params.action === 'approve';
    if (!['approve', 'decline'].includes(req.params.action)) return res.status(404).json({ error: 'Unknown action' });
    await conn.beginTransaction();
    const [[ev]] = await conn.query("SELECT * FROM attendance_events WHERE id = ? AND result = 'pending' FOR UPDATE", [id]);
    if (!ev) { await conn.rollback(); return res.status(404).json({ error: 'Request not found or already handled' }); }
    let attId = null;
    if (approve) {
      const [[staff]] = await conn.query('SELECT * FROM staff WHERE id = ?', [ev.staff_id]);
      const at = String(ev.event_at).slice(0, 19);
      attId = await applyPunch(conn, staff, ev.event, at, {
        lat: ev.lat, lng: ev.lng, accuracy: ev.accuracy, distance: ev.distance, photo: ev.photo, face: ev.face_distance,
        method: 'approved', userId: req.user?.id,
      });
      await audit(conn, req, ev.staff_id, at.slice(0, 10), `approve_${ev.event}`, null, { at, reason: ev.reason, note: ev.note }, req.body?.reason);
    }
    await conn.query('UPDATE attendance_events SET result = ?, attendance_id = ?, reviewed_by = ?, reviewed_at = NOW() WHERE id = ?',
      [approve ? 'approved' : 'declined', attId, req.user?.id || null, id]);
    await conn.commit();
    res.json({ message: approve ? 'Approved' : 'Declined' });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    if (!err.status) console.error('POST /attendance-admin/requests error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Failed' });
  } finally {
    conn.release();
  }
});

// Face registration: approve, reject, or reset (staff registers again)
router.post('/faces/:id(\\d+)/:action', async (req, res) => {
  try {
    const staffId = Number(req.params.id);
    const { action } = req.params;
    if (action === 'approve') {
      const [r] = await db.query(
        "UPDATE staff_faces SET status = 'approved', reviewed_by = ?, reviewed_at = NOW() WHERE staff_id = ? AND status = 'pending'",
        [req.user?.id || null, staffId]);
      if (!r.affectedRows) return res.status(404).json({ error: 'Nothing waiting for approval' });
      await db.query("DELETE FROM staff_faces WHERE staff_id = ? AND status <> 'approved'", [staffId]);
      // older approved samples from a previous registration are replaced by the new ones
      await db.query(
        "DELETE FROM staff_faces WHERE staff_id = ? AND status = 'approved' AND reviewed_at < (SELECT m FROM (SELECT MAX(reviewed_at) m FROM staff_faces WHERE staff_id = ?) x)",
        [staffId, staffId]);
      return res.json({ message: 'Face approved' });
    }
    if (action === 'reject') {
      await db.query("UPDATE staff_faces SET status = 'rejected', reviewed_by = ?, reviewed_at = NOW() WHERE staff_id = ? AND status = 'pending'",
        [req.user?.id || null, staffId]);
      return res.json({ message: 'Face rejected; they can register again' });
    }
    if (action === 'reset') {
      await db.query('DELETE FROM staff_faces WHERE staff_id = ?', [staffId]);
      return res.json({ message: 'Face removed; they must register again' });
    }
    res.status(404).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('POST /attendance-admin/faces error:', err);
    res.status(500).json({ error: 'Failed' });
  }
});

// ───── Staff app access, PINs and shifts ─────
router.get('/staff', async (req, res) => {
  try {
    const s = await getSettings('att_');
    const [staff] = await db.query('SELECT * FROM staff WHERE is_active = 1 ORDER BY full_name');
    const [faces] = await db.query('SELECT staff_id, status, MAX(photo) photo FROM staff_faces GROUP BY staff_id, status');
    const [last] = await db.query('SELECT staff_id, MAX(event_at) at FROM attendance_events GROUP BY staff_id');
    const lastBy = Object.fromEntries(last.map((l) => [l.staff_id, l.at]));
    res.json({
      defaults: { shift_start: s.att_shift_start, shift_end: s.att_shift_end, weekly_off: s.att_weekly_off },
      staff: staff.map((st) => {
        const f = faces.filter((x) => x.staff_id === st.id);
        const face = f.find((x) => x.status === 'approved') ? 'approved' : f.find((x) => x.status === 'pending') ? 'pending'
          : f.find((x) => x.status === 'rejected') ? 'rejected' : 'none';
        return {
          id: st.id, name: st.full_name, code: st.staff_code, role: st.role, mobile: st.mobile_no,
          pin_set: !!st.pin_hash, pin_set_at: st.pin_set_at, app_enabled: !!st.app_enabled, app_jobs: st.app_jobs !== 0,
          shift_start: st.shift_start ? String(st.shift_start).slice(0, 5) : null,
          shift_end: st.shift_end ? String(st.shift_end).slice(0, 5) : null,
          weekly_off: st.weekly_off, face, face_photo: (f.find((x) => x.status === face) || {}).photo || null,
          last_punch: lastBy[st.id] || null,
        };
      }),
    });
  } catch (err) {
    console.error('GET /attendance-admin/staff error:', err);
    res.status(500).json({ error: 'Failed to load staff' });
  }
});

router.put('/staff/:id(\\d+)', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const sets = [];
    const vals = [];
    if (b.app_enabled !== undefined) { sets.push('app_enabled = ?'); vals.push(b.app_enabled ? 1 : 0); }
    if (b.app_jobs !== undefined) { sets.push('app_jobs = ?'); vals.push(b.app_jobs ? 1 : 0); }
    for (const k of ['shift_start', 'shift_end']) {
      if (b[k] === undefined) continue;
      if (b[k] && !isTime(b[k])) return res.status(400).json({ error: 'Shift times must be HH:MM' });
      sets.push(`${k} = ?`); vals.push(b[k] || null);
    }
    if (b.weekly_off !== undefined) {
      const w = b.weekly_off === null || b.weekly_off === '' ? null
        : String(b.weekly_off).split(',').map((x) => x.trim()).filter((x) => /^[0-6]$/.test(x)).join(',');
      if (b.weekly_off === 'none') { sets.push('weekly_off = ?'); vals.push('none'); } else { sets.push('weekly_off = ?'); vals.push(w || null); }
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to change' });
    await db.query(`UPDATE staff SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
    res.json({ message: 'Saved' });
  } catch (err) {
    console.error('PUT /attendance-admin/staff error:', err);
    res.status(500).json({ error: 'Failed to save' });
  }
});

// Set a PIN (or make a random one). The PIN is returned once so the admin can tell the staff member.
router.post('/staff/:id(\\d+)/pin', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [[st]] = await db.query('SELECT id, mobile_no FROM staff WHERE id = ?', [id]);
    if (!st) return res.status(404).json({ error: 'Staff not found' });
    if (String(st.mobile_no || '').replace(/\D/g, '').length < 10) return res.status(400).json({ error: 'Add a 10-digit mobile number for this staff member first' });
    let pin = req.body?.pin ? String(req.body.pin) : String(crypto.randomInt(0, 10000)).padStart(4, '0');
    if (!/^\d{4,6}$/.test(pin)) return res.status(400).json({ error: 'PIN must be 4 to 6 digits' });
    await db.query('UPDATE staff SET pin_hash = ?, pin_set_at = NOW(), app_enabled = 1 WHERE id = ?', [await bcrypt.hash(pin, 10), id]);
    res.json({ pin, message: 'PIN saved' });
  } catch (err) {
    console.error('POST /attendance-admin/staff/pin error:', err);
    res.status(500).json({ error: 'Failed to set PIN' });
  }
});

// ───── Settings (garage location, radius, shift defaults) ─────
router.get('/settings', async (req, res) => {
  try {
    res.json(await getSettings('att_'));
  } catch (err) {
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

router.put('/settings', async (req, res) => {
  try {
    const b = { ...(req.body || {}) };
    for (const k of ['att_lat', 'att_lng']) {
      if (b[k] !== undefined && b[k] !== '' && !Number.isFinite(Number(b[k]))) return res.status(400).json({ error: 'Location must be numbers' });
    }
    if (b.att_lat !== undefined && b.att_lat !== '' && Math.abs(Number(b.att_lat)) > 90) return res.status(400).json({ error: 'Latitude out of range' });
    if (b.att_lng !== undefined && b.att_lng !== '' && Math.abs(Number(b.att_lng)) > 180) return res.status(400).json({ error: 'Longitude out of range' });
    for (const k of ['att_shift_start', 'att_shift_end']) if (b[k] !== undefined && !isTime(b[k])) return res.status(400).json({ error: 'Shift times must be HH:MM' });
    if (b.att_radius_m !== undefined && !(num(b.att_radius_m) >= 10 && num(b.att_radius_m) <= 1000)) return res.status(400).json({ error: 'Radius must be 10 to 1000 m' });
    if (b.att_face_threshold !== undefined && !(num(b.att_face_threshold) >= 0.3 && num(b.att_face_threshold) <= 0.7)) return res.status(400).json({ error: 'Face match must be 30% to 70%' });
    if (b.att_jobs_scope !== undefined && !['all', 'assigned'].includes(b.att_jobs_scope)) return res.status(400).json({ error: 'Job cards: all or assigned' });
    await saveSettings(b, req.user?.id, 'att_');
    res.json(await getSettings('att_'));
  } catch (err) {
    console.error('PUT /attendance-admin/settings error:', err);
    res.status(500).json({ error: 'Failed to save settings' });
  }
});

// ───── Holidays ─────
router.get('/holidays', async (req, res) => {
  try {
    const year = /^\d{4}$/.test(String(req.query.year || '')) ? req.query.year : todayLocal().slice(0, 4);
    const [rows] = await db.query('SELECT * FROM holidays WHERE YEAR(holiday_date) = ? ORDER BY holiday_date', [year]);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load holidays' });
  }
});

router.post('/holidays', async (req, res) => {
  try {
    const { holiday_date, name } = req.body || {};
    if (!isDate(holiday_date) || !String(name || '').trim()) return res.status(400).json({ error: 'Date and name are required' });
    await db.query('INSERT INTO holidays (holiday_date, name) VALUES (?, ?) ON DUPLICATE KEY UPDATE name = VALUES(name)',
      [holiday_date, String(name).trim().slice(0, 120)]);
    res.json({ message: 'Holiday saved' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save holiday' });
  }
});

router.delete('/holidays/:id(\\d+)', async (req, res) => {
  try {
    await db.query('DELETE FROM holidays WHERE id = ?', [Number(req.params.id)]);
    res.json({ message: 'Removed' });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove holiday' });
  }
});

// ───── Private selfies (only through this logged-in route) ─────
router.get('/photo', (req, res) => {
  const abs = photoPath(req.query.p);
  if (!abs) return res.status(404).json({ error: 'Photo not found' });
  res.set('Cache-Control', 'private, max-age=3600');
  res.sendFile(abs);
});

module.exports = router;

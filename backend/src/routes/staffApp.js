// Staff attendance app (the /attend link on staff phones): PIN login, face registration,
// check-in / check-out at the garage with location + selfie + face match.
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const db = require('../config/db');
const { getSettings, num, bool } = require('../utils/appSettings');
const { checkPunch, validDescriptor, REASON_TEXT } = require('../utils/attendanceCore');
const { savePhoto, staffShift, applyPunch } = require('../utils/attendanceStore');
const { todayLocal, nowLocalDateTime } = require('../utils/dates');
const BRAND = require('../config/brand');

const router = express.Router();
const TOKEN_DAYS = 60;

// ── login throttling: 5 wrong PINs locks that mobile for 15 minutes ──
const fails = new Map(); // mobile -> { n, until }
function locked(mobile) {
  const f = fails.get(mobile);
  return f && f.until && f.until > Date.now() ? Math.ceil((f.until - Date.now()) / 60000) : 0;
}
function failed(mobile) {
  const f = fails.get(mobile) || { n: 0, until: 0 };
  f.n += 1;
  if (f.n >= 5) { f.until = Date.now() + 15 * 60000; f.n = 0; }
  fails.set(mobile, f);
  if (fails.size > 5000) fails.delete(fails.keys().next().value);
}

const access = require('../utils/staffAccess');
const { pinVersion } = access;

const last10 = (m) => String(m || '').replace(/\D/g, '').slice(-10);

router.post('/login', async (req, res) => {
  try {
    const mobile = last10(req.body?.mobile);
    const pin = String(req.body?.pin || '');
    if (mobile.length !== 10 || !/^\d{4,6}$/.test(pin)) return res.status(400).json({ error: 'Enter your 10-digit mobile number and PIN' });
    const wait = locked(mobile);
    if (wait) return res.status(429).json({ error: `Too many wrong PINs. Try again in ${wait} minute(s).` });
    const [rows] = await db.query(
      "SELECT id, full_name, pin_hash, pin_set_at, is_active, app_enabled FROM staff WHERE RIGHT(REPLACE(REPLACE(mobile_no, ' ', ''), '-', ''), 10) = ? AND is_active = 1",
      [mobile]
    );
    const staff = rows.find((r) => r.pin_hash);
    if (!staff || !(await bcrypt.compare(pin, staff.pin_hash))) {
      failed(mobile);
      return res.status(401).json({ error: rows.length && !rows.some((r) => r.pin_hash) ? 'No PIN is set for you yet. Ask the admin.' : 'Wrong mobile number or PIN' });
    }
    if (!staff.app_enabled) return res.status(403).json({ error: 'Attendance app is turned off for you. Ask the admin.' });
    fails.delete(mobile);
    const token = jwt.sign({ kind: 'staff', staff_id: staff.id, pv: pinVersion(staff) }, process.env.JWT_SECRET, { expiresIn: `${TOKEN_DAYS}d` });
    res.json({ token, name: staff.full_name });
  } catch (err) {
    console.error('POST /staff-app/login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

// ── staff token check ──
async function staffAuth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Please log in' });
  try {
    const staff = await access.staffFromToken(access.verify(token));
    if (!staff) return res.status(401).json({ error: 'Please log in again' });
    req.staff = staff;
    next();
  } catch {
    return res.status(401).json({ error: 'Please log in again' });
  }
}
router.use(staffAuth);

async function approvedFaces(staffId) {
  const [rows] = await db.query("SELECT descriptor FROM staff_faces WHERE staff_id = ? AND status = 'approved'", [staffId]);
  return rows.map((r) => { try { return JSON.parse(r.descriptor); } catch { return null; } }).filter(Boolean);
}

async function faceStatus(staffId) {
  const [rows] = await db.query('SELECT status, COUNT(*) n FROM staff_faces WHERE staff_id = ? GROUP BY status', [staffId]);
  const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  return by.approved ? 'approved' : by.pending ? 'pending' : by.rejected ? 'rejected' : 'none';
}

router.get('/me', async (req, res) => {
  try {
    const st = req.staff;
    const s = await getSettings('att_');
    const shift = staffShift(st, s);
    const today = todayLocal();
    const [[todayRow]] = await db.query(
      `SELECT attendance_date, status, check_in_at, check_out_at, late_minutes, early_minutes, overtime_minutes, method
       FROM attendance WHERE staff_id = ? AND attendance_date = ?`, [st.id, today]);
    const month = today.slice(0, 7);
    const [days] = await db.query(
      `SELECT attendance_date, status, check_in_at, check_out_at, late_minutes FROM attendance
       WHERE staff_id = ? AND attendance_date LIKE ? ORDER BY attendance_date DESC`, [st.id, `${month}%`]);
    const [pending] = await db.query(
      "SELECT event, event_at, reason FROM attendance_events WHERE staff_id = ? AND result = 'pending' ORDER BY id DESC LIMIT 5", [st.id]);
    const count = (k) => days.filter((d) => d.status === k).length;
    res.json({
      staff: { id: st.id, name: st.full_name, code: st.staff_code, role: st.role },
      shift: { start: shift.start, end: shift.end, weekly_off: shift.weeklyOff, grace: shift.grace },
      face: await faceStatus(st.id),
      rules: {
        location_set: s.att_lat !== '' && s.att_lng !== '',
        radius: num(s.att_radius_m, 50),
        face_match_pct: Math.round((1 - num(s.att_face_threshold, 0.4)) * 100),
        max_accuracy: num(s.att_max_accuracy_m, 30),
        require_face: bool(s.att_require_face),
      },
      today: todayRow || null,
      month: {
        present: count('present'), half: count('half'), absent: count('absent'), leave: count('leave'),
        late: days.filter((d) => Number(d.late_minutes) > 0).length,
      },
      recent: days.slice(0, 10),
      pending,
      server_time: nowLocalDateTime(),
      studio: { name: BRAND.name, address: BRAND.address },
      jobs: await access.jobRights(st),
    });
  } catch (err) {
    console.error('GET /staff-app/me error:', err);
    res.status(500).json({ error: 'Could not load your attendance' });
  }
});

// Register face: 3 descriptors (taken a moment apart) + one photo; the admin approves it.
router.post('/face', async (req, res) => {
  try {
    const list = Array.isArray(req.body?.descriptors) ? req.body.descriptors.slice(0, 5) : [];
    if (list.length < 3 || !list.every(validDescriptor)) return res.status(400).json({ error: 'Face not captured clearly. Try again in good light.' });
    if ((await faceStatus(req.staff.id)) === 'approved') return res.status(409).json({ error: 'Your face is already registered. Ask the admin to reset it first.' });
    const photo = savePhoto(req.body?.photo, req.staff.id, 'face');
    if (!photo) return res.status(400).json({ error: 'Photo missing or too large' });
    await db.query("DELETE FROM staff_faces WHERE staff_id = ? AND status = 'pending'", [req.staff.id]);
    for (const d of list) {
      await db.query("INSERT INTO staff_faces (staff_id, descriptor, photo, status) VALUES (?, ?, ?, 'pending')",
        [req.staff.id, JSON.stringify(d.map((x) => Math.round(Number(x) * 1e6) / 1e6)), photo]);
    }
    res.json({ status: 'pending', message: 'Face sent to the admin for approval.' });
  } catch (err) {
    console.error('POST /staff-app/face error:', err);
    res.status(500).json({ error: 'Could not save your face' });
  }
});

// Check in / out. With request_review = true a failed check is sent to the admin instead.
router.post('/punch', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const st = req.staff;
    const type = req.body?.type === 'out' ? 'check_out' : 'check_in';
    const { lat, lng, accuracy, descriptor, blink } = req.body || {};
    const s = await getSettings('att_');
    const faces = await approvedFaces(st.id);
    const check = checkPunch(
      { lat, lng, accuracy, descriptor, blink: !!blink },
      {
        garageLat: s.att_lat, garageLng: s.att_lng,
        radius: num(s.att_radius_m, 50), maxAccuracy: num(s.att_max_accuracy_m, 30),
        requireFace: bool(s.att_require_face), threshold: num(s.att_face_threshold, 0.4), faces,
      }
    );
    const at = nowLocalDateTime();
    const today = at.slice(0, 10);
    const [[row]] = await conn.query('SELECT check_in_at, check_out_at FROM attendance WHERE staff_id = ? AND attendance_date = ?', [st.id, today]);
    if (type === 'check_in' && row?.check_in_at) return res.status(409).json({ error: `Already checked in at ${String(row.check_in_at).slice(11, 16)}` });
    if (type === 'check_out' && !row?.check_in_at) return res.status(409).json({ error: 'Check in first' });

    const photo = savePhoto(req.body?.photo, st.id, type === 'check_in' ? 'in' : 'out');
    if (!photo) return res.status(400).json({ error: 'Selfie missing. Allow the camera and try again.' });
    const device = String(req.headers['user-agent'] || '').slice(0, 250);
    const base = [st.id, type, check.reason, lat ?? null, lng ?? null, Number.isFinite(Number(accuracy)) ? Math.round(accuracy) : null,
      check.distance, Number.isFinite(check.faceDistance) ? check.faceDistance : null, photo, device];

    if (!check.ok) {
      if (req.body?.request_review) {
        const note = String(req.body?.note || '').trim().slice(0, 250) || null;
        await conn.query(
          `INSERT INTO attendance_events (staff_id, event, result, reason, lat, lng, accuracy, distance, face_distance, photo, device, note, event_at)
           VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...base, note, at]);
        return res.json({ status: 'pending', message: 'Sent to the admin for approval.' });
      }
      await conn.query(
        `INSERT INTO attendance_events (staff_id, event, result, reason, lat, lng, accuracy, distance, face_distance, photo, device, event_at)
         VALUES (?, ?, 'rejected', ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...base, at]);
      let msg = REASON_TEXT[check.reason] || 'Not allowed';
      if (check.reason === 'too_far') msg += ` You are about ${check.distance} m away (must be within ${num(s.att_radius_m, 50)} m of the studio).`;
      if (check.reason === 'gps_weak') msg += ` (accuracy ${Math.round(accuracy || 0)} m, needed ${num(s.att_max_accuracy_m, 30)} m)`;
      return res.status(422).json({ error: msg, reason: check.reason, distance: check.distance, can_request: !['no_location_set', 'no_face_enrolled'].includes(check.reason) });
    }

    await conn.beginTransaction();
    const attId = await applyPunch(conn, st, type, at, {
      lat, lng, accuracy: Math.round(accuracy), distance: check.distance, photo, face: check.faceDistance, method: 'app',
    });
    await conn.query(
      `INSERT INTO attendance_events (staff_id, event, result, reason, lat, lng, accuracy, distance, face_distance, photo, device, attendance_id, event_at)
       VALUES (?, ?, 'ok', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [...base, attId, at]);
    await conn.commit();
    res.json({ status: 'ok', time: at.slice(11, 16), message: type === 'check_in' ? `Checked in at ${at.slice(11, 16)}` : `Checked out at ${at.slice(11, 16)}` });
  } catch (err) {
    try { await conn.rollback(); } catch { /* not in a transaction */ }
    console.error('POST /staff-app/punch error:', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Could not save attendance' });
  } finally {
    conn.release();
  }
});

// ───── Job cards on the staff link ─────
const STATUS_TEXT = { rfe: 'Waiting', estimation: 'Not started', spares_pending: 'Waiting for parts', wip: 'In work', ready: 'Work done', active: 'Open', done: 'Done' };

async function jobsOn(req, res, next) {
  try {
    req.rights = await access.jobRights(req.staff);
    if (!req.rights.enabled) return res.status(403).json({ error: 'Job cards are not open on your link. Ask the admin.' });
    next();
  } catch (err) { next(err); }
}

// Open job cards this staff member may see
router.get('/jobs', jobsOn, async (req, res) => {
  try {
    const v = access.visibleWhere(req.staff, req.rights);
    const [rows] = await db.query(
      `SELECT jc.id, jc.job_no, jc.reg_no, jc.car_name, jc.owner_name, jc.status, jc.is_quick_job, jc.assigned_staff_id,
              s.full_name assigned_to, DATE_FORMAT(COALESCE(jc.job_date, jc.created_at), '%Y-%m-%d %H:%i') received,
              (SELECT GROUP_CONCAT(x.service_name ORDER BY x.id SEPARATOR ', ') FROM job_card_services x
                WHERE x.job_card_id = jc.id AND (x.is_selected IS NULL OR x.is_selected = 1)) services
       FROM job_cards jc LEFT JOIN staff s ON s.id = jc.assigned_staff_id
       WHERE ${v.sql}
       ORDER BY FIELD(jc.status, 'wip', 'estimation', 'rfe', 'spares_pending', 'ready'), jc.id DESC LIMIT 100`, v.args);
    res.json({
      rights: req.rights,
      jobs: rows.map((r) => ({ ...r, status_text: STATUS_TEXT[r.status] || r.status, mine: r.assigned_staff_id === req.staff.id })),
    });
  } catch (err) {
    console.error('GET /staff-app/jobs error:', err);
    res.status(500).json({ error: 'Could not load job cards' });
  }
});

// One job card: work to do (no prices), concerns, and what is still missing before each step
router.get('/jobs/:id(\\d+)', jobsOn, async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!(await access.canSeeJob(req.staff, req.rights, id))) return res.status(404).json({ error: 'This job card is not open to you' });
    const vc = require('../utils/vehicleChecks');
    const st = await vc.jobCheckStatus(id);
    const [[job]] = await db.query(
      `SELECT jc.id, jc.job_no, jc.reg_no, jc.car_name, jc.owner_name, jc.status, jc.notes, jc.service_type, jc.odometer, jc.fuel_level,
              s.full_name assigned_to, DATE_FORMAT(COALESCE(jc.job_date, jc.created_at), '%Y-%m-%d %H:%i') received
       FROM job_cards jc LEFT JOIN staff s ON s.id = jc.assigned_staff_id WHERE jc.id = ?`, [id]);
    const [services] = await db.query(
      `SELECT service_name, qty, item_type FROM job_card_services WHERE job_card_id = ? AND (is_selected IS NULL OR is_selected = 1) ORDER BY id`, [id]);
    const [concerns] = await db.query('SELECT concern_text, is_completed FROM customer_concerns WHERE job_card_id = ? ORDER BY id', [id]).catch(() => [[]]);
    const status = String(job.status || '').toLowerCase();
    const before = ['rfe', 'estimation', 'spares_pending', 'active'].includes(status);
    const need = (steps) => (st && st.enforced ? steps.flatMap((k) => st.missing[k]) : []);
    res.json({
      rights: req.rights,
      job: { ...job, status_text: STATUS_TEXT[status] || status },
      services: services.map((x) => ({ name: x.service_name, qty: Number(x.qty) || 1, part: x.item_type === 'part' })),
      concerns,
      checks_apply: !!(st && st.applies),
      // The next step this staff member can take, and what is still missing for it
      next: before
        ? { status: 'wip', label: 'Start work', missing: need(vc.stepsFor('wip')) }
        : status === 'wip'
          ? { status: 'ready', label: 'Work done', missing: need(vc.stepsFor('ready')) }
          : null,
    });
  } catch (err) {
    console.error('GET /staff-app/jobs/:id error:', err);
    res.status(500).json({ error: 'Could not load the job card' });
  }
});

module.exports = router;

// Shared by the staff app and the admin side: save selfies privately, work out shifts,
// and write a check-in / check-out into the attendance table.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getSettings, num, bool } = require('./appSettings');
const { lateMinutes, checkoutStats } = require('./attendanceCore');

// NOT under /uploads (that folder is public); photos are served only to logged-in admins
const PHOTO_ROOT = path.join(__dirname, '../../private/attendance');
const MAX_PHOTO_BYTES = 700 * 1024;

/** Save a data-URL selfie; returns the relative path or null. */
function savePhoto(dataUrl, staffId, tag) {
  const m = /^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!m) return null;
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > MAX_PHOTO_BYTES) return null;
  const month = new Date().toISOString().slice(0, 7);
  const dir = path.join(PHOTO_ROOT, month);
  fs.mkdirSync(dir, { recursive: true });
  const ext = m[1] === 'png' ? 'png' : m[1] === 'webp' ? 'webp' : 'jpg';
  const name = `${Number(staffId)}_${tag}_${Date.now()}_${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(dir, name), buf);
  return `${month}/${name}`;
}

/** Absolute path of a stored photo, refusing anything outside the photo folder. */
function photoPath(rel) {
  if (!rel) return null;
  const abs = path.resolve(PHOTO_ROOT, String(rel));
  if (!abs.startsWith(path.resolve(PHOTO_ROOT) + path.sep)) return null;
  return fs.existsSync(abs) ? abs : null;
}

const hhmm = (t) => (t ? String(t).slice(0, 5) : null);

/** Shift, weekly off and grace for one staff member (their own values, else the garage defaults). */
function staffShift(staff, s) {
  const weekly = staff.weekly_off !== null && staff.weekly_off !== undefined && staff.weekly_off !== ''
    ? staff.weekly_off
    : s.att_weekly_off;
  return {
    start: hhmm(staff.shift_start) || s.att_shift_start,
    end: hhmm(staff.shift_end) || s.att_shift_end,
    weeklyOff: String(weekly || '').split(',').map((x) => x.trim()).filter((x) => /^[0-6]$/.test(x)).map(Number),
    grace: num(s.att_grace_minutes, 10),
    otAfter: num(s.att_ot_after_minutes, 30),
    halfBelowPct: num(s.att_half_day_if_worked_below, 50),
  };
}

/**
 * Record a punch. `at` is the local 'YYYY-MM-DD HH:MM:SS' it happened.
 * info: { lat, lng, accuracy, distance, photo, face, method, userId, note }
 * Returns the attendance row id.
 */
async function applyPunch(conn, staff, event, at, info = {}) {
  const s = await getSettings('att_');
  const shift = staffShift(staff, s);
  const date = at.slice(0, 10);
  const time = at.slice(11, 19);
  const [[row]] = await conn.query('SELECT * FROM attendance WHERE staff_id = ? AND attendance_date = ?', [staff.id, date]);

  if (event === 'check_in') {
    const late = lateMinutes(at, shift.start, shift.grace);
    if (row) {
      await conn.query(
        `UPDATE attendance SET status = 'present', check_in_at = ?, check_in_time = ?, entry_time = COALESCE(entry_time, ?),
           in_lat = ?, in_lng = ?, in_accuracy = ?, in_distance = ?, in_photo = ?, in_face = ?,
           late_minutes = ?, method = ?, marked_by = ?, note = COALESCE(?, note), updated_at = NOW()
         WHERE id = ?`,
        [at, time, time, info.lat ?? null, info.lng ?? null, info.accuracy ?? null, info.distance ?? null, info.photo ?? null, info.face ?? null,
          late, info.method || 'app', info.userId || null, info.note || null, row.id]
      );
      return row.id;
    }
    const [r] = await conn.query(
      `INSERT INTO attendance (staff_id, attendance_date, status, check_in_at, check_in_time, entry_time,
         in_lat, in_lng, in_accuracy, in_distance, in_photo, in_face, late_minutes, method, marked_by, note)
       VALUES (?, ?, 'present', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [staff.id, date, at, time, time, info.lat ?? null, info.lng ?? null, info.accuracy ?? null, info.distance ?? null,
        info.photo ?? null, info.face ?? null, late, info.method || 'app', info.userId || null, info.note || null]
    );
    return r.insertId;
  }

  // check-out needs a check-in that day
  if (!row || !row.check_in_at) throw Object.assign(new Error('No check-in found for that day'), { status: 409 });
  const st = checkoutStats(row.check_in_at, at, shift.start, shift.end, { otAfter: shift.otAfter, halfBelowPct: shift.halfBelowPct });
  // an admin-set status other than present is kept; a short day becomes a half day
  const status = row.status === 'present' && st.half ? 'half' : row.status;
  await conn.query(
    `UPDATE attendance SET check_out_at = ?, check_out_time = ?, exit_time = ?,
       out_lat = ?, out_lng = ?, out_accuracy = ?, out_distance = ?, out_photo = ?, out_face = ?,
       early_minutes = ?, overtime_minutes = ?, overtime_hours = ?, status = ?, updated_at = NOW()
     WHERE id = ?`,
    [at, time, time, info.lat ?? null, info.lng ?? null, info.accuracy ?? null, info.distance ?? null, info.photo ?? null, info.face ?? null,
      st.early, st.overtime, Math.round((st.overtime / 60) * 100) / 100, status, row.id]
  );
  return row.id;
}

module.exports = { PHOTO_ROOT, savePhoto, photoPath, staffShift, applyPunch, bool };

// Typed access to the key/value `settings` table, with defaults for the attendance,
// payroll and accounts-book features.
const db = require('../config/db');

const DEFAULTS = {
  // Attendance
  att_lat: '',
  att_lng: '',
  att_radius_m: '50', // must be within this distance of the garage
  att_max_accuracy_m: '30', // phone GPS must be at least this accurate
  att_require_face: 'true',
  att_face_threshold: '0.4', // max face distance (lower = stricter); shown as match % = (1 - distance) × 100, so 0.4 = 60%
  // Staff link: job cards on the staff member's phone
  att_jobs_enabled: 'true',
  att_jobs_scope: 'all', // 'all' open jobs, or only those 'assigned' to the staff member
  att_jobs_inspect: 'true', // pre / post inspection, job open / close checklists, photos and videos
  att_jobs_status: 'true', // Start work / Work done
  att_shift_start: '09:30',
  att_shift_end: '19:30',
  att_grace_minutes: '10',
  att_ot_after_minutes: '30', // overtime starts counting only after this many minutes past shift end
  att_weekly_off: '0', // default weekly off day(s), 0 = Sunday, comma separated
  att_half_day_if_worked_below: '50', // % of the shift; below this on check-out = half day
  // Payroll
  payroll_day_basis: 'calendar', // calendar | 26 | 30
  payroll_weekly_off_paid: 'true',
  payroll_holiday_paid: 'true',
  payroll_lates_per_half_day: '3', // 0 = no late cut
  payroll_ot_enabled: 'false',
  payroll_extra_day_paid: 'true', // working on a weekly off / holiday pays one extra day
  // Cash / UPI books
  book_opening_date: '',
  book_cash_opening: '0',
  book_bank_opening: '0',
  // Vehicle checks (jobs opened after Phase 2)
  chk_req_start: 'true', // pre-inspection, job opening check, 4 photos + video and belongings before work starts
  chk_req_close: 'true', // closing check before Ready / Delivered / invoice
  chk_req_handover: 'true', // post-inspection and belongings returned before Delivered / invoice
  chk_quick_jobs: 'false', // apply the rules to quick (wash) job cards too
  chk_require_video: 'true',
  chk_require_after_photos: 'true', // post-inspection needs the 4 after-service photos
  chk_require_invoice_approval: 'true', // admin / manager / accountant approves the post-inspection before any bill
  chk_video_keep_days: '60', // videos are deleted this many days after the car is delivered / billed (0 = keep)
  chk_require_post_approval: 'false', // customer must approve the post-inspection report before Delivered / invoice
  // Inventory
  inv_alert_enabled: 'false', // daily WhatsApp list of low-stock parts
  inv_alert_mobile: '',
  // Leads
  lead_alert_enabled: 'false', // daily WhatsApp list of lead follow-ups due
  lead_alert_mobile: '',
};

async function getSettings(prefix) {
  const keys = Object.keys(DEFAULTS).filter((k) => !prefix || k.startsWith(prefix));
  const [rows] = await db.query('SELECT setting_key, setting_value FROM settings WHERE setting_key IN (?)', [keys]);
  const out = Object.fromEntries(keys.map((k) => [k, DEFAULTS[k]]));
  for (const r of rows) if (r.setting_value !== null && r.setting_value !== undefined) out[r.setting_key] = r.setting_value;
  return out;
}

/** Save only known keys (with the given prefix). Values are stored as text. */
async function saveSettings(patch, userId, prefix) {
  const saved = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!(k in DEFAULTS) || (prefix && !k.startsWith(prefix))) continue;
    const val = v === null || v === undefined ? '' : String(v).trim().slice(0, 200);
    await db.execute(
      'INSERT INTO settings (setting_key, setting_value, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by)',
      [k, val, userId || null]
    );
    saved[k] = val;
  }
  return saved;
}

const num = (v, d = 0) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d);
const bool = (v) => String(v) === 'true' || String(v) === '1';

module.exports = { DEFAULTS, getSettings, saveSettings, num, bool };

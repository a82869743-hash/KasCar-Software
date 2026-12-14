// The staff link (/attend) on staff phones: who the staff member is, which job cards they may open,
// and the few workshop endpoints a staff token may use (vehicle checks with photos, start work / work
// done). What staff may do is set in Attendance → Settings (Staff link) and per staff member.
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { getSettings, bool } = require('./appSettings');

// A new PIN logs the phone out: tokens carry the time the PIN was set
const pinVersion = (st) => (st.pin_set_at ? new Date(st.pin_set_at).getTime() : 0);

/** The staff member of a decoded staff token, or null if the token is no longer valid. */
async function staffFromToken(decoded) {
  if (!decoded || decoded.kind !== 'staff' || !decoded.staff_id) return null;
  const [[staff]] = await db.query('SELECT * FROM staff WHERE id = ?', [decoded.staff_id]);
  if (!staff || !staff.is_active || !staff.app_enabled || !staff.pin_hash || decoded.pv !== pinVersion(staff)) return null;
  return staff;
}

function verify(token) {
  try { return jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] }); } catch { return null; }
}

/** What this staff member may do with job cards on the staff link. */
async function jobRights(staff) {
  const s = await getSettings('att_jobs');
  const on = bool(s.att_jobs_enabled) && staff.app_jobs !== 0;
  return {
    enabled: on,
    scope: s.att_jobs_scope === 'assigned' ? 'assigned' : 'all',
    inspect: on && bool(s.att_jobs_inspect),
    status: on && bool(s.att_jobs_status),
  };
}

const OPEN_STATUSES = ['rfe', 'estimation', 'spares_pending', 'wip', 'ready', 'active', 'done'];

/** SQL filter for the jobs a staff member can see: open, not deleted, and (if set) assigned to them. */
function visibleWhere(staff, rights, alias = 'jc') {
  const where = [`${alias}.is_deleted = 0`, `${alias}.status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`];
  const args = [...OPEN_STATUSES];
  if (rights.scope === 'assigned') { where.push(`${alias}.assigned_staff_id = ?`); args.push(staff.id); }
  return { sql: where.join(' AND '), args };
}

async function canSeeJob(staff, rights, jobId) {
  const v = visibleWhere(staff, rights);
  const [[row]] = await db.query(`SELECT jc.id FROM job_cards jc WHERE jc.id = ? AND ${v.sql}`, [jobId, ...v.args]);
  return !!row;
}

// Workshop endpoints a staff token may call (path without the query string)
const STAFF_ROUTES = [
  { method: 'GET', re: /^\/api\/vehicle-checks\/job\/(\d+)\/?$/, right: 'inspect' },
  { method: 'PUT', re: /^\/api\/vehicle-checks\/job\/(\d+)\/checklist\/(arrival|job_open|job_close|handover)\/?$/, right: 'inspect' },
  { method: 'PUT', re: /^\/api\/vehicle-checks\/job\/(\d+)\/belongings\/?$/, right: 'inspect' },
  { method: 'POST', re: /^\/api\/vehicle-checks\/job\/(\d+)\/belongings\/returned\/?$/, right: 'inspect' },
  { method: 'POST', re: /^\/api\/job-cards\/(\d+)\/media\/?$/, right: 'inspect' },
  // Start work / work done only; delivery and bills stay at the counter
  { method: 'PATCH', re: /^\/api\/job-cards\/(\d+)\/status\/?$/, right: 'status', body: (b) => ['wip', 'ready'].includes(b && b.status) },
];

/**
 * For a staff token on the admin API: the user to put on req.user, or { status, error }.
 * Only the routes above, only for jobs the staff member can see.
 */
async function staffRequestUser(req, decoded) {
  const staff = await staffFromToken(decoded);
  if (!staff) return { status: 401, error: 'Please log in again' };
  const path = String(req.originalUrl || '').split('?')[0];
  const route = STAFF_ROUTES.find((r) => r.method === req.method && r.re.test(path));
  if (!route) return { status: 403, error: 'Not allowed on the staff link' };
  const rights = await jobRights(staff);
  if (!rights[route.right]) return { status: 403, error: 'The admin has not allowed this on the staff link' };
  if (route.body && !route.body(req.body)) return { status: 403, error: 'Not allowed on the staff link' };
  const jobId = Number(route.re.exec(path)[1]);
  if (!(await canSeeJob(staff, rights, jobId))) return { status: 403, error: 'This job card is not open to you' };
  return {
    user: { id: null, staff_id: staff.id, username: `${staff.full_name} (staff)`, role: 'staff_app' },
  };
}

module.exports = { pinVersion, staffFromToken, verify, jobRights, visibleWhere, canSeeJob, staffRequestUser, OPEN_STATUSES };

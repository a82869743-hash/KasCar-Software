// Enforces the per-role permissions set in Super Admin → Roles (roles.perm_* columns).
// Admins always pass. A role with no row in `roles` gets every permission (old behaviour).
// Must be used after the auth middleware (relies on req.user).
const db = require('../config/db');

const PERM_KEYS = [
  'perm_create_job_card', 'perm_delete_invoice', 'perm_view_accounts', 'perm_view_payments',
  'perm_edit_estimate', 'perm_inventory', 'perm_customer', 'perm_reports', 'perm_settings',
  'perm_attendance', 'perm_payroll', 'perm_expenses', 'perm_vendors', 'perm_leads',
];

const CACHE_MS = 30 * 1000;
const cache = new Map(); // role -> { at, perms }

function allPerms(value) {
  return Object.fromEntries(PERM_KEYS.map((k) => [k, value]));
}

async function getPermissions(role) {
  if (!role || role === 'admin') return allPerms(1);
  const hit = cache.get(role);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.perms;
  let perms = allPerms(1);
  try {
    const [rows] = await db.execute('SELECT * FROM roles WHERE role_name = ?', [role]);
    if (rows.length) perms = Object.fromEntries(PERM_KEYS.map((k) => [k, rows[0][k] === undefined || rows[0][k] ? 1 : 0]));
  } catch (err) {
    console.warn('Failed to load permissions for role', role, err.message);
  }
  cache.set(role, { at: Date.now(), perms });
  return perms;
}

function clearPermissionCache() {
  cache.clear();
}

const READ_METHODS = ['GET', 'HEAD', 'OPTIONS'];

// requirePerm('perm_x') blocks every request; requirePerm('perm_x', { writesOnly: true }) only non-GET ones.
function requirePerm(key, { writesOnly = false } = {}) {
  return async (req, res, next) => {
    if (writesOnly && READ_METHODS.includes(req.method)) return next();
    try {
      const perms = await getPermissions(req.user && req.user.role);
      if (perms[key]) return next();
      return res.status(403).json({ error: 'Your role does not have permission for this action' });
    } catch (err) {
      return next(err);
    }
  };
}

async function hasPerm(req, key) {
  const perms = await getPermissions(req.user && req.user.role);
  return !!perms[key];
}

module.exports = { PERM_KEYS, getPermissions, clearPermissionCache, requirePerm, hasPerm };

const jwt = require('jsonwebtoken');
const db = require('../config/db');

// The token says who the user is; the role always comes from the database, so a
// deleted login or a changed role takes effect within CACHE_MS, not when the token expires.
const CACHE_MS = 30 * 1000;
const users = new Map(); // id -> { at, user }

async function currentUser(id) {
  const hit = users.get(id);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.user;
  const [rows] = await db.query('SELECT id, username, role FROM admin_users WHERE id = ?', [id]);
  const user = rows[0] || null;
  users.set(id, { at: Date.now(), user });
  if (users.size > 1000) users.delete(users.keys().next().value);
  return user;
}

function forgetUser(id) {
  if (id === undefined) users.clear();
  else users.delete(Number(id));
}

async function auth(req, res, next) {
  // 1) Authorization header
  let token = null;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) token = authHeader.slice(7);

  // 2) Fallback: token in the query string, only for opening a document in a new tab
  if (!token && req.method === 'GET' && typeof req.query.token === 'string') token = req.query.token;

  if (!token) return res.status(401).json({ error: 'No token provided' });

  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  // Staff-link tokens open only a few workshop endpoints (vehicle checks, start work / work done)
  // for the job cards the staff member may see; see utils/staffAccess.js
  if (decoded && decoded.kind === 'staff') {
    try {
      const r = await require('../utils/staffAccess').staffRequestUser(req, decoded);
      if (r.error) return res.status(r.status).json({ error: r.error });
      req.user = r.user;
      return next();
    } catch (err) {
      return next(err);
    }
  }
  if (!decoded || !decoded.id) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  try {
    const user = await currentUser(Number(decoded.id));
    if (!user) return res.status(401).json({ error: 'Your login was removed. Please contact the admin.' });
    req.user = { ...decoded, id: user.id, username: user.username, role: user.role || 'staff' };
    next();
  } catch (err) {
    next(err);
  }
}

module.exports = auth;
module.exports.forgetUser = forgetUser;

const jwt = require('jsonwebtoken');

module.exports = (req, res, next) => {
  // 1) Try Authorization header first
  let token = null;
  const authHeader = req.headers.authorization;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  // 2) Fallback: accept token via query string (for window.open / new-tab flows)
  if (!token && req.query.token) {
    token = req.query.token;
  }

  if (!token) {
    return res.status(401).json({ error: 'No token provided' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    // Staff-app tokens (attendance link) only open /api/staff-app, never the admin side
    if (decoded && decoded.kind === 'staff') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

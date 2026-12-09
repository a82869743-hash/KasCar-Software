// Server-side role guards. Mirrors the route gating in frontend/src/App.tsx:
// technicians only get dashboard/attendance, admin-only actions need 'admin'.
// Must be used after the auth middleware (relies on req.user).

const requireAdmin = (req, res, next) => {
  if (req.user && req.user.role === 'admin') return next();
  res.status(403).json({ error: 'Access denied: Admin role required' });
};

const denyTechnician = (req, res, next) => {
  if (req.user && req.user.role === 'technician') {
    return res.status(403).json({ error: 'Access denied for your role' });
  }
  next();
};

// Technicians may read (dashboard, print view) but not create, change or delete.
// Applied to routers that technicians reach from the dashboard; attendance is not covered.
const readOnlyForTechnician = (req, res, next) => {
  if (req.user && req.user.role === 'technician' && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return res.status(403).json({ error: 'Access denied for your role' });
  }
  next();
};

module.exports = { requireAdmin, denyTechnician, readOnlyForTechnician };

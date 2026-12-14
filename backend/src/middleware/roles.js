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

// The accountant login looks at the workshop but does not change it: on the routers this guards
// (job cards, customers, staff, stock, settings...) it may only read, apart from approving a car for
// invoicing. Money pages (payments, expenses,
// vendors, accounts, client billing) are not guarded here and follow the role's permissions.
const readOnlyForAccountant = (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  return require('./auth')(req, res, () => {
    // Approving a car for invoicing is the accountant's job
    const approval = req.baseUrl === '/api/vehicle-checks' && req.method === 'POST' && /^\/job\/\d+\/invoice-approval\/?$/.test(req.path);
    if (req.user && req.user.role === 'accountant' && !approval) {
      return res.status(403).json({ error: 'The accountant login can only view this' });
    }
    next();
  });
};

module.exports = { requireAdmin, denyTechnician, readOnlyForTechnician, readOnlyForAccountant };

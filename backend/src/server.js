const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
// Run the clock in the business time zone (default India) so local dates, times and
// "today" match the workshop, whatever zone the hosting server is set to.
process.env.TZ = process.env.APP_TZ || 'Asia/Kolkata';

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  console.error('JWT_SECRET is missing or too short in backend/.env. Set a long random value (32+ characters) and restart.');
  process.exit(1);
}

const app = express();
app.disable('x-powered-by');
// Behind cPanel / a proxy: use the real client IP for login throttling
app.set('trust proxy', 1);
// Hashes never leave the server, whatever a route selects
app.set('json replacer', (key, value) => (key === 'password_hash' || key === 'pin_hash' ? undefined : value));

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Middleware
const allowedOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5175',
];
// Also allow any localhost port in development
const isDevOrigin = (origin) => process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);

// The app is served from the same domain as the API. Other sites may not call it from a
// browser, except local development and any extra origins listed in CORS_ORIGINS.
const extraOrigins = String(process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean);
const baseOrigin = (() => { try { return new URL(process.env.BASE_URL).origin; } catch { return null; } })();
app.use(cors((req, cb) => {
  const origin = req.headers.origin;
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  let sameHost = false;
  try { sameHost = !!origin && new URL(origin).host === host; } catch { /* bad origin */ }
  const ok = !origin || sameHost || isDevOrigin(origin) || origin === baseOrigin || extraOrigins.includes(origin)
    || allowedOrigins.includes(origin);
  cb(null, { origin: ok, credentials: true });
}));
app.use(express.json({ limit: '10mb' }));

// Method override: cPanel Apache may block PATCH/DELETE methods.
// Frontend sends POST with X-HTTP-Method-Override header instead.
app.use((req, res, next) => {
  if (req.method === 'POST' && req.headers['x-http-method-override']) {
    req.method = req.headers['x-http-method-override'].toUpperCase();
  }
  next();
});

// Helper to recursively convert empty strings ("") to null
function sanitizeEmptyStrings(obj) {
  if (obj && typeof obj === 'object') {
    for (const key in obj) {
      if (obj[key] === '') {
        obj[key] = null;
      } else if (typeof obj[key] === 'object') {
        sanitizeEmptyStrings(obj[key]);
      }
    }
  }
  return obj;
}

app.use((req, res, next) => {
  if (req.body) {
    sanitizeEmptyStrings(req.body);
  }
  next();
});

// Static file serving for uploads (media, etc.)
// nosniff + attachment for anything that isn't media, so uploaded files can't run as HTML/JS
app.use('/uploads', express.static(path.join(__dirname, '../uploads'), {
  setHeaders: (res, filePath) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (!/\.(jpe?g|png|gif|webp|heic|mp4|mov|webm|m4v|3gp)$/i.test(filePath)) {
      res.setHeader('Content-Disposition', 'attachment');
    }
  }
}));
// A missing upload is a 404, not the app's index page
app.use('/uploads', (req, res) => res.status(404).end());

// Routes
app.use('/api', require('./utils/wakeJobs').wakeJobs);
app.use('/api/auth', require('./routes/auth'));
// Accountant login: read-only on workshop data (see middleware/roles.js)
app.use([
  '/api/job-cards', '/api/quick-job-cards', '/api/estimate-jobs', '/api/vehicle-checks', '/api/inspections',
  '/api/customers', '/api/companies', '/api/vehicles', '/api/vehicle-master', '/api/service-catalog',
  '/api/staff', '/api/staff-ledger', '/api/attendance', '/api/attendance-admin', '/api/salary', '/api/payroll',
  '/api/leads', '/api/offers', '/api/advance-bookings', '/api/service-bookings', '/api/service-reminders',
  '/api/warranties', '/api/parts', '/api/parts-sales', '/api/product-sales', '/api/settings', '/api/imports', '/api/automation',
], require('./middleware/roles').readOnlyForAccountant);
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/job-cards', require('./routes/jobCards'));
app.use('/api/customers', require('./routes/customers'));
app.use('/api/companies', require('./routes/companies'));
app.use('/api/vehicles', require('./routes/vehicles'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/staff-ledger', require('./routes/staffLedger'));
app.use('/api/attendance', require('./routes/attendance'));
app.use('/api/salary', require('./routes/salary'));
app.use('/api/product-sales', require('./routes/productSales'));
app.use('/api/cash-ledger', require('./routes/cashLedger'));
app.use('/api/accounts', require('./routes/accounts'));
app.use('/api/reports', require('./routes/reports'));
app.use('/api/parts', require('./routes/parts'));
app.use('/api/parts-sales', require('./routes/partsSales'));
app.use('/api/exports', require('./routes/exports'));
app.use('/api/service-catalog', require('./routes/serviceCatalog'));
app.use('/api/vehicle-master', require('./routes/vehicleMaster'));
app.use('/api/quick-job-cards', require('./routes/quickJobCards'));
app.use('/api/advance-bookings', require('./routes/advanceBookings'));
app.use('/api/customer-payments', require('./routes/customerPayments'));
app.use('/api/service-bookings', require('./routes/serviceBookings'));
app.use('/api/imports', require('./routes/imports'));
app.use('/api/inspections', require('./routes/inspections'));
app.use('/api/estimate-jobs', require('./routes/estimateJobs'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/service-reminders', require('./routes/serviceReminders'));
app.use('/api/warranties', require('./routes/warranties'));
app.use('/api/client-billing', require('./routes/clientBilling'));
app.use('/api/automation', require('./routes/automation'));
app.use('/api/attendance-admin', require('./routes/attendanceAdmin'));
app.use('/api/payroll', require('./routes/payroll'));
app.use('/api/expenses', require('./routes/expenses'));
app.use('/api/vendors', require('./routes/vendors'));
app.use('/api/vehicle-checks', require('./routes/vehicleChecks'));
app.use('/api/leads', require('./routes/leads'));
app.use('/api/offers', require('./routes/offers'));

// ── Public routes (NO auth) ──
app.use('/api/public', require('./routes/publicTracking'));
// Staff attendance app: its own PIN login and staff-only tokens (never valid on admin routes)
app.use('/api/staff-app', require('./routes/staffApp'));

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Version check — no auth, used to verify deployment
app.get('/api/version', (req, res) => {
  res.json({ version: 'v2.1-safe-fix', deployed: new Date().toISOString(), fixes: ['try-catch-status', 'try-catch-delete', 'safe-inspection', 'safe-closed_at'] });
});

// Unknown API paths answer in JSON, never with the app page
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Last-resort error handler: log the detail, never send a stack trace to the browser
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request was not valid JSON' });
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large' });
  console.error(`${req.method} ${req.originalUrl} error:`, err);
  if (res.headersSent) return;
  res.status(err && err.status && err.status < 500 ? err.status : 500).json({ error: 'Something went wrong. Please try again.' });
});

// Serve frontend static files in production
app.use(express.static(path.join(__dirname, '../../frontend/dist')));

// SPA Catch-all (Must be after all API routes)
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '../../frontend/dist/index.html'));
});

// Start server
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  require('./utils/schemaPhase1').ensurePhase1Schema()
    .then(() => console.log('Attendance / payroll / expenses tables ready'))
    .catch((err) => console.error('Phase 1 schema update failed:', err.message))
    .then(() => require('./utils/schemaPhase2').ensurePhase2Schema())
    .then(() => console.log('Vehicle checks / stock tables ready'))
    .catch((err) => console.error('Phase 2 schema update failed:', err.message))
    .then(() => require('./utils/schemaPhase3').ensurePhase3Schema())
    .then(() => console.log('Leads / offers tables ready'))
    .catch((err) => console.error('Phase 3 schema update failed:', err.message))
    .then(() => require('./utils/brand').refreshBrand());
  require('./utils/stockAlerts').startStockAlerts();
  require('./utils/leadAlerts').startLeadAlerts();
  require('./utils/reminderSender').startReminderSender();
  // Daily database backup (checked hourly; runs once a day)
  const backupNow = () => require('./utils/autoBackup').dailyBackup().catch((e) => console.error('[backup]', e.message));
  setTimeout(backupNow, 2 * 60 * 1000).unref();
  setInterval(backupNow, 60 * 60 * 1000).unref();
  // Delete videos of cars delivered more than chk_video_keep_days ago (checked hourly)
  const videoCleanup = () => require('./utils/mediaCleanup').removeOldVideos().catch((e) => console.error('[media cleanup]', e.message));
  setTimeout(videoCleanup, 3 * 60 * 1000).unref();
  setInterval(videoCleanup, 60 * 60 * 1000).unref();
});
// Nodemon trigger comment

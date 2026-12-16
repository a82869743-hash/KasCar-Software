const BRAND = require('../config/brand');
const express = require('express');
const db = require('../config/db');
const { isInterState } = require('../utils/taxPlace');

const router = express.Router();
// ── NO AUTH MIDDLEWARE — This is a PUBLIC route ──

// ═══════════════════════════════════════════════════════════════
// GET /api/public/brand — garage name, address, bank and printed terms
// (all of it is printed on documents customers receive anyway)
// ═══════════════════════════════════════════════════════════════
router.get('/brand', (req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json({ data: require('../utils/brand').publicBrand() });
});

// ═══════════════════════════════════════════════════════════════
// GET /api/public/job-card/:token — Public job card tracking
// ═══════════════════════════════════════════════════════════════
router.get('/job-card/:token', async (req, res) => {
  try {
    const { token } = req.params;

    if (!token || token.length < 10) {
      return res.status(400).json({ error: 'Invalid tracking token' });
    }

    // Fetch job card by public_token — ONLY expose safe fields
    const [rows] = await db.query(
      `SELECT 
        jc.id,
        jc.job_no,
        jc.reg_no,
        jc.car_name,
        jc.owner_name,
        jc.status,
        jc.job_date,
        jc.service_type,
        jc.vehicle_make,
        jc.vehicle_model,
        jc.is_quick_job
       FROM job_cards jc
       WHERE jc.public_token = ?
       LIMIT 1`,
      [token]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job card not found' });
    }

    const job = rows[0];

    // Fetch services (only names & amounts — no internal fields)
    const [services] = await db.query(
      `SELECT service_name, item_type, qty, rate, amount
       FROM job_card_services
       WHERE job_card_id = ?
       ORDER BY id ASC`,
      [job.id]
    );

    // Compute total
    const total = services.reduce((sum, s) => sum + parseFloat(s.amount || 0), 0);

    // Fetch media (photos) — safe fallback if table doesn't exist
    let media = [];
    try {
      const [mediaRows] = await db.query(
        `SELECT file_path, stage, caption, slot, media_type FROM job_card_media WHERE job_card_id = ? AND removed_at IS NULL ORDER BY stage, id`,
        [job.id]
      );
      media = mediaRows.map(m => ({
        url: m.file_path,
        stage: m.stage,
        caption: m.caption || null,
        slot: m.slot || null,
        type: m.media_type,
      }));
    } catch (mediaErr) {
      if (mediaErr.code !== 'ER_NO_SUCH_TABLE') console.error('Media fetch error:', mediaErr);
    }

    // Build a user-friendly status label
    const STATUS_LABELS = {
      estimation: 'Estimation Prepared',
      wip: 'Work in Progress',
      ready: 'Ready for Delivery',
      delivered: 'Delivered',
      invoiced: 'Invoiced & Completed',
      cancelled: 'Cancelled'
    };

    res.json({
      job_no: job.job_no,
      reg_no: job.reg_no,
      car_name: job.car_name,
      owner_name: job.owner_name,
      status: job.status,
      status_label: STATUS_LABELS[job.status] || job.status,
      job_date: job.job_date,
      service_type: job.service_type,
      vehicle_make: job.vehicle_make,
      vehicle_model: job.vehicle_model,
      is_quick_job: job.is_quick_job,
      services: services.map(s => ({
        name: s.service_name,
        type: s.item_type,
        qty: s.qty,
        rate: s.rate,
        amount: s.amount
      })),
      total,
      media,
      vehicle_check: await publicChecks(job.id),
    });
  } catch (err) {
    console.error('GET /public/job-card/:token error:', err);
    res.status(500).json({ error: 'Failed to fetch job card status' });
  }
});

// What the customer sees of the vehicle checks: damage noted at arrival, belongings, handover
async function publicChecks(jobId) {
  try {
    const { jobCheckStatus } = require('../utils/vehicleChecks');
    const st = await jobCheckStatus(jobId);
    if (!st) return null;
    const issues = (answers) => answers.filter((a) => ['damaged', 'missing'].includes(a.answer))
      .map((a) => ({ label: a.label, group: a.group, answer: a.answer, note: a.note }));
    return {
      arrival_done: st.checklists.arrival.complete,
      arrival_issues: issues(st.checklists.arrival.answers),
      handover_done: st.checklists.handover.complete,
      new_damage: st.new_damage,
      fuel_level: st.job.fuel_level,
      odometer: st.job.odometer,
      belongings: st.belongings.map((b) => ({ item: b.item, qty: b.qty, note: b.note, returned: !!b.is_returned })),
      belongings_saved: !!st.job.belongings_saved_at,
      belongings_confirmed_at: st.job.belongings_confirmed_at,
      belongings_confirmed_via: st.job.belongings_confirmed_via,
    };
  } catch (err) {
    console.warn('public checks:', err.message);
    return null;
  }
}

// POST /api/public/job-card/:token/confirm-belongings — the customer confirms the list
router.post('/job-card/:token/confirm-belongings', async (req, res) => {
  try {
    const { token } = req.params;
    if (!token || token.length < 10) return res.status(400).json({ error: 'Invalid tracking token' });
    const [[job]] = await db.query('SELECT id, belongings_saved_at, belongings_confirmed_at, status FROM job_cards WHERE public_token = ?', [token]);
    if (!job) return res.status(404).json({ error: 'Job card not found' });
    if (!job.belongings_saved_at) return res.status(400).json({ error: 'The garage has not saved the list yet' });
    if (['delivered', 'invoiced', 'cancelled'].includes(job.status)) return res.status(400).json({ error: 'This job is closed' });
    if (!job.belongings_confirmed_at) {
      await db.query("UPDATE job_cards SET belongings_confirmed_at = NOW(), belongings_confirmed_via = 'link' WHERE id = ?", [job.id]);
    }
    res.json({ message: 'Thank you, confirmed' });
  } catch (err) {
    console.error('POST confirm-belongings error:', err);
    res.status(500).json({ error: 'Could not confirm' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/public/inspection/:token/:which — pre / post inspection report (no auth)
// POST /api/public/inspection/:token/:which/approve — the customer approves it
// ═══════════════════════════════════════════════════════════════
async function jobByToken(token) {
  if (!token || token.length < 10) return null;
  const [[job]] = await db.query('SELECT id, status FROM job_cards WHERE public_token = ? AND (is_deleted = 0 OR is_deleted IS NULL)', [token]);
  return job || null;
}

router.get('/inspection/:token/:which(pre|post)', async (req, res) => {
  try {
    const job = await jobByToken(req.params.token);
    if (!job) return res.status(404).json({ error: 'Report not found' });
    const report = await require('../utils/inspectionReport').buildReport(job.id, req.params.which);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    res.set('Cache-Control', 'no-store');
    res.json({ data: report });
  } catch (err) {
    console.error('GET /public/inspection error:', err);
    res.status(500).json({ error: 'Could not load the report' });
  }
});

router.post('/inspection/:token/:which(pre|post)/approve', async (req, res) => {
  try {
    const job = await jobByToken(req.params.token);
    if (!job) return res.status(404).json({ error: 'Report not found' });
    if (job.status === 'cancelled') return res.status(400).json({ error: 'This job is cancelled' });
    const r = await require('../utils/inspectionReport').approve(job.id, req.params.which, 'link');
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.json({ message: 'Thank you, approved' });
  } catch (err) {
    console.error('POST /public/inspection approve error:', err);
    res.status(500).json({ error: 'Could not approve' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/public/document/:token — Full document view (no auth)
// Returns all data needed to render estimate/invoice/job card
// ═══════════════════════════════════════════════════════════════
router.get('/document/:token', async (req, res) => {
  try {
    const { token } = req.params;
    const { type } = req.query; // estimate | invoice | job_card

    if (!token || token.length < 10) {
      return res.status(400).json({ error: 'Invalid token' });
    }

    // Fetch full job card data using public_token
    const [rows] = await db.query(
      `SELECT jc.*, s.full_name as assigned_staff_name,
              c.customer_name as cust_name, c.mobile_no as cust_mobile,
              c.company_name, c.gstin, c.email as cust_email,
              c.address_line, c.colony_street, c.city, c.state, c.pincode,
              v.make, v.model as vehicle_model, v.year as vehicle_year,
              v.variant, v.vin, v.engine_no, v.fuel_type, v.vehicle_color
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       WHERE jc.public_token = ?
       LIMIT 1`,
      [token]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const job = rows[0];

    // Services
    const [services] = await db.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? ORDER BY id',
      [job.id]
    );
    job.services = services;

    // Concerns
    const [concerns] = await db.query(
      'SELECT * FROM customer_concerns WHERE job_card_id = ? ORDER BY id',
      [job.id]
    );
    job.concerns = concerns;

    // Invoice or Estimate data
    if (job.completion_type === 'invoice') {
      const [inv] = await db.query('SELECT * FROM invoices WHERE job_card_id = ?', [job.id]);
      if (inv.length > 0) {
        job.invoice = inv[0];
      } else {
        const [ngst] = await db.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [job.id]);
        job.invoice = ngst[0] || null;
      }
    } else if (job.completion_type === 'estimate') {
      const [est] = await db.query('SELECT * FROM estimates WHERE job_card_id = ?', [job.id]);
      job.estimate = est[0] || null;
    }

    // Normalize customer field aliases for public view rendering
    job.customer_name = job.cust_name || job.customer_name || job.owner_name || '';
    job.email = job.cust_email || job.email || '';
    job.mobile_no = job.cust_mobile || job.mobile_no || '';
    job.address = [job.address_line, job.colony_street, job.city, job.state, job.pincode].filter(Boolean).join(', ');
    job.is_igst = await isInterState(job);

    // Business settings
    let settings = {};
    try {
      const [settingsRows] = await db.query('SELECT setting_key, setting_value FROM settings');
      settingsRows.forEach(r => { settings[r.setting_key] = r.setting_value; });
    } catch { /* table may not exist */ }

    // Mask sensitive data — hide full mobile number for public view
    if (job.mobile_no) {
      job.mobile_no = '******' + job.mobile_no.slice(-4);
    }

    res.json({
      job,
      business: {
        business_name: settings.business_name || BRAND.name,
        business_address: settings.business_address || BRAND.address,
        business_phone: settings.business_phone || BRAND.phone,
        business_email: settings.business_email || BRAND.email,
        business_gstin: settings.business_gstin || BRAND.gstin,
      }
    });
  } catch (err) {
    console.error('GET /public/document/:token error:', err);
    res.status(500).json({ error: 'Failed to fetch document' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/public/invoice-html/:token — Public token-based invoice/estimate HTML view
// Redirects to the internal invoice-html route using the resolved job card ID
// ═══════════════════════════════════════════════════════════════
router.get('/invoice-html/:token', async (req, res) => {
  try {
    const { token } = req.params;
    if (!token || token.length < 10) {
      return res.status(400).send('Invalid token');
    }
    const [rows] = await db.query('SELECT id FROM job_cards WHERE public_token = ? LIMIT 1', [token]);
    if (rows.length === 0) {
      return res.status(404).send('<h2>Document not found</h2>');
    }
    // Render directly: the internal /job-cards/:id/invoice-html route needs a login,
    // so redirecting a customer there failed with "No token provided".
    const { renderInvoiceHtml } = require('./jobCards');
    return renderInvoiceHtml({ params: { id: String(rows[0].id) } }, res);
  } catch (err) {
    console.error('GET /public/invoice-html/:token error:', err);
    res.status(500).send('Failed to load document');
  }
});

module.exports = router;

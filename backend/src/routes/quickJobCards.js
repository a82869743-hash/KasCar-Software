const BRAND = require('../config/brand');
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { v4: uuidv4 } = require('uuid');
const { todayLocal } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);

// ─── Number Generator (same pattern as jobCards.js) ───
async function generateJobNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `GMS-J${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT job_no FROM job_cards WHERE job_no LIKE ? ORDER BY job_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].job_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

// ═══════════════════════════════════════════════════════════════
// GET /api/quick-job-cards/quick-services — List active quick services
// ═══════════════════════════════════════════════════════════════
router.get('/quick-services', async (req, res) => {
  try {
    let rows;
    try {
      [rows] = await db.query(
        `SELECT id, service_name, default_rate, sort_order, category, includes, price_hatch, price_sedan, price_suv, price_luxury, duration_min
         FROM quick_services WHERE is_active = 1 ORDER BY sort_order ASC, service_name`);
    } catch (colErr) {
      if (colErr.code !== 'ER_BAD_FIELD_ERROR') throw colErr;
      [rows] = await db.query('SELECT id, service_name, default_rate, sort_order FROM quick_services WHERE is_active = 1 ORDER BY sort_order ASC');
    }
    res.json({ data: rows });
  } catch (err) {
    // If quick_services table doesn't exist yet, return empty array
    if (err.code === 'ER_NO_SUCH_TABLE') {
      console.warn('quick_services table not found — run migration_quick_jobcard.sql');
      return res.json({ data: [] });
    }
    console.error('GET /quick-services error:', err);
    res.status(500).json({ error: 'Failed to fetch quick services' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/quick-job-cards/quick-services — Add a new quick service preset
// ═══════════════════════════════════════════════════════════════
router.post('/quick-services', require('../middleware/permissions').requirePerm('perm_create_job_card'), async (req, res) => {
  try {
    const { service_name, default_rate } = req.body;
    if (!service_name || !service_name.trim()) {
      return res.status(400).json({ error: 'Service name is required' });
    }
    const name = service_name.trim();
    const rate = parseFloat(default_rate) || 0;

    // Check if it already exists
    const [existing] = await db.query('SELECT id FROM quick_services WHERE service_name = ?', [name]);
    if (existing.length > 0) {
      await db.execute('UPDATE quick_services SET is_active = 1 WHERE service_name = ?', [name]);
      return res.json({ message: 'Quick service preset saved' });
    }

    // Insert new
    await db.execute(
      'INSERT INTO quick_services (service_name, default_rate, is_active) VALUES (?, ?, 1)',
      [name, rate]
    );
    res.status(201).json({ message: 'Quick service preset saved' });
  } catch (err) {
    console.error('POST /quick-services error:', err);
    res.status(500).json({ error: 'Failed to save quick service preset' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Wash & detailing packages (Super Admin): a price for each car size
// ═══════════════════════════════════════════════════════════════
const SIZES = ['hatch', 'sedan', 'suv', 'luxury'];
const CATEGORIES = ['wash', 'detailing', 'coating', 'interior', 'other'];
const { requirePerm } = require('../middleware/permissions');

function readPackage(b) {
  const name = String(b.service_name || '').trim().slice(0, 200);
  if (!name) throw Object.assign(new Error('Package name is required'), { status: 400 });
  const price = (v) => {
    if (v === '' || v === null || v === undefined) return null;
    const n = Math.round(parseFloat(v) * 100) / 100;
    if (!(n >= 0)) throw Object.assign(new Error('Prices must be 0 or more'), { status: 400 });
    return n;
  };
  const prices = { price_hatch: price(b.price_hatch), price_sedan: price(b.price_sedan), price_suv: price(b.price_suv), price_luxury: price(b.price_luxury) };
  const def = price(b.default_rate);
  return {
    service_name: name,
    category: CATEGORIES.includes(b.category) ? b.category : 'wash',
    includes: String(b.includes || '').trim().slice(0, 500) || null,
    ...prices,
    // the plain rate is used when no car size is picked
    default_rate: def ?? prices.price_sedan ?? prices.price_hatch ?? 0,
    duration_min: Number.isFinite(parseInt(b.duration_min, 10)) ? Math.max(0, parseInt(b.duration_min, 10)) : null,
    sort_order: parseInt(b.sort_order, 10) || 0,
    is_active: b.is_active === false || b.is_active === 0 ? 0 : 1,
  };
}

router.get('/packages', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM quick_services ORDER BY is_active DESC, sort_order ASC, service_name');
    res.json({ data: rows, sizes: SIZES, categories: CATEGORIES });
  } catch (err) {
    console.error('GET /quick-job-cards/packages error:', err);
    res.status(500).json({ error: 'Failed to load packages' });
  }
});

router.post('/packages', requirePerm('perm_settings'), async (req, res) => {
  try {
    const p = readPackage(req.body || {});
    const [r] = await db.query('INSERT INTO quick_services SET ?', [p]);
    res.status(201).json({ id: r.insertId, message: 'Package added' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A package with this name already exists' });
    console.error('POST /quick-job-cards/packages error:', err);
    res.status(500).json({ error: 'Failed to add package' });
  }
});

router.put('/packages/:id(\\d+)', requirePerm('perm_settings'), async (req, res) => {
  try {
    const p = readPackage(req.body || {});
    const [r] = await db.query('UPDATE quick_services SET ? WHERE id = ?', [p, Number(req.params.id)]);
    if (!r.affectedRows) return res.status(404).json({ error: 'Package not found' });
    res.json({ message: 'Package saved' });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'A package with this name already exists' });
    console.error('PUT /quick-job-cards/packages error:', err);
    res.status(500).json({ error: 'Failed to save package' });
  }
});

// POST /quick-job-cards/packages/import — paste a wash / detailing price list.
// body: { rows: [{ name, hatch, sedan, suv, luxury, price, category, includes, duration }], dry_run }
// A package whose name already exists gets the new prices; others are added.
router.post('/packages/import', requirePerm('perm_settings'), async (req, res) => {
  const rows = Array.isArray(req.body?.rows) ? req.body.rows : null;
  const dryRun = !!req.body?.dry_run;
  if (!rows || !rows.length) return res.status(400).json({ error: 'Nothing to import' });
  if (rows.length > 500) return res.status(400).json({ error: 'At most 500 lines at a time' });
  const clean = (v) => (v === null || v === undefined ? '' : String(v).replace(/[₹,\s]|rs\.?/gi, ''));
  try {
    const [existing] = await db.query('SELECT * FROM quick_services');
    const byName = new Map(existing.map((r) => [r.service_name.trim().toLowerCase(), r]));
    const seen = new Set();
    const result = [];
    const cols = ['price_hatch', 'price_sedan', 'price_suv', 'price_luxury', 'default_rate'];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || {};
      const name = String(r.name || '').trim().replace(/\s+/g, ' ');
      const line = { line: i + 1, name };
      try {
        if (!name) throw Object.assign(new Error('Name is missing'), { status: 400 });
        const key = name.toLowerCase();
        if (seen.has(key)) throw Object.assign(new Error('Listed twice'), { status: 400 });
        seen.add(key);
        const given = {
          price_hatch: clean(r.hatch), price_sedan: clean(r.sedan), price_suv: clean(r.suv),
          price_luxury: clean(r.luxury), default_rate: clean(r.price),
        };
        if (!cols.some((c) => given[c] !== '')) throw Object.assign(new Error('No price given'), { status: 400 });
        for (const c of cols) {
          if (given[c] !== '' && !Number.isFinite(Number(given[c]))) {
            throw Object.assign(new Error('Price is not a number'), { status: 400 });
          }
        }
        const old = byName.get(key);
        const p = readPackage({
          service_name: name,
          category: String(r.category || '').toLowerCase().trim() || old?.category || 'wash',
          includes: r.includes || old?.includes || '',
          duration_min: r.duration ?? old?.duration_min,
          sort_order: old?.sort_order || 0,
          is_active: 1,
          ...given,
        });
        if (old) {
          const same = cols.every((c) => (old[c] === null ? null : Number(old[c])) === p[c])
            && old.category === p.category && (old.includes || null) === p.includes
            && (old.duration_min ?? null) === p.duration_min && old.is_active === 1;
          if (same) { result.push({ ...line, action: 'same', rate: p.default_rate }); continue; }
          if (!dryRun) await db.query('UPDATE quick_services SET ? WHERE id = ?', [p, old.id]);
          result.push({ ...line, action: 'update', rate: p.default_rate, old_rate: Number(old.default_rate) });
        } else {
          if (!dryRun) await db.query('INSERT INTO quick_services SET ?', [p]);
          result.push({ ...line, action: 'add', rate: p.default_rate });
        }
      } catch (e) {
        if (!e.status) throw e;
        result.push({ ...line, action: 'error', error: e.message });
      }
    }
    const count = (a) => result.filter((x) => x.action === a).length;
    res.json({ dry_run: dryRun, added: count('add'), updated: count('update'), same: count('same'), errors: count('error'), rows: result });
  } catch (err) {
    console.error('POST /quick-job-cards/packages/import error:', err);
    res.status(500).json({ error: 'Failed to import the price list' });
  }
});

// Hidden, not deleted: old job cards still show the name
router.delete('/packages/:id(\\d+)', requirePerm('perm_settings'), async (req, res) => {
  try {
    await db.query('UPDATE quick_services SET is_active = 0 WHERE id = ?', [Number(req.params.id)]);
    res.json({ message: 'Package hidden' });
  } catch (err) {
    console.error('DELETE /quick-job-cards/packages error:', err);
    res.status(500).json({ error: 'Failed to remove package' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/quick-job-cards — Create a quick job card
// ═══════════════════════════════════════════════════════════════
router.post('/', require('../middleware/permissions').requirePerm('perm_create_job_card'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const {
      reg_no, owner_name, mobile, car_name, car_make, car_model,
      odometer, km_reading,
      fuel_level, fuel_type, variant, charging_pct,
      services, custom_service, custom_service_rate, save_custom_service
    } = req.body;

    const odoVal = odometer || km_reading || null;
    const cleanReg = String(reg_no || '').toUpperCase().trim();
    const cleanFuel = (fuel_type || 'petrol').toLowerCase();
    const cleanVariant = (variant || '').trim() || null;
    const cleanChargingPct = (cleanFuel === 'electric' && charging_pct !== undefined && charging_pct !== null) ? parseInt(charging_pct) : null;
    const cleanFuelLevel = cleanFuel === 'electric' ? null : (fuel_level || null);

    // Validate required fields
    // Owner name, car number and mobile are enough for a quick wash; the model is optional
    if (!reg_no || !owner_name || !mobile) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Car number, owner name and mobile are required' });
    }
    // No model typed: use the one already known for this car number, else leave it blank
    let carName = String(car_name || '').trim();
    if (!carName) {
      const [[known]] = await conn.query(
        `SELECT COALESCE(NULLIF(TRIM(CONCAT_WS(' ', v.make, v.model)), ''),
                (SELECT j.car_name FROM job_cards j WHERE j.reg_no = ? AND j.car_name <> '' ORDER BY j.id DESC LIMIT 1)) AS name
         FROM (SELECT 1) x LEFT JOIN vehicles v ON v.reg_no = ?`, [cleanReg, cleanReg]);
      carName = (known && known.name) || '';
    }

    // 1. Generate job_no using EXACT same pattern as jobCards.js
    const job_no = await generateJobNo(conn);

    // 2. Generate public_token using uuid v4
    const public_token = uuidv4();

    // 2a. Find or create customer
    let customerId = null;
    try {
      const [cRows] = await conn.query('SELECT id FROM customers WHERE mobile_no = ? LIMIT 1', [mobile.trim()]);
      if (cRows.length > 0) {
        customerId = cRows[0].id;
      } else {
        const [cIns] = await conn.execute(
          'INSERT INTO customers (customer_name, mobile_no) VALUES (?, ?)',
          [owner_name.trim(), mobile.trim()]
        );
        customerId = cIns.insertId;
      }
    } catch (cErr) {
      console.warn('Customer link in quick job:', cErr.message);
    }

    // 2b. Find or create vehicle with variant and fuel_type
    let vehicleId = null;
    try {
      const [vRows] = await conn.query('SELECT id FROM vehicles WHERE reg_no = ? LIMIT 1', [cleanReg]);
      if (vRows.length > 0) {
        vehicleId = vRows[0].id;
        const vSets = [];
        const vVals = [];
        if (cleanVariant) { vSets.push('variant = ?'); vVals.push(cleanVariant); }
        if (cleanFuel) { vSets.push('fuel_type = ?'); vVals.push(cleanFuel); }
        if (car_name) { vSets.push('model = COALESCE(model, ?)'); vVals.push(car_name); }
        if (customerId) { vSets.push('customer_id = COALESCE(customer_id, ?)'); vVals.push(customerId); }
        if (vSets.length > 0) {
          vVals.push(vehicleId);
          await conn.execute(`UPDATE vehicles SET ${vSets.join(', ')} WHERE id = ?`, vVals);
        }
      } else {
        const [vIns] = await conn.execute(
          'INSERT INTO vehicles (reg_no, customer_id, model, variant, fuel_type) VALUES (?, ?, ?, ?, ?)',
          [cleanReg, customerId, carName || null, cleanVariant, cleanFuel]
        );
        vehicleId = vIns.insertId;
      }
    } catch (vErr) {
      console.warn('Vehicle link in quick job:', vErr.message);
    }

    // 3. INSERT into job_cards — try full schema first, fall back to base schema
    let result;
    try {
      [result] = await conn.execute(
        `INSERT INTO job_cards (job_no, reg_no, car_name, owner_name, mobile_no, status, is_quick_job, public_token, odometer, fuel_level, charging_pct, customer_id, vehicle_id)
         VALUES (?, ?, ?, ?, ?, 'estimation', 1, ?, ?, ?, ?, ?, ?)`,
        [job_no, cleanReg, carName, owner_name, mobile, public_token, odoVal, cleanFuelLevel, cleanChargingPct, customerId, vehicleId]
      );
    } catch (insertErr) {
      console.warn('Quick job INSERT fallback:', insertErr.message);
      try {
        [result] = await conn.execute(
          `INSERT INTO job_cards (job_no, reg_no, car_name, owner_name, mobile_no, status, is_quick_job, public_token, odometer, fuel_level)
           VALUES (?, ?, ?, ?, ?, 'estimation', 1, ?, ?, ?)`,
          [job_no, cleanReg, carName, owner_name, mobile, public_token, odoVal, cleanFuelLevel]
        );
      } catch (fallbackErr) {
        [result] = await conn.execute(
          `INSERT INTO job_cards (job_no, reg_no, car_name, owner_name, mobile_no, status, odometer)
           VALUES (?, ?, ?, ?, ?, 'estimation', ?)`,
          [job_no, cleanReg, carName, owner_name, mobile, odoVal]
        );
      }
    }
    const jobId = result.insertId;

    // 4. Helper to INSERT a service line item — try CRM schema, fall back to base schema
    async function insertService(jobCardId, serviceName, qty, rate, amount) {
      const tax_pct = 18;
      const tax_amount = parseFloat((amount * tax_pct / 100).toFixed(2));
      try {
        await conn.execute(
          `INSERT INTO job_card_services (job_card_id, service_name, item_type, qty, rate, amount, tax_pct, tax_amount)
           VALUES (?, ?, 'labour', ?, ?, ?, ?, ?)`,
          [jobCardId, serviceName, qty, rate, amount, tax_pct, tax_amount]
        );
      } catch (svcErr) {
        // Fallback: CRM columns (item_type, qty, rate, tax_pct, tax_amount) may not exist
        await conn.execute(
          `INSERT INTO job_card_services (job_card_id, service_name, amount)
           VALUES (?, ?, ?)`,
          [jobCardId, serviceName, amount]
        );
      }
    }

    // 5. If services[] provided, INSERT each into job_card_services
    if (services && Array.isArray(services)) {
      for (const svc of services) {
        if (svc.service_name && svc.amount !== undefined) {
          await insertService(
            jobId,
            svc.service_name,
            svc.qty || 1,
            svc.rate || parseFloat(svc.amount) || 0,
            parseFloat(svc.amount) || 0
          );
        }
      }
    }

    // 6. If custom_service provided, INSERT as a service line item
    if (custom_service && custom_service.trim()) {
      const customRate = parseFloat(custom_service_rate) || 0;
      await insertService(jobId, custom_service.trim(), 1, customRate, customRate);

      if (save_custom_service) {
        try {
          const name = custom_service.trim();
          const [existing] = await conn.query('SELECT id FROM quick_services WHERE service_name = ?', [name]);
          if (existing.length === 0) {
            await conn.execute('INSERT INTO quick_services (service_name, default_rate, is_active) VALUES (?, 0, 1)', [name]);
          } else {
            await conn.execute('UPDATE quick_services SET is_active = 1 WHERE service_name = ?', [name]);
          }
        } catch (presetErr) {
          console.error('Failed to auto-save custom quick service preset:', presetErr.message);
        }
      }
    }

    await conn.commit();
    const size = SIZES.includes(req.body.car_size) ? req.body.car_size : null;
    db.query('UPDATE job_cards SET checks_required = 1, car_size = ? WHERE id = ?', [size, jobId]).catch((e) => console.warn('quick job checks:', e.message));
    require('../utils/leads').linkLeadToJob({ leadId: Number(req.body.lead_id) || null, mobile, jobId, jobNo: job_no, userId: req.user?.id });
    require('../utils/jobMessages').onJobCreated(jobId, req.user?.id);
    conn.release();

    // 7. Build tracking URL
    const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
    const tracking_url = `${baseUrl}/track/${public_token}`;

    // Auto-send tracking SMS (non-blocking)
    if (mobile) {
      (async () => {
        try {
          const message = `Dear ${owner_name || 'Customer'}, track your ${BRAND.name} job card ${job_no} at: ${tracking_url}`;
          const msg91 = require('../utils/msg91');
          await msg91.sendSMS({
            to: mobile,
            message,
            jobCardId: jobId,
            userId: req.user?.id || null
          });
        } catch (smsErr) {
          console.error('[SMS Auto Send Error - Quick Job Card]:', smsErr.message);
        }
      })();
    }

    res.status(201).json({
      id: jobId,
      job_no,
      public_token,
      tracking_url,
      message: 'Quick job card created'
    });
  } catch (err) {
    console.error('POST /quick-job-cards error:', err);
    res.status(500).json({ error: 'Failed to create quick job card', details: err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/quick-job-cards/send-tracking-sms — Send tracking link SMS
// ═══════════════════════════════════════════════════════════════
router.post('/send-tracking-sms', async (req, res) => {
  try {
    const { job_card_id } = req.body;
    if (!job_card_id) {
      return res.status(400).json({ error: 'job_card_id is required' });
    }

    // Fetch job card
    const [rows] = await db.query(
      'SELECT id, job_no, owner_name, mobile_no, public_token FROM job_cards WHERE id = ?',
      [job_card_id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job card not found' });
    }

    const job = rows[0];
    if (!job.public_token) {
      return res.status(400).json({ error: 'No tracking token found for this job card' });
    }

    const mobile = job.mobile_no;
    if (!mobile) {
      return res.status(400).json({ error: 'No mobile number found on job card' });
    }

    const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
    const tracking_url = `${baseUrl}/track/${job.public_token}`;
    const message = `Dear ${job.owner_name}, track your ${BRAND.name} job card ${job.job_no} at: ${tracking_url}`;

    // Call msg91 sendSMS
    const msg91 = require('../utils/msg91');
    await msg91.sendSMS({
      to: mobile,
      message,
      jobCardId: job_card_id,
      userId: req.user?.id || null
    });

    // Log in bill_dispatch_log
    try {
      await db.execute(
        `INSERT INTO bill_dispatch_log (job_card_id, dispatch_type, recipient_no, template_name, status)
         VALUES (?, 'sms', ?, 'tracking_link', 'sent')`,
        [job_card_id, mobile]
      );
    } catch (logErr) {
      console.error('Failed to log SMS dispatch (non-fatal):', logErr.message);
    }

    res.json({ message: 'SMS sent' });
  } catch (err) {
    console.error('POST /send-tracking-sms error:', err);
    res.status(500).json({ error: 'Failed to send tracking SMS' });
  }
});

module.exports = router;

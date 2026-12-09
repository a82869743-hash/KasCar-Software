/**
 * Warranty & Maintenance — recorded when any job card ends (invoice / estimate invoice).
 * One record per job card. Saving it (re)creates the job's maintenance visits in
 * Service Reminders and can send the warranty details to the customer's WhatsApp.
 */
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const BRAND = require('../config/brand');
const { sendWhatsAppMessage } = require('../utils/whatsapp');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);

const DEFAULT_VISIT_TYPE = 'Maintenance visit';
const MAX_VISITS = 40;
const NO_WARRANTY_HORIZON_MONTHS = 12; // maintenance-only jobs: schedule visits for one year

// ── Date helpers (plain YYYY-MM-DD strings, no time zone shifts) ──
const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
function addMonths(ymd, months) {
  const [y, m, d] = ymd.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return `${target.getUTCFullYear()}-${pad(target.getUTCMonth() + 1)}-${pad(Math.min(d, lastDay))}`;
}
const fmt = (ymd) => {
  if (!ymd) return '';
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return `${pad(d)} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
};
const periodLabel = (months) => {
  if (!months) return 'No warranty';
  if (months % 12 === 0) return `${months / 12} year${months === 12 ? '' : 's'}`;
  return `${months} month${months === 1 ? '' : 's'}`;
};
const isYmd = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** Visit dates for a record: repeat every N months, or one visit on next_visit_date. */
function planVisits(w) {
  const interval = parseInt(w.maintenance_interval_months, 10) || 0;
  const first = w.next_visit_date || (interval > 0 ? addMonths(w.start_date, interval) : null);
  if (!first) return [];
  if (interval <= 0) return [first];
  const until = w.end_date || addMonths(w.start_date, NO_WARRANTY_HORIZON_MONTHS);
  const dates = [];
  for (let d = first; d <= until && dates.length < MAX_VISITS; d = addMonths(d, interval)) dates.push(d);
  return dates;
}

async function businessInfo() {
  const info = { name: BRAND.name, phone: BRAND.phone, city: BRAND.city };
  try {
    const [rows] = await db.query("SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('business_name','business_phone')");
    for (const r of rows) {
      if (r.setting_key === 'business_name' && r.setting_value) info.name = r.setting_value;
      if (r.setting_key === 'business_phone' && r.setting_value) info.phone = r.setting_value;
    }
  } catch { /* settings table optional */ }
  return info;
}

async function buildWarrantyMessage(w) {
  const biz = await businessInfo();
  const [[next]] = await db.query(
    "SELECT MIN(reminder_date) AS d FROM service_reminders WHERE warranty_id = ? AND is_done = 0 AND reminder_date >= CURDATE()",
    [w.id]
  );
  const interval = parseInt(w.maintenance_interval_months, 10) || 0;
  let msg = `Hello ${w.customer_name || 'Customer'},\n\nThank you for choosing *${biz.name}*. `;
  msg += `Here are the warranty and maintenance details for your vehicle *${w.reg_no}* (Job ${w.job_no || ''}).\n\n`;
  msg += `🛠️ *Work done:* ${w.work_type || 'Service'}${w.product_name ? ` — ${w.product_name}` : ''}\n`;
  if (w.coverage) msg += `📍 *Coverage:* ${w.coverage}\n`;
  if (w.warranty_months > 0) {
    msg += `🛡️ *Warranty:* ${periodLabel(w.warranty_months)}, ${fmt(w.start_date)} to ${fmt(w.end_date)}\n`;
    if (w.warranty_card_no) msg += `🔖 *Warranty card no:* ${w.warranty_card_no}\n`;
  }
  if (interval > 0) msg += `🔧 *Maintenance:* every ${periodLabel(interval)}\n`;
  if (next && next.d) msg += `📅 *Next maintenance visit:* ${fmt(next.d)}\n`;
  if (w.notes) msg += `📝 *Note:* ${w.notes}\n`;
  msg += `\nPlease keep this message for your records. We will remind you before each maintenance visit.`;
  if (biz.phone) msg += `\n📞 ${biz.phone}`;
  msg += `\n\nThank you,\n*${biz.name}*`;
  return msg;
}

async function sendWarrantyWhatsApp(w) {
  if (!w.customer_mobile) return { success: false, error: 'No mobile number for this customer' };
  const result = await sendWhatsAppMessage(w.customer_mobile, await buildWarrantyMessage(w), { source: 'warranty' });
  if (result.success) await db.execute('UPDATE job_warranties SET wa_sent_at = NOW() WHERE id = ?', [w.id]);
  return result;
}

// ═══ GET /api/warranties — list, with filter: all | active | expiring | expired | none ═══
router.get('/', async (req, res) => {
  try {
    const { search, filter = 'all' } = req.query;
    let where = 'jc.is_deleted = 0';
    const params = [];
    if (filter === 'active') where += ' AND w.warranty_months > 0 AND w.end_date >= CURDATE()';
    if (filter === 'expiring') where += ' AND w.warranty_months > 0 AND w.end_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL 30 DAY)';
    if (filter === 'expired') where += ' AND w.warranty_months > 0 AND w.end_date < CURDATE()';
    if (filter === 'none') where += ' AND w.warranty_months = 0';
    if (search) {
      where += ' AND (w.reg_no LIKE ? OR w.customer_name LIKE ? OR w.customer_mobile LIKE ? OR jc.job_no LIKE ? OR w.warranty_card_no LIKE ?)';
      const s = `%${search}%`;
      params.push(s, s, s, s, s);
    }
    const [rows] = await db.query(
      `SELECT w.*, jc.job_no, jc.car_name,
              (SELECT MIN(reminder_date) FROM service_reminders sr
                WHERE sr.warranty_id = w.id AND sr.is_done = 0 AND sr.reminder_date >= CURDATE()) AS next_visit
       FROM job_warranties w JOIN job_cards jc ON jc.id = w.job_card_id
       WHERE ${where}
       ORDER BY w.created_at DESC LIMIT 500`,
      params
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /warranties error:', err);
    res.status(500).json({ error: 'Failed to fetch warranties' });
  }
});

// ═══ GET /api/warranties/pending — ended job cards with no warranty/maintenance record yet ═══
router.get('/pending', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT jc.id AS job_card_id, jc.job_no, jc.reg_no, jc.car_name, jc.owner_name, jc.mobile_no,
              jc.service_type, jc.status, COALESCE(jc.closed_at, jc.updated_at) AS ended_at
       FROM job_cards jc
       WHERE jc.is_deleted = 0 AND jc.status IN ('delivered', 'invoiced')
         AND NOT EXISTS (SELECT 1 FROM job_warranties w WHERE w.job_card_id = jc.id)
       ORDER BY ended_at DESC LIMIT 500`
    );
    res.json({ data: rows, total: rows.length });
  } catch (err) {
    console.error('GET /warranties/pending error:', err);
    res.status(500).json({ error: 'Failed to fetch pending warranties' });
  }
});

// ═══ GET /api/warranties/job/:jobCardId ═══
router.get('/job/:jobCardId(\\d+)', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT w.*, jc.job_no FROM job_warranties w JOIN job_cards jc ON jc.id = w.job_card_id WHERE w.job_card_id = ?`,
      [req.params.jobCardId]
    );
    const [visits] = rows[0] ? await db.query(
      'SELECT id, reminder_date, reminder_type, is_done, wp_sent_at FROM service_reminders WHERE warranty_id = ? ORDER BY reminder_date',
      [rows[0].id]
    ) : [[]];
    res.json({ data: rows[0] || null, visits });
  } catch (err) {
    console.error('GET /warranties/job/:id error:', err);
    res.status(500).json({ error: 'Failed to fetch warranty' });
  }
});

// ═══ POST /api/warranties — create or update the record of a job card ═══
router.post('/', async (req, res) => {
  const b = req.body || {};
  const jobCardId = parseInt(b.job_card_id, 10);
  if (!jobCardId) return res.status(400).json({ error: 'job_card_id is required' });

  const warrantyMonths = Math.max(0, parseInt(b.warranty_months, 10) || 0);
  const intervalMonths = Math.max(0, parseInt(b.maintenance_interval_months, 10) || 0);
  const startDate = isYmd(b.start_date) ? b.start_date : today();
  const nextVisit = isYmd(b.next_visit_date) ? b.next_visit_date : null;
  if (warrantyMonths > 240 || intervalMonths > 60) return res.status(400).json({ error: 'Warranty or interval is too long' });
  if (nextVisit && nextVisit < startDate) return res.status(400).json({ error: 'Next visit cannot be before the start date' });

  const conn = await db.getConnection();
  let record;
  try {
    await conn.beginTransaction();
    const [jobs] = await conn.query(
      `SELECT jc.id, jc.job_no, jc.reg_no, jc.owner_name, jc.mobile_no, jc.customer_id,
              c.customer_name AS cust_name, c.mobile_no AS cust_mobile
       FROM job_cards jc LEFT JOIN customers c ON c.id = jc.customer_id
       WHERE jc.id = ? AND jc.is_deleted = 0`,
      [jobCardId]
    );
    if (jobs.length === 0) { await conn.rollback(); return res.status(404).json({ error: 'Job card not found' }); }
    const job = jobs[0];

    const w = {
      job_card_id: jobCardId,
      customer_id: job.customer_id || null,
      reg_no: job.reg_no,
      customer_name: job.cust_name || job.owner_name || null,
      customer_mobile: job.cust_mobile || job.mobile_no || null,
      work_type: (b.work_type || '').toString().slice(0, 150) || null,
      product_name: (b.product_name || '').toString().slice(0, 200) || null,
      coverage: (b.coverage || '').toString().slice(0, 255) || null,
      warranty_months: warrantyMonths,
      start_date: startDate,
      end_date: warrantyMonths > 0 ? addMonths(startDate, warrantyMonths) : null,
      warranty_card_no: (b.warranty_card_no || '').toString().slice(0, 100) || null,
      maintenance_interval_months: intervalMonths,
      next_visit_date: nextVisit,
      km_at_next: b.km_at_next ? parseInt(b.km_at_next, 10) || null : null,
      notes: b.notes ? String(b.notes).slice(0, 2000) : null,
      visit_type: (b.visit_type || '').toString().trim().slice(0, 100) || DEFAULT_VISIT_TYPE,
    };

    await conn.execute(
      `INSERT INTO job_warranties (job_card_id, customer_id, reg_no, customer_name, customer_mobile, work_type, product_name,
         coverage, warranty_months, start_date, end_date, warranty_card_no, maintenance_interval_months, next_visit_date,
         km_at_next, notes, visit_type, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE customer_id = VALUES(customer_id), reg_no = VALUES(reg_no), customer_name = VALUES(customer_name),
         customer_mobile = VALUES(customer_mobile), work_type = VALUES(work_type), product_name = VALUES(product_name),
         coverage = VALUES(coverage), warranty_months = VALUES(warranty_months), start_date = VALUES(start_date),
         end_date = VALUES(end_date), warranty_card_no = VALUES(warranty_card_no),
         maintenance_interval_months = VALUES(maintenance_interval_months), next_visit_date = VALUES(next_visit_date),
         km_at_next = VALUES(km_at_next), notes = VALUES(notes), visit_type = VALUES(visit_type)`,
      [w.job_card_id, w.customer_id, w.reg_no, w.customer_name, w.customer_mobile, w.work_type, w.product_name,
       w.coverage, w.warranty_months, w.start_date, w.end_date, w.warranty_card_no, w.maintenance_interval_months,
       w.next_visit_date, w.km_at_next, w.notes, w.visit_type, req.user?.id || null]
    );
    const [[saved]] = await conn.query('SELECT id FROM job_warranties WHERE job_card_id = ?', [jobCardId]);

    // Replace this job's upcoming, not-yet-done maintenance visits (past or completed ones are history)
    await conn.execute(
      'DELETE FROM service_reminders WHERE warranty_id = ? AND is_done = 0 AND wp_sent_at IS NULL AND reminder_date >= CURDATE()',
      [saved.id]
    );
    const visits = planVisits(w).filter(d => d >= today());
    const visitNote = [w.work_type, w.product_name].filter(Boolean).join(' — ') || 'Maintenance visit';
    for (const [i, d] of visits.entries()) {
      await conn.execute(
        `INSERT INTO service_reminders (job_card_id, warranty_id, vehicle_reg_no, job_no, customer_name, customer_mobile,
           reminder_type, reminder_date, notes, km_at_next, notify_via)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'whatsapp')`,
        [jobCardId, saved.id, w.reg_no, job.job_no, w.customer_name || '', w.customer_mobile, w.visit_type, d,
         `${visitNote} (visit ${i + 1} of ${visits.length})`, i === 0 ? w.km_at_next : null]
      );
    }
    await conn.commit();

    const [rows] = await db.query('SELECT w.*, jc.job_no FROM job_warranties w JOIN job_cards jc ON jc.id = w.job_card_id WHERE w.job_card_id = ?', [jobCardId]);
    record = rows[0];
  } catch (err) {
    await conn.rollback();
    console.error('POST /warranties error:', err);
    return res.status(500).json({ error: 'Failed to save warranty' });
  } finally {
    conn.release();
  }

  let whatsapp = null;
  if (b.send_whatsapp) {
    try { whatsapp = await sendWarrantyWhatsApp(record); } catch (e) { whatsapp = { success: false, error: e.message }; }
  }
  const [[cnt]] = await db.query('SELECT COUNT(*) AS n FROM service_reminders WHERE warranty_id = ? AND is_done = 0', [record.id]);
  res.status(201).json({ data: record, visits_scheduled: cnt.n, whatsapp });
});

// ═══ POST /api/warranties/:id/send-whatsapp — (re)send details to the customer ═══
router.post('/:id(\\d+)/send-whatsapp', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT w.*, jc.job_no FROM job_warranties w JOIN job_cards jc ON jc.id = w.job_card_id WHERE w.id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Warranty not found' });
    const result = await sendWarrantyWhatsApp(rows[0]);
    if (!result.success && !result.fallbackUrl) return res.status(400).json({ error: result.error });
    res.json(result);
  } catch (err) {
    console.error('POST /warranties/:id/send-whatsapp error:', err);
    res.status(500).json({ error: 'Failed to send WhatsApp message' });
  }
});

// ═══ DELETE /api/warranties/:id — removes the record and its upcoming visits ═══
router.delete('/:id(\\d+)', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT id FROM job_warranties WHERE id = ?', [req.params.id]);
    if (rows.length === 0) return res.status(404).json({ error: 'Warranty not found' });
    await db.execute(
      'DELETE FROM service_reminders WHERE warranty_id = ? AND is_done = 0 AND wp_sent_at IS NULL',
      [req.params.id]
    );
    await db.execute('DELETE FROM job_warranties WHERE id = ?', [req.params.id]);
    res.json({ message: 'Warranty removed' });
  } catch (err) {
    console.error('DELETE /warranties/:id error:', err);
    res.status(500).json({ error: 'Failed to remove warranty' });
  }
});

module.exports = router;
module.exports.planVisits = planVisits;
module.exports.addMonths = addMonths;

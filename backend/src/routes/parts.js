const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');

const { moveStock } = require('../utils/stock');
const { addCashEntry, normMode } = require('../utils/ledger');
const { todayLocal } = require('../utils/dates');
const { getSettings, saveSettings } = require('../utils/appSettings');

const router = express.Router();
const cleanCode = (v) => String(v || '').trim().replace(/\s+/g, '').slice(0, 64) || null;
const fail = (status, message) => Object.assign(new Error(message), { status });
function sendErr(res, err, where) {
  if (err.status) return res.status(err.status).json({ error: err.message });
  console.error(`${where} error:`, err);
  res.status(500).json({ error: 'Something went wrong' });
}
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_inventory', { writesOnly: true }));

// ───── Part Code Generator ─────
async function generatePartCode() {
  const [rows] = await db.query('SELECT part_code FROM parts ORDER BY id DESC LIMIT 1');
  if (rows.length === 0) return 'GMS-PRT-001';
  const last = rows[0].part_code;
  const num = parseInt(last.split('-')[2]) + 1;
  return `GMS-PRT-${String(num).padStart(3, '0')}`;
}

// ───── GET /api/parts ─────
router.get('/', async (req, res) => {
  try {
    const { category, low_stock, search } = req.query;
    let query = 'SELECT p.*, (p.stock_qty <= p.low_stock_alert) as is_low, v.name AS vendor_name FROM parts p LEFT JOIN vendors v ON v.id = p.vendor_id';
    const conditions = [];
    const params = [];

    if (category) {
      conditions.push('p.category = ?');
      params.push(category);
    }
    if (low_stock === 'true') {
      conditions.push('p.stock_qty <= p.low_stock_alert');
    }
    if (search) {
      conditions.push('(p.part_name LIKE ? OR p.part_code LIKE ? OR p.barcode = ?)');
      const q = `%${search}%`;
      params.push(q, q, String(search).trim());
    }

    if (conditions.length > 0) query += ' WHERE ' + conditions.join(' AND ');
    query += ' ORDER BY p.part_code ASC';

    const [rows] = await db.query(query, params);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /parts error:', err);
    res.status(500).json({ error: 'Failed to fetch parts' });
  }
});

// ───── POST /api/parts ─────
router.post('/', async (req, res) => {
  try {
    const { part_name, category, unit, buying_price, selling_price, stock_qty, low_stock_alert, hsn_sac } = req.body;
    if (!part_name || !selling_price) {
      return res.status(400).json({ error: 'Part name and selling price required' });
    }
    const part_code = await generatePartCode();
    const [result] = await db.execute(
      `INSERT INTO parts (part_code, part_name, category, unit, buying_price, selling_price, stock_qty, low_stock_alert, hsn_sac, barcode, rack, vendor_id)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)`,
      [part_code, part_name, category || 'General', unit || 'pc', buying_price || 0, selling_price, low_stock_alert || 5, hsn_sac || '8708',
        cleanCode(req.body.barcode), String(req.body.rack || '').trim().slice(0, 40) || null, Number(req.body.vendor_id) || null]
    );
    if (parseFloat(stock_qty) > 0) {
      await moveStock(db, { partId: result.insertId, qty: parseFloat(stock_qty), type: 'opening', unitCost: parseFloat(buying_price) || null, note: 'Opening stock', userId: req.user?.id });
    }

    // Record parts purchase expense in cash ledger if initial stock is specified
    const initialQty = parseFloat(stock_qty || 0);
    const cost = parseFloat(buying_price || 0);
    if (initialQty > 0 && cost > 0) {
      await db.execute(
        `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date)
         VALUES (?, ?, ?, ?, NOW())`,
        ['out', cost * initialQty, 'Spare Parts Purchase', `Initial stock purchase for part: ${part_code} - ${part_name} (x${initialQty})`]
      );
    }

    res.status(201).json({ id: result.insertId, part_code, message: 'Part added' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Another part already has this barcode' });
    console.error('POST /parts error:', err);
    res.status(500).json({ error: 'Failed to add part' });
  }
});

// ───── GET /api/parts/low-stock-alerts ─────
// Feature 9: Dedicated low-stock alert endpoint for dashboard
// Supplier names for the stock-in and part forms. Only names: what is owed to each
// vendor stays on the Vendors page (perm_vendors).
router.get('/vendor-options', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT id, name, is_active FROM vendors ORDER BY name');
    res.json({ vendors: rows });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return res.json({ vendors: [] });
    console.error('GET /parts/vendor-options error:', err);
    res.status(500).json({ error: 'Failed to load suppliers' });
  }
});

router.get('/low-stock-alerts', async (req, res) => {
  try {
    // Try to read threshold from settings, fallback to 5
    let threshold = 5;
    try {
      const [settingRows] = await db.query(
        "SELECT setting_value FROM settings WHERE setting_key = 'low_stock_threshold'"
      );
      if (settingRows.length > 0) threshold = parseInt(settingRows[0].setting_value) || 5;
    } catch (e) { /* settings table may not exist yet */ }

    const [rows] = await db.query(
      `SELECT id, part_code, part_name, category, stock_qty, low_stock_alert, selling_price
       FROM parts WHERE stock_qty <= COALESCE(low_stock_alert, ?)
       ORDER BY stock_qty ASC`,
      [threshold]
    );

    res.json({
      alerts: rows,
      count: rows.length,
      threshold
    });
  } catch (err) {
    console.error('GET /parts/low-stock-alerts error:', err);
    res.status(500).json({ error: 'Failed to fetch low-stock alerts' });
  }
});

// ───── PUT /api/parts/:id ─────
router.put('/:id(\\d+)', async (req, res) => {
  try {
    const allowedFields = ['part_name', 'category', 'unit', 'buying_price', 'selling_price', 'low_stock_alert', 'hsn_sac'];
    const updates = [];
    const values = [];
    for (const f of allowedFields) {
      if (req.body[f] !== undefined) {
        updates.push(`${f} = ?`);
        values.push(req.body[f]);
      }
    }
    if (req.body.barcode !== undefined) { updates.push('barcode = ?'); values.push(cleanCode(req.body.barcode)); }
    if (req.body.rack !== undefined) { updates.push('rack = ?'); values.push(String(req.body.rack || '').trim().slice(0, 40) || null); }
    if (req.body.vendor_id !== undefined) { updates.push('vendor_id = ?'); values.push(Number(req.body.vendor_id) || null); }
    // A typed-in stock figure becomes a logged correction
    let diff = 0;
    if (req.body.stock_qty !== undefined && req.body.stock_qty !== '') {
      const [[cur]] = await db.query('SELECT stock_qty FROM parts WHERE id = ?', [req.params.id]);
      if (cur) diff = Math.round((parseFloat(req.body.stock_qty) - Number(cur.stock_qty)) * 100) / 100;
    }
    if (updates.length === 0 && !diff) return res.status(400).json({ error: 'No fields to update' });
    if (updates.length) {
      values.push(req.params.id);
      await db.execute(`UPDATE parts SET ${updates.join(', ')} WHERE id = ?`, values);
    }
    if (diff) await moveStock(db, { partId: Number(req.params.id), qty: diff, type: 'adjust', note: 'Stock corrected in part details', userId: req.user?.id });
    res.json({ message: 'Part updated' });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Another part already has this barcode' });
    console.error('PUT /parts/:id error:', err);
    res.status(500).json({ error: 'Failed to update part' });
  }
});

// ───── PATCH /api/parts/:id/stock ─────
router.patch('/:id(\\d+)/stock', async (req, res) => {
  try {
    const { adjustment } = req.body;
    if (adjustment === undefined || adjustment === 0) {
      return res.status(400).json({ error: 'Adjustment value required' });
    }
    await moveStock(db, {
      partId: Number(req.params.id), qty: parseFloat(adjustment), type: parseFloat(adjustment) > 0 ? 'in' : 'adjust',
      note: String(req.body.reason || '').trim().slice(0, 255) || (parseFloat(adjustment) > 0 ? 'Restocked' : 'Stock reduced by hand'),
      userId: req.user?.id,
    });

    // Record parts purchase expense in cash ledger if restocking (adjustment is positive)
    if (parseFloat(adjustment) > 0) {
      const [partRows] = await db.query('SELECT part_code, part_name, buying_price FROM parts WHERE id = ?', [req.params.id]);
      if (partRows.length > 0) {
        const { part_code, part_name, buying_price } = partRows[0];
        const cost = parseFloat(buying_price || 0);
        if (cost > 0) {
          await db.execute(
            `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date)
             VALUES (?, ?, ?, ?, NOW())`,
            ['out', cost * parseFloat(adjustment), 'Spare Parts Purchase', `Restocked part: ${part_code} - ${part_name} (x${adjustment})`]
          );
        }
      }
    }

    const [rows] = await db.query('SELECT stock_qty FROM parts WHERE id = ?', [req.params.id]);
    res.json({ message: 'Stock adjusted', new_stock: rows[0]?.stock_qty });
  } catch (err) {
    console.error('PATCH /parts/:id/stock error:', err);
    res.status(500).json({ error: 'Failed to adjust stock' });
  }
});

// ───── GET /api/parts/lookup?code= — find a part by barcode or part code (scanner) ─────
router.get('/lookup', async (req, res) => {
  try {
    const code = cleanCode(req.query.code);
    if (!code) throw fail(400, 'No code');
    const [rows] = await db.query(
      `SELECT p.*, v.name AS vendor_name FROM parts p LEFT JOIN vendors v ON v.id = p.vendor_id
       WHERE p.barcode = ? OR p.part_code = ? LIMIT 1`, [code, code]);
    if (!rows.length) return res.status(404).json({ error: 'No part with this code', code });
    res.json({ part: rows[0] });
  } catch (err) { sendErr(res, err, 'GET /parts/lookup'); }
});

// ───── POST /api/parts/stock-in — goods received from a supplier ─────
// paid: 'credit' (adds a bill to the vendor's account) or a payment mode (cash, upi, bank, card, cheque)
router.post('/stock-in', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const b = req.body || {};
    const lines = (Array.isArray(b.lines) ? b.lines : [])
      .map((l) => ({ partId: Number(l.part_id), qty: Math.round(parseFloat(l.qty) * 100) / 100, cost: Math.round(parseFloat(l.unit_cost) * 100) / 100, sell: parseFloat(l.selling_price) }))
      .filter((l) => l.partId);
    if (!lines.length) throw fail(400, 'Add at least one part');
    for (const l of lines) {
      if (!(l.qty > 0)) throw fail(400, 'Every quantity must be more than 0');
      if (!(l.cost >= 0)) throw fail(400, 'Every price must be 0 or more');
    }
    const vendorId = Number(b.vendor_id) || null;
    const credit = b.paid === 'credit';
    if (credit && !vendorId) throw fail(400, 'Pick the supplier to buy on credit');
    const billDate = /^\d{4}-\d{2}-\d{2}$/.test(b.bill_date || '') ? b.bill_date : todayLocal();
    if (billDate > todayLocal()) throw fail(400, 'Bill date cannot be in the future');
    const billNo = String(b.bill_no || '').trim().slice(0, 60) || null;
    const gst = Math.max(0, Math.round(parseFloat(b.gst_amount || 0) * 100) / 100) || 0;

    await conn.beginTransaction();
    let vendorName = null;
    if (vendorId) {
      const [[v]] = await conn.query('SELECT id, name FROM vendors WHERE id = ?', [vendorId]);
      if (!v) throw fail(404, 'Supplier not found');
      vendorName = v.name;
    }
    const [parts] = await conn.query('SELECT id, part_code, part_name FROM parts WHERE id IN (?) FOR UPDATE', [lines.map((l) => l.partId)]);
    const names = [];
    let total = 0;
    for (const l of lines) {
      const p = parts.find((x) => x.id === l.partId);
      if (!p) throw fail(404, 'A part in the list was not found');
      total += l.qty * l.cost;
      names.push(`${p.part_name} x${l.qty}`);
    }
    total = Math.round((total + gst) * 100) / 100;
    const desc = `Stock in${billNo ? ` bill ${billNo}` : ''}${vendorName ? ` from ${vendorName}` : ''}: ${names.join(', ')}`.slice(0, 255);

    let billId = null;
    if (vendorId && total > 0) {
      const [r] = await conn.query(
        'INSERT INTO vendor_bills (vendor_id, bill_no, bill_date, due_date, amount, gst_amount, description, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [vendorId, billNo, billDate, credit && /^\d{4}-\d{2}-\d{2}$/.test(b.due_date || '') ? b.due_date : null, total, gst, desc, req.user?.id || null]);
      billId = r.insertId;
    }
    for (const l of lines) {
      await moveStock(conn, { partId: l.partId, qty: l.qty, type: 'in', unitCost: l.cost, vendorId, vendorBillId: billId, billNo, note: vendorName ? `From ${vendorName}` : 'Stock in', userId: req.user?.id });
      const sets = ['buying_price = ?']; const vals = [l.cost];
      if (vendorId) { sets.push('vendor_id = COALESCE(vendor_id, ?)'); vals.push(vendorId); }
      if (l.sell > 0) { sets.push('selling_price = ?'); vals.push(l.sell); }
      await conn.query(`UPDATE parts SET ${sets.join(', ')} WHERE id = ?`, [...vals, l.partId]);
    }
    if (!credit && total > 0) {
      const mode = normMode(b.paid);
      const cashId = await addCashEntry(conn, { type: 'out', amount: total, category: 'Spare Parts Purchase', description: desc, date: billDate, mode, source: 'stock_in' });
      if (vendorId) {
        await conn.query(
          'INSERT INTO vendor_payments (vendor_id, bill_id, amount, payment_date, payment_mode, reference, note, cash_ledger_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [vendorId, billId, total, billDate, mode, billNo, 'Paid at stock in', cashId, req.user?.id || null]);
      }
    }
    await conn.commit();
    res.status(201).json({ message: credit ? `Stock added. ₹${total} added to ${vendorName}'s account` : `Stock added. ₹${total} paid`, total, vendor_bill_id: billId });
  } catch (err) {
    await conn.rollback().catch(() => {});
    sendErr(res, err, 'POST /parts/stock-in');
  } finally { conn.release(); }
});

// ───── GET /api/parts/movements — stock history (filters: part_id, job_card_id, type, from, to) ─────
router.get('/movements', async (req, res) => {
  try {
    const where = ['1=1'];
    const params = [];
    if (req.query.part_id) { where.push('m.part_id = ?'); params.push(Number(req.query.part_id) || 0); }
    if (req.query.job_card_id) { where.push('m.job_card_id = ?'); params.push(Number(req.query.job_card_id) || 0); }
    if (req.query.job_no) { where.push('jc.job_no LIKE ?'); params.push(`%${String(req.query.job_no).trim()}%`); }
    if (req.query.type) { where.push('m.move_type = ?'); params.push(String(req.query.type)); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.from || '')) { where.push('m.created_at >= ?'); params.push(`${req.query.from} 00:00:00`); }
    if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.to || '')) { where.push('m.created_at <= ?'); params.push(`${req.query.to} 23:59:59`); }
    const [rows] = await db.query(
      `SELECT m.*, p.part_code, p.part_name, p.unit, v.name AS vendor_name, jc.job_no, jc.reg_no, u.full_name AS user_name
       FROM stock_movements m
       JOIN parts p ON p.id = m.part_id
       LEFT JOIN vendors v ON v.id = m.vendor_id
       LEFT JOIN job_cards jc ON jc.id = m.job_card_id
       LEFT JOIN admin_users u ON u.id = m.created_by
       WHERE ${where.join(' AND ')}
       ORDER BY m.created_at DESC, m.id DESC LIMIT 500`, params);
    res.json({ data: rows });
  } catch (err) { sendErr(res, err, 'GET /parts/movements'); }
});

// ───── Low-stock WhatsApp alert settings ─────
router.get('/alert-settings', async (req, res) => {
  try { res.json({ settings: await getSettings('inv_') }); } catch (err) { sendErr(res, err, 'GET /parts/alert-settings'); }
});
router.put('/alert-settings', async (req, res) => {
  try {
    const b = req.body || {};
    const mobile = String(b.inv_alert_mobile || '').replace(/\D/g, '').slice(-10);
    const on = b.inv_alert_enabled === true || b.inv_alert_enabled === 'true';
    if (on && mobile.length !== 10) throw fail(400, 'Enter a 10-digit mobile number for the alert');
    await saveSettings({ inv_alert_enabled: on ? 'true' : 'false', inv_alert_mobile: mobile }, req.user.id, 'inv_');
    res.json({ settings: await getSettings('inv_') });
  } catch (err) { sendErr(res, err, 'PUT /parts/alert-settings'); }
});

// Send the low-stock list now (to test the alert)
router.post('/alert-settings/test', async (req, res) => {
  try {
    const r = await require('../utils/stockAlerts').sendLowStockAlert({ force: true });
    if (r.skipped === 'no mobile') throw fail(400, 'Save the mobile number for the alert first');
    if (r.skipped === 'nothing low') return res.json({ message: 'No part is low on stock right now' });
    res.json({ message: r.sent ? `Sent the list of ${r.count} parts on WhatsApp` : 'WhatsApp is not connected, open the link to send it', ...r });
  } catch (err) { sendErr(res, err, 'POST /parts/alert-settings/test'); }
});

module.exports = router;

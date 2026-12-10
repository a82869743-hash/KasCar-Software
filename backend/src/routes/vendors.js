// Vendors (suppliers): their bills, payments made to them and what is still owed.
// Payments go out of the cash book as "Vendor Payment" with the payment mode.
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { addCashEntry, normMode } = require('../utils/ledger');
const { todayLocal } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);
router.use(requirePerm('perm_vendors'));

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const fail = (status, message) => Object.assign(new Error(message), { status });
const sendErr = (res, err, label) => {
  if (!err.status) console.error(label, err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong' });
};
const txt = (v, n) => (String(v ?? '').trim().slice(0, n) || null);

/** Totals per vendor: billed, paid, owed, overdue (bills past due date not covered by payments). */
async function balances(vendorId = null) {
  const today = todayLocal();
  const [rows] = await db.query(
    `SELECT v.*,
       (SELECT COALESCE(SUM(amount),0) FROM vendor_bills b WHERE b.vendor_id = v.id AND b.is_deleted = 0) billed,
       (SELECT COALESCE(SUM(amount),0) FROM vendor_bills b WHERE b.vendor_id = v.id AND b.is_deleted = 0 AND b.due_date IS NOT NULL AND b.due_date < ?) due_past,
       (SELECT MIN(due_date) FROM vendor_bills b WHERE b.vendor_id = v.id AND b.is_deleted = 0 AND b.due_date IS NOT NULL) first_due,
       (SELECT COALESCE(SUM(amount),0) FROM vendor_payments p WHERE p.vendor_id = v.id AND p.is_deleted = 0) paid,
       (SELECT MAX(payment_date) FROM vendor_payments p WHERE p.vendor_id = v.id AND p.is_deleted = 0) last_paid
     FROM vendors v ${vendorId ? 'WHERE v.id = ?' : ''} ORDER BY v.is_active DESC, v.name`,
    vendorId ? [today, vendorId] : [today]);
  return rows.map((v) => {
    const owed = money(Number(v.opening_balance) + Number(v.billed) - Number(v.paid));
    const overdue = money(Math.max(0, Math.min(owed, Number(v.opening_balance) + Number(v.due_past) - Number(v.paid))));
    return { ...v, billed: money(v.billed), paid: money(v.paid), owed, overdue };
  });
}

router.get('/', async (req, res) => {
  try {
    const list = await balances();
    const active = list.filter((v) => v.is_active);
    res.json({
      vendors: list,
      totals: {
        owed: money(active.reduce((s, v) => s + Math.max(0, v.owed), 0)),
        overdue: money(active.reduce((s, v) => s + v.overdue, 0)),
        vendors_owed: active.filter((v) => v.owed > 0).length,
      },
    });
  } catch (err) { sendErr(res, err, 'GET /vendors'); }
});

function readVendor(b) {
  const name = txt(b.name, 150);
  if (!name) throw fail(400, 'Vendor name is required');
  const phone = b.phone ? String(b.phone).replace(/\D/g, '').slice(-10) : null;
  return [name, phone, txt(b.gstin, 20), txt(b.address, 255), txt(b.category, 100), money(b.opening_balance), txt(b.notes, 255)];
}

router.post('/', async (req, res) => {
  try {
    const [r] = await db.query(
      'INSERT INTO vendors (name, phone, gstin, address, category, opening_balance, notes) VALUES (?, ?, ?, ?, ?, ?, ?)', readVendor(req.body || {}));
    res.status(201).json({ id: r.insertId, message: 'Vendor added' });
  } catch (err) { sendErr(res, err, 'POST /vendors'); }
});

router.put('/:id(\\d+)', async (req, res) => {
  try {
    const b = req.body || {};
    await db.query(
      'UPDATE vendors SET name = ?, phone = ?, gstin = ?, address = ?, category = ?, opening_balance = ?, notes = ?, is_active = ? WHERE id = ?',
      [...readVendor(b), b.is_active === undefined || b.is_active ? 1 : 0, Number(req.params.id)]);
    res.json({ message: 'Saved' });
  } catch (err) { sendErr(res, err, 'PUT /vendors'); }
});

// Statement: opening, bills and payments in date order with a running balance
router.get('/:id(\\d+)', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [v] = await balances(id);
    if (!v) throw fail(404, 'Vendor not found');
    const [bills] = await db.query('SELECT * FROM vendor_bills WHERE vendor_id = ? AND is_deleted = 0 ORDER BY bill_date, id', [id]);
    const [pays] = await db.query(
      `SELECT p.*, b.bill_no FROM vendor_payments p LEFT JOIN vendor_bills b ON b.id = p.bill_id
       WHERE p.vendor_id = ? AND p.is_deleted = 0 ORDER BY p.payment_date, p.id`, [id]);
    const lines = [
      ...bills.map((b) => ({ kind: 'bill', id: b.id, date: String(b.bill_date).slice(0, 10), ref: b.bill_no, text: b.description, due_date: b.due_date, amount: Number(b.amount), gst: Number(b.gst_amount) })),
      ...pays.map((p) => ({ kind: 'payment', id: p.id, date: String(p.payment_date).slice(0, 10), ref: p.reference, text: p.note, bill_no: p.bill_no, mode: p.payment_mode, amount: Number(p.amount) })),
    ].sort((a, b) => (a.date === b.date ? (a.kind === 'bill' ? -1 : 1) : a.date < b.date ? -1 : 1));
    let bal = Number(v.opening_balance);
    for (const l of lines) { bal = money(bal + (l.kind === 'bill' ? l.amount : -l.amount)); l.balance = bal; }
    // what is left on each bill (payments tied to a bill first, the rest oldest bill first)
    let free = pays.filter((p) => !p.bill_id).reduce((s, p) => s + Number(p.amount), 0) - Number(v.opening_balance);
    const billLeft = bills.map((b) => {
      const tied = pays.filter((p) => p.bill_id === b.id).reduce((s, p) => s + Number(p.amount), 0);
      let left = Math.max(0, Number(b.amount) - tied);
      if (free > 0 && left > 0) { const use = Math.min(free, left); left -= use; free -= use; }
      return { ...b, left: money(left) };
    });
    res.json({ vendor: v, lines, bills: billLeft });
  } catch (err) { sendErr(res, err, 'GET /vendors/:id'); }
});

// ───── Bills ─────
function readBill(b) {
  const amount = money(b.amount);
  if (!(amount > 0)) throw fail(400, 'Bill amount must be more than 0');
  if (!isDate(b.bill_date)) throw fail(400, 'Bill date is required');
  if (b.due_date && !isDate(b.due_date)) throw fail(400, 'Bad due date');
  return [txt(b.bill_no, 60), b.bill_date, b.due_date || null, amount, money(b.gst_amount), txt(b.description, 255)];
}

router.post('/:id(\\d+)/bills', async (req, res) => {
  try {
    const [r] = await db.query(
      'INSERT INTO vendor_bills (vendor_id, bill_no, bill_date, due_date, amount, gst_amount, description, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [Number(req.params.id), ...readBill(req.body || {}), req.user?.id || null]);
    res.status(201).json({ id: r.insertId, message: 'Bill added' });
  } catch (err) { sendErr(res, err, 'POST /vendors/bills'); }
});

router.put('/bills/:id(\\d+)', async (req, res) => {
  try {
    await db.query('UPDATE vendor_bills SET bill_no = ?, bill_date = ?, due_date = ?, amount = ?, gst_amount = ?, description = ? WHERE id = ? AND is_deleted = 0',
      [...readBill(req.body || {}), Number(req.params.id)]);
    res.json({ message: 'Saved' });
  } catch (err) { sendErr(res, err, 'PUT /vendors/bills'); }
});

router.delete('/bills/:id(\\d+)', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const [[n]] = await db.query('SELECT COUNT(*) n FROM vendor_payments WHERE bill_id = ? AND is_deleted = 0', [id]);
    if (n.n) throw fail(409, 'Payments are linked to this bill. Delete those first.');
    await db.query('UPDATE vendor_bills SET is_deleted = 1 WHERE id = ?', [id]);
    res.json({ message: 'Bill deleted' });
  } catch (err) { sendErr(res, err, 'DELETE /vendors/bills'); }
});

// ───── Payments ─────
router.post('/:id(\\d+)/payments', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const vendorId = Number(req.params.id);
    const b = req.body || {};
    const amount = money(b.amount);
    if (!(amount > 0)) throw fail(400, 'Amount must be more than 0');
    const date = isDate(b.payment_date) ? b.payment_date : todayLocal();
    if (date > todayLocal()) throw fail(400, 'Date cannot be in the future');
    const mode = normMode(b.payment_mode);
    const [[v]] = await conn.query('SELECT id, name FROM vendors WHERE id = ?', [vendorId]);
    if (!v) throw fail(404, 'Vendor not found');
    let billNo = null;
    if (b.bill_id) {
      const [[bill]] = await conn.query('SELECT bill_no FROM vendor_bills WHERE id = ? AND vendor_id = ? AND is_deleted = 0', [Number(b.bill_id), vendorId]);
      if (!bill) throw fail(400, 'Bill not found for this vendor');
      billNo = bill.bill_no;
    }
    await conn.beginTransaction();
    const cashId = await addCashEntry(conn, {
      type: 'out', amount, category: 'Vendor Payment', date, mode, source: 'vendor',
      description: `Paid to ${v.name}${billNo ? ` (bill ${billNo})` : ''}${b.reference ? ` - ref ${String(b.reference).slice(0, 60)}` : ''}`,
    });
    const [r] = await conn.query(
      `INSERT INTO vendor_payments (vendor_id, bill_id, amount, payment_date, payment_mode, reference, note, cash_ledger_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [vendorId, b.bill_id ? Number(b.bill_id) : null, amount, date, mode, txt(b.reference, 100), txt(b.note, 255), cashId, req.user?.id || null]);
    await conn.commit();
    res.status(201).json({ id: r.insertId, message: 'Payment recorded' });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'POST /vendors/payments');
  } finally { conn.release(); }
});

router.delete('/payments/:id(\\d+)', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    await conn.beginTransaction();
    const [[p]] = await conn.query('SELECT * FROM vendor_payments WHERE id = ? AND is_deleted = 0 FOR UPDATE', [id]);
    if (!p) throw fail(404, 'Payment not found');
    await conn.query('UPDATE vendor_payments SET is_deleted = 1 WHERE id = ?', [id]);
    if (p.cash_ledger_id) await conn.query('UPDATE cash_ledger SET is_deleted = 1, deleted_at = NOW(), deleted_by = ? WHERE id = ?', [req.user?.id || null, p.cash_ledger_id]);
    await conn.commit();
    res.json({ message: 'Payment deleted' });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'DELETE /vendors/payments');
  } finally { conn.release(); }
});

module.exports = router;

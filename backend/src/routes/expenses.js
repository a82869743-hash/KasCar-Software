// Expense tracker: money going out of the cash book (cash ledger "out" entries), with
// daily / monthly / yearly totals, averages, category split and recurring monthly expenses.
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { addCashEntry, normMode, entryDateTime } = require('../utils/ledger');
const { todayLocal } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);
router.use(requirePerm('perm_expenses'));

const LIVE = '(is_deleted IS NULL OR is_deleted = 0)';
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const fail = (status, message) => Object.assign(new Error(message), { status });
const sendErr = (res, err, label) => {
  if (!err.status) console.error(label, err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong' });
};

const DEFAULT_CATEGORIES = ['Rent', 'Electricity', 'Water', 'Internet & Phone', 'Fuel', 'Tea & Snacks', 'Cleaning Supplies',
  'Consumables', 'Tools & Equipment', 'Repairs & Maintenance', 'Marketing', 'Transport', 'Bank Charges', 'Taxes & Fees', 'Other'];
// Entries made by other parts of the app; they show here but are changed where they were made
const SYSTEM_CATEGORIES = ['Staff Salary', 'Staff Advance', 'Staff Bonus', 'Spare Parts Purchase', 'Vendor Payment', 'Advance Payment'];
const EDITABLE_SOURCES = ['manual', 'expense', 'recurring'];
const STAFF_CATS = "('Staff Salary', 'Staff Advance', 'Staff Bonus')";

router.get('/categories', async (req, res) => {
  try {
    const [custom] = await db.query('SELECT category_name FROM custom_categories ORDER BY category_name');
    const [used] = await db.query(`SELECT DISTINCT category FROM cash_ledger WHERE entry_type = 'out' AND ${LIVE} AND category IS NOT NULL`);
    const all = new Set([...DEFAULT_CATEGORIES, ...custom.map((c) => c.category_name), ...used.map((u) => u.category)]);
    SYSTEM_CATEGORIES.forEach((c) => all.delete(c));
    res.json({ categories: [...all].sort((a, b) => a.localeCompare(b)), system: SYSTEM_CATEGORIES });
  } catch (err) { sendErr(res, err, 'GET /expenses/categories'); }
});

// ───── Entries ─────
router.get('/entries', async (req, res) => {
  try {
    const where = ["entry_type = 'out'", LIVE];
    const params = [];
    const from = isDate(req.query.from) ? req.query.from : `${todayLocal().slice(0, 7)}-01`;
    const to = isDate(req.query.to) ? req.query.to : todayLocal();
    where.push('DATE(entry_date) BETWEEN ? AND ?'); params.push(from, to);
    if (req.query.category) { where.push('category = ?'); params.push(req.query.category); }
    if (req.query.mode) { where.push("COALESCE(payment_mode, 'cash') = ?"); params.push(normMode(req.query.mode)); }
    if (req.query.staff === 'hide') where.push(`category NOT IN ${STAFF_CATS}`);
    if (req.query.q) { where.push('description LIKE ?'); params.push(`%${String(req.query.q).slice(0, 80)}%`); }
    const [rows] = await db.query(`SELECT * FROM cash_ledger WHERE ${where.join(' AND ')} ORDER BY entry_date DESC, id DESC LIMIT 2000`, params);
    res.json({
      from, to,
      total: money(rows.reduce((s, r) => s + Number(r.amount), 0)),
      data: rows.map((r) => ({
        ...r, payment_mode: r.payment_mode || 'cash',
        editable: EDITABLE_SOURCES.includes(r.source) && !SYSTEM_CATEGORIES.includes(r.category),
      })),
    });
  } catch (err) { sendErr(res, err, 'GET /expenses/entries'); }
});

function readEntry(b) {
  const amount = money(b.amount);
  const category = String(b.category || '').trim().slice(0, 100);
  const description = String(b.description || '').trim().slice(0, 500);
  if (!(amount > 0)) throw fail(400, 'Amount must be more than 0');
  if (!category) throw fail(400, 'Pick a category');
  if (SYSTEM_CATEGORIES.includes(category)) throw fail(400, `"${category}" entries are made from their own page`);
  if (b.date && !isDate(String(b.date).slice(0, 10))) throw fail(400, 'Bad date');
  if (b.date && String(b.date).slice(0, 10) > todayLocal()) throw fail(400, 'Date cannot be in the future');
  return { amount, category, description: description || category, date: b.date ? String(b.date).slice(0, 10) : null, mode: normMode(b.payment_mode) };
}

router.post('/entries', async (req, res) => {
  try {
    const e = readEntry(req.body || {});
    const id = await addCashEntry(db, { type: 'out', amount: e.amount, category: e.category, description: e.description, date: e.date, mode: e.mode, source: 'expense' });
    res.status(201).json({ id, message: 'Expense added' });
  } catch (err) { sendErr(res, err, 'POST /expenses/entries'); }
});

async function editable(id) {
  const [[row]] = await db.query(`SELECT * FROM cash_ledger WHERE id = ? AND entry_type = 'out' AND ${LIVE}`, [id]);
  if (!row) throw fail(404, 'Entry not found');
  if (!EDITABLE_SOURCES.includes(row.source) || SYSTEM_CATEGORIES.includes(row.category)) throw fail(409, 'This entry was made by another page (salary, parts, vendor...). Change it there.');
  return row;
}

router.put('/entries/:id(\\d+)', async (req, res) => {
  try {
    const row = await editable(Number(req.params.id));
    const e = readEntry(req.body || {});
    const date = e.date ? (e.date === String(row.entry_date).slice(0, 10) ? row.entry_date : entryDateTime(e.date)) : row.entry_date;
    await db.query('UPDATE cash_ledger SET amount = ?, category = ?, description = ?, entry_date = ?, payment_mode = ? WHERE id = ?',
      [e.amount, e.category, e.description, date, e.mode, row.id]);
    res.json({ message: 'Saved' });
  } catch (err) { sendErr(res, err, 'PUT /expenses/entries'); }
});

router.delete('/entries/:id(\\d+)', async (req, res) => {
  try {
    const row = await editable(Number(req.params.id));
    await db.query('UPDATE cash_ledger SET is_deleted = 1, deleted_at = NOW(), deleted_by = ? WHERE id = ?', [req.user?.id || null, row.id]);
    res.json({ message: 'Deleted' });
  } catch (err) { sendErr(res, err, 'DELETE /expenses/entries'); }
});

// ───── Summary: today / month / year, averages, by category, by month, by day ─────
router.get('/summary', async (req, res) => {
  try {
    const today = todayLocal();
    const year = /^\d{4}$/.test(String(req.query.year || '')) ? String(req.query.year) : today.slice(0, 4);
    const month = isMonth(req.query.month) ? req.query.month : (year === today.slice(0, 4) ? today.slice(0, 7) : `${year}-12`);
    const staffFilter = req.query.staff === 'hide' ? `AND category NOT IN ${STAFF_CATS}` : '';
    const base = `FROM cash_ledger WHERE entry_type = 'out' AND ${LIVE} ${staffFilter}`;

    const [byMonth] = await db.query(
      `SELECT DATE_FORMAT(entry_date, '%Y-%m') m, SUM(amount) total ${base} AND YEAR(entry_date) IN (?, ?) GROUP BY m`, [year, Number(year) - 1]);
    const monthTotal = Object.fromEntries(byMonth.map((r) => [r.m, money(r.total)]));
    const months = Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, '0');
      return { month: `${year}-${mm}`, total: monthTotal[`${year}-${mm}`] || 0, last_year: monthTotal[`${Number(year) - 1}-${mm}`] || 0 };
    });

    const [byCatYear] = await db.query(`SELECT category, SUM(amount) total, COUNT(*) n ${base} AND YEAR(entry_date) = ? GROUP BY category ORDER BY total DESC`, [year]);
    const [byCatMonth] = await db.query(`SELECT category, SUM(amount) total, COUNT(*) n ${base} AND DATE_FORMAT(entry_date, '%Y-%m') = ? GROUP BY category ORDER BY total DESC`, [month]);
    const [byDay] = await db.query(`SELECT DATE(entry_date) d, SUM(amount) total ${base} AND DATE_FORMAT(entry_date, '%Y-%m') = ? GROUP BY d ORDER BY d`, [month]);
    const [byMode] = await db.query(`SELECT COALESCE(payment_mode, 'cash') mode, SUM(amount) total ${base} AND YEAR(entry_date) = ? GROUP BY mode ORDER BY total DESC`, [year]);
    const [[t]] = await db.query(`SELECT COALESCE(SUM(amount),0) total ${base} AND DATE(entry_date) = ?`, [today]);
    // category x month table for the year
    const [catMonth] = await db.query(
      `SELECT category, DATE_FORMAT(entry_date, '%m') mm, SUM(amount) total ${base} AND YEAR(entry_date) = ? GROUP BY category, mm`, [year]);

    const yearTotal = money(months.reduce((s, m) => s + m.total, 0));
    const lastYearTotal = money(months.reduce((s, m) => s + m.last_year, 0));
    const isThisYear = year === today.slice(0, 4);
    const monthsElapsed = isThisYear ? Number(today.slice(5, 7)) : 12;
    const daysElapsed = isThisYear
      ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${year}-01-01T00:00:00Z`)) / 86400000) + 1
      : (Number(year) % 4 === 0 && (Number(year) % 100 !== 0 || Number(year) % 400 === 0) ? 366 : 365);
    const mDays = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
    const mElapsed = month === today.slice(0, 7) ? Number(today.slice(8)) : mDays;
    const monthSum = monthTotal[month] || 0;
    const prevMonth = (() => { const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 2, 1)); return d.toISOString().slice(0, 7); })();

    const cats = {};
    for (const r of catMonth) (cats[r.category] ||= Array(12).fill(0))[Number(r.mm) - 1] = money(r.total);

    res.json({
      year, month,
      cards: {
        today: money(t.total), this_month: monthSum, last_month: monthTotal[prevMonth] || 0,
        year: yearTotal, last_year: lastYearTotal,
        avg_per_month: money(yearTotal / monthsElapsed), avg_per_day: money(yearTotal / daysElapsed),
        avg_per_day_month: money(monthSum / mElapsed),
      },
      months,
      by_category_year: byCatYear.map((r) => ({ category: r.category || 'Other', total: money(r.total), count: Number(r.n) })),
      by_category_month: byCatMonth.map((r) => ({ category: r.category || 'Other', total: money(r.total), count: Number(r.n) })),
      by_day: byDay.map((r) => ({ date: String(r.d).slice(0, 10), total: money(r.total) })),
      by_mode: byMode.map((r) => ({ mode: r.mode, total: money(r.total) })),
      category_months: Object.entries(cats).map(([category, values]) => ({ category, values, total: money(values.reduce((a, b) => a + b, 0)) }))
        .sort((a, b) => b.total - a.total),
    });
  } catch (err) { sendErr(res, err, 'GET /expenses/summary'); }
});

// ───── Recurring monthly expenses (rent, internet...) ─────
function readRecurring(b) {
  const name = String(b.name || '').trim().slice(0, 150);
  const category = String(b.category || '').trim().slice(0, 100);
  const amount = money(b.amount);
  const day = Math.min(28, Math.max(1, parseInt(b.day_of_month, 10) || 1));
  if (!name || !category || !(amount > 0)) throw fail(400, 'Name, category and amount are required');
  if (SYSTEM_CATEGORIES.includes(category)) throw fail(400, 'Pick an expense category');
  return { name, category, amount, day, mode: normMode(b.payment_mode), active: b.is_active === undefined ? 1 : (b.is_active ? 1 : 0) };
}

router.get('/recurring', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM recurring_expenses ORDER BY is_active DESC, day_of_month, name');
    const today = todayLocal();
    const month = today.slice(0, 7);
    const day = Number(today.slice(8));
    res.json(rows.map((r) => ({ ...r, due: !!r.is_active && r.last_posted_month !== month && (r.last_posted_month || '') < month && r.day_of_month <= day })));
  } catch (err) { sendErr(res, err, 'GET /expenses/recurring'); }
});

router.post('/recurring', async (req, res) => {
  try {
    const r = readRecurring(req.body || {});
    const [x] = await db.query('INSERT INTO recurring_expenses (name, category, amount, payment_mode, day_of_month, is_active) VALUES (?, ?, ?, ?, ?, ?)',
      [r.name, r.category, r.amount, r.mode, r.day, r.active]);
    res.status(201).json({ id: x.insertId, message: 'Saved' });
  } catch (err) { sendErr(res, err, 'POST /expenses/recurring'); }
});

router.put('/recurring/:id(\\d+)', async (req, res) => {
  try {
    const r = readRecurring(req.body || {});
    await db.query('UPDATE recurring_expenses SET name = ?, category = ?, amount = ?, payment_mode = ?, day_of_month = ?, is_active = ? WHERE id = ?',
      [r.name, r.category, r.amount, r.mode, r.day, r.active, Number(req.params.id)]);
    res.json({ message: 'Saved' });
  } catch (err) { sendErr(res, err, 'PUT /expenses/recurring'); }
});

router.delete('/recurring/:id(\\d+)', async (req, res) => {
  try {
    await db.query('DELETE FROM recurring_expenses WHERE id = ?', [Number(req.params.id)]);
    res.json({ message: 'Removed' });
  } catch (err) { sendErr(res, err, 'DELETE /expenses/recurring'); }
});

// Book this month's entry for one recurring expense (amount can be changed for this month)
router.post('/recurring/:id(\\d+)/post', async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [[r]] = await conn.query('SELECT * FROM recurring_expenses WHERE id = ? FOR UPDATE', [Number(req.params.id)]);
    if (!r) throw fail(404, 'Not found');
    const today = todayLocal();
    const month = today.slice(0, 7);
    if (r.last_posted_month === month) throw fail(409, 'Already added for this month');
    const amount = req.body?.amount ? money(req.body.amount) : Number(r.amount);
    const dayDate = `${month}-${String(r.day_of_month).padStart(2, '0')}`;
    const date = dayDate <= today ? dayDate : today;
    const id = await addCashEntry(conn, {
      type: 'out', amount, category: r.category, description: `${r.name} (monthly)`, date,
      mode: req.body?.payment_mode || r.payment_mode, source: 'recurring',
    });
    await conn.query('UPDATE recurring_expenses SET last_posted_month = ? WHERE id = ?', [month, r.id]);
    await conn.commit();
    res.json({ id, message: `${r.name} added for this month` });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'POST /expenses/recurring/post');
  } finally { conn.release(); }
});

module.exports = router;

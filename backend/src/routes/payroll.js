// Payroll: salary structure per staff member, advances with recovery, monthly payroll runs
// (draft → locked → paid), payslips, and posting payments into the cash and staff ledgers.
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { getSettings, saveSettings } = require('../utils/appSettings');
const { calcPayroll, rulesFrom } = require('../utils/payroll');
const { staffShift } = require('../utils/attendanceStore');
const { addCashEntry, normMode } = require('../utils/ledger');
const { todayLocal, monthEnd } = require('../utils/dates');
const BRAND = require('../config/brand');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);
router.use(requirePerm('perm_payroll'));

const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(m || ''));
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const money = (v) => Math.round((Number(v) || 0) * 100) / 100;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const fail = (status, message) => Object.assign(new Error(message), { status });
const sendErr = (res, err, label) => {
  if (!err.status) console.error(label, err);
  res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong' });
};

async function staffLedgerRow(conn, { staffId, name, date, tag, description, credit = 0, debit = 0, cashId = null, paymentId = null }) {
  await conn.execute(
    `INSERT INTO staff_ledger (staff_id, staff_name, entry_date, veh_no, description, credit_amount, debit_amount, is_cash_ledger_synced, cash_ledger_id, payment_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [staffId, name, date, tag, description.slice(0, 255), money(credit), money(debit), cashId ? 1 : 0, cashId, paymentId]
  );
}

// ───── Rules ─────
router.get('/settings', async (req, res) => {
  try { res.json(await getSettings('payroll_')); } catch (err) { sendErr(res, err, 'GET /payroll/settings'); }
});
router.put('/settings', async (req, res) => {
  try {
    const b = req.body || {};
    if (b.payroll_day_basis !== undefined && !['calendar', '26', '30'].includes(String(b.payroll_day_basis))) throw fail(400, 'Day basis must be calendar, 26 or 30');
    await saveSettings(b, req.user?.id, 'payroll_');
    res.json(await getSettings('payroll_'));
  } catch (err) { sendErr(res, err, 'PUT /payroll/settings'); }
});

// ───── Salary structure ─────
async function advanceBalances() {
  const [rows] = await db.query("SELECT staff_id, SUM(amount - recovered) bal FROM staff_advances WHERE status = 'open' GROUP BY staff_id");
  return Object.fromEntries(rows.map((r) => [r.staff_id, money(r.bal)]));
}

router.get('/structure', async (req, res) => {
  try {
    const [staff] = await db.query(
      `SELECT id, staff_code, full_name, role, mobile_no, date_of_joining, date_of_leaving, is_active, monthly_salary, pay_type, daily_wage,
         allowance, fixed_deduction, paid_leaves_per_month, ot_rate_per_hour FROM staff
       WHERE is_active = 1 OR date_of_leaving >= DATE_SUB(CURDATE(), INTERVAL 3 MONTH) ORDER BY is_active DESC, full_name`);
    const bal = await advanceBalances();
    res.json(staff.map((s) => ({ ...s, advance_balance: bal[s.id] || 0 })));
  } catch (err) { sendErr(res, err, 'GET /payroll/structure'); }
});

router.put('/structure/:id(\\d+)', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const sets = [];
    const vals = [];
    for (const k of ['monthly_salary', 'daily_wage', 'allowance', 'fixed_deduction', 'paid_leaves_per_month', 'ot_rate_per_hour']) {
      if (b[k] === undefined) continue;
      const v = Number(b[k] || 0);
      if (!Number.isFinite(v) || v < 0) throw fail(400, `${k.replace(/_/g, ' ')} must be 0 or more`);
      sets.push(`${k} = ?`); vals.push(v);
    }
    if (b.pay_type !== undefined) {
      if (!['monthly', 'daily'].includes(b.pay_type)) throw fail(400, 'Pay type must be monthly or daily');
      sets.push('pay_type = ?'); vals.push(b.pay_type);
    }
    for (const k of ['date_of_joining', 'date_of_leaving']) {
      if (b[k] === undefined) continue;
      if (b[k] && !isDate(b[k])) throw fail(400, 'Dates must be YYYY-MM-DD');
      sets.push(`${k} = ?`); vals.push(b[k] || null);
    }
    if (!sets.length) throw fail(400, 'Nothing to change');
    await db.query(`UPDATE staff SET ${sets.join(', ')} WHERE id = ?`, [...vals, id]);
    res.json({ message: 'Salary structure saved' });
  } catch (err) { sendErr(res, err, 'PUT /payroll/structure'); }
});

// ───── Advances ─────
router.get('/advances', async (req, res) => {
  try {
    const where = [];
    const params = [];
    if (req.query.staff_id) { where.push('a.staff_id = ?'); params.push(Number(req.query.staff_id) || 0); }
    if (['open', 'closed'].includes(req.query.status)) { where.push('a.status = ?'); params.push(req.query.status); }
    const [rows] = await db.query(
      `SELECT a.*, a.amount - a.recovered AS balance, s.full_name AS staff_name, s.staff_code
       FROM staff_advances a JOIN staff s ON s.id = a.staff_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY a.status = 'open' DESC, a.given_date DESC, a.id DESC LIMIT 500`, params);
    const [recs] = await db.query(
      `SELECT r.advance_id, r.amount, pr.month FROM payroll_advance_recoveries r
       JOIN payroll_items i ON i.id = r.item_id JOIN payroll_runs pr ON pr.id = i.run_id ORDER BY pr.month`);
    res.json(rows.map((a) => ({ ...a, recoveries: recs.filter((r) => r.advance_id === a.id) })));
  } catch (err) { sendErr(res, err, 'GET /payroll/advances'); }
});

// Old advance balance worked out the way the old Salary page did, to carry it into the new system once.
async function legacyBalance(staffId) {
  const one = async (sql) => money((await db.query(sql, [staffId]))[0][0].t);
  const sp = await one("SELECT COALESCE(SUM(paid_amount),0) t FROM staff_payments WHERE staff_id = ? AND payment_type = 'advance' AND (notes IS NULL OR notes NOT LIKE '[payroll]%')");
  const sl = await one(`SELECT COALESCE(SUM(GREATEST(credit_amount, debit_amount)),0) t FROM staff_ledger WHERE staff_id = ?
     AND (LOWER(veh_no) = 'upad' OR LOWER(description) LIKE '%advance%' OR LOWER(description) LIKE '%upad%')
     AND (payment_id IS NULL OR NOT EXISTS (SELECT 1 FROM staff_payments WHERE id = staff_ledger.payment_id AND payment_type = 'advance'))`);
  const cp = await one('SELECT COALESCE(SUM(amount),0) t FROM customer_payments WHERE staff_id = ? AND (is_deleted IS NULL OR is_deleted = 0)');
  const ded = await one("SELECT COALESCE(SUM(advance_deducted),0) t FROM staff_payments WHERE staff_id = ? AND payment_type = 'salary' AND (notes IS NULL OR notes NOT LIKE '[payroll]%')");
  return money(Math.max(0, sp + sl + cp - ded));
}

router.get('/advances/legacy', async (req, res) => {
  try {
    const [staff] = await db.query('SELECT id, full_name FROM staff WHERE is_active = 1 ORDER BY full_name');
    const [carried] = await db.query('SELECT DISTINCT staff_id FROM staff_advances WHERE is_opening = 1');
    const done = new Set(carried.map((c) => c.staff_id));
    const out = [];
    for (const s of staff) {
      const bal = await legacyBalance(s.id);
      if (bal > 0 || done.has(s.id)) out.push({ staff_id: s.id, name: s.full_name, old_balance: bal, carried: done.has(s.id) });
    }
    res.json(out);
  } catch (err) { sendErr(res, err, 'GET /payroll/advances/legacy'); }
});

router.post('/advances', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const b = req.body || {};
    const staffId = Number(b.staff_id);
    const amount = money(b.amount);
    const date = isDate(b.given_date) ? b.given_date : todayLocal();
    const recovery = b.recovery === 'monthly' ? 'monthly' : 'full';
    const installment = recovery === 'monthly' ? money(b.installment) : 0;
    const opening = b.is_opening ? 1 : 0;
    const mode = normMode(b.payment_mode);
    if (!staffId || !(amount > 0)) throw fail(400, 'Pick a staff member and an amount');
    if (recovery === 'monthly' && !(installment > 0)) throw fail(400, 'Enter the monthly cut amount');
    const [[st]] = await conn.query('SELECT id, full_name FROM staff WHERE id = ?', [staffId]);
    if (!st) throw fail(404, 'Staff not found');
    const note = String(b.note || '').trim().slice(0, 250) || null;

    await conn.beginTransaction();
    let cashId = null;
    let payId = null;
    if (!opening) {
      cashId = await addCashEntry(conn, {
        type: 'out', amount, category: 'Staff Advance', date, mode, source: 'payroll', staffId,
        description: `Advance paid to ${st.full_name}${note ? ` - ${note}` : ''}`,
      });
      const [sp] = await conn.execute(
        `INSERT INTO staff_payments (staff_id, payment_date, payment_month, paid_amount, payment_type, payment_mode, notes)
         VALUES (?, ?, ?, ?, 'advance', ?, ?)`, [staffId, date, date.slice(0, 7), amount, mode, `[payroll] ${note || 'Advance'}`]);
      payId = sp.insertId;
      await staffLedgerRow(conn, { staffId, name: st.full_name, date, tag: 'UPAD', description: `Advance - ${st.full_name}${note ? ` (${note})` : ''}`, credit: amount, cashId, paymentId: payId });
    }
    const [r] = await conn.execute(
      `INSERT INTO staff_advances (staff_id, amount, given_date, payment_mode, recovery, installment, is_opening, note, cash_ledger_id, staff_payment_id, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [staffId, amount, date, opening ? 'opening' : mode, recovery, installment, opening, opening ? (note || 'Old balance carried forward') : note, cashId, payId, req.user?.id || null]);
    await conn.commit();
    res.status(201).json({ id: r.insertId, message: opening ? 'Old balance added' : 'Advance recorded' });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'POST /payroll/advances');
  } finally { conn.release(); }
});

router.put('/advances/:id(\\d+)', async (req, res) => {
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    const [[a]] = await db.query('SELECT * FROM staff_advances WHERE id = ?', [id]);
    if (!a) throw fail(404, 'Advance not found');
    const recovery = b.recovery ? (b.recovery === 'monthly' ? 'monthly' : 'full') : a.recovery;
    const installment = recovery === 'monthly' ? money(b.installment ?? a.installment) : 0;
    if (recovery === 'monthly' && !(installment > 0)) throw fail(400, 'Enter the monthly cut amount');
    const status = b.status === 'closed' ? 'closed' : b.status === 'open' ? 'open' : a.status;
    await db.query('UPDATE staff_advances SET recovery = ?, installment = ?, status = ?, note = ? WHERE id = ?',
      [recovery, installment, status, b.note !== undefined ? String(b.note || '').slice(0, 250) || null : a.note, id]);
    res.json({ message: 'Saved' });
  } catch (err) { sendErr(res, err, 'PUT /payroll/advances'); }
});

router.delete('/advances/:id(\\d+)', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    await conn.beginTransaction();
    const [[a]] = await conn.query('SELECT * FROM staff_advances WHERE id = ? FOR UPDATE', [id]);
    if (!a) throw fail(404, 'Advance not found');
    if (Number(a.recovered) > 0) throw fail(409, 'Part of this advance is already recovered from salary; close it instead');
    const [[used]] = await conn.query('SELECT COUNT(*) n FROM payroll_advance_recoveries WHERE advance_id = ?', [id]);
    if (used.n) throw fail(409, 'This advance is used in a payroll run');
    if (a.cash_ledger_id) await conn.query('UPDATE cash_ledger SET is_deleted = 1, deleted_at = NOW(), deleted_by = ? WHERE id = ?', [req.user?.id || null, a.cash_ledger_id]);
    if (a.staff_payment_id) {
      await conn.query('DELETE FROM staff_ledger WHERE payment_id = ?', [a.staff_payment_id]);
      await conn.query('DELETE FROM staff_payments WHERE id = ?', [a.staff_payment_id]);
    }
    await conn.query('DELETE FROM staff_advances WHERE id = ?', [id]);
    await conn.commit();
    res.json({ message: 'Advance removed' });
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'DELETE /payroll/advances');
  } finally { conn.release(); }
});

// ───── Payroll runs ─────
async function getRun(month, conn = db) {
  const [[run]] = await conn.query('SELECT * FROM payroll_runs WHERE month = ?', [month]);
  return run || null;
}

const ITEM_COLS = ['pay_type', 'monthly_salary', 'day_rate', 'days_in_month', 'counted_days', 'present', 'half_days', 'absent', 'leave_days',
  'paid_leave', 'weekoffs', 'holidays', 'extra_days', 'late_count', 'late_cut_days', 'lop_days', 'payable_days', 'ot_hours', 'earned',
  'allowance', 'ot_amount', 'bonus', 'fixed_deduction', 'other_deduction', 'advance_recovery', 'advance_override', 'gross', 'net_pay'];

/** Work out one staff member's pay for the month (adjustments kept from the saved item). */
async function computeFor(conn, staff, month, adjust) {
  const first = `${month}-01`;
  const last = monthEnd(month.slice(0, 4), month.slice(5));
  const att = await getSettings('att_');
  const rules = rulesFrom(await getSettings('payroll_'));
  const [records] = await conn.query(
    'SELECT attendance_date, status, late_minutes, overtime_minutes FROM attendance WHERE staff_id = ? AND attendance_date BETWEEN ? AND ?',
    [staff.id, first, last]);
  const [hols] = await conn.query('SELECT holiday_date FROM holidays WHERE holiday_date BETWEEN ? AND ?', [first, last]);
  const [advances] = await conn.query(
    "SELECT id, amount - recovered AS balance, recovery, installment FROM staff_advances WHERE staff_id = ? AND status = 'open' AND given_date <= ? AND amount > recovered ORDER BY given_date, id",
    [staff.id, last]);
  return calcPayroll(staff, records, {
    month, today: todayLocal(), weeklyOff: staffShift(staff, att).weeklyOff, holidays: hols.map((h) => h.holiday_date),
    rules, advances, adjust,
  });
}

async function saveItem(conn, runId, staffId, calc, extra = {}) {
  const vals = ITEM_COLS.map((k) => calc[k]);
  const details = JSON.stringify(calc.details);
  await conn.query(
    `INSERT INTO payroll_items (run_id, staff_id, ${ITEM_COLS.join(', ')}, details, note)
     VALUES (?, ?, ${ITEM_COLS.map(() => '?').join(', ')}, ?, ?)
     ON DUPLICATE KEY UPDATE ${ITEM_COLS.map((k) => `${k} = VALUES(${k})`).join(', ')}, details = VALUES(details), note = VALUES(note)`,
    [runId, staffId, ...vals, details, extra.note ?? null]);
}

async function staffForMonth(conn, month) {
  const first = `${month}-01`;
  const last = monthEnd(month.slice(0, 4), month.slice(5));
  const [rows] = await conn.query(
    `SELECT * FROM staff WHERE (date_of_joining IS NULL OR date_of_joining <= ?)
       AND (date_of_leaving IS NULL OR date_of_leaving >= ?)
       AND (is_active = 1 OR date_of_leaving IS NOT NULL OR EXISTS (SELECT 1 FROM attendance a WHERE a.staff_id = staff.id AND a.attendance_date BETWEEN ? AND ?))
       AND (monthly_salary > 0 OR daily_wage > 0)
     ORDER BY full_name`, [last, first, first, last]);
  return rows;
}

async function runPayload(month) {
  const run = await getRun(month);
  if (!run) return { month, run: null, items: [], totals: null };
  const [items] = await db.query(
    `SELECT i.*, s.full_name AS staff_name, s.staff_code, s.mobile_no, s.role FROM payroll_items i JOIN staff s ON s.id = i.staff_id
     WHERE i.run_id = ? ORDER BY s.full_name`, [run.id]);
  for (const i of items) { try { i.details = JSON.parse(i.details || '{}'); } catch { i.details = {}; } }
  const sum = (k) => money(items.reduce((s, i) => s + Number(i[k] || 0), 0));
  return {
    month, run, items,
    totals: { staff: items.length, gross: sum('gross'), advance_recovery: sum('advance_recovery'), net_pay: sum('net_pay'), paid: sum('paid_amount'),
      deductions: money(sum('fixed_deduction') + sum('other_deduction')), due: money(sum('net_pay') - sum('paid_amount')) },
  };
}

router.get('/runs', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT r.*, COUNT(i.id) staff, COALESCE(SUM(i.net_pay),0) net_pay, COALESCE(SUM(i.paid_amount),0) paid
       FROM payroll_runs r LEFT JOIN payroll_items i ON i.run_id = r.id GROUP BY r.id ORDER BY r.month DESC`);
    res.json(rows);
  } catch (err) { sendErr(res, err, 'GET /payroll/runs'); }
});

router.get('/runs/:month', async (req, res) => {
  try {
    if (!isMonth(req.params.month)) throw fail(400, 'Month must be YYYY-MM');
    res.json(await runPayload(req.params.month));
  } catch (err) { sendErr(res, err, 'GET /payroll/runs/:month'); }
});

// Create the month's draft or recalculate it from attendance (admin adjustments are kept).
router.post('/runs/:month/calculate', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const { month } = req.params;
    if (!isMonth(month)) throw fail(400, 'Month must be YYYY-MM');
    if (month > todayLocal().slice(0, 7)) throw fail(400, 'Cannot run payroll for a future month');
    await conn.beginTransaction();
    let run = await getRun(month, conn);
    if (run?.status === 'locked') throw fail(409, 'This month is locked. Unlock it to recalculate.');
    if (!run) {
      await conn.query('INSERT INTO payroll_runs (month, created_by) VALUES (?, ?)', [month, req.user?.id || null]);
      run = await getRun(month, conn);
    }
    await conn.query('UPDATE payroll_runs SET rules = ? WHERE id = ?', [JSON.stringify(await getSettings('payroll_')), run.id]);
    const [old] = await conn.query('SELECT * FROM payroll_items WHERE run_id = ?', [run.id]);
    const oldBy = Object.fromEntries(old.map((o) => [o.staff_id, o]));
    const staff = await staffForMonth(conn, month);
    const keep = new Set();
    for (const st of staff) {
      const o = oldBy[st.id];
      keep.add(st.id);
      if (o && Number(o.paid_amount) > 0) continue; // never change a paid item
      const calc = await computeFor(conn, st, month, {
        bonus: o?.bonus || 0, other_deduction: o?.other_deduction || 0,
        advance_recovery: o?.advance_override ? o.advance_recovery : null,
      });
      await saveItem(conn, run.id, st.id, calc, { note: o?.note });
    }
    // people no longer on payroll for this month (and not paid) drop off
    for (const o of old) if (!keep.has(o.staff_id) && !(Number(o.paid_amount) > 0)) await conn.query('DELETE FROM payroll_items WHERE id = ?', [o.id]);
    await conn.commit();
    res.json(await runPayload(month));
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'POST /payroll/runs/calculate');
  } finally { conn.release(); }
});

async function itemWithRun(conn, id, lock = false) {
  const [[item]] = await conn.query(
    `SELECT i.*, r.month, r.status AS run_status FROM payroll_items i JOIN payroll_runs r ON r.id = i.run_id WHERE i.id = ?${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!item) throw fail(404, 'Payroll line not found');
  return item;
}

// Adjust one line: bonus, other deduction, advance cut (null = automatic), note
router.put('/items/:id(\\d+)', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    await conn.beginTransaction();
    const item = await itemWithRun(conn, id, true);
    if (item.run_status === 'locked') throw fail(409, 'This month is locked. Unlock it to make changes.');
    if (Number(item.paid_amount) > 0) throw fail(409, 'Already paid');
    for (const k of ['bonus', 'other_deduction']) if (b[k] !== undefined && !(Number(b[k]) >= 0)) throw fail(400, 'Amounts must be 0 or more');
    if (b.advance_recovery !== undefined && b.advance_recovery !== null && b.advance_recovery !== '' && !(Number(b.advance_recovery) >= 0)) throw fail(400, 'Advance cut must be 0 or more');
    const [[st]] = await conn.query('SELECT * FROM staff WHERE id = ?', [item.staff_id]);
    const adjust = {
      bonus: b.bonus !== undefined ? Number(b.bonus) : item.bonus,
      other_deduction: b.other_deduction !== undefined ? Number(b.other_deduction) : item.other_deduction,
      advance_recovery: b.advance_recovery !== undefined ? (b.advance_recovery === null || b.advance_recovery === '' ? null : Number(b.advance_recovery))
        : (item.advance_override ? item.advance_recovery : null),
    };
    const calc = await computeFor(conn, st, item.month, adjust);
    await saveItem(conn, item.run_id, item.staff_id, calc, { note: b.note !== undefined ? String(b.note || '').slice(0, 250) || null : item.note });
    await conn.commit();
    res.json(await runPayload(item.month));
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'PUT /payroll/items');
  } finally { conn.release(); }
});

router.post('/runs/:month/lock', async (req, res) => {
  try {
    const run = await getRun(req.params.month);
    if (!run) throw fail(404, 'Run payroll for this month first');
    await db.query("UPDATE payroll_runs SET status = 'locked', locked_by = ?, locked_at = NOW() WHERE id = ?", [req.user?.id || null, run.id]);
    res.json(await runPayload(req.params.month));
  } catch (err) { sendErr(res, err, 'POST /payroll/lock'); }
});

router.post('/runs/:month/unlock', async (req, res) => {
  try {
    const run = await getRun(req.params.month);
    if (!run) throw fail(404, 'No payroll for this month');
    const [[paid]] = await db.query('SELECT COUNT(*) n FROM payroll_items WHERE run_id = ? AND (paid_amount > 0 OR paid_at IS NOT NULL)', [run.id]);
    if (paid.n) throw fail(409, 'Salary is already paid to some staff this month; it cannot be unlocked');
    await db.query("UPDATE payroll_runs SET status = 'draft', locked_by = NULL, locked_at = NULL WHERE id = ?", [run.id]);
    res.json(await runPayload(req.params.month));
  } catch (err) { sendErr(res, err, 'POST /payroll/unlock'); }
});

// Pay one line (whole remaining amount by default). The first payment also books the advance cut.
router.post('/items/:id(\\d+)/pay', async (req, res) => {
  const conn = await db.getConnection();
  try {
    const id = Number(req.params.id);
    const b = req.body || {};
    await conn.beginTransaction();
    const item = await itemWithRun(conn, id, true);
    if (item.run_status !== 'locked') throw fail(409, 'Lock the month before paying salaries');
    const due = money(Number(item.net_pay) - Number(item.paid_amount));
    const amount = b.amount === undefined || b.amount === '' ? due : money(b.amount);
    const first = !item.paid_at;
    if (amount < 0 || amount > due) throw fail(400, `Amount must be between 0 and ${due}`);
    if (amount === 0 && !(first && due === 0)) throw fail(400, 'Nothing left to pay');
    const date = isDate(b.payment_date) ? b.payment_date : todayLocal();
    const mode = normMode(b.payment_mode);
    const [[st]] = await conn.query('SELECT id, full_name FROM staff WHERE id = ?', [item.staff_id]);
    const label = monthName(item.month);

    let cashId = null;
    let payId = null;
    if (amount > 0) {
      cashId = await addCashEntry(conn, {
        type: 'out', amount, category: 'Staff Salary', date, mode, source: 'payroll', staffId: st.id,
        description: `Salary paid to ${st.full_name} for ${label}`,
      });
    }
    const [sp] = await conn.execute(
      `INSERT INTO staff_payments (staff_id, payment_date, payment_month, days_present, calculated_salary, paid_amount, payment_type, payment_mode, notes, advance_deducted)
       VALUES (?, ?, ?, ?, ?, ?, 'salary', ?, ?, ?)`,
      [st.id, date, item.month, Math.round(Number(item.payable_days)), item.gross, amount, mode, `[payroll] ${label}`, first ? item.advance_recovery : 0]);
    payId = sp.insertId;
    if (amount > 0) {
      await staffLedgerRow(conn, { staffId: st.id, name: st.full_name, date, tag: 'SALARY', description: `Payment - ${st.full_name} (${label})`, credit: amount, cashId, paymentId: payId });
    }
    if (first && Number(item.advance_recovery) > 0) {
      let details = {};
      try { details = JSON.parse(item.details || '{}'); } catch { /* ignore */ }
      for (const a of details.allocation || []) {
        await conn.query('INSERT INTO payroll_advance_recoveries (item_id, advance_id, amount) VALUES (?, ?, ?)', [item.id, a.advance_id, a.amount]);
        await conn.query(
          // MySQL applies SET left to right, so `recovered` below is already the new value
          "UPDATE staff_advances SET recovered = LEAST(amount, recovered + ?), status = IF(recovered >= amount, 'closed', status) WHERE id = ?",
          [a.amount, a.advance_id]);
      }
    }
    await conn.query(
      'UPDATE payroll_items SET paid_amount = paid_amount + ?, paid_at = ?, payment_mode = ?, staff_payment_id = COALESCE(staff_payment_id, ?), cash_ledger_id = COALESCE(cash_ledger_id, ?) WHERE id = ?',
      [amount, date, mode, payId, cashId, item.id]);
    await conn.commit();
    res.json(await runPayload(item.month));
  } catch (err) {
    try { await conn.rollback(); } catch { /* ignore */ }
    sendErr(res, err, 'POST /payroll/items/pay');
  } finally { conn.release(); }
});

// ───── Payslip ─────
async function payslip(id) {
  const item = await itemWithRun(db, id);
  const [[st]] = await db.query('SELECT id, full_name, staff_code, role, mobile_no, date_of_joining FROM staff WHERE id = ?', [item.staff_id]);
  const [rows] = await db.query("SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('business_name','address','phone','gstin')");
  const biz = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
  try { item.details = JSON.parse(item.details || '{}'); } catch { item.details = {}; }
  return {
    business: { name: biz.business_name || BRAND.name, address: biz.address || BRAND.address, phone: biz.phone || BRAND.phone },
    staff: st, item, month_name: monthName(item.month),
  };
}

router.get('/items/:id(\\d+)/payslip', async (req, res) => {
  try { res.json(await payslip(Number(req.params.id))); } catch (err) { sendErr(res, err, 'GET /payroll/payslip'); }
});

router.post('/items/:id(\\d+)/send', async (req, res) => {
  try {
    const p = await payslip(Number(req.params.id));
    const i = p.item;
    if (!p.staff.mobile_no) throw fail(400, 'No mobile number for this staff member');
    const rs = (v) => `₹${Number(v || 0).toLocaleString('en-IN')}`;
    const lines = [
      `*Salary slip - ${p.month_name}*`, `${p.business.name}`, '',
      `Name: ${p.staff.full_name}`,
      `Days paid: ${Number(i.payable_days)} of ${i.days_in_month}`,
      `Present ${Number(i.present)}, half days ${Number(i.half_days)}, absent ${Number(i.absent)}, leave ${Number(i.leave_days)}`,
      Number(i.lop_days) > 0 ? `Unpaid days: ${Number(i.lop_days)}` : null,
      '', `Earned: ${rs(i.earned)}`,
      Number(i.allowance) ? `Allowance: ${rs(i.allowance)}` : null,
      Number(i.ot_amount) ? `Overtime: ${rs(i.ot_amount)}` : null,
      Number(i.bonus) ? `Bonus: ${rs(i.bonus)}` : null,
      Number(i.fixed_deduction) + Number(i.other_deduction) ? `Deductions: -${rs(Number(i.fixed_deduction) + Number(i.other_deduction))}` : null,
      Number(i.advance_recovery) ? `Advance cut: -${rs(i.advance_recovery)}` : null,
      `*Net pay: ${rs(i.net_pay)}*`,
      Number(i.paid_amount) ? `Paid: ${rs(i.paid_amount)}${i.paid_at ? ` on ${String(i.paid_at).slice(0, 10)}` : ''}` : null,
      i.details?.advance_balance ? `Advance left after this month: ${rs(Math.max(0, i.details.advance_balance - i.advance_recovery))}` : null,
    ].filter((l) => l !== null);
    const { sendWhatsAppMessage } = require('../utils/whatsapp');
    const r = await sendWhatsAppMessage(p.staff.mobile_no, lines.join('\n'), { source: 'payslip' });
    res.json({ ...r, text: lines.join('\n') });
  } catch (err) { sendErr(res, err, 'POST /payroll/send'); }
});

// Payments made to one staff member (salary, advances) for the history tab
router.get('/history', async (req, res) => {
  try {
    const params = [];
    let where = '';
    if (req.query.staff_id) { where = 'WHERE sp.staff_id = ?'; params.push(Number(req.query.staff_id) || 0); }
    const [rows] = await db.query(
      `SELECT sp.*, s.full_name AS staff_name FROM staff_payments sp JOIN staff s ON s.id = sp.staff_id ${where}
       ORDER BY sp.payment_date DESC, sp.id DESC LIMIT 300`, params);
    res.json(rows);
  } catch (err) { sendErr(res, err, 'GET /payroll/history'); }
});

module.exports = router;

const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { todayLocal } = require('../utils/dates');
const { addCashEntry } = require('../utils/ledger');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_view_accounts'));

// ───── GET /api/accounts/summary ─────
router.get('/summary', async (req, res) => {
  try {
    const from = req.query.from || todayLocal();
    const to = req.query.to || from;

    // Invoice revenue (with GST)
    const [invoiceRev] = await db.query(
      "SELECT COALESCE(SUM(total_amount), 0) as total FROM invoices WHERE job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1) AND DATE(created_at) BETWEEN ? AND ?",
      [from, to]
    );
    // Non-GST Invoice revenue (no GST)
    const [nonGstInvoiceRev] = await db.query(
      "SELECT COALESCE(SUM(total_amount), 0) as total FROM invoices_non_gst WHERE deleted_at IS NULL AND job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1) AND DATE(created_at) BETWEEN ? AND ?",
      [from, to]
    );
    // Estimate revenue (no GST — total_amount or subtotal)
    const [estimateRev] = await db.query(
      "SELECT COALESCE(SUM(COALESCE(total_amount, subtotal)), 0) as total FROM estimates WHERE (job_card_id IS NULL OR job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1)) AND id NOT IN (SELECT estimate_id FROM estimate_job_mapping) AND NOT EXISTS (SELECT 1 FROM invoices bi WHERE bi.job_card_id = estimates.job_card_id) AND NOT EXISTS (SELECT 1 FROM invoices_non_gst bn WHERE bn.job_card_id = estimates.job_card_id AND bn.deleted_at IS NULL) AND DATE(created_at) BETWEEN ? AND ?",
      [from, to]
    );
    // Product sales revenue
    const [productRev] = await db.query(
      "SELECT COALESCE(SUM(price), 0) as total FROM product_sales WHERE DATE(sale_date) BETWEEN ? AND ?",
      [from, to]
    );
    // Parts sales revenue
    const [partsRev] = await db.query(
      "SELECT COALESCE(SUM(total_amount), 0) as total FROM parts_sales WHERE DATE(sale_date) BETWEEN ? AND ?",
      [from, to]
    );
    // Cash in (other)
    const [cashIn] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'in' AND category NOT LIKE 'Product Sale%' AND category NOT LIKE 'Spare Parts Sale%' AND category NOT LIKE 'Customer Payment%' AND DATE(entry_date) BETWEEN ? AND ?",
      [from, to]
    );
    // Staff payments
    const [staffPay] = await db.query(
      "SELECT COALESCE(SUM(paid_amount), 0) as total FROM staff_payments WHERE payment_type <> 'deduction' AND DATE(payment_date) BETWEEN ? AND ?",
      [from, to]
    );
    // Cash out (other)
    const [cashOut] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'out' AND category NOT IN ('Staff Salary', 'Staff Advance', 'Staff Bonus') AND DATE(entry_date) BETWEEN ? AND ?",
      [from, to]
    );

    // Parts Purchases (restocking cost)
    const [partsPurchases] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'out' AND category = 'Spare Parts Purchase' AND DATE(entry_date) BETWEEN ? AND ?",
      [from, to]
    );

    // Other operating expenses (cash out other than parts purchase and salaries)
    const [otherExpenses] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'out' AND category NOT IN ('Spare Parts Purchase', 'Staff Salary', 'Staff Advance', 'Staff Bonus') AND DATE(entry_date) BETWEEN ? AND ?",
      [from, to]
    );

    // Cumulative outstanding Accounts Receivable (overall up to current date filter)
    const [totalBilledOverall] = await db.query(
      `SELECT (
        (SELECT COALESCE(SUM(total_amount), 0) FROM invoices WHERE job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1) AND DATE(created_at) <= ?) +
        (SELECT COALESCE(SUM(total_amount), 0) FROM invoices_non_gst WHERE deleted_at IS NULL AND job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1) AND DATE(created_at) <= ?) +
        (SELECT COALESCE(SUM(total_amount), 0) FROM estimates WHERE (job_card_id IS NULL OR job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1)) AND id NOT IN (SELECT estimate_id FROM estimate_job_mapping) AND NOT EXISTS (SELECT 1 FROM invoices bi WHERE bi.job_card_id = estimates.job_card_id) AND NOT EXISTS (SELECT 1 FROM invoices_non_gst bn WHERE bn.job_card_id = estimates.job_card_id AND bn.deleted_at IS NULL) AND DATE(created_at) <= ?)
      ) as total`,
      [to, to, to]
    );

    const [totalPaidOverall] = await db.query(
      `SELECT (
        (SELECT COALESCE(SUM(amount), 0) FROM customer_payments WHERE (is_deleted IS NULL OR is_deleted = 0) AND DATE(payment_date) <= ?) +
        (SELECT COALESCE(SUM(amount), 0) FROM advance_payments WHERE DATE(payment_date) <= ?)
      ) as total`,
      [to, to]
    );

    const outstandingReceivable = Math.max(0, parseFloat(totalBilledOverall[0].total) - parseFloat(totalPaidOverall[0].total));

    // Get total discounts given in the period
    const [discounts] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM customer_payments WHERE (is_deleted IS NULL OR is_deleted = 0) AND payment_mode = 'discount' AND DATE(payment_date) BETWEEN ? AND ?",
      [from, to]
    );
    const totalDiscounts = parseFloat(discounts[0].total || 0);

    // Cash Ledger Inflows in the period (Actual cash collected)
    const [totalCashLedgerIn] = await db.query(
      "SELECT COALESCE(SUM(amount), 0) as total FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'in' AND DATE(entry_date) BETWEEN ? AND ?",
      [from, to]
    );

    const oldIncome = {
      invoice_revenue: parseFloat(invoiceRev[0].total),
      estimate_revenue: parseFloat(estimateRev[0].total) + parseFloat(nonGstInvoiceRev[0].total),
      product_revenue: parseFloat(productRev[0].total) + parseFloat(partsRev[0].total),
      cash_in_other: parseFloat(cashIn[0].total),
    };
    oldIncome.total = oldIncome.invoice_revenue + oldIncome.estimate_revenue + oldIncome.product_revenue + oldIncome.cash_in_other - totalDiscounts;

    const oldExpense = {
      staff_payments: parseFloat(staffPay[0].total),
      cash_out_other: parseFloat(cashOut[0].total),
    };
    oldExpense.total = oldExpense.staff_payments + oldExpense.cash_out_other;

    const totalAccrual = parseFloat(invoiceRev[0].total) + parseFloat(nonGstInvoiceRev[0].total) + parseFloat(estimateRev[0].total) + parseFloat(productRev[0].total) + parseFloat(partsRev[0].total) - totalDiscounts;
    const totalExpenses = parseFloat(staffPay[0].total) + parseFloat(partsPurchases[0].total) + parseFloat(otherExpenses[0].total);

    res.json({
      from,
      to,
      income: {
        ...oldIncome,
        non_gst_invoice_revenue: parseFloat(nonGstInvoiceRev[0].total),
        estimate_revenue_only: parseFloat(estimateRev[0].total),
        product_sales_revenue: parseFloat(productRev[0].total),
        parts_sales_revenue: parseFloat(partsRev[0].total),
        total_accrual: totalAccrual,
        total_cash_inflow: parseFloat(totalCashLedgerIn[0].total)
      },
      expense: {
        ...oldExpense,
        parts_purchases: parseFloat(partsPurchases[0].total),
        other_expenses: parseFloat(otherExpenses[0].total),
      },
      net_balance: oldIncome.total - oldExpense.total,
      outstanding_receivable: outstandingReceivable,
      net_profit_accrual: totalAccrual - totalExpenses,
      net_cash_flow: parseFloat(totalCashLedgerIn[0].total) - totalExpenses
    });
  } catch (err) {
    console.error('GET /accounts/summary error:', err);
    res.status(500).json({ error: 'Failed to fetch summary' });
  }
});

// ───── GET /api/accounts/transactions ─────
router.get('/transactions', async (req, res) => {
  try {
    const from = req.query.from || todayLocal();
    const to = req.query.to || from;

    const [rows] = await db.query(
      `(SELECT i.created_at as date,
              CONCAT('Invoice: ', i.invoice_no, ' - ', jc.reg_no, ' (', jc.car_name, ')') COLLATE utf8mb4_general_ci as description,
              i.total_amount as amount, 'invoice' COLLATE utf8mb4_general_ci as type, i.invoice_no COLLATE utf8mb4_general_ci as reference
       FROM invoices i
       JOIN job_cards jc ON i.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND DATE(i.created_at) BETWEEN ? AND ?)
      UNION ALL
      (SELECT i.created_at as date,
              CONCAT('Non-GST Invoice: ', i.invoice_no, ' - ', jc.reg_no, ' (', jc.car_name, ')') COLLATE utf8mb4_general_ci as description,
              i.total_amount as amount, 'invoice' COLLATE utf8mb4_general_ci as type, i.invoice_no COLLATE utf8mb4_general_ci as reference
       FROM invoices_non_gst i
       JOIN job_cards jc ON i.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND i.deleted_at IS NULL AND DATE(i.created_at) BETWEEN ? AND ?)
      UNION ALL
      (SELECT e.created_at as date,
              CONCAT('Estimate: ', e.estimate_no, ' - ', jc.reg_no, ' (', jc.car_name, ')') COLLATE utf8mb4_general_ci as description,
              COALESCE(e.total_amount, e.subtotal) as amount, 'estimate' COLLATE utf8mb4_general_ci as type, e.estimate_no COLLATE utf8mb4_general_ci as reference
       FROM estimates e
       JOIN job_cards jc ON e.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND DATE(e.created_at) BETWEEN ? AND ?)
      UNION ALL
      (SELECT sale_date as date, CONCAT('Product: ', product_name) COLLATE utf8mb4_general_ci as description,
              price as amount, 'product' COLLATE utf8mb4_general_ci as type, CONCAT('#', id) COLLATE utf8mb4_general_ci as reference
       FROM product_sales
       WHERE DATE(sale_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT ps.sale_date as date, CONCAT('Part Sale: ', p.part_name, ' (x', ps.quantity, ')') COLLATE utf8mb4_general_ci as description,
              ps.total_amount as amount, 'product' COLLATE utf8mb4_general_ci as type, p.part_code COLLATE utf8mb4_general_ci as reference
       FROM parts_sales ps
       JOIN parts p ON ps.part_id = p.id
       WHERE DATE(ps.sale_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT entry_date as date, description COLLATE utf8mb4_general_ci as description, amount, 'cash_in' COLLATE utf8mb4_general_ci as type, category COLLATE utf8mb4_general_ci as reference
       FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'in' AND category NOT LIKE 'Product Sale%' AND category NOT LIKE 'Spare Parts Sale%' AND category NOT LIKE 'Customer Payment%' AND DATE(entry_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT entry_date as date, description COLLATE utf8mb4_general_ci as description, amount, 'cash_out' COLLATE utf8mb4_general_ci as type, category COLLATE utf8mb4_general_ci as reference
       FROM cash_ledger WHERE (is_deleted IS NULL OR is_deleted = 0) AND entry_type = 'out' AND category NOT IN ('Staff Salary', 'Staff Advance', 'Staff Bonus') AND DATE(entry_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT sp.payment_date as date, CONCAT('Salary: ', s.full_name, ' - ', sp.payment_month) COLLATE utf8mb4_general_ci as description,
              sp.paid_amount as amount, 'salary' COLLATE utf8mb4_general_ci as type, s.staff_code COLLATE utf8mb4_general_ci as reference
       FROM staff_payments sp JOIN staff s ON sp.staff_id = s.id
       WHERE sp.payment_type <> 'deduction' AND DATE(sp.payment_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT cp.payment_date as date,
              CONCAT('Customer Payment: ', COALESCE(jc.job_no, est.estimate_no), ' - ', COALESCE(jc.reg_no, est.reg_no), ' (', COALESCE(jc.owner_name, est.customer_name), ')') COLLATE utf8mb4_general_ci as description,
              cp.amount, 'income' COLLATE utf8mb4_general_ci as type, cp.payment_mode COLLATE utf8mb4_general_ci as reference
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       WHERE (cp.is_deleted IS NULL OR cp.is_deleted = 0) AND cp.payment_mode != 'discount' AND DATE(cp.payment_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT COALESCE(ap.payment_date, DATE(ap.created_at)) as date,
              CONCAT('Advance Payment: ', jc.job_no, ' - ', jc.reg_no, ' (', jc.owner_name, ')') COLLATE utf8mb4_general_ci as description,
              ap.amount, 'income' COLLATE utf8mb4_general_ci as type, COALESCE(ap.payment_type, 'cash') COLLATE utf8mb4_general_ci as reference
       FROM advance_payments ap
       JOIN job_cards jc ON ap.job_card_id = jc.id
       WHERE DATE(COALESCE(ap.payment_date, ap.created_at)) BETWEEN ? AND ?)
      ORDER BY date DESC`,
      [from, to, from, to, from, to, from, to, from, to, from, to, from, to, from, to, from, to, from, to]
    );

    res.json({ data: rows });
  } catch (err) {
    console.error('GET /accounts/transactions error:', err);
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
});

const RESERVED_SYSTEM_CATEGORIES = ['Product Sale', 'Spare Parts Sale', 'Customer Payment', 'Staff Salary', 'Spare Parts Purchase'];

// ───── GET /api/accounts/categories ─────
router.get('/categories', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT category_name FROM custom_categories ORDER BY category_name ASC');
    const custom = rows.map(r => r.category_name);
    res.json({ custom, reserved: RESERVED_SYSTEM_CATEGORIES });
  } catch (err) {
    console.error('GET /accounts/categories error:', err);
    res.status(500).json({ error: 'Failed to fetch categories' });
  }
});

// ───── POST /api/accounts/categories ─────
router.post('/categories', async (req, res) => {
  try {
    const { category_name } = req.body;
    if (!category_name || !category_name.trim()) {
      return res.status(400).json({ error: 'Category name is required' });
    }

    const trimmed = category_name.trim();
    if (RESERVED_SYSTEM_CATEGORIES.some(r => r.toLowerCase() === trimmed.toLowerCase())) {
      return res.status(400).json({ error: `"${trimmed}" is a reserved system category name.` });
    }

    await db.execute(
      'INSERT INTO custom_categories (category_name) VALUES (?) ON DUPLICATE KEY UPDATE category_name = VALUES(category_name)',
      [trimmed]
    );

    res.json({ message: 'Category saved successfully', category_name: trimmed });
  } catch (err) {
    console.error('POST /accounts/categories error:', err);
    res.status(500).json({ error: 'Failed to save category' });
  }
});

// ───── POST /api/accounts/cash-ledger ─────
router.post('/cash-ledger', async (req, res) => {
  try {
    const { entry_type, amount, category, description, entry_date, payment_mode } = req.body;

    if (!entry_type || !['in', 'out'].includes(entry_type)) {
      return res.status(400).json({ error: 'Entry type must be "in" or "out"' });
    }
    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: 'Amount must be greater than 0' });
    }
    if (!description || !description.trim()) {
      return res.status(400).json({ error: 'Description is required' });
    }

    const id = await addCashEntry(db, {
      type: entry_type, amount, category: category || 'Other', description: description.trim(),
      date: entry_date, mode: payment_mode, source: 'manual', staffId: null,
    });
    res.status(201).json({ id, message: 'Cash entry recorded successfully' });
  } catch (err) {
    console.error('POST /accounts/cash-ledger error:', err);
    res.status(500).json({ error: 'Failed to record cash entry' });
  }
});

// ───── Cash book and UPI & Bank book ─────
// Opening balances are set once (Accounts → Books); everything after comes from the cash ledger.
const LIVE_CASH = '(is_deleted IS NULL OR is_deleted = 0)';
const BOOK_SQL = { cash: "COALESCE(payment_mode, 'cash') = 'cash'", bank: "COALESCE(payment_mode, 'cash') <> 'cash'" };
const isYmd = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;

async function bookBalance(book, beforeDate, s) {
  const params = [];
  let where = `${LIVE_CASH} AND ${BOOK_SQL[book]}`;
  if (s.book_opening_date) { where += ' AND DATE(entry_date) >= ?'; params.push(s.book_opening_date); }
  if (beforeDate) { where += ' AND DATE(entry_date) < ?'; params.push(beforeDate); }
  const [[r]] = await db.query(`SELECT COALESCE(SUM(CASE WHEN entry_type = 'in' THEN amount ELSE -amount END), 0) bal FROM cash_ledger WHERE ${where}`, params);
  return r2(Number(book === 'cash' ? s.book_cash_opening : s.book_bank_opening) + Number(r.bal));
}

router.get('/books', async (req, res) => {
  try {
    const { getSettings } = require('../utils/appSettings');
    const s = await getSettings('book_');
    const book = req.query.book === 'bank' ? 'bank' : 'cash';
    const today = todayLocal();
    let from = isYmd(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
    const to = isYmd(req.query.to) ? req.query.to : today;
    if (s.book_opening_date && from < s.book_opening_date) from = s.book_opening_date;
    const opening = await bookBalance(book, from, s);
    const [rows] = await db.query(
      `SELECT id, entry_type, amount, category, description, entry_date, COALESCE(payment_mode, 'cash') payment_mode, source
       FROM cash_ledger WHERE ${LIVE_CASH} AND ${BOOK_SQL[book]} AND DATE(entry_date) BETWEEN ? AND ? ORDER BY entry_date, id`, [from, to]);
    let bal = opening;
    const entries = rows.map((r) => {
      bal = r2(bal + (r.entry_type === 'in' ? Number(r.amount) : -Number(r.amount)));
      return { ...r, balance: bal };
    });
    const sum = (t) => r2(rows.filter((r) => r.entry_type === t).reduce((a, r) => a + Number(r.amount), 0));
    const modes = {};
    for (const r of rows) {
      const m = (modes[r.payment_mode] ||= { mode: r.payment_mode, in: 0, out: 0 });
      m[r.entry_type] = r2(m[r.entry_type] + Number(r.amount));
    }
    res.json({
      book, from, to, opening, total_in: sum('in'), total_out: sum('out'), closing: bal,
      balances: { cash: await bookBalance('cash', null, s), bank: await bookBalance('bank', null, s) },
      by_mode: Object.values(modes),
      settings: s,
      entries: entries.reverse(),
    });
  } catch (err) {
    console.error('GET /accounts/books error:', err);
    res.status(500).json({ error: 'Failed to load the book' });
  }
});

router.put('/books/settings', async (req, res) => {
  try {
    const { saveSettings, getSettings } = require('../utils/appSettings');
    const b = req.body || {};
    if (b.book_opening_date && !isYmd(b.book_opening_date)) return res.status(400).json({ error: 'Opening date must be YYYY-MM-DD' });
    for (const k of ['book_cash_opening', 'book_bank_opening']) {
      if (b[k] !== undefined && !Number.isFinite(Number(b[k] || 0))) return res.status(400).json({ error: 'Opening balances must be numbers' });
    }
    await saveSettings(b, req.user?.id, 'book_');
    res.json(await getSettings('book_'));
  } catch (err) {
    console.error('PUT /accounts/books/settings error:', err);
    res.status(500).json({ error: 'Failed to save' });
  }
});

// ───── Monthly turnover for a year (with last year to compare) ─────
router.get('/turnover', async (req, res) => {
  try {
    const year = /^\d{4}$/.test(String(req.query.year || '')) ? Number(req.query.year) : Number(todayLocal().slice(0, 4));
    const from = `${year - 1}-01-01`;
    const to = `${year}-12-31`;
    const NOT_DEL_JOB = '(job_card_id IS NULL OR job_card_id NOT IN (SELECT id FROM job_cards WHERE is_deleted = 1))';
    const q = async (sql, params = [from, to]) => {
      const [rows] = await db.query(sql, params);
      return Object.fromEntries(rows.map((r) => [r.m, r]));
    };
    const gst = await q(`SELECT DATE_FORMAT(created_at, '%Y-%m') m, SUM(total_amount) total, SUM(gst_amount) gst, SUM(subtotal) taxable, COUNT(*) n
      FROM invoices WHERE ${NOT_DEL_JOB} AND DATE(created_at) BETWEEN ? AND ? GROUP BY m`);
    const nongst = await q(`SELECT DATE_FORMAT(created_at, '%Y-%m') m, SUM(total_amount) total, COUNT(*) n
      FROM invoices_non_gst WHERE deleted_at IS NULL AND ${NOT_DEL_JOB} AND DATE(created_at) BETWEEN ? AND ? GROUP BY m`);
    const est = await q(`SELECT DATE_FORMAT(created_at, '%Y-%m') m, SUM(COALESCE(total_amount, subtotal)) total, SUM(COALESCE(gst_amount, 0)) gst, COUNT(*) n
      FROM estimates WHERE ${NOT_DEL_JOB} AND id NOT IN (SELECT estimate_id FROM estimate_job_mapping) AND NOT EXISTS (SELECT 1 FROM invoices bi WHERE bi.job_card_id = estimates.job_card_id) AND NOT EXISTS (SELECT 1 FROM invoices_non_gst bn WHERE bn.job_card_id = estimates.job_card_id AND bn.deleted_at IS NULL) AND DATE(created_at) BETWEEN ? AND ? GROUP BY m`);
    const prod = await q(`SELECT DATE_FORMAT(sale_date, '%Y-%m') m, SUM(price) total FROM product_sales WHERE DATE(sale_date) BETWEEN ? AND ? GROUP BY m`);
    const parts = await q(`SELECT DATE_FORMAT(sale_date, '%Y-%m') m, SUM(total_amount) total FROM parts_sales WHERE DATE(sale_date) BETWEEN ? AND ? GROUP BY m`);
    const disc = await q(`SELECT DATE_FORMAT(payment_date, '%Y-%m') m, SUM(amount) total FROM customer_payments
      WHERE (is_deleted IS NULL OR is_deleted = 0) AND payment_mode = 'discount' AND payment_date BETWEEN ? AND ? GROUP BY m`);
    const coll = await q(`SELECT DATE_FORMAT(payment_date, '%Y-%m') m, SUM(amount) total FROM customer_payments
      WHERE (is_deleted IS NULL OR is_deleted = 0) AND payment_mode <> 'discount' AND payment_date BETWEEN ? AND ? GROUP BY m`);
    const adv = await q(`SELECT DATE_FORMAT(COALESCE(payment_date, created_at), '%Y-%m') m, SUM(amount) total FROM advance_payments
      WHERE DATE(COALESCE(payment_date, created_at)) BETWEEN ? AND ? GROUP BY m`);
    const otherIn = await q(`SELECT DATE_FORMAT(entry_date, '%Y-%m') m, SUM(amount) total FROM cash_ledger WHERE ${LIVE_CASH} AND entry_type = 'in'
      AND category NOT LIKE 'Product Sale%' AND category NOT LIKE 'Spare Parts Sale%' AND category NOT LIKE 'Customer Payment%' AND category NOT LIKE 'Advance Payment%'
      AND DATE(entry_date) BETWEEN ? AND ? GROUP BY m`);
    const exp = await q(`SELECT DATE_FORMAT(entry_date, '%Y-%m') m, SUM(amount) total,
        SUM(CASE WHEN category = 'Spare Parts Purchase' THEN amount ELSE 0 END) parts,
        SUM(CASE WHEN category = 'Vendor Payment' THEN amount ELSE 0 END) vendors
      FROM cash_ledger WHERE ${LIVE_CASH} AND entry_type = 'out' AND category NOT IN ('Staff Salary', 'Staff Advance', 'Staff Bonus', 'Advance Payment')
      AND DATE(entry_date) BETWEEN ? AND ? GROUP BY m`);
    const sal = await q(`SELECT DATE_FORMAT(payment_date, '%Y-%m') m, SUM(CASE WHEN payment_type = 'advance' THEN 0 ELSE paid_amount END) total,
        SUM(CASE WHEN payment_type = 'advance' THEN paid_amount ELSE 0 END) advances
      FROM staff_payments WHERE payment_type <> 'deduction' AND payment_date BETWEEN ? AND ? GROUP BY m`);

    const n = (o, m, k = 'total') => r2(o[m]?.[k] || 0);
    const monthRow = (m) => {
      const row = {
        month: m,
        gst_sales: n(gst, m), gst_tax: r2(n(gst, m, 'gst') + n(est, m, 'gst')), non_gst_sales: r2(n(nongst, m) + n(est, m)),
        product_sales: r2(n(prod, m) + n(parts, m)), discounts: n(disc, m), other_income: n(otherIn, m),
        bills: Number(gst[m]?.n || 0) + Number(nongst[m]?.n || 0) + Number(est[m]?.n || 0),
        collected: r2(n(coll, m) + n(adv, m)),
        expenses: n(exp, m), parts_purchases: n(exp, m, 'parts'), vendor_payments: n(exp, m, 'vendors'),
        salaries: n(sal, m), staff_advances: n(sal, m, 'advances'),
      };
      row.turnover = r2(row.gst_sales + row.non_gst_sales + row.product_sales - row.discounts);
      row.turnover_ex_gst = r2(row.turnover - row.gst_tax);
      row.total_out = r2(row.expenses + row.salaries);
      row.profit = r2(row.turnover + row.other_income - row.total_out);
      return row;
    };
    const months = (y) => Array.from({ length: 12 }, (_, i) => monthRow(`${y}-${String(i + 1).padStart(2, '0')}`));
    const cur = months(year);
    const prev = months(year - 1);
    const total = (list) => {
      const t = {};
      for (const k of Object.keys(list[0])) if (k !== 'month') t[k] = r2(list.reduce((s, r) => s + r[k], 0));
      return t;
    };
    const thisMonth = todayLocal().slice(0, 7);
    const active = cur.filter((r) => r.month <= thisMonth);
    res.json({
      year, months: cur, last_year: prev, totals: total(cur), last_year_totals: total(prev),
      avg_monthly_turnover: active.length ? r2(active.reduce((s, r) => s + r.turnover, 0) / active.length) : 0,
      best_month: [...cur].sort((a, b) => b.turnover - a.turnover)[0]?.turnover > 0 ? [...cur].sort((a, b) => b.turnover - a.turnover)[0].month : null,
    });
  } catch (err) {
    console.error('GET /accounts/turnover error:', err);
    res.status(500).json({ error: 'Failed to load turnover' });
  }
});

module.exports = router;

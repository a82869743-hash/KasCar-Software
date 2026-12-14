const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { todayLocal } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_reports'));

// ───── GET /api/reports/cars-earnings?from=&to=[&format=xlsx] ─────
// Cars in / out by type of work, billed, collected by payment mode, dues, day by day, car list.
router.get('/cars-earnings', async (req, res) => {
  try {
    const ymd = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
      && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
    for (const k of ['from', 'to']) {
      if (req.query[k] && !ymd(String(req.query[k]))) return res.status(400).json({ error: `Bad ${k} date: use YYYY-MM-DD` });
    }
    const from = req.query.from ? String(req.query.from) : todayLocal();
    const to = req.query.to ? String(req.query.to) : from;
    if (to < from) return res.status(400).json({ error: 'The end date is before the start date' });
    if ((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000 > 366) {
      return res.status(400).json({ error: 'Pick a range of one year or less' });
    }
    const data = await require('../utils/carsEarnings').report(from, to);
    if (req.query.format !== 'xlsx') return res.json(data);

    const { createExcelResponse } = require('../utils/excel');
    const s = data.summary;
    createExcelResponse(res, `cars-earnings-${from}${to !== from ? `-to-${to}` : ''}.xlsx`, [
      { sheetName: 'Summary', data: [
        { Item: 'From', Value: from }, { Item: 'To', Value: to },
        { Item: 'Cars received', Value: s.cars_in }, { Item: 'Cars delivered', Value: s.cars_out },
        { Item: 'Bills made', Value: s.bills }, { Item: 'Billed (₹)', Value: s.billed }, { Item: 'Average bill (₹)', Value: s.avg_bill },
        { Item: 'Collected from cars (₹)', Value: s.collected_cars }, { Item: 'Counter sales (₹)', Value: s.counter_sales },
        { Item: 'Total collected (₹)', Value: s.collected }, { Item: 'Discounts given (₹)', Value: s.discounts },
        { Item: 'Still due on these bills (₹)', Value: s.due },
      ] },
      { sheetName: 'By type of work', data: data.types.map((t) => ({
        'Type of work': t.label, 'Cars received': t.cars_in, 'Cars delivered': t.cars_out, 'Billed (₹)': t.billed, 'Collected (₹)': t.collected,
      })) },
      { sheetName: 'By payment mode', data: data.modes.map((m) => ({
        Mode: m.label, 'From cars (₹)': m.cars, 'Counter sales (₹)': m.counter, 'Total (₹)': m.total,
      })) },
      { sheetName: 'Day by day', data: data.days.map((d) => ({
        Date: d.date, 'Cars received': d.cars_in, 'Cars delivered': d.cars_out, 'Billed (₹)': d.billed, 'Collected (₹)': d.collected,
      })) },
      { sheetName: 'Cars', data: data.cars.map((c) => ({
        'Job / bill': c.ref, 'Vehicle no': c.reg_no, Car: c.car, Customer: c.customer, 'Type of work': c.types, Status: c.status,
        Received: c.received, Delivered: c.delivered, 'Bill no': c.bill_no, 'Billed (₹)': c.billed,
        'Paid in this period (₹)': c.paid_in_range, 'Still due (₹)': c.due, 'Job value (₹)': c.job_value,
      })) },
    ]);
  } catch (err) {
    console.error('GET /reports/cars-earnings error:', err);
    res.status(500).json({ error: 'Could not make the report' });
  }
});

// ───── GET /api/reports/daily?date= ─────
router.get('/daily', async (req, res) => {
  try {
    const date = req.query.date || todayLocal();

    // Section 1: Invoices (completed jobs with GST)
    const [invoices] = await db.query(
      `SELECT i.invoice_no, jc.job_no, jc.reg_no, jc.car_name,
              i.subtotal, i.gst_percent, i.gst_amount, i.total_amount, i.payment_mode
       FROM invoices i
       JOIN job_cards jc ON i.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND DATE(i.created_at) = ?`, [date]
    );

    // Section 1b: Non-GST Invoices (completed jobs without GST)
    const [nonGstInvoices] = await db.query(
      `SELECT i.invoice_no, jc.job_no, jc.reg_no, jc.car_name,
              i.subtotal, 0.00 as gst_percent, 0.00 as gst_amount, i.total_amount, i.payment_mode
       FROM invoices_non_gst i
       JOIN job_cards jc ON i.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND DATE(i.created_at) = ? AND i.deleted_at IS NULL`, [date]
    );

    const allInvoices = [...invoices, ...nonGstInvoices];

    // Section 2: Estimates (completed jobs without GST)
    const [estimates] = await db.query(
      `SELECT e.estimate_no, jc.job_no, jc.reg_no, jc.car_name,
              COALESCE(e.total_amount, e.subtotal) as subtotal, e.payment_mode
       FROM estimates e
       JOIN job_cards jc ON e.job_card_id = jc.id
       WHERE jc.is_deleted = 0 AND DATE(e.created_at) = ?`, [date]
    );

    // Section 3: Product Sales
    const [products] = await db.query(
      `SELECT product_name, price, customer_name, payment_mode
       FROM product_sales WHERE DATE(sale_date) = ?`, [date]
    );

    // Section 3b: Parts Sales
    const [partsSales] = await db.query(
      `SELECT CONCAT(p.part_name, ' (x', ps.quantity, ')') as product_name,
              ps.total_amount as price,
              ps.customer_name,
              ps.payment_mode
       FROM parts_sales ps
       JOIN parts p ON ps.part_id = p.id
       WHERE DATE(ps.sale_date) = ?`, [date]
    );

    const allProducts = [...products, ...partsSales];

    // Section 4: Cash In (Filter out categories already displayed in other sections: Customer Payment, Product Sale, Spare Parts Sale)
    const [cashIn] = await db.query(
      `SELECT category, description, amount, entry_date 
       FROM cash_ledger 
       WHERE entry_type = 'in' 
         AND category NOT LIKE 'Customer Payment%' 
         AND category NOT LIKE 'Product Sale%' 
         AND category NOT LIKE 'Spare Parts Sale%'
         AND DATE(entry_date) = ?`, [date]
    );

    // Section 5: All Cash Out Expenses (including Staff Salary, Staff Advance, Operating Expenses)
    const [cashOut] = await db.query(
      `SELECT category, description, amount, entry_date 
       FROM cash_ledger 
       WHERE entry_type = 'out' 
         AND DATE(entry_date) = ?`, [date]
    );

    // Section 6: Staff Payments from staff_payments
    const [salaries] = await db.query(
      `SELECT s.full_name, sp.payment_month, sp.paid_amount, sp.payment_mode, sp.payment_type
       FROM staff_payments sp JOIN staff s ON sp.staff_id = s.id WHERE DATE(sp.payment_date) = ?`, [date]
    );

    // Section 6b: Staff Ledger Activity
    const [staffLedgerRows] = await db.query(
      `SELECT staff_name, veh_no, description, credit_amount, debit_amount, entry_date
       FROM staff_ledger WHERE DATE(entry_date) = ?`, [date]
    );

    // Section 7: Attendance
    const [attendance] = await db.query(
      `SELECT s.full_name, a.status FROM attendance a JOIN staff s ON a.staff_id = s.id WHERE a.attendance_date = ?`, [date]
    );

    // Section 8: Customer Payments & Advance Payments Received (Exclude write-off discounts)
    const [customerPayments] = await db.query(
      `SELECT cp.amount, cp.payment_mode, cp.remarks, cp.payment_date,
              COALESCE(jc.job_no, est.estimate_no) as ref_no,
              COALESCE(jc.reg_no, est.reg_no) as reg_no,
              COALESCE(jc.owner_name, est.customer_name) as customer_name
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       WHERE cp.payment_mode != 'discount' AND DATE(cp.payment_date) = ?
       
       UNION ALL

       SELECT ap.amount, COALESCE(ap.payment_type, 'cash') as payment_mode, 'Advance Payment' as remarks, COALESCE(ap.payment_date, DATE(ap.created_at)) as payment_date,
              jc.job_no as ref_no,
              jc.reg_no as reg_no,
              jc.owner_name as customer_name
       FROM advance_payments ap
       JOIN job_cards jc ON ap.job_card_id = jc.id
       WHERE DATE(COALESCE(ap.payment_date, ap.created_at)) = ?`, [date, date]
    );

    // Totals
    const invoiceTotal = allInvoices.reduce((s, r) => s + parseFloat(r.total_amount || 0), 0);
    const estimateTotal = estimates.reduce((s, r) => s + parseFloat(r.subtotal || 0), 0);
    const productTotal = allProducts.reduce((s, r) => s + parseFloat(r.price || 0), 0);
    const cashInTotal = cashIn.reduce((s, r) => s + parseFloat(r.amount || 0), 0);
    const cashOutTotal = cashOut.reduce((s, r) => s + parseFloat(r.amount || 0), 0);
    const salaryTotal = salaries.reduce((s, r) => s + parseFloat(r.paid_amount || 0), 0);
    const customerPaymentTotal = customerPayments.reduce((s, r) => s + parseFloat(r.amount || 0), 0);

    // Income = Billed Product/Parts sales + collected customer payments + other non-sale inflows
    const totalIncome = customerPaymentTotal + productTotal + cashInTotal;
    
    // Total Expense is strictly the total cash out recorded in cash_ledger for complete accuracy
    const totalExpense = cashOutTotal;

    // Calculate automatic opening balance
    const [openingBalRow] = await db.query(
      `SELECT (
        (SELECT COALESCE(SUM(amount), 0) FROM cash_ledger WHERE entry_type = 'in' AND DATE(entry_date) < ?) -
        (SELECT COALESCE(SUM(amount), 0) FROM cash_ledger WHERE entry_type = 'out' AND DATE(entry_date) < ?)
      ) as opening_balance`,
      [date, date]
    );
    const openingBalance = parseFloat(openingBalRow[0].opening_balance || 0);

    res.json({
      date,
      sections: { invoices: allInvoices, estimates, products: allProducts, cashIn, cashOut, salaries, staffLedger: staffLedgerRows, attendance, customerPayments },
      totals: { invoiceTotal, estimateTotal, productTotal, cashInTotal, cashOutTotal, salaryTotal, customerPaymentTotal, totalIncome, totalExpense },
      opening_balance: openingBalance,
      net_balance: totalIncome - totalExpense
    });
  } catch (err) {
    console.error('GET /reports/daily error:', err);
    res.status(500).json({ error: 'Failed to generate report' });
  }
});

module.exports = router;

const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { createExcelResponse } = require('../utils/excel');
const fs = require('fs');
const path = require('path');
const { requireAdmin } = require('../middleware/roles');
const { createFullBackup, backupPath, BACKUP_DIR } = require('../utils/sqlBackup');
const { todayLocal, monthEnd } = require('../utils/dates');
const { requirePerm, hasPerm } = require('../middleware/permissions');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
// Each module's export also needs that module's own permission (e.g. payroll)
router.use(requirePerm('perm_reports'));

// ───── GET /api/exports/job-cards ─────
router.get('/job-cards', async (req, res) => {
  try {
    const from = req.query.from || '2020-01-01';
    const to = req.query.to || '2099-12-31';
    const [rows] = await db.query(
      `SELECT 
          jc.job_no as 'Job No',
          IF(jc.is_quick_job = 1, 'Quick', 'Standard') as 'Type',
          jc.job_date as 'Job Date',
          jc.status as 'Status',
          jc.reg_no as 'Reg No',
          jc.car_name as 'Car Name',
          COALESCE(v.make, jc.vehicle_make, '') as 'Make',
          COALESCE(v.model, jc.vehicle_model, '') as 'Model',
          COALESCE(v.variant, '') as 'Variant',
          COALESCE(v.year, '') as 'Year',
          COALESCE(v.vehicle_color, '') as 'Color',
          COALESCE(v.fuel_type, '') as 'Fuel Type',
          COALESCE(jc.odometer, 0) as 'Odometer (KM)',
          COALESCE(v.vin, '') as 'VIN / Chassis No',
          COALESCE(jc.owner_name, c.customer_name, '') as 'Customer Name',
          COALESCE(jc.mobile_no, c.mobile_no, '') as 'Customer Mobile',
          COALESCE(c.email, '') as 'Customer Email',
          COALESCE(c.address_line, '') as 'Address',
          COALESCE(c.city, '') as 'City',
          COALESCE(c.state, '') as 'State',
          COALESCE(c.pincode, '') as 'Pincode',
          COALESCE(c.gstin, '') as 'Customer GSTIN',
          COALESCE(jc.service_advisor, '') as 'Service Advisor',
          COALESCE(s.full_name, '') as 'Assigned Staff',
          COALESCE(jc.service_type, '') as 'Service Type',
          COALESCE(jc.job_category, '') as 'Job Category',
          COALESCE(jc.insurance_company, '') as 'Insurance Company',
          COALESCE(jc.insurance_claim_no, jc.claim_no, '') as 'Claim No',
          (SELECT GROUP_CONCAT(CONCAT('[', UPPER(item_type), '] ', service_name, ' (x', qty, ' @₹', rate, ')') SEPARATOR '; ') 
           FROM job_card_services WHERE job_card_id = jc.id) as 'Line Items Summary',
          COALESCE((SELECT SUM(amount) FROM job_card_services WHERE job_card_id = jc.id AND (item_type = 'part' OR item_type = 'spare' OR item_type = 'consumable')), 0.00) as 'Parts Subtotal ₹',
          COALESCE((SELECT SUM(amount) FROM job_card_services WHERE job_card_id = jc.id AND item_type = 'labour'), 0.00) as 'Labour Subtotal ₹',
          COALESCE((SELECT SUM(amount) FROM job_card_services WHERE job_card_id = jc.id), 0.00) as 'Subtotal Before Tax ₹',
          COALESCE((SELECT SUM(tax_amount) FROM job_card_services WHERE job_card_id = jc.id), 0.00) as 'GST Amount ₹',
          0.00 as 'Discount Amount ₹',
          COALESCE(jc.final_amount, (SELECT SUM(amount + tax_amount) FROM job_card_services WHERE job_card_id = jc.id), 0.00) as 'Grand Total ₹',
          COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.job_card_id = jc.id AND cp.payment_mode != 'discount'), 0.00) as 'Paid Amount ₹',
          COALESCE(jc.final_amount - (SELECT COALESCE(SUM(cp.amount), 0) FROM customer_payments cp WHERE cp.job_card_id = jc.id AND cp.payment_mode != 'discount'), 0.00) as 'Outstanding Balance ₹',
          IF(COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.job_card_id = jc.id AND cp.payment_mode != 'discount'), 0) >= COALESCE(jc.final_amount, 0) AND jc.final_amount > 0, 'Paid', IF(COALESCE((SELECT SUM(cp.amount) FROM customer_payments cp WHERE cp.job_card_id = jc.id AND cp.payment_mode != 'discount'), 0) > 0, 'Partial', 'Pending')) as 'Payment Status',
          COALESCE(jc.payment_mode, '') as 'Payment Mode',
          jc.created_at as 'Created At',
          jc.closed_at as 'Closed At'
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       WHERE DATE(jc.job_date) BETWEEN ? AND ? AND jc.is_deleted = 0
       ORDER BY jc.job_date DESC`,
      [from, to]
    );
    createExcelResponse(res, `GMS_JobCards_Full_Registry.xlsx`, [
      { sheetName: 'Job Registry Detailed', data: rows.length ? rows : [{ 'No Data': 'No job cards in range' }] }
    ]);
  } catch (err) {
    console.error('GET /exports/job-cards error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/staff-attendance ─────
router.get('/staff-attendance', requirePerm('perm_attendance'), async (req, res) => {
  try {
    const month = req.query.month || (new Date().getMonth() + 1);
    const year = req.query.year || new Date().getFullYear();
    const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
    const endDate = monthEnd(year, month);

    const showSalary = await hasPerm(req, 'perm_payroll');
    const [staffRows] = await db.query(
      `SELECT staff_code as 'Staff Code', full_name as 'Name', role as 'Role',
              mobile_no as 'Mobile', date_of_joining as 'Joining Date',
              ${showSalary ? "monthly_salary as 'Salary'," : ''} IF(is_active, 'Active', 'Inactive') as 'Status'
       FROM staff ORDER BY staff_code`
    );

    const [attRows] = await db.query(
      `SELECT s.full_name as 'Staff', a.attendance_date as 'Date', a.status as 'Status',
              TIME_FORMAT(COALESCE(a.check_in_at, a.check_in_time), '%H:%i') as 'In',
              TIME_FORMAT(COALESCE(a.check_out_at, a.check_out_time), '%H:%i') as 'Out',
              a.late_minutes as 'Late (min)', a.early_minutes as 'Left early (min)',
              a.overtime_minutes as 'Overtime (min)', a.in_distance as 'Check-in distance (m)',
              COALESCE(a.method, '') as 'Marked by', COALESCE(a.note, '') as 'Note'
       FROM attendance a JOIN staff s ON a.staff_id = s.id
       WHERE a.attendance_date BETWEEN ? AND ?
       ORDER BY s.full_name, a.attendance_date`,
      [startDate, endDate]
    );

    createExcelResponse(res, `GMS_StaffAttendance.xlsx`, [
      { sheetName: 'Staff Master', data: staffRows.length ? staffRows : [{ 'No Data': 'No staff' }] },
      { sheetName: 'Attendance', data: attRows.length ? attRows : [{ 'No Data': 'No attendance' }] }
    ]);
  } catch (err) {
    console.error('GET /exports/staff-attendance error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// Date range from the query string, defaulting to this month
function range(q) {
  const today = todayLocal();
  const ok = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? d : null);
  return { from: ok(q.from) || `${today.slice(0, 8)}01`, to: ok(q.to) || today };
}
const sheet = (name, rows, empty) => ({ sheetName: name, data: rows.length ? rows : [{ 'No Data': empty }] });
const MODES = "CASE LOWER(COALESCE(payment_mode,'cash')) WHEN 'cash' THEN 'Cash' WHEN 'upi' THEN 'UPI' WHEN 'card' THEN 'Card' WHEN 'bank' THEN 'Bank' ELSE payment_mode END";

// ───── GET /api/exports/expenses?from&to ─────
router.get('/expenses', requirePerm('perm_expenses'), async (req, res) => {
  try {
    const { from, to } = range(req.query);
    const live = "entry_type = 'out' AND (is_deleted IS NULL OR is_deleted = 0) AND entry_date BETWEEN ? AND ?";
    const [rows] = await db.query(
      `SELECT DATE(entry_date) as 'Date', COALESCE(category, 'Other') as 'Category', description as 'Details',
              ${MODES} as 'Paid by', amount as 'Amount ₹', COALESCE(source, 'manual') as 'Entered from'
       FROM cash_ledger WHERE ${live} ORDER BY entry_date, id`, [from, to]);
    const [byCat] = await db.query(
      `SELECT COALESCE(category, 'Other') as 'Category', COUNT(*) as 'Entries', SUM(amount) as 'Total ₹'
       FROM cash_ledger WHERE ${live} GROUP BY COALESCE(category, 'Other') ORDER BY SUM(amount) DESC`, [from, to]);
    const [byMonth] = await db.query(
      `SELECT DATE_FORMAT(entry_date, '%Y-%m') as 'Month', SUM(amount) as 'Total ₹'
       FROM cash_ledger WHERE ${live} GROUP BY DATE_FORMAT(entry_date, '%Y-%m') ORDER BY 1`, [from, to]);
    createExcelResponse(res, `GMS_Expenses_${from}_${to}.xlsx`, [
      sheet('Expenses', rows, 'No expenses in range'),
      sheet('By category', byCat, 'No expenses in range'),
      sheet('By month', byMonth, 'No expenses in range'),
    ]);
  } catch (err) {
    console.error('GET /exports/expenses error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/payroll?month=YYYY-MM ─────
router.get('/payroll', requirePerm('perm_payroll'), async (req, res) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : todayLocal().slice(0, 7);
    const [items] = await db.query(
      `SELECT s.staff_code as 'Code', s.full_name as 'Staff', r.status as 'Run', i.pay_type as 'Pay type',
              i.monthly_salary as 'Monthly salary ₹', i.present as 'Present', i.half_days as 'Half days',
              i.absent as 'Absent', i.leave_days as 'Leave', i.paid_leave as 'Paid leave', i.late_count as 'Lates',
              i.lop_days as 'Loss-of-pay days', i.payable_days as 'Payable days', i.ot_hours as 'OT hours',
              i.earned as 'Earned ₹', i.allowance as 'Allowance ₹', i.ot_amount as 'Overtime ₹', i.bonus as 'Bonus ₹',
              i.fixed_deduction as 'Fixed deduction ₹', i.other_deduction as 'Other deduction ₹',
              i.advance_recovery as 'Advance recovered ₹', i.net_pay as 'Net pay ₹', i.paid_amount as 'Paid ₹',
              DATE(i.paid_at) as 'Paid on', COALESCE(i.payment_mode, '') as 'Paid by', COALESCE(i.note, '') as 'Note'
       FROM payroll_items i JOIN payroll_runs r ON r.id = i.run_id JOIN staff s ON s.id = i.staff_id
       WHERE r.month = ? ORDER BY s.full_name`, [month]);
    const [advances] = await db.query(
      `SELECT s.full_name as 'Staff', a.given_date as 'Given on', a.amount as 'Amount ₹', a.recovered as 'Recovered ₹',
              a.amount - a.recovered as 'Still owed ₹', a.recovery as 'Recovery', a.installment as 'Per month ₹',
              a.status as 'Status', COALESCE(a.note, '') as 'Note'
       FROM staff_advances a JOIN staff s ON s.id = a.staff_id
       ORDER BY a.status = 'open' DESC, s.full_name, a.given_date`);
    createExcelResponse(res, `GMS_Payroll_${month}.xlsx`, [
      sheet(`Payroll ${month}`, items, 'Payroll not run for this month'),
      sheet('Advances', advances, 'No advances'),
    ]);
  } catch (err) {
    console.error('GET /exports/payroll error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/vendors?from&to ─────
router.get('/vendors', requirePerm('perm_vendors'), async (req, res) => {
  try {
    const { from, to } = range(req.query);
    const [balances] = await db.query(
      `SELECT v.name as 'Vendor', COALESCE(v.phone, '') as 'Phone', COALESCE(v.gstin, '') as 'GSTIN',
              COALESCE(v.category, '') as 'Category', v.opening_balance as 'Opening ₹',
              (SELECT COALESCE(SUM(amount),0) FROM vendor_bills b WHERE b.vendor_id = v.id AND b.is_deleted = 0) as 'Billed ₹',
              (SELECT COALESCE(SUM(amount),0) FROM vendor_payments p WHERE p.vendor_id = v.id AND p.is_deleted = 0) as 'Paid ₹',
              v.opening_balance
                + (SELECT COALESCE(SUM(amount),0) FROM vendor_bills b WHERE b.vendor_id = v.id AND b.is_deleted = 0)
                - (SELECT COALESCE(SUM(amount),0) FROM vendor_payments p WHERE p.vendor_id = v.id AND p.is_deleted = 0) as 'Owed now ₹',
              IF(v.is_active, 'Active', 'Inactive') as 'Status'
       FROM vendors v ORDER BY v.name`);
    const [bills] = await db.query(
      `SELECT b.bill_date as 'Bill date', v.name as 'Vendor', COALESCE(b.bill_no, '') as 'Bill no', b.due_date as 'Due',
              b.amount as 'Amount ₹', b.gst_amount as 'GST in it ₹', COALESCE(b.description, '') as 'Details'
       FROM vendor_bills b JOIN vendors v ON v.id = b.vendor_id
       WHERE b.is_deleted = 0 AND b.bill_date BETWEEN ? AND ? ORDER BY b.bill_date, b.id`, [from, to]);
    const [pays] = await db.query(
      `SELECT p.payment_date as 'Date', v.name as 'Vendor', p.amount as 'Amount ₹', ${MODES.replace(/payment_mode/g, 'p.payment_mode')} as 'Paid by',
              COALESCE(p.reference, '') as 'Reference', COALESCE(b.bill_no, '') as 'Against bill', COALESCE(p.note, '') as 'Note'
       FROM vendor_payments p JOIN vendors v ON v.id = p.vendor_id LEFT JOIN vendor_bills b ON b.id = p.bill_id
       WHERE p.is_deleted = 0 AND p.payment_date BETWEEN ? AND ? ORDER BY p.payment_date, p.id`, [from, to]);
    createExcelResponse(res, `GMS_Vendors_${from}_${to}.xlsx`, [
      sheet('Balances', balances, 'No vendors'),
      sheet('Bills', bills, 'No bills in range'),
      sheet('Payments', pays, 'No payments in range'),
    ]);
  } catch (err) {
    console.error('GET /exports/vendors error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/stock-movements?from&to ─────
router.get('/stock-movements', requirePerm('perm_inventory'), async (req, res) => {
  try {
    const { from, to } = range(req.query);
    const [rows] = await db.query(
      `SELECT DATE(m.created_at) as 'Date', TIME_FORMAT(m.created_at, '%H:%i') as 'Time', p.part_code as 'Part code',
              p.part_name as 'Part', m.move_type as 'Movement', m.qty as 'Qty', m.balance_after as 'Stock after',
              m.unit_cost as 'Unit cost ₹', COALESCE(v.name, '') as 'Supplier', COALESCE(m.bill_no, '') as 'Bill no',
              COALESCE(j.job_no, '') as 'Job card', COALESCE(m.note, '') as 'Note', COALESCE(u.username, '') as 'By'
       FROM stock_movements m JOIN parts p ON p.id = m.part_id
       LEFT JOIN vendors v ON v.id = m.vendor_id LEFT JOIN job_cards j ON j.id = m.job_card_id
       LEFT JOIN admin_users u ON u.id = m.created_by
       WHERE DATE(m.created_at) BETWEEN ? AND ? ORDER BY m.created_at, m.id`, [from, to]);
    createExcelResponse(res, `GMS_StockMovements_${from}_${to}.xlsx`, [sheet('Stock movements', rows, 'No stock changes in range')]);
  } catch (err) {
    console.error('GET /exports/stock-movements error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/leads?from&to ─────
router.get('/leads', requirePerm('perm_leads'), async (req, res) => {
  try {
    const { from, to } = range(req.query);
    const [leads] = await db.query(
      `SELECT DATE(l.created_at) as 'Added on', l.customer_name as 'Name', l.mobile_no as 'Mobile',
              COALESCE(l.car_model, '') as 'Car', COALESCE(l.reg_no, '') as 'Reg no', COALESCE(l.source, '') as 'Source',
              COALESCE(l.service_interest, '') as 'Wants', l.quoted_amount as 'Quoted ₹', l.lead_status as 'Stage',
              l.next_followup_date as 'Next follow-up', DATE(l.last_contact_at) as 'Last contact',
              COALESCE(s.full_name, '') as 'Assigned to', COALESCE(l.lost_reason, '') as 'Lost reason',
              COALESCE(j.job_no, '') as 'Job card', DATE(l.converted_at) as 'Converted on', COALESCE(o.code, o.title, '') as 'Offer',
              COALESCE(l.notes, '') as 'Notes'
       FROM crm_leads l LEFT JOIN staff s ON s.id = l.assigned_staff_id LEFT JOIN job_cards j ON j.id = l.job_card_id
       LEFT JOIN offers o ON o.id = l.offer_id
       WHERE DATE(l.created_at) BETWEEN ? AND ? ORDER BY l.created_at`, [from, to]);
    const [activity] = await db.query(
      `SELECT DATE(f.created_at) as 'Date', l.customer_name as 'Enquiry', l.mobile_no as 'Mobile',
              COALESCE(f.followup_type, '') as 'Type', COALESCE(f.notes, '') as 'Notes', COALESCE(u.username, '') as 'By'
       FROM crm_followups f JOIN crm_leads l ON l.id = f.lead_id LEFT JOIN admin_users u ON u.id = f.created_by
       WHERE DATE(f.created_at) BETWEEN ? AND ? ORDER BY f.created_at`, [from, to]);
    const [offers] = await db.query(
      `SELECT DATE(r.applied_at) as 'Date', o.title as 'Offer', COALESCE(o.code, '') as 'Code', j.job_no as 'Job card',
              COALESCE(r.customer_mobile, '') as 'Mobile', r.base_amount as 'Bill before discount ₹',
              r.discount_amount as 'Discount ₹', r.status as 'Status'
       FROM offer_redemptions r JOIN offers o ON o.id = r.offer_id LEFT JOIN job_cards j ON j.id = r.job_card_id
       WHERE DATE(r.applied_at) BETWEEN ? AND ? ORDER BY r.applied_at`, [from, to]);
    createExcelResponse(res, `GMS_Leads_${from}_${to}.xlsx`, [
      sheet('Enquiries', leads, 'No enquiries in range'),
      sheet('Calls & messages', activity, 'No follow-ups in range'),
      sheet('Offers used', offers, 'No offers used in range'),
    ]);
  } catch (err) {
    console.error('GET /exports/leads error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/parts-inventory ─────
router.get('/parts-inventory', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT part_code as 'Part Code', part_name as 'Name', category as 'Category',
              unit as 'Unit', buying_price as 'Buy Price', selling_price as 'Sell Price',
              stock_qty as 'Stock Qty', low_stock_alert as 'Low Stock Alert'
       FROM parts ORDER BY part_code`
    );
    createExcelResponse(res, `GMS_PartsInventory.xlsx`, [
      { sheetName: 'Parts', data: rows.length ? rows : [{ 'No Data': 'No parts' }] }
    ]);
  } catch (err) {
    console.error('GET /exports/parts-inventory error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/accounts ─────
router.get('/accounts', async (req, res) => {
  try {
    const from = req.query.from || todayLocal();
    const to = req.query.to || from;

    const [rows] = await db.query(
      `(SELECT DATE(closed_at) as 'Date', 'Job Revenue' COLLATE utf8mb4_general_ci as 'Type',
              CONCAT(job_no, ' - ', reg_no) COLLATE utf8mb4_general_ci as 'Description',
              final_amount as 'Amount', job_no COLLATE utf8mb4_general_ci as 'Reference'
       FROM job_cards WHERE status = 'done' AND DATE(closed_at) BETWEEN ? AND ?)
      UNION ALL
      (SELECT DATE(ps.sale_date), 'Parts Sale' COLLATE utf8mb4_general_ci,
              CONCAT(p.part_name, ' x', ps.quantity) COLLATE utf8mb4_general_ci,
              ps.total_amount, p.part_code COLLATE utf8mb4_general_ci
       FROM parts_sales ps JOIN parts p ON ps.part_id = p.id WHERE DATE(ps.sale_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT DATE(entry_date), 'Cash In' COLLATE utf8mb4_general_ci,
              description COLLATE utf8mb4_general_ci, amount,
              category COLLATE utf8mb4_general_ci
       FROM cash_ledger WHERE entry_type = 'in' AND category NOT IN ('Product Sale', 'Spare Parts Sale', 'Customer Payment') AND DATE(entry_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT DATE(entry_date), 'Cash Out' COLLATE utf8mb4_general_ci,
              description COLLATE utf8mb4_general_ci, amount,
              category COLLATE utf8mb4_general_ci
       FROM cash_ledger WHERE entry_type = 'out' AND category != 'Staff Salary' AND DATE(entry_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT DATE(sp.payment_date), 'Staff Payment' COLLATE utf8mb4_general_ci,
              CONCAT(s.full_name, ' - ', sp.payment_month) COLLATE utf8mb4_general_ci,
              sp.paid_amount, s.staff_code COLLATE utf8mb4_general_ci
       FROM staff_payments sp JOIN staff s ON sp.staff_id = s.id WHERE DATE(sp.payment_date) BETWEEN ? AND ?)
      UNION ALL
      (SELECT DATE(cp.payment_date), 'Customer Payment' COLLATE utf8mb4_general_ci,
              CONCAT(COALESCE(jc.job_no, est.estimate_no), ' - ', COALESCE(jc.reg_no, est.reg_no), ' (', COALESCE(jc.owner_name, est.customer_name), ')') COLLATE utf8mb4_general_ci,
              cp.amount, cp.payment_mode COLLATE utf8mb4_general_ci
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       WHERE DATE(cp.payment_date) BETWEEN ? AND ?)
      ORDER BY 1 DESC`,
      [from, to, from, to, from, to, from, to, from, to, from, to]
    );

    createExcelResponse(res, `GMS_Accounts.xlsx`, [
      { sheetName: 'Transactions', data: rows.length ? rows : [{ 'No Data': 'No transactions' }] }
    ]);
  } catch (err) {
    console.error('GET /exports/accounts error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/daily-report ─────
router.get('/daily-report', async (req, res) => {
  try {
    const date = req.query.date || todayLocal();
    const displayDate = date.split('-').reverse().join('-'); // '2026-07-10' -> '10-07-2026'

    // 1. Cash Inflows (mode = 'cash')
    const [custCashIn] = await db.query(
      `SELECT cp.amount, 'CASH' as payment_mode, 
              CONCAT(COALESCE(jc.reg_no, est.reg_no, ''), ' - ', COALESCE(jc.owner_name, est.customer_name, ''), ' (', COALESCE(jc.job_no, est.estimate_no, ''), ')') as description
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       WHERE cp.payment_mode = 'cash' AND DATE(cp.payment_date) = ?`,
      [date]
    );

    const [advCashIn] = await db.query(
      `SELECT ap.amount, 'CASH' as payment_mode,
              CONCAT(jc.reg_no, ' - ', jc.owner_name, ' (Job Card Advance ', jc.job_no, ')') as description
       FROM advance_payments ap
       JOIN job_cards jc ON ap.job_card_id = jc.id
       WHERE ap.payment_type = 'cash' AND DATE(ap.payment_date) = ?`,
      [date]
    );

    const [prodCashIn] = await db.query(
      `SELECT ps.price as amount, 'CASH' as payment_mode,
              CONCAT('Product Sale: ', ps.product_name, ' - ', ps.customer_name) as description
       FROM product_sales ps
       WHERE ps.payment_mode = 'cash' AND DATE(ps.sale_date) = ?`,
      [date]
    );

    const [partCashIn] = await db.query(
      `SELECT ps.total_amount as amount, 'CASH' as payment_mode,
              CONCAT('Parts Counter Sale: ', p.part_name, ' - ', ps.customer_name) as description
       FROM parts_sales ps
       JOIN parts p ON ps.part_id = p.id
       WHERE ps.payment_mode = 'cash' AND DATE(ps.sale_date) = ?`,
      [date]
    );

    const [ledgerCashIn] = await db.query(
      `SELECT cl.amount, 'CASH' as payment_mode, cl.description
       FROM cash_ledger cl
       WHERE cl.entry_type = 'in'
         AND cl.category NOT IN ('Customer Payment', 'Product Sale', 'Spare Parts Sale')
         AND DATE(cl.entry_date) = ?`,
      [date]
    );

    const cashInflows = [
      ...custCashIn,
      ...advCashIn,
      ...prodCashIn,
      ...partCashIn,
      ...ledgerCashIn
    ];

    // 2. Card / cashless inflows (mode != 'cash' and != 'discount')
    const [custCardIn] = await db.query(
      `SELECT cp.amount, UPPER(cp.payment_mode) as payment_mode, 
              CONCAT(COALESCE(jc.reg_no, est.reg_no, ''), ' - ', COALESCE(jc.owner_name, est.customer_name, ''), ' (', COALESCE(jc.job_no, est.estimate_no, ''), ')') as description
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       WHERE cp.payment_mode != 'cash' AND cp.payment_mode != 'discount' AND DATE(cp.payment_date) = ?`,
      [date]
    );

    const [advCardIn] = await db.query(
      `SELECT ap.amount, UPPER(ap.payment_type) as payment_mode,
              CONCAT(jc.reg_no, ' - ', jc.owner_name, ' (Job Card Advance ', jc.job_no, ')') as description
       FROM advance_payments ap
       JOIN job_cards jc ON ap.job_card_id = jc.id
       WHERE ap.payment_type != 'cash' AND DATE(ap.payment_date) = ?`,
      [date]
    );

    const [prodCardIn] = await db.query(
      `SELECT ps.price as amount, UPPER(ps.payment_mode) as payment_mode,
              CONCAT('Product Sale: ', ps.product_name, ' - ', ps.customer_name) as description
       FROM product_sales ps
       WHERE ps.payment_mode != 'cash' AND DATE(ps.sale_date) = ?`,
      [date]
    );

    const [partCardIn] = await db.query(
      `SELECT ps.total_amount as amount, UPPER(ps.payment_mode) as payment_mode,
              CONCAT('Parts Counter Sale: ', p.part_name, ' - ', ps.customer_name) as description
       FROM parts_sales ps
       JOIN parts p ON ps.part_id = p.id
       WHERE ps.payment_mode != 'cash' AND DATE(ps.sale_date) = ?`,
      [date]
    );

    const cashlessInflows = [
      ...custCardIn,
      ...advCardIn,
      ...prodCardIn,
      ...partCardIn
    ];

    // 3. Cash Expenses/Deposit (outflows paid in cash)
    const [salaryCashOut] = await db.query(
      `SELECT sp.paid_amount as amount, 'CASH' as payment_mode,
              CONCAT('Salary: ', s.full_name, ' for ', sp.payment_month) as description,
              s.full_name as person_name
       FROM staff_payments sp
       JOIN staff s ON sp.staff_id = s.id
       WHERE sp.payment_mode = 'cash' AND DATE(sp.payment_date) = ?`,
      [date]
    );

    const [ledgerCashOut] = await db.query(
      `SELECT cl.amount, 'CASH' as payment_mode, cl.description, '—' as person_name
       FROM cash_ledger cl
       WHERE cl.entry_type = 'out'
         AND cl.category != 'Staff Salary'
         AND DATE(cl.entry_date) = ?`,
      [date]
    );

    const cashOutflows = [
      ...salaryCashOut,
      ...ledgerCashOut
    ];

    // 4. Online Outflows (paid online)
    const [salaryOnlineOut] = await db.query(
      `SELECT sp.paid_amount as amount, UPPER(sp.payment_mode) as payment_mode,
              CONCAT('Salary: ', s.full_name, ' for ', sp.payment_month) as description,
              s.full_name as person_name
       FROM staff_payments sp
       JOIN staff s ON sp.staff_id = s.id
       WHERE sp.payment_mode != 'cash' AND DATE(sp.payment_date) = ?`,
      [date]
    );

    const onlineOutflows = [
      ...salaryOnlineOut
    ];

    // 5. Automatic Opening Balance (inflows before qDate minus outflows before qDate)
    const [openingBalRow] = await db.query(
      `SELECT (
        (SELECT COALESCE(SUM(amount), 0) FROM cash_ledger WHERE entry_type = 'in' AND DATE(entry_date) < ?) -
        (SELECT COALESCE(SUM(amount), 0) FROM cash_ledger WHERE entry_type = 'out' AND DATE(entry_date) < ?)
      ) as opening_balance`,
      [date, date]
    );
    const openingBalance = parseFloat(openingBalRow[0].opening_balance || 0);

    // Build side-by-side SheetJS Worksheet
    const XLSX = require('xlsx');
    const wb = XLSX.utils.book_new();
    const ws = {};

    function setCell(r, c, val, isFormula = false) {
      const cellRef = XLSX.utils.encode_cell({ r, c });
      if (isFormula) {
        ws[cellRef] = { t: 'n', f: val };
      } else if (typeof val === 'number') {
        ws[cellRef] = { t: 'n', v: val };
      } else {
        ws[cellRef] = { t: 's', v: String(val) };
      }
    }

    // Set A1 to D1 Header elements
    setCell(0, 0, "Date :");
    setCell(0, 1, displayDate);
    setCell(0, 2, "Today Credit Cash");

    // Set E1 to H1 Header elements
    setCell(0, 4, "Today Expances and Cash Deposit");

    // Row 2 Headers
    setCell(1, 0, "Amount");
    setCell(1, 1, "Payment mode");
    setCell(1, 2, "Description");

    setCell(1, 4, "Amount");
    setCell(1, 5, "Payment mode");
    setCell(1, 6, "Description");
    setCell(1, 7, "Person Name");

    // Populating 10 rows for Credit Cash and 15 rows for Expenses side by side
    // Today Credit Cash occupies rows 3 to 12 (0-indexed 2 to 11)
    // Today Expenses and Cash Deposit occupies rows 3 to 17 (0-indexed 2 to 16)
    for (let i = 0; i < 15; i++) {
      const rowIdx = 2 + i;

      // Left block (Credit Cash - 10 rows)
      if (i < 10) {
        if (i < cashInflows.length) {
          setCell(rowIdx, 0, parseFloat(cashInflows[i].amount));
          setCell(rowIdx, 1, cashInflows[i].payment_mode);
          setCell(rowIdx, 2, cashInflows[i].description);
        } else {
          setCell(rowIdx, 0, 0);
          setCell(rowIdx, 1, "");
          setCell(rowIdx, 2, "");
        }
      }

      // Middle block (Expenses - 15 rows)
      if (i < cashOutflows.length) {
        setCell(rowIdx, 4, parseFloat(cashOutflows[i].amount));
        setCell(rowIdx, 5, cashOutflows[i].payment_mode);
        setCell(rowIdx, 6, cashOutflows[i].description);
        setCell(rowIdx, 7, cashOutflows[i].person_name);
      } else {
        setCell(rowIdx, 4, 0);
        setCell(rowIdx, 5, "");
        setCell(rowIdx, 6, "");
        setCell(rowIdx, 7, "");
      }
    }

    // Row 12 (Excel Row 13): Credit Cash Total
    setCell(12, 0, "SUM(A3:A12)", true);
    setCell(12, 1, "");
    setCell(12, 2, "TOTAL");

    // Row 13 (Excel Row 14): Card Swipe Header
    setCell(13, 0, "");
    setCell(13, 1, "");
    setCell(13, 2, "Today Card Swipe / G-pay / PhonePe");

    // Rows 14 to 23 (Excel Rows 15 to 24): 10 rows for Card cashless Inflows
    for (let i = 0; i < 10; i++) {
      const rowIdx = 14 + i;
      if (i < cashlessInflows.length) {
        setCell(rowIdx, 0, parseFloat(cashlessInflows[i].amount));
        setCell(rowIdx, 1, cashlessInflows[i].payment_mode);
        setCell(rowIdx, 2, cashlessInflows[i].description);
      } else {
        setCell(rowIdx, 0, 0);
        setCell(rowIdx, 1, "");
        setCell(rowIdx, 2, "");
      }
    }

    // Row 24 (Excel Row 25): Cashless Inflows Total
    setCell(24, 0, "SUM(A15:A24)", true);
    setCell(24, 1, "");
    setCell(24, 2, "TOTAL");

    // Row 17 (Excel Row 18): Expenses Total
    setCell(17, 4, "SUM(E3:E17)", true);
    setCell(17, 5, "");
    setCell(17, 6, "TOTAL");
    setCell(17, 7, "");

    // Row 18 (Excel Row 19): Today Online Payment Header
    setCell(18, 4, "");
    setCell(18, 5, "");
    setCell(18, 6, "Today Online Payment");
    setCell(18, 7, "");

    // Rows 19 to 28 (Excel Rows 20 to 29): 10 rows for Online Expenses
    for (let i = 0; i < 10; i++) {
      const rowIdx = 19 + i;
      if (i < onlineOutflows.length) {
        setCell(rowIdx, 4, parseFloat(onlineOutflows[i].amount));
        setCell(rowIdx, 5, onlineOutflows[i].payment_mode);
        setCell(rowIdx, 6, onlineOutflows[i].description);
        setCell(rowIdx, 7, onlineOutflows[i].person_name);
      } else {
        setCell(rowIdx, 4, 0);
        setCell(rowIdx, 5, "");
        setCell(rowIdx, 6, "");
        setCell(rowIdx, 7, "");
      }
    }

    // Row 29 (Excel Row 30): Online Expenses Total
    setCell(29, 4, "SUM(E20:E29)", true);
    setCell(29, 5, "");
    setCell(29, 6, "TOTAL");
    setCell(29, 7, "");

    // Right Block: Denomination Table (Rows 3 to 10, i.e., Excel Rows 4 to 11)
    const denominations = [500, 200, 100, 50, 20, 10, 5];
    for (let i = 0; i < denominations.length; i++) {
      const rowIdx = 3 + i;
      setCell(rowIdx, 9, denominations[i]);
      setCell(rowIdx, 10, 0); // Count starts at 0 for user input
      setCell(rowIdx, 11, `J${rowIdx + 1}*K${rowIdx + 1}`, true); // J_col * K_col
    }

    // Row 10 (Excel Row 11 - Denomination Total)
    setCell(10, 9, "TOTAL");
    setCell(10, 10, "SUM(K4:K10)", true);
    setCell(10, 11, "SUM(L4:L10)", true);

    // Right Block: Financial Summary (Excel Rows 13 to 17)
    // Row 12 (Excel Row 13)
    setCell(12, 9, "OPENING BALANCE");
    setCell(12, 10, openingBalance);

    // Row 13 (Excel Row 14)
    setCell(13, 9, "CREDIT CASH");
    setCell(13, 10, "A13", true);

    // Row 14 (Excel Row 15)
    setCell(14, 9, "TOTAL CREDIT CASH");
    setCell(14, 10, "K13+K14", true);

    // Row 15 (Excel Row 16)
    setCell(15, 9, "EXPANCES");
    setCell(15, 10, "E18", true);

    // Row 16 (Excel Row 17)
    setCell(16, 9, "TODAY TOTAL CASH");
    setCell(16, 10, "K15-K16", true);

    // Setup worksheet columns width, merges and dimensions
    ws['!cols'] = [
      { wch: 10 }, // A: Amount
      { wch: 15 }, // B: Payment Mode
      { wch: 35 }, // C: Description
      { wch: 3 },  // D: Spacing
      { wch: 10 }, // E: Amount
      { wch: 15 }, // F: Payment Mode
      { wch: 35 }, // G: Description
      { wch: 15 }, // H: Person Name
      { wch: 3 },  // I: Spacing
      { wch: 22 }, // J: Title / Denomination
      { wch: 12 }, // K: Count / Value
      { wch: 15 }  // L: Total Value
    ];

    ws['!merges'] = [
      { s: { r: 0, c: 4 }, e: { r: 0, c: 7 } }, // E1:H1 "Today Expances and Cash Deposit"
      { s: { r: 13, c: 1 }, e: { r: 13, c: 2 } }, // B14:C14 "Today Card Swipe / G-pay / PhonePe"
      { s: { r: 18, c: 5 }, e: { r: 18, c: 7 } }  // F19:H19 "Today Online Payment"
    ];

    ws['!ref'] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: 35, c: 11 }
    });

    XLSX.utils.book_append_sheet(wb, ws, "Daily Closing");

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="GMS_DailyReport_${date}.xlsx"`);
    res.send(buffer);
  } catch (err) {
    console.error('GET /exports/daily-report error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ───── GET /api/exports/sql-backup ─────
// Full backup of every table + view. Saved on the server (backend/backups/) AND downloaded.
router.get('/sql-backup', requireAdmin, async (req, res) => {
  try {
    const backup = await createFullBackup({ label: 'manual', user: req.user?.username });
    res.setHeader('X-Backup-Summary', `tables=${backup.tables};rows=${backup.rows}`);
    res.download(backup.path, backup.file);
  } catch (err) {
    console.error('GET /exports/sql-backup error:', err);
    res.status(500).json({ error: 'Failed to generate database SQL backup: ' + err.message });
  }
});

// ───── GET /api/exports/backups — list backups saved on the server ─────
router.get('/backups', requireAdmin, (req, res) => {
  const files = fs.existsSync(BACKUP_DIR)
    ? fs.readdirSync(BACKUP_DIR).filter(f => f.endsWith('.sql')).map(f => {
        const st = fs.statSync(path.join(BACKUP_DIR, f));
        return { file: f, bytes: st.size, created_at: st.mtime };
      }).sort((x, y) => y.created_at - x.created_at)
    : [];
  res.json({ data: files });
});

// ───── GET /api/exports/backups/:file — download one saved backup ─────
router.get('/backups/:file', requireAdmin, (req, res) => {
  const p = backupPath(req.params.file);
  if (!p) return res.status(404).json({ error: 'Backup not found' });
  res.download(p, req.params.file);
});

module.exports = router;


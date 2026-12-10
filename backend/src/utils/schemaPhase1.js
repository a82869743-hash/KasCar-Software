// Phase 1 tables and columns: staff attendance app, payroll, expenses, vendors.
// Runs once at start-up; only adds what is missing, never drops anything.
const db = require('../config/db');

const T = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

async function columns(table) {
  const [rows] = await db.query(
    'SELECT COLUMN_NAME c, COLUMN_TYPE t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table]
  );
  return Object.fromEntries(rows.map((r) => [r.c, r.t]));
}

async function addColumns(table, defs) {
  const have = await columns(table);
  for (const [name, def] of defs) {
    if (!have[name]) await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${name}\` ${def}`);
  }
}

const TABLES = [
  `CREATE TABLE IF NOT EXISTS staff_faces (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_id INT NOT NULL,
    descriptor TEXT NOT NULL,
    photo VARCHAR(255) NULL,
    status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
    reviewed_by INT NULL,
    reviewed_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_faces_staff (staff_id, status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS attendance_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_id INT NOT NULL,
    event ENUM('check_in','check_out') NOT NULL,
    result ENUM('ok','rejected','pending','approved','declined') NOT NULL,
    reason VARCHAR(255) NULL,
    lat DECIMAL(10,7) NULL,
    lng DECIMAL(10,7) NULL,
    accuracy INT NULL,
    distance INT NULL,
    face_distance DECIMAL(5,3) NULL,
    photo VARCHAR(255) NULL,
    device VARCHAR(255) NULL,
    note VARCHAR(255) NULL,
    attendance_id INT NULL,
    event_at DATETIME NOT NULL,
    reviewed_by INT NULL,
    reviewed_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_att_events_staff (staff_id, event_at),
    KEY idx_att_events_result (result)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS attendance_audit (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_id INT NOT NULL,
    attendance_date DATE NOT NULL,
    action VARCHAR(40) NOT NULL,
    before_value TEXT NULL,
    after_value TEXT NULL,
    reason VARCHAR(255) NULL,
    user_id INT NULL,
    user_name VARCHAR(100) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_att_audit (staff_id, attendance_date)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS holidays (
    id INT AUTO_INCREMENT PRIMARY KEY,
    holiday_date DATE NOT NULL,
    name VARCHAR(120) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_holiday_date (holiday_date)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS staff_advances (
    id INT AUTO_INCREMENT PRIMARY KEY,
    staff_id INT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    given_date DATE NOT NULL,
    payment_mode VARCHAR(20) NOT NULL DEFAULT 'cash',
    recovery ENUM('full','monthly') NOT NULL DEFAULT 'full',
    installment DECIMAL(10,2) NOT NULL DEFAULT 0,
    recovered DECIMAL(10,2) NOT NULL DEFAULT 0,
    status ENUM('open','closed') NOT NULL DEFAULT 'open',
    is_opening TINYINT(1) NOT NULL DEFAULT 0,
    note VARCHAR(255) NULL,
    cash_ledger_id INT NULL,
    staff_payment_id INT NULL,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_adv_staff (staff_id, status)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS payroll_runs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    month CHAR(7) NOT NULL,
    status ENUM('draft','locked') NOT NULL DEFAULT 'draft',
    rules TEXT NULL,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    locked_by INT NULL,
    locked_at DATETIME NULL,
    UNIQUE KEY uq_payroll_month (month)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS payroll_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    run_id INT NOT NULL,
    staff_id INT NOT NULL,
    pay_type VARCHAR(10) NOT NULL DEFAULT 'monthly',
    monthly_salary DECIMAL(10,2) NOT NULL DEFAULT 0,
    day_rate DECIMAL(10,2) NOT NULL DEFAULT 0,
    days_in_month INT NOT NULL DEFAULT 0,
    counted_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    present DECIMAL(5,1) NOT NULL DEFAULT 0,
    half_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    absent DECIMAL(5,1) NOT NULL DEFAULT 0,
    leave_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    paid_leave DECIMAL(5,1) NOT NULL DEFAULT 0,
    weekoffs DECIMAL(5,1) NOT NULL DEFAULT 0,
    holidays DECIMAL(5,1) NOT NULL DEFAULT 0,
    extra_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    late_count INT NOT NULL DEFAULT 0,
    late_cut_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    lop_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    payable_days DECIMAL(5,1) NOT NULL DEFAULT 0,
    ot_hours DECIMAL(6,2) NOT NULL DEFAULT 0,
    earned DECIMAL(10,2) NOT NULL DEFAULT 0,
    allowance DECIMAL(10,2) NOT NULL DEFAULT 0,
    ot_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    bonus DECIMAL(10,2) NOT NULL DEFAULT 0,
    fixed_deduction DECIMAL(10,2) NOT NULL DEFAULT 0,
    other_deduction DECIMAL(10,2) NOT NULL DEFAULT 0,
    advance_recovery DECIMAL(10,2) NOT NULL DEFAULT 0,
    advance_override TINYINT(1) NOT NULL DEFAULT 0,
    gross DECIMAL(10,2) NOT NULL DEFAULT 0,
    net_pay DECIMAL(10,2) NOT NULL DEFAULT 0,
    paid_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    paid_at DATE NULL,
    payment_mode VARCHAR(20) NULL,
    staff_payment_id INT NULL,
    cash_ledger_id INT NULL,
    note VARCHAR(255) NULL,
    details TEXT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_payroll_item (run_id, staff_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS payroll_advance_recoveries (
    id INT AUTO_INCREMENT PRIMARY KEY,
    item_id INT NOT NULL,
    advance_id INT NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_par_item (item_id),
    KEY idx_par_adv (advance_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS recurring_expenses (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    category VARCHAR(100) NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    payment_mode VARCHAR(20) NOT NULL DEFAULT 'cash',
    day_of_month INT NOT NULL DEFAULT 1,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    last_posted_month CHAR(7) NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS vendors (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    phone VARCHAR(15) NULL,
    gstin VARCHAR(20) NULL,
    address VARCHAR(255) NULL,
    category VARCHAR(100) NULL,
    opening_balance DECIMAL(12,2) NOT NULL DEFAULT 0,
    notes VARCHAR(255) NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_vendor_name (name)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS vendor_bills (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    bill_no VARCHAR(60) NULL,
    bill_date DATE NOT NULL,
    due_date DATE NULL,
    amount DECIMAL(12,2) NOT NULL,
    gst_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    description VARCHAR(255) NULL,
    is_deleted TINYINT(1) NOT NULL DEFAULT 0,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_vbill_vendor (vendor_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS vendor_payments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    vendor_id INT NOT NULL,
    bill_id INT NULL,
    amount DECIMAL(12,2) NOT NULL,
    payment_date DATE NOT NULL,
    payment_mode VARCHAR(20) NOT NULL DEFAULT 'cash',
    reference VARCHAR(100) NULL,
    note VARCHAR(255) NULL,
    cash_ledger_id INT NULL,
    is_deleted TINYINT(1) NOT NULL DEFAULT 0,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_vpay_vendor (vendor_id),
    KEY idx_vpay_bill (bill_id)
  ) ${T}`,
];

const NEW_PERMS = [
  // new permission <- existing roles start with the value of this permission
  ['perm_attendance', 'perm_settings'],
  ['perm_payroll', 'perm_view_accounts'],
  ['perm_expenses', 'perm_view_accounts'],
  ['perm_vendors', 'perm_view_accounts'],
];

/** Old cash entries carry their mode only in the text ("via UPI", "(Mode: card)", "[UPI] ..."). */
async function backfillCashModes() {
  const [[flag]] = await db.query("SELECT COUNT(*) n FROM settings WHERE setting_key = 'cash_mode_backfilled'");
  if (flag.n) return;
  const { normMode } = require('./ledger');
  // the column defaults to 'cash', so old rows read 'cash' even when the text says UPI
  const [rows] = await db.query("SELECT id, description, payment_mode FROM cash_ledger WHERE payment_mode IS NULL OR payment_mode IN ('', 'cash')");
  let changed = 0;
  for (const r of rows) {
    const d = String(r.description || '');
    const m = d.match(/\(Mode:\s*([^)]+)\)/i) || d.match(/\bvia\s+([A-Za-z ]+?)(?:\s*[-—(]|$)/i) || d.match(/^\[([A-Z ]+)\]/);
    const mode = m ? normMode(m[1]) : 'cash';
    if (mode !== r.payment_mode) {
      await db.query('UPDATE cash_ledger SET payment_mode = ? WHERE id = ?', [mode, r.id]);
      changed += 1;
    }
  }
  await db.query("INSERT INTO settings (setting_key, setting_value) VALUES ('cash_mode_backfilled', ?)", [String(changed)]);
}

async function ensurePhase1Schema() {
  for (const sql of TABLES) await db.query(sql);

  await addColumns('staff', [
    ['pin_hash', 'VARCHAR(100) NULL'],
    ['pin_set_at', 'DATETIME NULL'],
    ['app_enabled', 'TINYINT(1) NOT NULL DEFAULT 1'],
    ['shift_start', 'TIME NULL'],
    ['shift_end', 'TIME NULL'],
    ['weekly_off', 'VARCHAR(20) NULL'],
    ['pay_type', "VARCHAR(10) NOT NULL DEFAULT 'monthly'"],
    ['daily_wage', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
    ['allowance', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
    ['fixed_deduction', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
    ['paid_leaves_per_month', 'DECIMAL(4,1) NOT NULL DEFAULT 0'],
    ['ot_rate_per_hour', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
    ['date_of_leaving', 'DATE NULL'],
  ]);

  await addColumns('attendance', [
    ['check_in_at', 'DATETIME NULL'],
    ['check_out_at', 'DATETIME NULL'],
    ['in_lat', 'DECIMAL(10,7) NULL'],
    ['in_lng', 'DECIMAL(10,7) NULL'],
    ['in_accuracy', 'INT NULL'],
    ['in_distance', 'INT NULL'],
    ['in_photo', 'VARCHAR(255) NULL'],
    ['in_face', 'DECIMAL(5,3) NULL'],
    ['out_lat', 'DECIMAL(10,7) NULL'],
    ['out_lng', 'DECIMAL(10,7) NULL'],
    ['out_accuracy', 'INT NULL'],
    ['out_distance', 'INT NULL'],
    ['out_photo', 'VARCHAR(255) NULL'],
    ['out_face', 'DECIMAL(5,3) NULL'],
    ['method', "VARCHAR(20) NULL"],
    ['late_minutes', 'INT NOT NULL DEFAULT 0'],
    ['early_minutes', 'INT NOT NULL DEFAULT 0'],
    ['overtime_minutes', 'INT NOT NULL DEFAULT 0'],
    ['note', 'VARCHAR(255) NULL'],
    ['marked_by', 'INT NULL'],
  ]);
  // leave as a status (paid or unpaid is decided by the staff member's paid-leave quota)
  const att = await columns('attendance');
  if (att.status && !att.status.includes("'leave'")) {
    await db.query("ALTER TABLE attendance MODIFY status ENUM('present','absent','half','leave') NOT NULL");
  }

  const roleCols = await columns('roles');
  for (const [perm, from] of NEW_PERMS) {
    if (!roleCols[perm]) {
      await db.query(`ALTER TABLE roles ADD COLUMN \`${perm}\` TINYINT(1) NOT NULL DEFAULT 1`);
      if (roleCols[from]) await db.query(`UPDATE roles SET \`${perm}\` = \`${from}\``);
    }
  }

  await backfillCashModes();
}

module.exports = { ensurePhase1Schema };

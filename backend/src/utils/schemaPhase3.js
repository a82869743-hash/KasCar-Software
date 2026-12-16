// Phase 3 tables and columns: leads (enquiries) with follow-ups, offers and their use on job cards.
// Runs once at start-up; only adds what is missing, never drops anything.
// crm_leads and crm_followups already exist and the WhatsApp agent writes to them, so their
// old columns and status values are kept as they are.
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

async function addIndex(table, name, cols) {
  const [idx] = await db.query(`SHOW INDEX FROM \`${table}\` WHERE Key_name = ?`, [name]);
  if (!idx.length) await db.query(`ALTER TABLE \`${table}\` ADD KEY ${name} (${cols})`);
}

const LEAD_STATUSES = ['new', 'contacted', 'quoted', 'scheduled', 'converted', 'lost'];

const TABLES = [
  // Same definitions as the original database, for installs that never had them
  `CREATE TABLE IF NOT EXISTS crm_leads (
    id INT AUTO_INCREMENT PRIMARY KEY,
    customer_name VARCHAR(150) NOT NULL,
    mobile_no VARCHAR(15) NOT NULL,
    reg_no VARCHAR(20) DEFAULT NULL,
    car_model VARCHAR(100) DEFAULT NULL,
    source VARCHAR(50) DEFAULT 'manual',
    lead_status ENUM(${LEAD_STATUSES.map((s) => `'${s}'`).join(',')}) DEFAULT 'new',
    notes TEXT DEFAULT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ${T}`,
  // Lead history: calls, WhatsApp messages, visits, notes, status changes
  `CREATE TABLE IF NOT EXISTS crm_followups (
    id INT AUTO_INCREMENT PRIMARY KEY,
    lead_id INT DEFAULT NULL,
    job_card_id INT DEFAULT NULL,
    followup_date DATE NOT NULL,
    followup_type VARCHAR(50) DEFAULT 'call',
    notes TEXT DEFAULT NULL,
    status ENUM('pending','completed','cancelled') DEFAULT 'pending',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  ) ${T}`,
  // Offers: flat or % off, for a date range, on all work, labour, parts or chosen services
  `CREATE TABLE IF NOT EXISTS offers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(120) NOT NULL,
    code VARCHAR(30) NULL,
    description VARCHAR(500) NULL,
    discount_type VARCHAR(10) NOT NULL DEFAULT 'percent',
    value DECIMAL(10,2) NOT NULL DEFAULT 0,
    max_discount DECIMAL(10,2) NULL,
    min_bill DECIMAL(10,2) NULL,
    applies_to VARCHAR(20) NOT NULL DEFAULT 'all',
    services LONGTEXT NULL,
    valid_from DATE NULL,
    valid_to DATE NULL,
    usage_limit INT NULL,
    per_customer_limit INT NULL,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_offer_code (code)
  ) ${T}`,
  // Each time an offer is put on a job card. One applied offer per job card at a time.
  `CREATE TABLE IF NOT EXISTS offer_redemptions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    offer_id INT NOT NULL,
    job_card_id INT NOT NULL,
    customer_mobile VARCHAR(15) NULL,
    base_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    discount_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
    line_detail LONGTEXT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'applied',
    applied_by INT NULL,
    applied_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    removed_by INT NULL,
    removed_at DATETIME NULL,
    KEY idx_redeem_offer (offer_id),
    KEY idx_redeem_job (job_card_id),
    KEY idx_redeem_mobile (customer_mobile)
  ) ${T}`,
];

async function ensurePhase3Schema() {
  for (const sql of TABLES) await db.query(sql);

  // 'quoted' is new; the WhatsApp agent only uses new / contacted / scheduled
  const leadCols = await columns('crm_leads');
  if (leadCols.lead_status && !leadCols.lead_status.includes("'quoted'")) {
    await db.query(`ALTER TABLE crm_leads MODIFY lead_status ENUM(${LEAD_STATUSES.map((s) => `'${s}'`).join(',')}) DEFAULT 'new'`);
  }
  await addColumns('crm_leads', [
    ['service_interest', 'VARCHAR(150) NULL'],
    ['quoted_amount', 'DECIMAL(10,2) NULL'],
    ['next_followup_date', 'DATE NULL'],
    ['assigned_staff_id', 'INT NULL'],
    ['lost_reason', 'VARCHAR(255) NULL'],
    ['booking_id', 'INT NULL'],
    ['job_card_id', 'INT NULL'],
    ['converted_at', 'DATETIME NULL'],
    ['last_contact_at', 'DATETIME NULL'],
    ['offer_id', 'INT NULL'],
    ['created_by', 'INT NULL'],
  ]);
  await addIndex('crm_leads', 'idx_leads_status', 'lead_status');
  await addIndex('crm_leads', 'idx_leads_followup', 'next_followup_date');
  await addIndex('crm_leads', 'idx_leads_mobile', 'mobile_no');
  await addColumns('crm_followups', [['created_by', 'INT NULL']]);
  await addIndex('crm_followups', 'idx_followup_lead', 'lead_id');

  // Stock taken by each job is tracked so billing twice never takes parts twice.
  // Jobs billed before stock history existed are marked 0 and never adjusted.
  const jobCols = await columns('job_cards');
  if (Object.keys(jobCols).length && !jobCols.stock_synced) {
    await db.query('ALTER TABLE job_cards ADD COLUMN `stock_synced` TINYINT(1) NULL DEFAULT NULL');
    await db.query(`UPDATE job_cards SET stock_synced = 1
      WHERE id IN (SELECT DISTINCT job_card_id FROM stock_movements WHERE job_card_id IS NOT NULL AND move_type IN ('job', 'job_return'))`);
    await db.query(`UPDATE job_cards SET stock_synced = 0 WHERE stock_synced IS NULL AND (
      id IN (SELECT job_card_id FROM invoices) OR
      id IN (SELECT job_card_id FROM invoices_non_gst WHERE deleted_at IS NULL) OR
      id IN (SELECT job_card_id FROM estimates WHERE job_card_id IS NOT NULL))`);
  }

  // Cancelled customer payments are kept here (with the reason) after leaving customer_payments.
  await db.query(`CREATE TABLE IF NOT EXISTS customer_payments_cancelled (
    id INT AUTO_INCREMENT PRIMARY KEY,
    payment_id INT NOT NULL,
    job_card_id INT NULL,
    estimate_id INT NULL,
    staff_id INT NULL,
    amount DECIMAL(10,2) NOT NULL,
    payment_mode VARCHAR(50) NULL,
    payment_date DATE NULL,
    transaction_id VARCHAR(100) NULL,
    remarks TEXT NULL,
    created_by INT NULL,
    created_at DATETIME NULL,
    reason VARCHAR(500) NOT NULL,
    cancelled_by INT NULL,
    cancelled_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_cpc_job (job_card_id),
    KEY idx_cpc_est (estimate_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // Changes made to a job after it was billed
  await db.query(`CREATE TABLE IF NOT EXISTS job_edit_log (
    id INT AUTO_INCREMENT PRIMARY KEY,
    job_card_id INT NOT NULL,
    user_id INT NULL,
    user_name VARCHAR(100) NULL,
    action VARCHAR(50) NOT NULL,
    details TEXT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_jel_job (job_card_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // Pre / post inspections: the customer approves the report (on the WhatsApp link or at the counter)
  if (Object.keys(await columns('job_checklists')).length) {
    await addColumns('job_checklists', [
      ['customer_approved_at', 'DATETIME NULL'],
      ['customer_approved_via', 'VARCHAR(20) NULL'],
    ]);
    await moveToInspectionLists();
  }

  // Staff link: job cards per staff member, and which staff member finished a checklist on the link
  if (Object.keys(await columns('staff')).length) await addColumns('staff', [['app_jobs', 'TINYINT(1) NOT NULL DEFAULT 1']]);
  if (Object.keys(await columns('job_checklists')).length) await addColumns('job_checklists', [['completed_by_staff', 'INT NULL']]);
  // Attendance rules: 50 m from the studio and a 60% face match. Only the old defaults are moved;
  // a value the garage chose itself is kept. Once.
  const [[rulesDone]] = await db.query("SELECT 1 x FROM settings WHERE setting_key = 'att_rules_v2'");
  if (!rulesDone) {
    await db.query("UPDATE settings SET setting_value = '50' WHERE setting_key = 'att_radius_m' AND setting_value = '30'");
    await db.query("UPDATE settings SET setting_value = '0.4' WHERE setting_key = 'att_face_threshold' AND setting_value = '0.5'");
    await db.query("INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('att_rules_v2', '1')");
  }

  // Videos are deleted some days after delivery to save disk; the row stays, marked removed
  if (Object.keys(await columns('job_card_media')).length) await addColumns('job_card_media', [['removed_at', 'DATETIME NULL']]);

  // Approval for invoicing: an admin, manager or accountant checks the post-inspection, then the job can be billed
  await addColumns('job_cards', [
    ['invoice_approved_at', 'DATETIME NULL'],
    ['invoice_approved_by', 'VARCHAR(100) NULL'],
    ['invoice_approval_note', 'VARCHAR(300) NULL'],
    ['invoice_returned_at', 'DATETIME NULL'],
    ['invoice_returned_by', 'VARCHAR(100) NULL'],
    ['invoice_returned_note', 'VARCHAR(300) NULL'],
  ]);

  // Leads page permission: roles that can manage customers start with it
  const roleCols = await columns('roles');
  if (Object.keys(roleCols).length && !roleCols.perm_leads) {
    await db.query('ALTER TABLE roles ADD COLUMN `perm_leads` TINYINT(1) NOT NULL DEFAULT 1');
    if (roleCols.perm_customer) await db.query('UPDATE roles SET perm_leads = perm_customer');
  }
  // Editing job cards (details, services, concerns, deleting) is its own permission.
  // Roles that could create job cards or edit estimates keep it; others (e.g. cashier) start without.
  if (Object.keys(roleCols).length && !roleCols.perm_edit_job_card) {
    await db.query('ALTER TABLE roles ADD COLUMN `perm_edit_job_card` TINYINT(1) NOT NULL DEFAULT 1');
    const from = ['perm_create_job_card', 'perm_edit_estimate'].filter((c) => roleCols[c]);
    if (from.length) await db.query(`UPDATE roles SET perm_edit_job_card = IF(${from.join(' OR ')}, 1, 0)`);
  }

  // Every login role needs a row in roles. A role without one used to get every permission;
  // now it gets none, so give each such role a basic row (job cards, customers, leads) that
  // the admin can widen in Super Admin → Roles.
  if (Object.keys(roleCols).length) {
    const cols = await columns('roles');
    const [missing] = await db.query(
      `SELECT DISTINCT u.role FROM admin_users u LEFT JOIN roles r ON r.role_name = u.role
       WHERE r.id IS NULL AND u.role IS NOT NULL AND u.role <> 'admin'`
    );
    const wanted = new Set(['staff', ...missing.map((m) => m.role)]);
    const perms = Object.keys(cols).filter((c) => c.startsWith('perm_'));
    const basic = new Set(['perm_create_job_card', 'perm_edit_job_card', 'perm_customer', 'perm_leads']);
    for (const role of wanted) {
      const [r] = await db.query(
        `INSERT IGNORE INTO roles (role_name, ${perms.map((c) => '`' + c + '`').join(', ')}) VALUES (?, ${perms.map(() => '?').join(', ')})`,
        [role, ...perms.map((c) => (basic.has(c) ? 1 : 0))]
      );
      if (r.affectedRows) console.log(`Added a basic permission row for role '${role}' (edit it in Super Admin → Roles)`);
    }
  }
  if (Object.keys(roleCols).length && !roleCols.perm_approve_invoice) {
    await db.query('ALTER TABLE roles ADD COLUMN `perm_approve_invoice` TINYINT(1) NOT NULL DEFAULT 0');
    await db.query("UPDATE roles SET perm_approve_invoice = 1 WHERE role_name IN ('admin', 'accountant', 'manager')");
  }
  if (Object.keys(roleCols).length) await addAccountantRole();
  if (Object.keys(roleCols).length) await addManagerRole();
}

// Accountant login: sees money and the Cars & Earnings report, cannot change job cards.
// Added once; if the admin deletes or edits the role later it is left alone.
const ACCOUNTANT_PERMS = ['perm_view_accounts', 'perm_view_payments', 'perm_reports', 'perm_expenses', 'perm_vendors', 'perm_approve_invoice'];
async function addAccountantRole() {
  const [[done]] = await db.query("SELECT 1 x FROM settings WHERE setting_key = 'role_accountant_added'");
  if (done) return;
  const perms = Object.keys(await columns('roles')).filter((c) => c.startsWith('perm_'));
  if (!perms.length) return;
  const [r] = await db.query(
    `INSERT IGNORE INTO roles (role_name, ${perms.map((c) => '`' + c + '`').join(', ')}) VALUES ('accountant', ${perms.map(() => '?').join(', ')})`,
    perms.map((c) => (ACCOUNTANT_PERMS.includes(c) ? 1 : 0))
  );
  if (r.affectedRows) console.log("Added the 'accountant' login role (Cars & Earnings, accounts, payments, expenses, vendors)");
  await db.query("INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('role_accountant_added', '1')");
}

// Manager login: runs the workshop (job cards, customers, stock, attendance, money, reports) and
// approves cars for invoicing. No system settings, payroll or deleting bills. Added once.
const MANAGER_OFF = ['perm_settings', 'perm_payroll', 'perm_delete_invoice'];
async function addManagerRole() {
  const [[done]] = await db.query("SELECT 1 x FROM settings WHERE setting_key = 'role_manager_added'");
  if (done) return;
  const perms = Object.keys(await columns('roles')).filter((c) => c.startsWith('perm_'));
  if (!perms.length) return;
  const [r] = await db.query(
    `INSERT IGNORE INTO roles (role_name, ${perms.map((c) => '`' + c + '`').join(', ')}) VALUES ('manager', ${perms.map(() => '?').join(', ')})`,
    perms.map((c) => (MANAGER_OFF.includes(c) ? 0 : 1))
  );
  if (r.affectedRows) console.log("Added the 'manager' login role (edit it in Super Admin → Roles)");
  await db.query("INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('role_manager_added', '1')");
}

// Arrival and handover lists still on the first default list become the pre- and post-inspection
// lists. A list the garage edited is kept. Old jobs keep their answers (they hold a copy of each label).
async function moveToInspectionLists() {
  const { PRE, POST, OLD_CONDITION, flat } = require('./inspectionItems');
  const oldSig = flat(OLD_CONDITION).join('\n');
  for (const [stage, groups] of [['arrival', PRE], ['handover', POST]]) {
    const [rows] = await db.query(
      'SELECT id, group_name, label FROM checklist_items WHERE stage = ? AND is_active = 1 ORDER BY sort_order, id', [stage]
    );
    if (rows.map((r) => `${r.group_name || ''}|${r.label}`).join('\n') !== oldSig) continue;
    await db.query('UPDATE checklist_items SET is_active = 0 WHERE stage = ? AND is_active = 1', [stage]);
    let sort = 0;
    for (const [group, labels] of Object.entries(groups)) {
      for (const label of labels) {
        sort += 1;
        await db.query('INSERT INTO checklist_items (stage, group_name, label, sort_order) VALUES (?, ?, ?, ?)', [stage, group, label, sort]);
      }
    }
    console.log(`Checklist '${stage}' moved to the new ${stage === 'arrival' ? 'pre' : 'post'}-inspection list`);
  }
}

module.exports = { ensurePhase3Schema, LEAD_STATUSES };

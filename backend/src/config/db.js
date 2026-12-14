const mysql = require('mysql2/promise');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../.env') });

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: parseInt(process.env.DB_PORT || '3306', 10),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'garage_gms',
  waitForConnections: true,
  connectionLimit: 15,
  queueLimit: 0,
  connectTimeout: 20000,
  dateStrings: true,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
});

// Make NOW()/CURDATE() use the business time zone too (see APP_TZ in server.js), so
// dates written by SQL match dates computed in Node. Set DB_TIMEZONE=server to opt out.
function zoneOffset(tz) {
  const d = new Date();
  const local = new Date(d.toLocaleString('en-US', { timeZone: tz }));
  const utc = new Date(d.toLocaleString('en-US', { timeZone: 'UTC' }));
  const mins = Math.round((local - utc) / 60000);
  const sign = mins < 0 ? '-' : '+';
  const a = Math.abs(mins);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}
if (process.env.DB_TIMEZONE !== 'server') {
  let offset = process.env.DB_TIMEZONE;
  if (!offset) {
    try { offset = zoneOffset(process.env.APP_TZ || 'Asia/Kolkata'); } catch { offset = '+05:30'; }
  }
  // pool.on('connection') hands over the callback-style connection
  pool.pool.on('connection', (conn) => {
    conn.query('SET time_zone = ?', [offset], (err) => {
      if (err) console.warn('[db] Could not set session time zone:', err.message);
    });
  });
}

// Resilient startup check with automatic retry
async function initDb(retries = 5, delayMs = 2000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      console.log(`[db] Connecting to MySQL at ${process.env.DB_HOST || '127.0.0.1'}:${process.env.DB_PORT || 3306} (${process.env.DB_NAME || 'garage_gms'})... [Attempt ${attempt}/${retries}]`);
      const conn = await pool.getConnection();
      console.log('✔ MySQL connected to', process.env.DB_NAME || 'garage_gms');

      try {
        const [columns] = await conn.query("SHOW COLUMNS FROM staff LIKE 'admin_user_id'");
        if (columns.length === 0) {
          console.log('Migrating database: Adding admin_user_id to staff table...');
          await conn.query("ALTER TABLE staff ADD COLUMN admin_user_id INT NULL");
          await conn.query("ALTER TABLE staff ADD CONSTRAINT fk_staff_admin_user FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE SET NULL");
          console.log('Database migration complete.');
        }

        // Warranty & maintenance records, one per ended job card
        await conn.query("CREATE TABLE IF NOT EXISTS `job_warranties` ( `id` int(11) NOT NULL AUTO_INCREMENT, `job_card_id` int(11) NOT NULL, `customer_id` int(11) DEFAULT NULL, `reg_no` varchar(20) DEFAULT NULL, `customer_name` varchar(200) DEFAULT NULL, `customer_mobile` varchar(15) DEFAULT NULL, `work_type` varchar(150) DEFAULT NULL, `product_name` varchar(200) DEFAULT NULL, `coverage` varchar(255) DEFAULT NULL, `warranty_months` int(11) NOT NULL DEFAULT 0, `start_date` date NOT NULL, `end_date` date DEFAULT NULL, `warranty_card_no` varchar(100) DEFAULT NULL, `maintenance_interval_months` int(11) NOT NULL DEFAULT 0, `next_visit_date` date DEFAULT NULL, `km_at_next` int(11) DEFAULT NULL, `notes` text DEFAULT NULL, `visit_type` varchar(100) DEFAULT NULL, `wa_sent_at` datetime DEFAULT NULL, `created_by` int(11) DEFAULT NULL, `created_at` datetime DEFAULT current_timestamp(), `updated_at` datetime DEFAULT current_timestamp() ON UPDATE current_timestamp(), PRIMARY KEY (`id`), UNIQUE KEY `uq_warranty_job` (`job_card_id`), KEY `idx_warranty_customer` (`customer_id`), KEY `idx_warranty_end` (`end_date`), CONSTRAINT `fk_warranty_job` FOREIGN KEY (`job_card_id`) REFERENCES `job_cards` (`id`) ON DELETE CASCADE ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;");

        // Numbered client statements (Client Billing page)
        await conn.query("CREATE TABLE IF NOT EXISTS `client_statements` ( `id` int(11) NOT NULL AUTO_INCREMENT, `statement_no` varchar(30) NOT NULL, `client_key` varchar(220) NOT NULL, `customer_id` int(11) DEFAULT NULL, `client_name` varchar(200) DEFAULT NULL, `period_from` date DEFAULT NULL, `period_to` date DEFAULT NULL, `jobs_count` int(11) NOT NULL DEFAULT 0, `total_billed` decimal(12,2) NOT NULL DEFAULT 0.00, `total_paid` decimal(12,2) NOT NULL DEFAULT 0.00, `previous_balance` decimal(12,2) NOT NULL DEFAULT 0.00, `total_due` decimal(12,2) NOT NULL DEFAULT 0.00, `created_by` int(11) DEFAULT NULL, `created_at` datetime DEFAULT current_timestamp(), PRIMARY KEY (`id`), UNIQUE KEY `uq_statement_no` (`statement_no`), KEY `idx_statement_client` (`client_key`) ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;");

        // Columns the code writes that older database files did not have
        const ensureColumn = async (table, column, ddl) => {
          const [c] = await conn.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
          if (c.length === 0) {
            await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
            console.log(`Migrating database: added ${table}.${column}`);
          }
        };
        await ensureColumn('estimates', 'company_name', '`company_name` VARCHAR(200) NULL');
        await ensureColumn('estimates', 'gstin', '`gstin` VARCHAR(20) NULL');
        await ensureColumn('service_reminders', 'warranty_id', '`warranty_id` INT NULL, ADD KEY `idx_svc_rem_warranty` (`warranty_id`)');
        await ensureColumn('job_warranties', 'visit_type', '`visit_type` VARCHAR(100) NULL');
        await ensureColumn('customers', 'billing_cycle', "`billing_cycle` ENUM('per_job','monthly') NOT NULL DEFAULT 'per_job'");
        // Custom roles from Super Admin → Roles can be given to users, so role is free text
        const [roleCol] = await conn.query("SHOW COLUMNS FROM admin_users LIKE 'role'");
        if (roleCol.length && String(roleCol[0].Type).startsWith('enum')) {
          await conn.query("ALTER TABLE admin_users MODIFY `role` VARCHAR(50) NOT NULL DEFAULT 'admin'");
          console.log('Migrating database: admin_users.role is now VARCHAR(50)');
        }
        // Audit actions written by the estimate line-item and estimate delete buttons
        const [act] = await conn.query("SHOW COLUMNS FROM estimate_audit_log LIKE 'action'");
        if (act.length && !String(act[0].Type).includes("'deleted'")) {
          await conn.query("ALTER TABLE estimate_audit_log MODIFY `action` ENUM('created','edited','converted','archived','restored','bulk_archived','item_deleted','deleted') NOT NULL");
          console.log('Migrating database: extended estimate_audit_log.action');
        }

        await conn.query(`
          CREATE TABLE IF NOT EXISTS staff_ledger (
            id INT AUTO_INCREMENT PRIMARY KEY,
            staff_id INT NULL,
            staff_name VARCHAR(150) NOT NULL,
            entry_date DATE NOT NULL,
            veh_no VARCHAR(50) NULL,
            description VARCHAR(255) NOT NULL,
            credit_amount DECIMAL(10,2) DEFAULT 0.00,
            debit_amount DECIMAL(10,2) DEFAULT 0.00,
            is_cash_ledger_synced TINYINT(1) DEFAULT 0,
            cash_ledger_id INT NULL,
            job_card_id INT NULL,
            estimate_id INT NULL,
            payment_id INT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            KEY idx_staff_id (staff_id),
            KEY idx_staff_name (staff_name),
            KEY idx_entry_date (entry_date)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
        `);

        // Fix existing 00:00:00 timestamps in cash_ledger
        try {
          await conn.query("UPDATE cash_ledger SET entry_date = CONCAT(DATE(entry_date), ' ', TIME(created_at)) WHERE TIME(entry_date) = '00:00:00' AND created_at IS NOT NULL");
          await conn.query("UPDATE cash_ledger SET entry_date = NOW() WHERE TIME(entry_date) = '00:00:00'");
        } catch { /* ignore if column missing */ }

        // Auto-correct staff_ledger salary/UPAD entries from debit to credit
        try {
          await conn.query(
            "UPDATE staff_ledger SET credit_amount = debit_amount, debit_amount = 0.00 WHERE (payment_id IS NOT NULL OR description LIKE 'Payment - %' OR veh_no IN ('UPAD', 'SALARY')) AND debit_amount > 0 AND credit_amount = 0"
          );
        } catch { /* ignore */ }
      } catch (err) {
        console.error('Database migration error:', err.message);
      } finally {
        conn.release();
      }
      return; // Successfully connected and initialized
    } catch (err) {
      console.warn(`[db] MySQL connection attempt ${attempt}/${retries} failed (${err.code || err.message}).`);
      if (attempt < retries) {
        console.log(`[db] Retrying in ${delayMs / 1000}s...`);
        await new Promise(r => setTimeout(r, delayMs));
      } else {
        console.error('✖ MySQL connection error after multiple attempts:', err.message);
      }
    }
  }
}

// A bad number in a request (e.g. /job-cards/abc → NaN) must not reach MySQL: mysql2 writes NaN as a bare
// word and the query fails with a 500. NaN / Infinity become NULL, so "WHERE id = ?" finds nothing and the
// route answers "not found" as usual.
function cleanParams(v) {
  if (Array.isArray(v)) return v.map(cleanParams);
  return typeof v === 'number' && !Number.isFinite(v) ? null : v;
}
function guard(target) {
  for (const m of ['query', 'execute']) {
    const orig = target[m].bind(target);
    target[m] = (sql, values, ...rest) => orig(sql, Array.isArray(values) ? cleanParams(values) : values, ...rest);
  }
  return target;
}
guard(pool);
const origGetConnection = pool.getConnection.bind(pool);
pool.getConnection = async (...args) => {
  const conn = await origGetConnection(...args);
  if (!conn.__nanGuard) { guard(conn); conn.__nanGuard = true; }
  return conn;
};

initDb();

// Periodic heartbeat to prevent MySQL wait_timeout drops
setInterval(async () => {
  try {
    await pool.query('SELECT 1');
  } catch {
    // silently catch keep-alive check
  }
}, 30000).unref();

module.exports = pool;

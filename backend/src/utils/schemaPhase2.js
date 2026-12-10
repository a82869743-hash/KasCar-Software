// Phase 2 tables and columns: vehicle checklists, arrival photos and belongings,
// stock movements, wash/detailing package prices.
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
  // Editable lists. stage: arrival / handover (condition items), job_open / job_close (tick items),
  // belongings (suggested items for the belongings list)
  `CREATE TABLE IF NOT EXISTS checklist_items (
    id INT AUTO_INCREMENT PRIMARY KEY,
    stage VARCHAR(20) NOT NULL,
    group_name VARCHAR(60) NULL,
    label VARCHAR(120) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    is_active TINYINT(1) NOT NULL DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_chk_stage (stage)
  ) ${T}`,
  // One row per job and stage. answers = JSON list with a copy of each item's label,
  // so later edits to the lists never change old jobs.
  `CREATE TABLE IF NOT EXISTS job_checklists (
    id INT AUTO_INCREMENT PRIMARY KEY,
    job_card_id INT NOT NULL,
    stage VARCHAR(20) NOT NULL,
    answers LONGTEXT NULL,
    note VARCHAR(500) NULL,
    is_complete TINYINT(1) NOT NULL DEFAULT 0,
    completed_by INT NULL,
    completed_at DATETIME NULL,
    updated_by INT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uq_job_stage (job_card_id, stage)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS job_belongings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    job_card_id INT NOT NULL,
    item VARCHAR(120) NOT NULL,
    qty INT NOT NULL DEFAULT 1,
    note VARCHAR(255) NULL,
    is_returned TINYINT(1) NOT NULL DEFAULT 0,
    returned_at DATETIME NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_belong_job (job_card_id)
  ) ${T}`,
  `CREATE TABLE IF NOT EXISTS stock_movements (
    id INT AUTO_INCREMENT PRIMARY KEY,
    part_id INT NOT NULL,
    move_type VARCHAR(20) NOT NULL,
    qty DECIMAL(10,2) NOT NULL,
    balance_after DECIMAL(10,2) NULL,
    unit_cost DECIMAL(10,2) NULL,
    vendor_id INT NULL,
    vendor_bill_id INT NULL,
    bill_no VARCHAR(60) NULL,
    job_card_id INT NULL,
    note VARCHAR(255) NULL,
    created_by INT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    KEY idx_move_part (part_id),
    KEY idx_move_job (job_card_id),
    KEY idx_move_date (created_at)
  ) ${T}`,
];

const SEED = {
  arrival: {
    Body: ['Front bumper', 'Rear bumper', 'Bonnet', 'Roof', 'Boot / tailgate', 'Left side doors', 'Right side doors', 'Left fender', 'Right fender'],
    'Glass & mirrors': ['Windscreen', 'Rear glass', 'Side mirrors', 'Window glasses'],
    Lights: ['Headlights', 'Tail lights', 'Indicators', 'Fog lamps'],
    Wheels: ['Tyres', 'Alloys / wheel caps', 'Spare wheel'],
    Interior: ['Seats', 'Dashboard', 'Floor mats', 'Roof lining'],
    Working: ['AC', 'Music system', 'Power windows', 'Horn', 'Warning lights on dashboard'],
  },
  job_open: {
    '': ['Customer concerns written down', 'Estimate explained to customer', 'Customer approved the estimate', 'Delivery time told to customer',
      'Fuel level and odometer noted', 'Seat, steering and floor covers put on', 'Valuables shown to customer or handed over'],
  },
  job_close: {
    '': ['All concerns fixed', 'Road test done', 'Old parts shown or returned', 'Fluid levels checked', 'No tools or rags left in the car',
      'Car washed and vacuumed', 'Seat, steering and floor covers removed', 'Bill checked against the estimate'],
  },
  belongings: {
    '': ['Spare wheel', 'Jack and tools', 'RC / insurance papers', 'Music system / stereo', 'Floor mats', 'Mobile charger', 'Umbrella',
      'Sunglasses', 'Car perfume', 'Seat covers', 'Key fob / extra key', 'Parking card / FASTag'],
  },
};
// The handover check uses the same condition items as arrival, so the two can be compared line by line
SEED.handover = SEED.arrival;

async function seedChecklists() {
  const [[n]] = await db.query('SELECT COUNT(*) n FROM checklist_items');
  if (n.n) return;
  for (const [stage, groups] of Object.entries(SEED)) {
    let sort = 0;
    for (const [group, labels] of Object.entries(groups)) {
      for (const label of labels) {
        sort += 1;
        await db.query('INSERT INTO checklist_items (stage, group_name, label, sort_order) VALUES (?, ?, ?, ?)', [stage, group || null, label, sort]);
      }
    }
  }
}

async function ensurePhase2Schema() {
  for (const sql of TABLES) await db.query(sql);
  await seedChecklists();

  await addColumns('job_cards', [
    // 1 for jobs opened after Phase 2: older jobs are never blocked by the new checks
    ['checks_required', 'TINYINT(1) NOT NULL DEFAULT 0'],
    ['checks_waived_by', 'INT NULL'],
    ['checks_waived_reason', 'VARCHAR(255) NULL'],
    ['checks_waived_at', 'DATETIME NULL'],
    ['belongings_saved_at', 'DATETIME NULL'],
    ['belongings_confirmed_at', 'DATETIME NULL'],
    ['belongings_confirmed_via', 'VARCHAR(20) NULL'],
    ['car_size', 'VARCHAR(20) NULL'],
  ]);

  // job_card_media: which required shot a file is (front / back / left / right / walkaround)
  await addColumns('job_card_media', [['slot', 'VARCHAR(20) NULL']]);

  await addColumns('parts', [
    ['barcode', 'VARCHAR(64) NULL'],
    ['rack', 'VARCHAR(40) NULL'],
    ['vendor_id', 'INT NULL'],
  ]);
  const [idx] = await db.query("SHOW INDEX FROM parts WHERE Key_name = 'uq_parts_barcode'");
  if (!idx.length) await db.query('ALTER TABLE parts ADD UNIQUE KEY uq_parts_barcode (barcode)');

  // Wash and detailing packages live in quick_services, with a price per car size
  await addColumns('quick_services', [
    ['category', "VARCHAR(20) NOT NULL DEFAULT 'wash'"],
    ['includes', 'VARCHAR(500) NULL'],
    ['price_hatch', 'DECIMAL(10,2) NULL'],
    ['price_sedan', 'DECIMAL(10,2) NULL'],
    ['price_suv', 'DECIMAL(10,2) NULL'],
    ['price_luxury', 'DECIMAL(10,2) NULL'],
    ['duration_min', 'INT NULL'],
  ]);
}

module.exports = { ensurePhase2Schema, SEED };

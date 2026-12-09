/**
 * Restore a GMS backup made by src/utils/sqlBackup.js.
 *
 *   node restore_backup.js <backup.sql>            → checks the file, shows what's inside
 *   node restore_backup.js <backup.sql> --yes      → REPLACES the current database with the backup
 *
 * Before restoring it takes a fresh backup of the current database
 * (label: before-restore), so a restore can itself be undone.
 * Uses the DB settings from .env (or set DOTENV_CONFIG_PATH=.env.production).
 */
require('dotenv').config({ path: process.env.DOTENV_CONFIG_PATH || require('path').join(__dirname, '.env') });
const fs = require('fs');
const readline = require('readline');
const mysql = require('mysql2/promise');
const { createFullBackup, COMPLETE_MARKER } = require('./src/utils/sqlBackup');

async function main() {
  const file = process.argv[2];
  const confirmed = process.argv.includes('--yes');
  if (!file || !fs.existsSync(file)) {
    console.error('Usage: node restore_backup.js <backup.sql> [--yes]');
    process.exit(1);
  }

  // 1) Verify the file is complete
  const text = fs.readFileSync(file, 'utf8');
  const markerLine = text.trimEnd().split('\n').pop();
  if (!markerLine.startsWith(COMPLETE_MARKER)) {
    console.error('✖ This backup is incomplete or not a GMS backup (no completion marker). Aborting.');
    process.exit(1);
  }
  const header = text.split('\n').slice(0, 5).join('\n');
  const countsLine = text.match(/^-- ROW COUNTS (.*)$/m);
  console.log(header);
  console.log(markerLine);
  if (countsLine) {
    const counts = JSON.parse(countsLine[1]);
    const keyTables = ['estimates', 'estimate_services', 'invoices_non_gst', 'invoices', 'job_cards', 'customer_payments', 'cash_ledger', 'staff_ledger'];
    for (const t of keyTables) if (t in counts) console.log(`   ${t.padEnd(20)} ${counts[t]} rows`);
  }

  if (!confirmed) {
    console.log(`\nFile looks good. Target database: ${process.env.DB_NAME} on ${process.env.DB_HOST}`);
    console.log('Run again with --yes to REPLACE that database with this backup.');
    process.exit(0);
  }

  // 2) Safety backup of the current state
  console.log('\nTaking a safety backup of the current database first...');
  const safety = await createFullBackup({ label: 'before-restore' });
  console.log(`✔ Safety backup: ${safety.path}`);

  // 3) Load the backup, one statement per line
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST, user: process.env.DB_USER, password: process.env.DB_PASS, database: process.env.DB_NAME,
  });
  const rl = readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      if (!line.trim() || line.startsWith('--')) continue;
      await conn.query(line);
      if (++n % 500 === 0) process.stdout.write(`\r   ${n} statements...`);
    }
  } catch (err) {
    console.error(`\n✖ Restore failed at statement ${n + 1}: ${err.message}`);
    console.error(`   Your previous data is in the safety backup: ${safety.path}`);
    process.exit(1);
  }
  await conn.end();
  console.log(`\r✔ Restore complete — ${n} statements applied.`);
  process.exit(0);
}

main().catch((err) => { console.error(err); process.exit(1); });

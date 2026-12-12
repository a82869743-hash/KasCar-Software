// Once a day, a full database backup is saved in backend/backups (label "daily").
// The last 14 daily backups are kept; manual and other backups are never removed here.
// These files stay on the same server: also download one now and then (Exports → SQL backup)
// or turn on cPanel's own backups, so a lost server doesn't lose the data.
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const { createFullBackup, BACKUP_DIR } = require('./sqlBackup');
const { todayLocal } = require('./dates');

const KEEP = 14;
let running = false;

async function dailyBackup() {
  if (running) return { skipped: 'running' };
  const today = todayLocal();
  const lastRun = async () => {
    const [[last]] = await db.query("SELECT setting_value v FROM settings WHERE setting_key = 'auto_backup_last'");
    return last ? last.v : null;
  };
  const before = await lastRun();
  if (before === today) return { skipped: 'done today' };
  if (before === 'off') return { skipped: 'off' };
  // Only one server process backs up at a time; check again once we hold the lock
  const conn = await db.getConnection();
  running = true;
  try {
    const [[lock]] = await conn.query("SELECT GET_LOCK('gms_daily_backup', 0) AS ok");
    if (!lock.ok) return { skipped: 'running elsewhere' };
    try {
      if ((await lastRun()) === today) return { skipped: 'done today' };
      const b = await createFullBackup({ label: 'daily', user: 'system' });
      await db.query(
        "INSERT INTO settings (setting_key, setting_value) VALUES ('auto_backup_last', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [today]);
      const daily = fs.readdirSync(BACKUP_DIR).filter((f) => /^GMS_Backup_.*_daily\.sql$/.test(f)).sort();
      for (const f of daily.slice(0, Math.max(0, daily.length - KEEP))) fs.unlinkSync(path.join(BACKUP_DIR, f));
      console.log(`[backup] daily backup saved: ${b.file}`);
      return { file: b.file };
    } finally {
      await conn.query("SELECT RELEASE_LOCK('gms_daily_backup')");
    }
  } finally {
    running = false;
    conn.release();
  }
}

module.exports = { dailyBackup };

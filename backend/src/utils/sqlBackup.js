/**
 * Full database backup → a single self-contained .sql file.
 *
 * - Every table (structure + all rows) and every view, read inside one
 *   consistent snapshot so the file is a true point-in-time copy.
 * - Rows are streamed to disk, so large tables don't blow up memory.
 * - Binary columns are written as hex, JSON/text fully escaped.
 * - One statement per line, and the file ends with a BACKUP-COMPLETE marker,
 *   so restore_backup.js can verify the file wasn't cut short before loading it.
 *
 * Files are kept in backend/backups/ on the server.
 */
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const BACKUP_DIR = path.join(__dirname, '../../backups');
const COMPLETE_MARKER = '-- GMS-BACKUP-COMPLETE';
const ROWS_PER_INSERT = 200;

function sqlValue(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'boolean') return val ? '1' : '0';
  if (Buffer.isBuffer(val)) return val.length ? `X'${val.toString('hex')}'` : "''";
  if (val instanceof Date) {
    return isNaN(val) ? 'NULL' : `'${val.toISOString().slice(0, 19).replace('T', ' ')}'`;
  }
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  return "'" + str
    .replace(/\\/g, '\\\\')
    .replace(/\0/g, '\\0')
    .replace(/'/g, "\\'")
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\x1a/g, '\\Z') + "'";
}

// SHOW CREATE output spans lines; flatten it so every statement is exactly one line.
const oneLine = (sql) => sql.replace(/\r?\n\s*/g, ' ');

function streamRows(conn, table, onRow) {
  return new Promise((resolve, reject) => {
    conn.connection.query(`SELECT * FROM \`${table}\``)
      .on('error', reject)
      .on('result', (row) => {
        conn.connection.pause();
        Promise.resolve(onRow(row)).then(() => conn.connection.resume(), reject);
      })
      .on('end', resolve);
  });
}

/**
 * Creates a full backup file. Returns { file, path, tables, rows, bytes }.
 * `label` is added to the file name (e.g. 'before-estimate-delete').
 */
async function createFullBackup({ label = 'manual', user = null } = {}) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const file = `GMS_Backup_${stamp}_${label.replace(/[^a-z0-9-]/gi, '')}.sql`;
  const filePath = path.join(BACKUP_DIR, file);
  const tmpPath = filePath + '.partial';

  const out = fs.createWriteStream(tmpPath, { encoding: 'utf8' });
  const write = (s) => new Promise((resolve) => (out.write(s) ? resolve() : out.once('drain', resolve)));

  const conn = await db.getConnection();
  const counts = {};
  let totalRows = 0;
  try {
    // Read TIMESTAMPs in UTC; the file sets the same zone on restore so nothing shifts
    await conn.query("SET time_zone = '+00:00'");
    await conn.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await conn.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');

    const [[{ dbName }]] = await conn.query('SELECT DATABASE() AS dbName');
    const [objects] = await conn.query(
      'SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
      [dbName]
    );
    const tables = objects.filter(o => o.type === 'BASE TABLE').map(o => o.name);
    const views = objects.filter(o => o.type === 'VIEW').map(o => o.name);

    await write(
      `-- GMS — FULL DATABASE BACKUP\n` +
      `-- Created: ${new Date().toISOString()}${user ? ` by ${user}` : ''}\n` +
      `-- Reason: ${label}\n` +
      `-- Source database: ${dbName}\n` +
      `-- Restore with: node restore_backup.js <this file>\n` +
      `SET NAMES utf8mb4;\n` +
      `SET FOREIGN_KEY_CHECKS = 0;\n` +
      `SET UNIQUE_CHECKS = 0;\n` +
      `SET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n` +
      `SET time_zone = '+00:00';\n`
    );

    for (const table of tables) {
      const [[create]] = await conn.query(`SHOW CREATE TABLE \`${table}\``);
      await write(`-- TABLE ${table}\n`);
      await write(`DROP TABLE IF EXISTS \`${table}\`;\n`);
      await write(oneLine(create['Create Table'].replace(/utf8mb4_0900_ai_ci/g, 'utf8mb4_general_ci')) + ';\n');

      let columns = null;
      let batch = [];
      let count = 0;
      const flush = async () => {
        if (!batch.length) return;
        await write(`INSERT INTO \`${table}\` (${columns}) VALUES ${batch.join(', ')};\n`);
        batch = [];
      };
      await streamRows(conn, table, async (row) => {
        if (!columns) columns = Object.keys(row).map(c => `\`${c}\``).join(', ');
        batch.push('(' + Object.values(row).map(sqlValue).join(', ') + ')');
        count++;
        if (batch.length >= ROWS_PER_INSERT) await flush();
      });
      await flush();
      counts[table] = count;
      totalRows += count;
    }

    for (const view of views) {
      const [[create]] = await conn.query(`SHOW CREATE VIEW \`${view}\``);
      const viewSql = create['Create View'].replace(/DEFINER=`[^`]+`@`[^`]+`\s*/, '');
      await write(`-- VIEW ${view}\n`);
      await write(`DROP TABLE IF EXISTS \`${view}\`;\n`);
      await write(`DROP VIEW IF EXISTS \`${view}\`;\n`);
      await write(oneLine(viewSql) + ';\n');
    }

    await conn.query('COMMIT');

    await write(`SET FOREIGN_KEY_CHECKS = 1;\n`);
    await write(`SET UNIQUE_CHECKS = 1;\n`);
    await write(`-- ROW COUNTS ${JSON.stringify(counts)}\n`);
    await write(`${COMPLETE_MARKER} tables=${tables.length} views=${views.length} rows=${totalRows}\n`);
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    fs.renameSync(tmpPath, filePath);

    return { file, path: filePath, tables: tables.length, views: views.length, rows: totalRows, counts, bytes: fs.statSync(filePath).size };
  } catch (err) {
    try { await conn.query('ROLLBACK'); } catch { /* ignore */ }
    out.destroy();
    try { fs.unlinkSync(tmpPath); } catch { /* ignore */ }
    throw err;
  } finally {
    conn.release();
  }
}

function backupPath(file) {
  // Only plain backup file names, never a path
  if (!/^GMS_Backup_[\w-]+\.sql$/.test(file)) return null;
  const p = path.join(BACKUP_DIR, file);
  return fs.existsSync(p) ? p : null;
}

module.exports = { createFullBackup, backupPath, BACKUP_DIR, COMPLETE_MARKER };

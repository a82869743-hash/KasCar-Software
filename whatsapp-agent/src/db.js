import mysql from 'mysql2/promise';
import { config } from './config.js';

export const pool = mysql.createPool({
  ...config.db,
  waitForConnections: true,
  connectionLimit: 5,
  dateStrings: true,
  charset: 'utf8mb4', // emojis in WhatsApp messages
});

// Same as the CRM backend: every connection works in the business time zone, so NOW()/created_at line up.
const DB_TZ = (process.env.DB_TIMEZONE || '+05:30').trim();
if (DB_TZ !== 'server') {
  pool.pool.on('connection', (conn) => {
    conn.query('SET time_zone = ?', [DB_TZ], () => {});
  });
}

export async function q(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

const T = 'DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

/** Agent tables only (CREATE IF NOT EXISTS). CRM tables are read and written, never altered. */
export async function migrate() {
  // v is JSON text (LONGTEXT works on MySQL and MariaDB alike)
  await q(`CREATE TABLE IF NOT EXISTS automation_settings (
    k VARCHAR(64) PRIMARY KEY,
    v LONGTEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_conversations (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    phone VARCHAR(15) NOT NULL UNIQUE,
    jid VARCHAR(80) NULL,
    lead_id INT UNSIGNED NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'active',
    ai_paused_until DATETIME NULL,
    outreach_stage TINYINT NOT NULL DEFAULT 0,
    first_outreach_at DATETIME NULL,
    next_followup_at DATETIME NULL,
    last_inbound_at DATETIME NULL,
    last_outbound_at DATETIME NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (lead_id), INDEX (status)
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_messages (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    conversation_id INT UNSIGNED NOT NULL,
    direction VARCHAR(4) NOT NULL,
    sender VARCHAR(40) NOT NULL,
    body TEXT NOT NULL,
    wa_msg_id VARCHAR(80) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (conversation_id, id)
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS automation_daily (
    day DATE PRIMARY KEY,
    outreach_sent INT NOT NULL DEFAULT 0,
    replies_received INT NOT NULL DEFAULT 0,
    ai_replies INT NOT NULL DEFAULT 0
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS automation_events (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    level VARCHAR(10) NOT NULL,
    type VARCHAR(40) NOT NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (created_at), INDEX (type, created_at)
  ) ${T}`);
  // Alerts for the CRM bell (notifications route reads the unread ones)
  await q(`CREATE TABLE IF NOT EXISTS automation_alerts (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    title VARCHAR(200) NOT NULL,
    body TEXT NULL,
    lead_id INT UNSIGNED NULL,
    is_read TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (is_read, created_at)
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_inbox (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    phone VARCHAR(15) NOT NULL,
    name VARCHAR(120) NULL,
    text TEXT NOT NULL,
    audience VARCHAR(12) NULL,
    customer_id INT UNSIGNED NULL,
    lead_id INT UNSIGNED NULL,
    booking_id INT UNSIGNED NULL,
    category VARCHAR(20) NULL,
    auto_reply TEXT NULL,
    auto_action VARCHAR(60) NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'handled',
    msg_ids VARCHAR(500) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (phone, created_at), INDEX (status, created_at)
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_processed (
    msg_id VARCHAR(80) PRIMARY KEY,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_send_log (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    phone VARCHAR(15) NOT NULL,
    kind VARCHAR(8) NOT NULL,
    wa_msg_id VARCHAR(80) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (phone, kind, created_at), INDEX (kind, created_at)
  ) ${T}`);
  // Campaigns created on the CRM's WhatsApp page
  await q(`CREATE TABLE IF NOT EXISTS wa_campaigns (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    message TEXT NOT NULL,
    audience VARCHAR(255) NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'running',
    recipients INT NOT NULL DEFAULT 0,
    sent_count INT NOT NULL DEFAULT 0,
    failed_count INT NOT NULL DEFAULT 0,
    first_send DATETIME NULL,
    last_send DATETIME NULL,
    created_by VARCHAR(150) NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    completed_at DATETIME NULL
  ) ${T}`);
  await q(`CREATE TABLE IF NOT EXISTS wa_campaign_queue (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    campaign_id INT UNSIGNED NULL,
    phone VARCHAR(15) NOT NULL,
    name VARCHAR(120) NULL,
    message TEXT NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending',
    error VARCHAR(255) NULL,
    wa_msg_id VARCHAR(80) NULL,
    not_before DATETIME NULL,
    sent_at DATETIME NULL,
    sent_text TEXT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    INDEX (status, id), INDEX (campaign_id)
  ) ${T}`);
  const cqCols = (await q("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wa_campaign_queue'")).map((r) => r.c);
  if (!cqCols.includes('layout')) await q('ALTER TABLE wa_campaign_queue ADD COLUMN layout VARCHAR(20) NULL AFTER sent_text');
  await q("DELETE FROM wa_processed WHERE created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)").catch(() => {});
}

export async function logEvent(level, type, message) {
  console[level === 'error' ? 'error' : 'log'](`[automation] ${level} ${type}: ${message}`);
  try {
    await q('INSERT INTO automation_events (level, type, message) VALUES (?, ?, ?)', [level, type, String(message).slice(0, 2000)]);
  } catch {
    /* logging must never crash the service */
  }
}

/** Note on the lead's history (CRM table crm_followups) so staff see what the bot did. */
export async function leadActivity(leadId, action, notes) {
  if (!leadId) return;
  try {
    await q(
      "INSERT INTO crm_followups (lead_id, followup_date, followup_type, notes, status) VALUES (?, CURDATE(), 'whatsapp', ?, 'completed')",
      [leadId, `[${action}] ${String(notes)}`.slice(0, 2000)],
    );
  } catch (e) {
    console.error('[automation] crm_followups insert failed:', e.message);
  }
}

/** Alert for the CRM bell (admins see it under notifications and on the WhatsApp page). */
export async function notifyManagers(title, body, leadId = null) {
  try {
    await q('INSERT INTO automation_alerts (title, body, lead_id) VALUES (?, ?, ?)', [
      String(title).slice(0, 200), body ? String(body).slice(0, 1000) : null, leadId,
    ]);
  } catch (e) {
    console.error('[automation] alert failed:', e.message);
  }
}

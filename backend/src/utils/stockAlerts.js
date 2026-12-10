// Once a day (after 9:30 am garage time) send the owner a WhatsApp list of parts that are low on stock.
const db = require('../config/db');
const { getSettings, bool } = require('./appSettings');
const { todayLocal, nowLocalDateTime } = require('./dates');

const CHECK_EVERY_MS = 30 * 60 * 1000;
const SEND_AFTER = '09:30';

function lowStockText(rows) {
  const lines = rows.slice(0, 40).map((p) => `• ${p.part_name} (${p.part_code}): ${Number(p.stock_qty)} ${p.unit || 'pc'} left, alert at ${Number(p.low_stock_alert)}`);
  const more = rows.length > 40 ? `\n…and ${rows.length - 40} more` : '';
  return `Low stock today (${rows.length} part${rows.length === 1 ? '' : 's'}):\n${lines.join('\n')}${more}\n\nOrder these before they run out.`;
}

async function sendLowStockAlert({ force = false } = {}) {
  const s = await getSettings('inv_');
  if (!s.inv_alert_mobile) return { skipped: 'no mobile' };
  if (!force && !bool(s.inv_alert_enabled)) return { skipped: 'off' };
  const today = todayLocal();
  if (!force) {
    if (nowLocalDateTime().slice(11, 16) < SEND_AFTER) return { skipped: 'too early' };
    const [[last]] = await db.query("SELECT setting_value v FROM settings WHERE setting_key = 'inv_alert_last_sent'");
    if (last && last.v === today) return { skipped: 'already sent today' };
  }
  const [rows] = await db.query(
    'SELECT part_code, part_name, unit, stock_qty, low_stock_alert FROM parts WHERE stock_qty <= low_stock_alert ORDER BY stock_qty ASC, part_name');
  await db.query(
    "INSERT INTO settings (setting_key, setting_value) VALUES ('inv_alert_last_sent', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [today]);
  if (!rows.length) return { skipped: 'nothing low' };
  const { sendWhatsAppMessage } = require('./whatsapp');
  const r = await sendWhatsAppMessage(s.inv_alert_mobile, lowStockText(rows), { source: 'stock_alert' });
  return { sent: !!r.success, count: rows.length, fallbackUrl: r.fallbackUrl || null };
}

function startStockAlerts() {
  const run = () => sendLowStockAlert().catch((err) => {
    if (err.code !== 'ER_NO_SUCH_TABLE') console.error('Low-stock alert failed:', err.message);
  });
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, CHECK_EVERY_MS).unref();
}

module.exports = { sendLowStockAlert, startStockAlerts, lowStockText };

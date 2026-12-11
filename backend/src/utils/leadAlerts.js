// Once a day (after 9:30 am garage time) send the owner a WhatsApp list of enquiries to follow up today.
const db = require('../config/db');
const { getSettings, bool } = require('./appSettings');
const { todayLocal, nowLocalDateTime } = require('./dates');
const { OPEN_STATUSES } = require('./leads');

const CHECK_EVERY_MS = 30 * 60 * 1000;
const SEND_AFTER = '09:30';

function leadAlertText(rows, today) {
  const late = rows.filter((r) => String(r.next_followup_date).slice(0, 10) < today).length;
  const lines = rows.slice(0, 30).map((l) => {
    const d = String(l.next_followup_date).slice(0, 10);
    const what = [l.car_model, l.service_interest].filter(Boolean).join(', ');
    return `• ${l.customer_name} ${l.mobile_no}${what ? ` (${what})` : ''}${d < today ? ` - late since ${d}` : ''}`;
  });
  const more = rows.length > 30 ? `\n…and ${rows.length - 30} more` : '';
  return `Enquiries to follow up today: ${rows.length}${late ? ` (${late} late)` : ''}\n${lines.join('\n')}${more}\n\nOpen the Leads page to call them and note what they said.`;
}

async function sendLeadAlert({ force = false } = {}) {
  const s = await getSettings('lead_');
  if (!s.lead_alert_mobile) return { skipped: 'no mobile' };
  if (!force && !bool(s.lead_alert_enabled)) return { skipped: 'off' };
  const today = todayLocal();
  if (!force) {
    if (nowLocalDateTime().slice(11, 16) < SEND_AFTER) return { skipped: 'too early' };
    const [[last]] = await db.query("SELECT setting_value v FROM settings WHERE setting_key = 'lead_alert_last_sent'");
    if (last && last.v === today) return { skipped: 'already sent today' };
  }
  const [rows] = await db.query(
    `SELECT customer_name, mobile_no, car_model, service_interest, next_followup_date FROM crm_leads
     WHERE lead_status IN (?) AND next_followup_date <= ? ORDER BY next_followup_date, id`, [OPEN_STATUSES, today]);
  await db.query(
    "INSERT INTO settings (setting_key, setting_value) VALUES ('lead_alert_last_sent', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)", [today]);
  if (!rows.length) return { skipped: 'nothing due' };
  const { sendWhatsAppMessage } = require('./whatsapp');
  const r = await sendWhatsAppMessage(s.lead_alert_mobile, leadAlertText(rows, today), { source: 'lead_alert' });
  return { sent: !!r.success, count: rows.length, fallbackUrl: r.fallbackUrl || null };
}

function startLeadAlerts() {
  const run = () => sendLeadAlert().catch((err) => {
    if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_FIELD_ERROR') console.error('Lead follow-up alert failed:', err.message);
  });
  setTimeout(run, 90 * 1000).unref();
  setInterval(run, CHECK_EVERY_MS).unref();
}

module.exports = { sendLeadAlert, startLeadAlerts, leadAlertText };

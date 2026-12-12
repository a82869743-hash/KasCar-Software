/**
 * Sends due service / maintenance reminders on WhatsApp automatically.
 *
 * Runs when the WhatsApp agent (Baileys) is set up and "Auto-send maintenance reminders" is on
 * (WhatsApp page), or when the WhatsApp Cloud API is configured AND WHATSAPP_ENABLED=true.
 * Picks reminders due in the last 7 days (so a sleeping or restarted server doesn't skip them,
 * and an old backlog is never blasted out), not done, not yet sent, with WhatsApp chosen.
 * Each reminder is marked sent (wp_sent_at) so it goes out once.
 */
const db = require('../config/db');
const { sendWhatsAppMessage, buildReminderMessage } = require('./whatsapp');
const { agentConfigured } = require('./automation');

const CHECK_EVERY_MS = 60 * 60 * 1000; // hourly

async function autoRemindersOn() {
  if (agentConfigured()) {
    const [rows] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'wa_auto_reminders'");
    return !rows.length || rows[0].setting_value !== 'false';
  }
  const cloud = !!(process.env.WA_PHONE_NUMBER_ID && process.env.WA_ACCESS_TOKEN);
  return cloud && process.env.WHATSAPP_ENABLED === 'true';
}

async function sendDueReminders() {
  if (!(await autoRemindersOn())) return { skipped: true };
  // Only one server process sends at a time
  const [[lock]] = await db.query("SELECT GET_LOCK('gms_reminder_sender', 0) AS ok");
  if (!lock.ok) return { skipped: true };
  let sent = 0, failed = 0;
  try {
    const [due] = await db.query(
      `SELECT * FROM service_reminders
       WHERE is_done = 0 AND wp_sent_at IS NULL AND customer_mobile IS NOT NULL AND customer_mobile <> ''
         AND reminder_date BETWEEN DATE_SUB(CURDATE(), INTERVAL 7 DAY) AND CURDATE()
         AND FIND_IN_SET('whatsapp', REPLACE(COALESCE(notify_via, 'whatsapp'), ' ', '')) > 0
       ORDER BY reminder_date, id LIMIT 200`
    );
    for (const r of due) {
      const result = await sendWhatsAppMessage(r.customer_mobile, buildReminderMessage(r), { source: 'service_reminder' });
      if (result.success) {
        await db.execute('UPDATE service_reminders SET wp_sent_at = NOW() WHERE id = ?', [r.id]);
        sent++;
      } else {
        failed++;
      }
    }
  } finally {
    await db.query("SELECT RELEASE_LOCK('gms_reminder_sender')");
  }
  if (sent || failed) console.log(`[reminders] WhatsApp sent: ${sent}, failed: ${failed}`);
  return { sent, failed };
}

function startReminderSender() {
  const run = () => sendDueReminders().catch(err => console.error('[reminders] send error:', err.message));
  setTimeout(run, 30 * 1000).unref();
  setInterval(run, CHECK_EVERY_MS).unref();
}

module.exports = { sendDueReminders, startReminderSender };

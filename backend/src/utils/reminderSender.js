/**
 * Sends due service / maintenance reminders on WhatsApp automatically.
 *
 * Runs only when the WhatsApp Cloud API is configured AND WHATSAPP_ENABLED=true.
 * Picks reminders due today or yesterday (so a server restart doesn't skip a day, and an
 * old backlog is never blasted out), not done, not yet sent, with WhatsApp chosen.
 * Each reminder is marked sent (wp_sent_at) so it goes out once.
 */
const db = require('../config/db');
const { sendWhatsAppMessage, buildReminderMessage, isWaConfigured } = require('./whatsapp');

const CHECK_EVERY_MS = 60 * 60 * 1000; // hourly

async function sendDueReminders() {
  if (!isWaConfigured() || process.env.WHATSAPP_ENABLED !== 'true') return { skipped: true };
  // Only one server process sends at a time
  const [[lock]] = await db.query("SELECT GET_LOCK('gms_reminder_sender', 0) AS ok");
  if (!lock.ok) return { skipped: true };
  let sent = 0, failed = 0;
  try {
    const [due] = await db.query(
      `SELECT * FROM service_reminders
       WHERE is_done = 0 AND wp_sent_at IS NULL AND customer_mobile IS NOT NULL AND customer_mobile <> ''
         AND reminder_date BETWEEN DATE_SUB(CURDATE(), INTERVAL 1 DAY) AND CURDATE()
         AND FIND_IN_SET('whatsapp', REPLACE(COALESCE(notify_via, 'whatsapp'), ' ', '')) > 0
       ORDER BY reminder_date, id LIMIT 200`
    );
    for (const r of due) {
      const result = await sendWhatsAppMessage(r.customer_mobile, buildReminderMessage(r));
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

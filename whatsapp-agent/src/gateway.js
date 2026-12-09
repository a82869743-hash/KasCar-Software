// Messages that other systems (e.g. the CRM backend or a website form) send through the CRM's single
// WhatsApp connection. Every message is saved first, so nothing is lost while WhatsApp is disconnected:
// it is sent as soon as the connection is back.
import { logEvent, notifyManagers, q } from './db.js';
import { getOrCreateConversation, saveMessage } from './inbox.js';
import { NotConnectedError, enqueue, marketingBlock, newChatsLimited } from './queue.js';
import { getSettings } from './settings.js';
import { inServiceHours, inWorkingHours, isValidIndianMobile, normalizePhone } from './safety.js';
import { SPEED, lookup, wa } from './whatsapp.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SPEED));
let heldAlerted = null;

const MAX_DOC_BYTES = 8 * 1024 * 1024;
const MAX_ATTEMPTS = 5;
const PER_NUMBER_PER_DAY = 3;
let flushing = false;

export async function migrate() {
  await q(`CREATE TABLE IF NOT EXISTS wa_outbox (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    source VARCHAR(40) NOT NULL,
    phone VARCHAR(15) NOT NULL,
    text TEXT NULL,
    doc MEDIUMBLOB NULL,
    doc_name VARCHAR(200) NULL,
    doc_mime VARCHAR(100) NULL,
    status ENUM('pending','sent','failed') NOT NULL DEFAULT 'pending',
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    last_error VARCHAR(255) NULL,
    wa_msg_id VARCHAR(100) NULL,
    alerted TINYINT(1) NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMP NULL,
    INDEX idx_wa_outbox_status (status, id)
  ) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  // CRM text messages: promotional ones wait for working hours (not_before)
  const cols = (await q("SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wa_outbox'")).map((r) => r.c);
  if (!cols.includes('not_before')) await q('ALTER TABLE wa_outbox ADD COLUMN not_before DATETIME NULL AFTER alerted');
  if (!cols.includes('promo')) await q('ALTER TABLE wa_outbox ADD COLUMN promo TINYINT(1) NOT NULL DEFAULT 0 AFTER not_before');
}

// ---- CRM messages (lead welcome, follow-ups, car ready, invoices...) ----
// These used to need MSG91. Promotional ones (lead/birthday/marketing) only go out in working hours,
// respect the per-customer marketing limits and expire if WhatsApp stays unlinked; service ones
// (car received / ready / completed, reminders, bills) go out right away, except at night
// (outside service hours they wait until the morning).
const PROMO_SOURCES = new Set(['lead_welcome', 'lead_followup', 'birthday_wish', 'marketing']);
const LEAD_SOURCES = new Set(['lead_welcome', 'lead_followup']);
const EXPIRE_HOURS = { promo: 24, service: 72 };
let lastWaitingAlert = 0;

/** Seconds until the next minute allowed for this kind of message (0 = now). */
export function secondsToWindow(s, from = new Date(), promo = true) {
  const ok = promo ? inWorkingHours : inServiceHours;
  for (let m = 0; m <= 8 * 24 * 60; m += 5) {
    if (ok(s, new Date(from.getTime() + m * 60000))) return m * 60;
  }
  return 0;
}

export async function queueText({ phone, text, source = 'crm' }) {
  const p = normalizePhone(phone);
  if (!isValidIndianMobile(p)) throw Object.assign(new Error('invalid phone number'), { status: 400 });
  const body = String(text || '').trim().slice(0, 3000);
  if (!body) throw Object.assign(new Error('message is empty'), { status: 400 });
  const src = String(source || 'crm').slice(0, 40);
  if ((await q("SELECT id FROM wa_conversations WHERE phone = ? AND status = 'opted_out' LIMIT 1", [p])).length) {
    return { status: 'skipped', reason: 'customer opted out of WhatsApp' };
  }
  const s = await getSettings();
  if (LEAD_SOURCES.has(src) && s.outreach_enabled) {
    return { status: 'skipped', reason: 'AI outreach already messages new leads' };
  }
  const dup = await q(
    "SELECT id FROM wa_outbox WHERE phone = ? AND source = ? AND text = ? AND status <> 'failed' AND created_at > DATE_SUB(NOW(), INTERVAL 20 HOUR) LIMIT 1",
    [p, src, body],
  );
  if (dup.length) return { id: dup[0].id, status: 'duplicate' };
  const promo = PROMO_SOURCES.has(src);
  const wait = secondsToWindow(s, new Date(), promo);
  const r = await q(
    'INSERT INTO wa_outbox (source, phone, text, promo, not_before) VALUES (?, ?, ?, ?, IF(? > 0, DATE_ADD(NOW(), INTERVAL ? SECOND), NULL))',
    [src, p, body, promo ? 1 : 0, wait, wait],
  );
  flush().catch((e) => logEvent('error', 'wa_outbox', e.message));
  return { id: r.insertId, status: 'queued', send_after_seconds: wait };
}

/** Old CRM texts that waited too long while WhatsApp was unlinked are dropped, not sent late. */
async function expireOld() {
  await q(
    `UPDATE wa_outbox SET status = 'failed', last_error = 'expired: WhatsApp was not linked in time'
     WHERE status = 'pending' AND doc_name IS NULL
       AND ((promo = 1 AND GREATEST(created_at, COALESCE(not_before, created_at)) < DATE_SUB(NOW(), INTERVAL ? HOUR))
         OR (promo = 0 AND GREATEST(created_at, COALESCE(not_before, created_at)) < DATE_SUB(NOW(), INTERVAL ? HOUR)))`,
    [EXPIRE_HOURS.promo, EXPIRE_HOURS.service],
  );
}

const connected = () => Boolean(wa.sock) && ['connected', 'restricted'].includes(wa.status);

/** Validate and save a document message, then try to send it right away. Returns {id, status}. */
export async function queueDocument({ phone, filename, base64, caption, source = 'website', mimetype = 'application/pdf' }) {
  const p = normalizePhone(phone);
  if (!isValidIndianMobile(p)) throw Object.assign(new Error('invalid phone number'), { status: 400 });
  const doc = Buffer.from(String(base64 || ''), 'base64');
  if (!doc.length) throw Object.assign(new Error('document is empty'), { status: 400 });
  if (doc.length > MAX_DOC_BYTES) throw Object.assign(new Error('document is too large (max 8 MB)'), { status: 413 });
  // stop anyone spamming a number through the website form
  const recent = Number((await q('SELECT COUNT(*) n FROM wa_outbox WHERE phone = ? AND source = ? AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)', [p, String(source).slice(0, 40)]))[0].n);
  if (recent >= PER_NUMBER_PER_DAY) throw Object.assign(new Error('too many messages to this number today'), { status: 429 });
  const name = String(filename || 'document.pdf').replace(/[^\w.\- ]/g, '_').slice(0, 200);
  const r = await q(
    'INSERT INTO wa_outbox (source, phone, text, doc, doc_name, doc_mime) VALUES (?, ?, ?, ?, ?, ?)',
    [String(source).slice(0, 40), p, caption ? String(caption).slice(0, 3000) : null, doc, name, String(mimetype).slice(0, 100)],
  );
  if (!connected()) await alertWaiting(r.insertId, p, source);
  flush().catch((e) => logEvent('error', 'wa_outbox', e.message));
  return { id: r.insertId, status: 'queued' };
}

async function alertWaiting(id, phone, source) {
  await q('UPDATE wa_outbox SET alerted = 1 WHERE id = ?', [id]);
  await notifyManagers(
    '⚠️ WhatsApp not linked - message waiting',
    `A ${source} message for ${phone} is saved and will be sent automatically once WhatsApp is linked again (WhatsApp page).`,
  );
}

/** Send pending outbox messages, oldest first. Runs on connect, every minute, and after each new message. */
export async function flush() {
  if (flushing || !connected()) return;
  flushing = true;
  try {
    await expireOld();
    for (;;) {
      const row = (await q("SELECT * FROM wa_outbox WHERE status = 'pending' AND (not_before IS NULL OR not_before <= NOW()) ORDER BY id LIMIT 1"))[0];
      if (!row || !connected()) return;
      // while WhatsApp limits new chats, website / welcome / warranty messages wait (they are saved, not lost)
      const limited = newChatsLimited();
      if (limited) {
        if (heldAlerted !== limited) {
          heldAlerted = limited;
          await logEvent('warn', 'wa_outbox_held', `Outbox messages held: ${limited}`);
        }
        return;
      }
      heldAlerted = null;
      const sentOk = await sendRow(row);
      // one at a time with a gap, so a burst of website forms never becomes a burst of WhatsApp messages
      if (sentOk === true) {
        const gap = Number((await getSettings()).gateway_min_gap_seconds || 0) * 1000;
        await sleep(gap + Math.random() * gap);
      }
    }
  } finally {
    flushing = false;
  }
}

async function sendRow(row) {
  const fail = async (msg) => {
    await q("UPDATE wa_outbox SET status = 'failed', last_error = ?, doc = NULL WHERE id = ?", [msg.slice(0, 255), row.id]);
    await notifyManagers('⚠️ WhatsApp message not delivered', `${row.source} message for ${row.phone} (${row.doc_name || 'text'}) could not be sent: ${msg}`);
  };
  const later = (sec) => q('UPDATE wa_outbox SET not_before = DATE_ADD(NOW(), INTERVAL ? SECOND) WHERE id = ?', [sec, row.id]);
  const wait = secondsToWindow(await getSettings(), new Date(), Number(row.promo) === 1);
  if (wait > 0) return later(wait); // e.g. linked again at night: send in the morning
  if (Number(row.promo)) {
    const why = await marketingBlock(row.phone, 'high');
    if (why === 'wait' || why === 'hourly') return later(why === 'wait' ? 240 : 900);
    if (why) {
      await q("UPDATE wa_outbox SET status = 'failed', last_error = ? WHERE id = ?", [`skipped: ${why}`, row.id]);
      return;
    }
  }
  try {
    const jid = await lookup(row.phone);
    if (!jid) {
      if (!row.doc_name) {
        // a CRM text to a number without WhatsApp: just record it, no alert needed
        await q("UPDATE wa_outbox SET status = 'failed', last_error = 'number is not on WhatsApp' WHERE id = ?", [row.id]);
        return;
      }
      return fail('number is not on WhatsApp');
    }
    const content = row.doc
      ? { document: Buffer.from(row.doc), mimetype: row.doc_mime || 'application/pdf', fileName: row.doc_name || 'document.pdf', caption: row.text || undefined }
      : { text: row.text || '' };
    const id = await enqueue(Number(row.promo) ? 'high' : 'reply', { jid, phone: row.phone, text: row.text || row.doc_name || '', content, meta: { noRead: true } }); // a notice is not an answer: leave unread chats unread
    // the PDF is delivered: drop the bytes, keep the record
    await q("UPDATE wa_outbox SET status = 'sent', sent_at = NOW(), wa_msg_id = ?, doc = NULL, attempts = attempts + 1 WHERE id = ?", [id, row.id]);
    const conv = await getOrCreateConversation(row.phone, jid);
    await saveMessage(conv.id, 'out', row.source, `${row.doc ? `📄 ${row.doc_name}\n` : ''}${row.text || ''}`.trim(), id);
    await q('UPDATE wa_conversations SET last_outbound_at = NOW() WHERE id = ?', [conv.id]);
    return true;
  } catch (e) {
    if (e instanceof NotConnectedError) return; // stays pending; sent after reconnect
    const attempts = Number(row.attempts) + 1;
    if (attempts >= MAX_ATTEMPTS) return fail(e.message);
    await q('UPDATE wa_outbox SET attempts = ?, last_error = ? WHERE id = ?', [attempts, e.message.slice(0, 255), row.id]);
    await logEvent('warn', 'wa_outbox', `#${row.id} attempt ${attempts}: ${e.message}`);
    throw e; // stop this round; the minute timer retries
  }
}

/** Pending messages that waited a while with WhatsApp down get one alert each. */
export async function alertStale() {
  if (connected()) return;
  await expireOld();
  const rows = await q("SELECT id, phone, source, doc_name FROM wa_outbox WHERE status = 'pending' AND alerted = 0 AND created_at < DATE_SUB(NOW(), INTERVAL 5 MINUTE)");
  // website PDFs: one alert each (rare, important)
  for (const r of rows.filter((x) => x.doc_name)) await alertWaiting(r.id, r.phone, r.source);
  // CRM texts: one combined alert, at most every 6 hours
  const texts = rows.filter((x) => !x.doc_name);
  if (!texts.length || Date.now() - lastWaitingAlert < 6 * 3600000) return;
  lastWaitingAlert = Date.now();
  await q(`UPDATE wa_outbox SET alerted = 1 WHERE id IN (${texts.map(() => '?').join(',')})`, texts.map((t) => t.id));
  const total = Number((await q("SELECT COUNT(*) n FROM wa_outbox WHERE status = 'pending'"))[0].n);
  await notifyManagers(
    '⚠️ WhatsApp not linked - customer messages waiting',
    `${total} customer message(s) from the CRM are waiting. Link WhatsApp on the WhatsApp page and they go out automatically.`,
  );
}

export async function outboxState() {
  const r = (await q("SELECT SUM(status = 'pending') pending, SUM(status = 'failed' AND created_at > DATE_SUB(NOW(), INTERVAL 7 DAY)) failed_7d, SUM(status = 'sent' AND sent_at > DATE_SUB(NOW(), INTERVAL 7 DAY)) sent_7d FROM wa_outbox"))[0];
  return { pending: Number(r.pending || 0), failed_7d: Number(r.failed_7d || 0), sent_7d: Number(r.sent_7d || 0) };
}

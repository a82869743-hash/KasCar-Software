// Outgoing WhatsApp queues: reply (bot answers, first) > high (alerts) > bulk (campaigns/outreach).
import { logEvent, q } from './db.js';
import { getSettings } from './settings.js';
import { readBeforeReply, runTypingPlan, typingPlan } from './human.js';
import { cleanWhatsAppFormat, fitsLayout, pickLayout, shapeToLayout, firstName, inWorkingHours, istIn, keepsFacts, normalizePhone, personalize, similarity } from './safety.js';
import { rewriteCampaign } from './ai.js';
import { config } from './config.js';
import { SPEED, lookup, rememberSent, wa } from './whatsapp.js';
import { bulkBlockedByHealth, monitor, reconnectThrottle } from './health.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SPEED));
const rand = (a, b) => a + Math.random() * (b - a);

const LIMITS = {
  replyPerCustomerPerDay: 40,
  marketingGapSameCustomerMs: 3 * 60000,
  marketingPerCustomerPerDay: 5,
  bulkPerCustomerPerDay: 1,
  marketingPerHour: 8, // alerts + campaigns + AI follow-ups, all numbers together
};
const BULK_KINDS = ['bulk', 'campaign']; // 'bulk' = AI lead follow-ups, 'campaign' = campaign messages
const MARKETING_KINDS = ['high', ...BULK_KINDS];

const replyQ = [];
const highQ = [];
const bulkQ = []; // in-memory bulk items (outreach); campaigns come from wa_campaign_queue
let running = false;
let nextBulkAt = 0;
let bulkPausedReason = null;

export class NotConnectedError extends Error {
  constructor() {
    super('WhatsApp not linked');
    this.code = 503;
  }
}

/** Queue a message. Resolves with the WhatsApp message id, rejects if it cannot be sent. */
export function enqueue(kind, { jid, phone, text, content = null, meta = {} }) {
  if (!wa.sock || !['connected', 'restricted'].includes(wa.status)) return Promise.reject(new NotConnectedError());
  return new Promise((resolve, reject) => {
    const item = { jid, phone: normalizePhone(phone || jid?.split('@')[0]), text, content, meta, resolve, reject };
    (kind === 'reply' ? replyQ : kind === 'high' ? highQ : bulkQ).push(item);
    kick();
  });
}

async function countSends(phone, kinds, sinceSql) {
  const r = await q(`SELECT COUNT(*) n FROM wa_send_log WHERE ${phone ? 'phone = ? AND' : ''} kind IN (?) AND created_at >= ${sinceSql}`, phone ? [phone, kinds] : [kinds]);
  return Number(r[0].n);
}

/** Why a marketing message cannot go to this number now (null = ok). */
export async function marketingBlock(phone, kind) {
  const last = (await q('SELECT MAX(created_at) t FROM wa_send_log WHERE phone = ? AND kind IN (?)', [phone, MARKETING_KINDS]))[0]?.t;
  if (last && Date.now() - new Date(last.replace(' ', 'T') + '+05:30').getTime() < LIMITS.marketingGapSameCustomerMs) return 'wait';
  if ((await countSends(phone, MARKETING_KINDS, 'CURDATE()')) >= LIMITS.marketingPerCustomerPerDay) return 'daily limit for this customer';
  if (kind !== 'high' && (await countSends(phone, BULK_KINDS, 'CURDATE()')) >= LIMITS.bulkPerCustomerPerDay) return 'already got a bulk message today';
  if ((await countSends(null, MARKETING_KINDS, 'DATE_SUB(NOW(), INTERVAL 1 HOUR)')) >= LIMITS.marketingPerHour) return 'hourly';
  return null;
}

/** WhatsApp has limited new chats right now (restriction / capping warning). */
export function newChatsLimited() {
  if (wa.status === 'restricted' || wa.reachoutLock?.isActive) return 'WhatsApp restriction active';
  if (wa.quota?.status && ['SECOND_WARNING', 'CAPPED'].includes(wa.quota.status)) return `WhatsApp capping ${wa.quota.status}`;
  return null;
}

/** Why no campaign message / AI follow-up may go out right now, across all numbers (null = ok). */
export async function bulkBlock(s, kind = 'bulk') {
  if (wa.status !== 'connected') return `WhatsApp ${wa.status}`;
  const limited = newChatsLimited();
  if (limited) return limited;
  if (s.bulk_paused_until && Date.now() < new Date(s.bulk_paused_until).getTime()) return `cool-down after WhatsApp restriction until ${s.bulk_paused_until}`;
  const health = bulkBlockedByHealth();
  if (health) return health;
  if (monitor.isPaused()) return 'health monitor paused sending';
  const ramp = reconnectThrottle.getStats();
  if (ramp.isThrottled && ramp.currentMultiplier < 0.5) return 'just reconnected - slow start';
  if ((await countSends(null, BULK_KINDS, 'DATE_SUB(NOW(), INTERVAL 1 HOUR)')) >= Number(s.max_bulk_per_hour || 0)) return 'hourly bulk limit';
  if ((await countSends(null, BULK_KINDS, 'CURDATE()')) >= Number(s.max_bulk_per_day || 0)) return 'daily bulk limit';
  if (kind === 'campaign' && (await countSends(null, ['campaign'], 'CURDATE()')) >= Number(s.campaign_max_per_day || 0)) return 'daily campaign limit';
  return null;
}

async function rawSend(item, kind) {
  const sock = wa.sock;
  if (!sock || !['connected', 'restricted'].includes(wa.status)) throw new NotConnectedError();
  if (kind === 'reply' && !item.meta?.noRead) await readBeforeReply(sock, item.phone); // read a customer's message before answering it
  await sock.presenceSubscribe(item.jid).catch(() => {});
  await sleep(rand(700, 1800));
  await runTypingPlan(sock, item.jid, typingPlan(item.text, kind));
  const sent = await sock.sendMessage(item.jid, item.content || { text: item.text }, {}); // content: e.g. a PDF document
  const id = sent?.key?.id || null;
  rememberSent(id, item.phone, item.text);
  wa.sentTimestamps.push(Date.now());
  await q('INSERT INTO wa_send_log (phone, kind, wa_msg_id) VALUES (?, ?, ?)', [item.phone, kind, id]);
  return id;
}

function kick() {
  if (!running) loop().catch((e) => logEvent('error', 'wa_queue', e.message));
}

async function nextCampaignRow() {
  return (await q("SELECT * FROM wa_campaign_queue WHERE status = 'pending' AND (not_before IS NULL OR not_before <= NOW()) ORDER BY id LIMIT 1"))[0];
}

async function finishCampaign(campaignId) {
  if (!campaignId) return;
  const r = (await q(
    `SELECT SUM(status='sent') sent, SUM(status IN ('failed','skipped')) failed, SUM(status='pending') pending FROM wa_campaign_queue WHERE campaign_id = ?`,
    [campaignId],
  ))[0];
  const paused = Number((await q("SELECT COUNT(*) n FROM wa_campaign_queue WHERE campaign_id = ? AND status = 'paused'", [campaignId]))[0].n);
  const pending = Number(r.pending || 0);
  await q(
    `UPDATE wa_campaigns SET sent_count = ?, failed_count = ?,
       status = CASE WHEN status = 'cancelled' THEN status WHEN ? > 0 THEN 'paused' WHEN ? = 0 THEN 'completed' ELSE 'running' END,
       completed_at = IF(? = 0 AND ? = 0, COALESCE(completed_at, NOW()), NULL) WHERE id = ?`,
    [Number(r.sent || 0), Number(r.failed || 0), paused, pending, pending, paused, campaignId],
  ).catch(() => {});
}

/** A campaign nobody answers (or many people stop) pauses itself: low replies are what gets numbers banned. */
async function lowResponse(campaignId, s) {
  if (!campaignId) return null;
  const r = (await q(
    `SELECT COUNT(*) sent,
       SUM(EXISTS (SELECT 1 FROM wa_conversations c WHERE c.phone = w.phone AND c.last_inbound_at >= w.sent_at)) replied,
       SUM(EXISTS (SELECT 1 FROM wa_conversations c WHERE c.phone = w.phone AND c.status = 'opted_out')) opted
     FROM wa_campaign_queue w WHERE w.campaign_id = ? AND w.status = 'sent'`,
    [campaignId],
  ))[0];
  const sent = Number(r.sent || 0);
  const replied = Number(r.replied || 0);
  const opted = Number(r.opted || 0);
  if (sent >= 10 && opted >= Math.max(2, sent * 0.1)) return `${opted} of ${sent} people asked to stop`;
  if (sent >= 15 && (replied / sent) * 100 < Number(s.campaign_pause_reply_pct || 0)) return `only ${replied} of ${sent} people replied`;
  return null;
}

/**
 * The words this person gets. With campaign_unique_messages on, the AI writes a fresh version for each person:
 * same facts (checked), clearly different from every message already sent in this campaign (checked).
 * Returns null when no good version could be written right now (the row waits and is tried again later).
 */
/** Every message already sent in this campaign. A quick send to several numbers (no campaign id) counts as one campaign too. */
async function sentInCampaign(row) {
  const rows = await q(
    row.campaign_id
      ? "SELECT sent_text FROM wa_campaign_queue WHERE campaign_id = ? AND status = 'sent' AND sent_text IS NOT NULL ORDER BY sent_at DESC"
      : "SELECT sent_text FROM wa_campaign_queue WHERE campaign_id IS NULL AND message = ? AND status = 'sent' AND sent_text IS NOT NULL ORDER BY sent_at DESC",
    [row.campaign_id || row.message],
  );
  return rows.map((r) => r.sent_text);
}

/** Layouts used for the last people of this campaign, newest first. */
async function recentLayouts(row) {
  const rows = await q(
    row.campaign_id
      ? "SELECT layout FROM wa_campaign_queue WHERE campaign_id = ? AND status = 'sent' AND layout IS NOT NULL ORDER BY sent_at DESC, id DESC LIMIT 6"
      : "SELECT layout FROM wa_campaign_queue WHERE campaign_id IS NULL AND message = ? AND status = 'sent' AND layout IS NOT NULL ORDER BY sent_at DESC, id DESC LIMIT 6",
    [row.campaign_id || row.message],
  );
  return rows.map((r) => r.layout);
}

/**
 * The message this person gets, also in a different SHAPE from the last people of the same campaign
 * (bold headline, bullets, emoji lines, a question first, spaced lines, one line...). The layout used is
 * put on row.layout so it can be saved.
 */
export async function campaignText(row, s, { loadSent = sentInCampaign, loadLayouts = recentLayouts, layout = null } = {}) {
  const base = String(row.message || '').trim();
  const baseFilled = personalize(base, row.name).trim();
  row.layout = layout || pickLayout(await loadLayouts(row).catch(() => []));
  const opt = String(s.campaign_optout_line || '').trim();
  const body = (t) => (opt ? String(t).replace(opt, '') : String(t)).trim();
  // the AI wrote it in a different layout: reshape the same words (facts are checked again below)
  const inLayout = (t) => {
    const c = cleanWhatsAppFormat(body(t));
    if (fitsLayout(c, row.layout)) return c;
    const shaped = shapeToLayout(c, row.layout);
    return fitsLayout(shaped, row.layout) ? shaped : c;
  };
  if (!s.campaign_unique_messages) {
    const shaped = inLayout(baseFilled);
    return keepsFacts(baseFilled, shaped) ? shaped : baseFilled;
  }
  const sentBefore = await loadSent(row);
  const tooClose = (t) => sentBefore.some((p) => similarity(body(t), body(p)) > 0.5);
  for (let attempt = 0; attempt < 3; attempt++) {
    let t;
    try {
      t = String(await rewriteCampaign(s, personalize(base, null), { name: firstName(row.name), previous: sentBefore.map(body), layout: row.layout })).trim();
    } catch (e) {
      await logEvent('warn', 'campaign_rewrite', `#${row.id}: ${e.message}`);
      return null;
    }
    if (!t) continue;
    t = inLayout(t);
    if (t.length <= 700 && keepsFacts(baseFilled, t) && !tooClose(t)) return t;
  }
  await logEvent('warn', 'campaign_rewrite', `#${row.id}: no version kept every fact and read differently - trying again later`);
  return null;
}

export async function pauseCampaign(campaignId, reason) {
  const r = await q("UPDATE wa_campaign_queue SET status = 'paused', error = ? WHERE campaign_id = ? AND status = 'pending'", [String(reason).slice(0, 250), campaignId]);
  if (r.affectedRows) {
    await q("UPDATE wa_campaigns SET status = 'paused' WHERE id = ?", [campaignId]).catch(() => {});
    await logEvent('warn', 'campaign_paused', `Campaign #${campaignId} paused: ${reason}`);
    const { notifyManagers } = await import('./db.js');
    await notifyManagers('⏸️ WhatsApp campaign paused', `Campaign #${campaignId} paused itself: ${reason}. ${r.affectedRows} messages were not sent. Low replies are a ban risk - change the message or the list before resuming.`);
  }
  return r.affectedRows;
}

async function sendCampaignRow(row) {
  const mark = (status, err = null, id = null) =>
    q('UPDATE wa_campaign_queue SET status = ?, error = ?, wa_msg_id = ?, sent_at = IF(? = \'sent\', NOW(), sent_at) WHERE id = ?', [status, err, id, status, row.id]);
  const opted = (await q("SELECT id FROM wa_conversations WHERE phone = ? AND status = 'opted_out'", [row.phone]))[0];
  const blocked = (await getSettings()).wa_bot_blocklist?.includes(row.phone);
  if (opted || blocked) return mark('skipped', opted ? 'customer opted out' : 'on never-reply list');
  const low = await lowResponse(row.campaign_id, await getSettings());
  if (low) {
    await pauseCampaign(row.campaign_id, low);
    return false;
  }
  const why = await marketingBlock(row.phone, 'campaign');
  if (why === 'wait' || why === 'hourly') {
    await q('UPDATE wa_campaign_queue SET not_before = ? WHERE id = ?', [istIn(why === 'hourly' ? rand(20, 45) : rand(5, 15)), row.id]);
    return false;
  }
  if (why) return mark('skipped', why);
  const jid = await lookup(row.phone);
  if (!jid) return mark('failed', 'number is not on WhatsApp');
  const s = await getSettings();
  if (s.campaign_unique_messages && !config.groq.apiKey) {
    await pauseCampaign(row.campaign_id, 'unique messages need the AI (GROQ_API_KEY is not set)');
    return false;
  }
  const optLine = String(s.campaign_optout_line || '').trim();
  let text = await campaignText(row, s);
  if (!text) {
    await q('UPDATE wa_campaign_queue SET not_before = ? WHERE id = ?', [istIn(rand(20, 40)), row.id]);
    return false;
  }
  if (optLine && !text.includes(optLine)) text = `${text}\n\n${optLine}`;
  try {
    const id = await rawSend({ jid, phone: row.phone, text }, 'campaign');
    await mark('sent', null, id);
    await q('UPDATE wa_campaign_queue SET sent_text = ?, layout = ? WHERE id = ?', [text, row.layout || null, row.id]);
    // log to the conversation so the bot has context if they reply
    const { getOrCreateConversation, saveMessage } = await import('./inbox.js');
    const conv = await getOrCreateConversation(row.phone, jid);
    await saveMessage(conv.id, 'out', 'campaign', text, id);
  } catch (e) {
    if (e instanceof NotConnectedError) return false;
    await mark('failed', e.message.slice(0, 250));
  }
  return true;
}

async function loop() {
  running = true;
  try {
    for (;;) {
      if (!wa.sock || !['connected', 'restricted'].includes(wa.status)) {
        for (const item of [...replyQ.splice(0), ...highQ.splice(0), ...bulkQ.splice(0)]) item.reject(new NotConnectedError());
        return; // campaign rows stay pending until WhatsApp is linked again
      }
      if (replyQ.length || highQ.length) {
        const isReply = replyQ.length > 0;
        const item = isReply ? replyQ.shift() : highQ.shift();
        try {
          if (isReply && (await countSends(item.phone, ['reply'], 'CURDATE()')) >= LIMITS.replyPerCustomerPerDay) throw new Error('reply limit for this customer today');
          if (!isReply) {
            const limited = newChatsLimited();
            if (limited) throw new Error(limited);
            const why = await marketingBlock(item.phone, 'high');
            if (why) throw new Error(`marketing limit: ${why}`);
          }
          item.resolve(await rawSend(item, isReply ? 'reply' : 'high'));
        } catch (e) {
          item.reject(e);
        }
        await sleep(rand(1200, 2500));
        continue;
      }
      // bulk
      const s = await getSettings();
      const now = Date.now();
      const hasBulk = bulkQ.length > 0 || (await nextCampaignRow());
      if (!hasBulk) return;
      if (!inWorkingHours(s) || now < nextBulkAt) {
        setTimeout(kick, Math.max(1000, (inWorkingHours(s) ? nextBulkAt - now : 5 * 60000) * SPEED));
        return;
      }
      bulkPausedReason = await bulkBlock(s, bulkQ.length ? 'bulk' : 'campaign');
      if (bulkPausedReason) {
        for (const item of bulkQ.splice(0)) item.reject(new Error(`paused: ${bulkPausedReason}`));
        return; // campaign rows stay pending; the minute timer tries again
      }
      let sentOne = false;
      if (bulkQ.length) {
        const item = bulkQ.shift();
        try {
          const why = await marketingBlock(item.phone, 'bulk');
          if (why) throw new Error(`marketing limit: ${why}`);
          item.resolve(await rawSend(item, 'bulk'));
          reconnectThrottle.beforeSend();
          sentOne = true;
        } catch (e) {
          item.reject(e);
        }
      } else {
        const row = await nextCampaignRow();
        if (row) {
          sentOne = (await sendCampaignRow(row)) !== false;
          if (sentOne) reconnectThrottle.beforeSend();
          await finishCampaign(row.campaign_id);
        }
        if (!sentOne && !(await nextCampaignRow())) {
          // everything left is waiting on a per-customer gap / hourly cap
          setTimeout(kick, 60000 * SPEED);
          return;
        }
      }
      if (sentOne) {
        // never back-to-back: at least 8 minutes between two campaign / follow-up messages
        nextBulkAt = Date.now() + rand(8 * 60000, 20 * 60000) * SPEED;
      }
    }
  } finally {
    running = false;
  }
}

/** Called when WhatsApp connects, and every minute, so pending campaigns resume. */
export function resume() {
  kick();
}

export function queueState() {
  return {
    reply: replyQ.length, high: highQ.length, bulk: bulkQ.length,
    next_bulk_at: nextBulkAt ? new Date(nextBulkAt).toISOString() : null,
    bulk_paused_reason: bulkPausedReason,
  };
}

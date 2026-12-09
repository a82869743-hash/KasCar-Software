// WhatsApp follow-ups for CRM leads (crm_leads: new / contacted), one at a time, within strict limits.
import { firstContact } from './ai.js';
import { leadActivity, logEvent, notifyManagers, q } from './db.js';
import { getOrCreateConversation, last10, saveMessage } from './inbox.js';
import { getSettings } from './settings.js';
import { dailyCap, inWorkingHours, isValidIndianMobile, normalizePhone, randomGapMs, stripLinks } from './safety.js';
import { bulkBlock, enqueue } from './queue.js';
import { canSendNow, lookup, wa } from './whatsapp.js';

let nextAllowedAt = 0;
let consecutiveFailures = 0;
let pausedReason = null;

export const outreachState = () => ({ next_allowed_at: nextAllowedAt ? new Date(nextAllowedAt).toISOString() : null, paused_reason: pausedReason });

async function todayStats() {
  const r = (await q('SELECT outreach_sent FROM automation_daily WHERE day = CURDATE()'))[0];
  return { sentToday: r?.outreach_sent || 0 };
}

async function replyRate() {
  const r = (await q(
    `SELECT COUNT(*) total, SUM(last_inbound_at IS NOT NULL) replied FROM wa_conversations
     WHERE outreach_stage > 0 AND first_outreach_at > DATE_SUB(NOW(), INTERVAL 14 DAY)`,
  ))[0];
  const total = Number(r.total || 0);
  return { total, pct: total ? (Number(r.replied || 0) / total) * 100 : null };
}

function activeDays(s) {
  if (!s.outreach_activated_at) return 0;
  return Math.floor((Date.now() - new Date(s.outreach_activated_at).getTime()) / 86400000);
}

const statusesOf = (s) => (s.followup_statuses?.length ? s.followup_statuses : ['new', 'contacted']);

/** A lead that got a message (or chatted) and has gone silent: due for the next follow-up. */
async function eligibleFollowup(s) {
  return (await q(
    `SELECT c.*, l.customer_name AS full_name, NULL AS vehicle_make, l.car_model AS vehicle_model, l.notes AS requirement,
            l.source, l.lead_status AS lead_status
     FROM wa_conversations c JOIN crm_leads l ON l.id = c.lead_id
     WHERE c.status = 'active' AND c.jid IS NOT NULL AND c.outreach_stage BETWEEN 1 AND ?
       AND (c.last_inbound_at IS NULL OR c.last_inbound_at < c.last_outbound_at)
       AND c.next_followup_at IS NOT NULL AND c.next_followup_at <= NOW()
       AND l.lead_status IN (?) AND NOT EXISTS (SELECT 1 FROM advance_bookings b
       WHERE ${last10('b.mobile_no')} = ${last10('l.mobile_no')} COLLATE utf8mb4_unicode_ci
         AND b.status IN ('pending','confirmed') AND b.booking_date >= CURDATE())
     ORDER BY c.next_followup_at ASC LIMIT 1`,
    [Number(s.max_followups || 0), statusesOf(s)],
  ))[0];
}

/** Leads in the follow-up statuses the bot has never messaged (contacted first, then new). */
async function eligibleNewLead(s) {
  const activated = new Date(s.outreach_activated_at || Date.now()).getTime();
  const since = new Date(Math.min(activated, Date.now() - Number(s.lead_backfill_days || 0) * 86400000));
  const sinceStr = since.toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }); // 'YYYY-MM-DD HH:MM:SS' IST
  return (await q(
    `SELECT l.id, CONCAT('LEAD-', l.id) AS lead_code, l.customer_name AS full_name, l.mobile_no AS phone,
            NULL AS vehicle_make, l.car_model AS vehicle_model, l.notes AS requirement, l.source, l.lead_status AS status
     FROM crm_leads l
     LEFT JOIN wa_conversations c ON c.phone = CONVERT(${last10('l.mobile_no')} USING utf8mb4) COLLATE utf8mb4_unicode_ci
     WHERE l.lead_status IN (?) AND (l.created_at >= ? OR l.updated_at >= ?) AND c.id IS NULL
       AND NOT EXISTS (SELECT 1 FROM advance_bookings b
       WHERE ${last10('b.mobile_no')} = ${last10('l.mobile_no')} COLLATE utf8mb4_unicode_ci
         AND b.status IN ('pending','confirmed') AND b.booking_date >= CURDATE())
     ORDER BY FIELD(l.lead_status, 'contacted', 'new'), l.updated_at DESC LIMIT 5`,
    [statusesOf(s), sinceStr, sinceStr],
  ));
}

export const followupMinutes = (s) => Math.round((s.followup_after_hours_min + Math.random() * (s.followup_after_hours_max - s.followup_after_hours_min)) * 60);

export async function tick() {
  const s = await getSettings();
  pausedReason = null;
  if (!s.wa_enabled || !s.outreach_enabled) return (pausedReason = 'outreach switched off');
  if (wa.status !== 'connected') return (pausedReason = `WhatsApp ${wa.status}`);
  const blocked = await bulkBlock(s);
  if (blocked) return (pausedReason = blocked);
  if (wa.reachoutLock?.isActive) return (pausedReason = 'WhatsApp restriction active');
  if (wa.quota?.status && ['SECOND_WARNING', 'CAPPED'].includes(wa.quota.status)) return (pausedReason = `WhatsApp capping ${wa.quota.status}`);
  if (!inWorkingHours(s)) return (pausedReason = 'outside working hours');
  if (Date.now() < nextAllowedAt) return (pausedReason = 'waiting random gap');
  if (!canSendNow(Math.max(1, Math.floor(s.max_messages_per_minute / 2)))) return (pausedReason = 'per-minute limit');

  const { sentToday } = await todayStats();
  const rr = await replyRate();
  const cap = dailyCap(s, activeDays(s), wa.quota ? { ...wa.quota, sentToday } : null, rr.pct, rr.total);
  if (sentToday >= cap) return (pausedReason = `daily limit reached (${sentToday}/${cap})`);

  // 1) a due follow-up has priority over a brand-new chat
  const fu = await eligibleFollowup(s);
  if (fu) {
    const prev = (await q("SELECT body FROM wa_messages WHERE conversation_id = ? AND direction = 'out' ORDER BY id DESC LIMIT 1", [fu.id]))[0]?.body || '';
    const text = stripLinks(await firstContact(s, { ...fu, status: fu.lead_status }, { followup: true, previous: prev }));
    if (text) {
      await send(fu, fu.jid, text, s, { followup: true, phone: fu.phone });
      await leadActivity(fu.lead_id, 'whatsapp_followup', `AI sent WhatsApp follow-up #${fu.outreach_stage}: "${text.slice(0, 200)}"`);
    }
    const stage = fu.outreach_stage + 1;
    await q('UPDATE wa_conversations SET outreach_stage = ?, next_followup_at = IF(? <= ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), NULL) WHERE id = ?', [
      stage, stage, Number(s.max_followups || 0), followupMinutes(s), fu.id,
    ]);
    nextAllowedAt = Date.now() + randomGapMs(s);
    return;
  }

  // 2) next new lead
  for (const lead of await eligibleNewLead(s)) {
    const phone = normalizePhone(lead.phone);
    if (!isValidIndianMobile(phone)) {
      await getOrCreateConversation(phone || `x${lead.id}`, null, lead.id).then((c) => q("UPDATE wa_conversations SET status = 'invalid' WHERE id = ?", [c.id]));
      continue;
    }
    const jid = await lookup(phone);
    const conv = await getOrCreateConversation(phone, jid, lead.id);
    if (!jid) {
      await q("UPDATE wa_conversations SET status = 'not_on_whatsapp' WHERE id = ?", [conv.id]);
      await leadActivity(lead.id, 'whatsapp_skipped', 'Number is not on WhatsApp - AI did not message.');
      continue;
    }
    const text = stripLinks(await firstContact(s, lead));
    if (!text) return;
    try {
      await send(conv, jid, text, s, { followup: false, phone });
    } catch (e) {
      // forget the empty chat so this lead is tried again later
      await q("DELETE FROM wa_conversations WHERE id = ? AND outreach_stage = 0 AND NOT EXISTS (SELECT 1 FROM wa_messages m WHERE m.conversation_id = wa_conversations.id)", [conv.id]);
      throw e;
    }
    await q(
      `UPDATE wa_conversations SET outreach_stage = 1, first_outreach_at = NOW(),
       next_followup_at = IF(? > 0, DATE_ADD(NOW(), INTERVAL ? MINUTE), NULL) WHERE id = ?`,
      [s.max_followups, followupMinutes(s), conv.id],
    );
    await q("UPDATE crm_leads SET lead_status = 'contacted' WHERE id = ? AND lead_status = 'new'", [lead.id]);
    await leadActivity(lead.id, 'whatsapp_outreach', `AI sent a WhatsApp message (${lead.status} lead): "${text.slice(0, 200)}"`);
    nextAllowedAt = Date.now() + randomGapMs(s);
    return;
  }
}

async function send(conv, jid, text, s, { followup, phone }) {
  try {
    const id = await enqueue('bulk', { jid, phone: phone || conv.phone, text });
    await saveMessage(conv.id, 'out', 'ai', text, id);
    await q('UPDATE wa_conversations SET last_outbound_at = NOW() WHERE id = ?', [conv.id]);
    await q('INSERT INTO automation_daily (day, outreach_sent) VALUES (CURDATE(), 1) ON DUPLICATE KEY UPDATE outreach_sent = outreach_sent + 1');
    consecutiveFailures = 0;
  } catch (e) {
    consecutiveFailures += 1;
    await logEvent('error', 'outreach_send', `${followup ? 'follow-up' : 'first message'} failed: ${e.message}`);
    if (consecutiveFailures >= 3) {
      nextAllowedAt = Date.now() + 6 * 3600000; // back off 6 hours
      await notifyManagers('⚠️ WhatsApp outreach paused', '3 messages failed in a row. Outreach paused for 6 hours as a precaution. Check the WhatsApp page.');
      consecutiveFailures = 0;
    }
    throw e;
  }
}

export function startScheduler() {
  const loop = async () => {
    try {
      await tick();
    } catch (e) {
      await logEvent('error', 'outreach_tick', e.message);
    }
    setTimeout(loop, 45000 + Math.random() * 30000);
  };
  setTimeout(loop, 20000);
}

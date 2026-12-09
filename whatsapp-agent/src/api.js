// Internal HTTP API. Bound to 127.0.0.1 only; the CRM backend proxies to it with a shared secret.
import crypto from 'crypto';
import express from 'express';
import { config } from './config.js';
import { q } from './db.js';
import { LEAD_COLS, getOrCreateConversation, saveMessage } from './inbox.js';
import { outreachState } from './outreach.js';
import { DEFAULTS, getSettings, updateSettings } from './settings.js';
import { normalizePhone } from './safety.js';
import { logout, publicStatus, sendHuman, start, stop, wa } from './whatsapp.js';
import { handleIncoming } from './bot.js';
import { NotConnectedError, enqueue, pauseCampaign, queueState, resume } from './queue.js';
import { CAMPAIGN_LAYOUTS, isValidIndianMobile, personalize, shapeToLayout, spreadSchedule } from './safety.js';
import { riskState } from './health.js';
import * as gateway from './gateway.js';

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

export function buildApp() {
  const app = express();

  // Other systems (website forms, CRM) send through this one WhatsApp connection.
  // Body may carry a PDF, so it has its own size limit; same shared secret as everything else.
  app.post('/gateway/send-document', express.json({ limit: '12mb' }), async (req, res) => {
    if (!safeEq(req.headers['x-automation-secret'], config.secret)) return res.status(401).json({ error: 'unauthorized' });
    try {
      const b = req.body || {};
      res.status(202).json(await gateway.queueDocument({ phone: b.phone, filename: b.filename, base64: b.base64, caption: b.caption, source: b.source || 'website', mimetype: b.mimetype }));
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  });

  // CRM customer messages (lead welcome, follow-ups, car ready, invoices...) through the same connection
  app.post('/gateway/send-text', express.json({ limit: '100kb' }), async (req, res) => {
    if (!safeEq(req.headers['x-automation-secret'], config.secret)) return res.status(401).json({ error: 'unauthorized' });
    try {
      const b = req.body || {};
      res.status(202).json(await gateway.queueText({ phone: b.phone, text: b.text, source: b.source || 'crm' }));
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message });
    }
  });

  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    if (!safeEq(req.headers['x-automation-secret'], config.secret)) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  const wrap = (fn) => (req, res) => fn(req, res).catch((e) => res.status(500).json({ error: e.message }));

  app.get('/health', (_req, res) => res.json({ ok: true }));

  app.get('/status', wrap(async (_req, res) => {
    const s = await getSettings();
    const today = (await q('SELECT * FROM automation_daily WHERE day = CURDATE()'))[0] || {};
    const totals = (await q(
      `SELECT COUNT(*) conversations, SUM(status='opted_out') opted_out, SUM(outreach_stage>0) contacted,
              SUM(outreach_stage>0 AND last_inbound_at IS NOT NULL) replied FROM wa_conversations`,
    ))[0];
    res.json({
      whatsapp: publicStatus(),
      outreach: outreachState(),
      today: { outreach_sent: today.outreach_sent || 0, replies_received: today.replies_received || 0, ai_replies: today.ai_replies || 0 },
      totals,
      queue: queueState(),
      outbox: await gateway.outboxState(),
      campaign_pending: Number((await q("SELECT COUNT(*) n FROM wa_campaign_queue WHERE status = 'pending'"))[0].n),
      campaign_paused: Number((await q("SELECT COUNT(*) n FROM wa_campaign_queue WHERE status = 'paused'"))[0].n),
      ban_risk: riskState(),
      groq_configured: Boolean(config.groq.apiKey),
      needs_attention: Number((await q("SELECT COUNT(*) n FROM wa_inbox WHERE status = 'needs_attention' AND created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)"))[0].n),
      unread_alerts: Number((await q('SELECT COUNT(*) n FROM automation_alerts WHERE is_read = 0'))[0].n),
      switches: { wa_enabled: s.wa_enabled, outreach_enabled: s.outreach_enabled, ai_replies_enabled: s.ai_replies_enabled, reply_to_unknown_numbers: s.reply_to_unknown_numbers },
    });
  }));

  app.post('/whatsapp/connect', wrap(async (_req, res) => {
    await updateSettings({ wa_enabled: true });
    await start();
    res.json(publicStatus());
  }));
  app.post('/whatsapp/disconnect', wrap(async (_req, res) => {
    await updateSettings({ wa_enabled: false, outreach_enabled: false });
    await stop();
    res.json(publicStatus());
  }));
  app.post('/whatsapp/logout', wrap(async (_req, res) => {
    await updateSettings({ wa_enabled: false, outreach_enabled: false });
    await logout();
    res.json(publicStatus());
  }));

  app.get('/settings', wrap(async (_req, res) => res.json({ settings: await getSettings(), defaults: DEFAULTS })));
  app.put('/settings', wrap(async (req, res) => {
    const patch = { ...req.body };
    delete patch.outreach_activated_at;
    delete patch.bulk_paused_until;
    res.json({ settings: await updateSettings(patch) });
  }));

  // ── Bot inbox: every incoming message with what the bot did ──
  app.get('/inbox', wrap(async (req, res) => {
    const status = ['needs_attention', 'handled', 'ignored'].includes(String(req.query.status)) ? String(req.query.status) : null;
    res.json(await q(
      `SELECT i.*, COALESCE(cu.customer_name, l.customer_name, i.name) AS display_name, IF(l.id IS NULL, NULL, CONCAT('LEAD-', l.id)) AS lead_code
       FROM wa_inbox i LEFT JOIN customers cu ON cu.id = i.customer_id LEFT JOIN crm_leads l ON l.id = i.lead_id
       ${status ? 'WHERE i.status = ?' : ''} ORDER BY i.id DESC LIMIT 300`,
      status ? [status] : [],
    ));
  }));
  app.post('/inbox/:id/done', wrap(async (req, res) => {
    await q("UPDATE wa_inbox SET status = 'handled' WHERE id = ?", [Number(req.params.id)]);
    res.json({ ok: true });
  }));
  // staff reply to any number from the CRM (counts as a human in the chat -> bot backs off)
  app.post('/inbox/reply', wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const text = String(req.body?.text || '').trim().slice(0, 2000);
    if (!isValidIndianMobile(phone) || !text) return res.status(400).json({ error: 'valid phone and text required' });
    const conv0 = (await q('SELECT * FROM wa_conversations WHERE phone = ?', [phone]))[0];
    const jid = conv0?.jid || (wa.sock ? (await wa.sock.onWhatsApp(`91${phone}`).catch(() => []))?.find((r) => r.exists)?.jid : null);
    if (!jid) return res.status(409).json({ error: 'number is not on WhatsApp or WhatsApp is not connected' });
    try {
      const id = await enqueue('reply', { jid, phone, text });
      const conv = await getOrCreateConversation(phone, jid);
      await saveMessage(conv.id, 'out', 'staff', text, id);
      await q('UPDATE wa_conversations SET last_outbound_at = NOW() WHERE id = ?', [conv.id]);
      await q("UPDATE wa_inbox SET status = 'handled' WHERE phone = ? AND status = 'needs_attention'", [phone]);
      res.json({ ok: true });
    } catch (e) {
      res.status(e instanceof NotConnectedError ? 503 : 500).json({ error: e.message });
    }
  }));
  // admin test: run the bot on a message without sending anything or waiting
  app.post('/simulate', wrap(async (req, res) => {
    const phone = normalizePhone(req.body?.phone || '9000000001');
    res.json(await handleIncoming({ phone, jid: `91${phone}@s.whatsapp.net`, name: req.body?.name || null, text: String(req.body?.text || ''), simulate: true }));
  }));

  // ── Campaigns (wa_campaigns + wa_campaign_queue) ──
  // The same staff message in every layout (wording stays; the AI also rewords it for each person when sent)
  app.post('/campaigns/looks', wrap(async (req, res) => {
    const text = personalize(String(req.body?.message || '').slice(0, 1500), req.body?.name || 'Amit').trim();
    if (text.length < 5) return res.status(400).json({ error: 'write the message first' });
    res.json(CAMPAIGN_LAYOUTS.map((l) => ({ layout: l.id, text: shapeToLayout(text, l.id) })));
  }));

  app.get('/campaigns', wrap(async (_req, res) => {
    res.json(await q(
      `SELECT c.*,
         (SELECT COUNT(*) FROM wa_campaign_queue w WHERE w.campaign_id = c.id AND w.status = 'pending') AS pending_count,
         (SELECT COUNT(*) FROM wa_campaign_queue w WHERE w.campaign_id = c.id AND w.status = 'paused') AS paused_count,
         (SELECT COUNT(*) FROM wa_campaign_queue w WHERE w.campaign_id = c.id AND w.status = 'skipped') AS skipped_count,
         (SELECT MIN(not_before) FROM wa_campaign_queue w WHERE w.campaign_id = c.id AND w.status = 'pending') AS next_send,
         (SELECT COUNT(*) FROM wa_campaign_queue w JOIN wa_conversations v ON v.phone = w.phone
            WHERE w.campaign_id = c.id AND w.status = 'sent' AND v.last_inbound_at >= w.sent_at) AS replied_count
       FROM wa_campaigns c ORDER BY c.id DESC LIMIT 100`,
    ));
  }));
  // Create a campaign and schedule it: {name, message, audience, created_by, recipients:[{phone,name}]}
  app.post('/campaigns', wrap(async (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 150);
    const message = String(req.body?.message || '').trim().slice(0, 2000);
    if (!name || !message) return res.status(400).json({ error: 'name and message required' });
    const r = await q('INSERT INTO wa_campaigns (name, message, audience, created_by) VALUES (?, ?, ?, ?)', [
      name, message, String(req.body?.audience || '').slice(0, 255) || null, String(req.body?.created_by || '').slice(0, 150) || null,
    ]);
    req.body.campaign_id = r.insertId;
    return enqueueCampaign(req, res);
  }));
  const enqueueCampaign = wrap(async (req, res) => {
    const message = String(req.body?.message || '').trim().slice(0, 2000);
    const campaignId = req.body?.campaign_id ? Number(req.body.campaign_id) : null;
    if (!message) return res.status(400).json({ error: 'message required' });
    const seen = new Set();
    const rows = [];
    let invalid = 0;
    for (const r of req.body?.recipients || []) {
      const phone = normalizePhone(r.phone);
      if (!isValidIndianMobile(phone)) { invalid++; continue; }
      if (seen.has(phone)) continue;
      seen.add(phone);
      rows.push([campaignId, phone, r.name ? String(r.name).slice(0, 120) : null, message]);
    }
    if (!rows.length) {
      if (campaignId) await q("UPDATE wa_campaigns SET status = 'cancelled' WHERE id = ?", [campaignId]);
      return res.status(400).json({ error: 'no valid 10-digit mobile numbers' });
    }
    if (campaignId) await q("DELETE FROM wa_campaign_queue WHERE campaign_id = ? AND status IN ('pending','paused')", [campaignId]);
    // never a blast: every send gets its own time, spread over at least a week of working days
    const st = await getSettings();
    const minDays = Math.max(7, Number(st.campaign_min_days || 7));
    const times = spreadSchedule(rows.length, st, { minDays, perDay: Number(st.campaign_max_per_day || 10) });
    await q('INSERT INTO wa_campaign_queue (campaign_id, phone, name, message, not_before) VALUES ?', [rows.map((r, i) => [...r, times[i]])]);
    if (campaignId) {
      await q("UPDATE wa_campaigns SET recipients = ?, first_send = ?, last_send = ?, status = 'running' WHERE id = ?", [
        rows.length, times[0], times[times.length - 1], campaignId,
      ]);
    }
    resume();
    res.json({
      campaign_id: campaignId, queued: rows.length, invalid, connected: wa.status === 'connected',
      first_send: times[0], last_send: times[times.length - 1], days: new Set(times.map((t) => t.slice(0, 10))).size,
    });
  });
  app.post('/campaigns/enqueue', enqueueCampaign);
  app.get('/campaigns/:id/progress', wrap(async (req, res) => {
    res.json(await q('SELECT phone, name, status, error, not_before, sent_at, layout FROM wa_campaign_queue WHERE campaign_id = ? ORDER BY not_before, id', [Number(req.params.id)]));
  }));
  app.post('/campaigns/:id/cancel', wrap(async (req, res) => {
    await q("UPDATE wa_campaign_queue SET status = 'skipped', error = 'cancelled' WHERE campaign_id = ? AND status IN ('pending','paused')", [Number(req.params.id)]);
    await q("UPDATE wa_campaigns SET status = 'cancelled', completed_at = NOW() WHERE id = ?", [Number(req.params.id)]);
    res.json({ ok: true });
  }));
  app.post('/campaigns/:id/pause', wrap(async (req, res) => {
    res.json({ paused: await pauseCampaign(Number(req.params.id), 'paused by staff') });
  }));
  // resume: what is left is spread again over at least a week from today
  app.post('/campaigns/:id/resume', wrap(async (req, res) => {
    const id = Number(req.params.id);
    const left = await q("SELECT id FROM wa_campaign_queue WHERE campaign_id = ? AND status IN ('pending','paused') ORDER BY id", [id]);
    const st = await getSettings();
    const times = spreadSchedule(left.length, st, { minDays: Math.max(7, Number(st.campaign_min_days || 7)), perDay: Number(st.campaign_max_per_day || 10) });
    for (const [i, r] of left.entries()) {
      await q("UPDATE wa_campaign_queue SET status = 'pending', error = NULL, not_before = ? WHERE id = ?", [times[i], r.id]);
    }
    if (left.length) await q("UPDATE wa_campaigns SET status = 'running', last_send = ? WHERE id = ?", [times[times.length - 1], id]);
    resume();
    res.json({ resumed: left.length, first_send: times[0] || null, last_send: times[times.length - 1] || null });
  }));

  app.get('/events', wrap(async (_req, res) => res.json(await q('SELECT * FROM automation_events ORDER BY id DESC LIMIT 100'))));
  app.get('/alerts', wrap(async (req, res) => {
    const unread = String(req.query.unread || '') === '1';
    res.json(await q(`SELECT * FROM automation_alerts ${unread ? 'WHERE is_read = 0' : ''} ORDER BY id DESC LIMIT 100`));
  }));
  app.post('/alerts/read', wrap(async (req, res) => {
    const id = Number(req.body?.id || 0);
    await q(id ? 'UPDATE automation_alerts SET is_read = 1 WHERE id = ?' : 'UPDATE automation_alerts SET is_read = 1 WHERE is_read = 0', id ? [id] : []);
    res.json({ ok: true });
  }));

  app.get('/conversations', wrap(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    const rows = await q(
      `SELECT c.*, l.customer_name AS full_name, IF(l.id IS NULL, NULL, CONCAT('LEAD-', l.id)) AS lead_code, l.lead_status AS lead_status,
        (SELECT body FROM wa_messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message
       FROM wa_conversations c LEFT JOIN crm_leads l ON l.id = c.lead_id
       ${status ? 'WHERE c.status = ?' : ''}
       ORDER BY GREATEST(COALESCE(c.last_inbound_at, c.created_at), COALESCE(c.last_outbound_at, c.created_at)) DESC LIMIT 200`,
      status ? [status] : [],
    );
    res.json(rows);
  }));

  // Daily report: every WhatsApp chat active on that day
  app.get('/report', wrap(async (req, res) => {
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day || '')) ? String(req.query.day) : null;
    const d = day || (await q('SELECT CURDATE() d'))[0].d;
    const chats = await q(
      `SELECT c.id, c.phone, c.lead_id, c.status, c.outreach_stage, l.customer_name AS full_name,
        SUM(m.direction = 'in') AS msgs_in, SUM(m.direction = 'out') AS msgs_out, MAX(m.created_at) AS last_at
       FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id LEFT JOIN crm_leads l ON l.id = c.lead_id
       WHERE m.created_at >= ? AND m.created_at < DATE_ADD(?, INTERVAL 1 DAY)
       GROUP BY c.id ORDER BY last_at DESC LIMIT 500`,
      [d, d],
    );
    const n = (x) => Number(x || 0);
    res.json({
      day: d,
      totals: {
        chats: chats.length,
        chats_replied: chats.filter((c) => n(c.msgs_in) > 0).length,
        opted_out_chat: chats.filter((c) => c.status === 'opted_out').length,
        messages_in: chats.reduce((t, c) => t + n(c.msgs_in), 0),
        messages_out: chats.reduce((t, c) => t + n(c.msgs_out), 0),
      },
      chats,
    });
  }));

  app.get('/conversations/:id/messages', wrap(async (req, res) => {
    res.json(await q('SELECT id, direction, sender, body, created_at FROM wa_messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 300', [Number(req.params.id)]).then((r) => r.reverse()));
  }));

  const convForLead = async (leadId) => (await q('SELECT * FROM wa_conversations WHERE lead_id = ? ORDER BY id DESC LIMIT 1', [leadId]))[0];

  app.get('/leads/:leadId/whatsapp', wrap(async (req, res) => {
    const conv = await convForLead(Number(req.params.leadId));
    const messages = conv ? await q('SELECT id, direction, sender, body, created_at FROM wa_messages WHERE conversation_id = ? ORDER BY id ASC LIMIT 300', [conv.id]) : [];
    res.json({ conversation: conv || null, messages });
  }));

  app.post('/leads/:leadId/whatsapp/pause', wrap(async (req, res) => {
    const hours = Math.min(720, Math.max(1, Number(req.body?.hours || 24)));
    await q('UPDATE wa_conversations SET ai_paused_until = DATE_ADD(NOW(), INTERVAL ? HOUR) WHERE lead_id = ?', [hours, Number(req.params.leadId)]);
    res.json({ ok: true });
  }));
  app.post('/leads/:leadId/whatsapp/resume', wrap(async (req, res) => {
    await q('UPDATE wa_conversations SET ai_paused_until = NULL WHERE lead_id = ?', [Number(req.params.leadId)]);
    res.json({ ok: true });
  }));
  app.post('/leads/:leadId/whatsapp/stop', wrap(async (req, res) => {
    await q("UPDATE wa_conversations SET status = 'opted_out', next_followup_at = NULL WHERE lead_id = ?", [Number(req.params.leadId)]);
    res.json({ ok: true });
  }));

  // Staff reply from the CRM (pauses the AI for this chat)
  app.post('/leads/:leadId/whatsapp/send', wrap(async (req, res) => {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'text required' });
    const lead = (await q(`SELECT ${LEAD_COLS} FROM crm_leads WHERE id = ?`, [Number(req.params.leadId)]))[0];
    if (!lead) return res.status(404).json({ error: 'lead not found' });
    const phone = normalizePhone(lead.phone);
    let conv = await convForLead(lead.id);
    const jid = conv?.jid || (wa.sock ? (await wa.sock.onWhatsApp(`91${phone}`))?.find((r) => r.exists)?.jid : null);
    if (!jid) return res.status(409).json({ error: 'number is not on WhatsApp or WhatsApp is not connected' });
    conv = await getOrCreateConversation(phone, jid, lead.id);
    if (conv.status === 'opted_out') return res.status(409).json({ error: 'customer opted out' });
    const id = await sendHuman(jid, text.slice(0, 2000));
    await saveMessage(conv.id, 'out', 'staff', text, id);
    const s = await getSettings();
    await q('UPDATE wa_conversations SET ai_paused_until = DATE_ADD(NOW(), INTERVAL ? HOUR), last_outbound_at = NOW() WHERE id = ?', [s.human_takeover_pause_hours, conv.id]);
    res.json({ ok: true });
  }));

  return app;
}

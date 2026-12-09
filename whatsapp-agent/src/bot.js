// WhatsApp reply bot. The garage number may also be the owner's personal number, so the bot:
// (a) replies only to customers and real leads, (b) never to friends/family, (c) backs off when a human types.
import { decide } from './agent.js';
import { leadActivity, logEvent, notifyManagers, q } from './db.js';
import { LEAD_COLS, findLeadByPhone, getOrCreateConversation, last10, optOut, saveMessage } from './inbox.js';
import { enqueue } from './queue.js';
import { fallbackRule, hasStudioWords, isBareAck, isExplicitCancel, istNow, sanitize } from './rules.js';
import { isOptOut, isValidIndianMobile } from './safety.js';
import { getSettings } from './settings.js';
import { bookVisit, confirmationText, slotProblem, upcomingBooking } from './bookings.js';
import { SPEED } from './whatsapp.js';
import { config } from './config.js';

const BURST_MS = 3500;
const buffers = new Map(); // phone -> {texts, ids, timer, jid, name, key}
const staffTyped = new Map(); // phone -> ms of last real staff message (also read from DB)
const genericSentAt = new Map(); // phone -> ms of last "team will reply shortly"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SPEED));

const PUBLIC_URL = config.publicUrl;
// Job card statuses that mean the car is still with the garage
const OPEN_JOB = "'rfe','estimation','spares_pending','wip','ready','active'";

/** Gateway entry point for every 1-to-1 text message. */
export async function onGatewayMessage(m) {
  if (m.from_me) {
    staffTyped.set(m.phone, Date.now());
    const conv = await getOrCreateConversation(m.phone, m.jid);
    await saveMessage(conv.id, 'out', 'staff', m.text, m.id);
    await q('UPDATE wa_conversations SET last_outbound_at = NOW() WHERE id = ?', [conv.id]);
    return;
  }
  // join quick bursts ("hi" / "bhai" / "price?") into one message
  const b = buffers.get(m.phone) || { texts: [], ids: [] };
  b.texts.push(m.text);
  b.ids.push(m.id);
  Object.assign(b, { jid: m.jid, name: m.name || b.name, key: m.key });
  clearTimeout(b.timer);
  b.timer = setTimeout(() => {
    buffers.delete(m.phone);
    handleIncoming({ phone: m.phone, jid: b.jid, name: b.name, text: b.texts.join('\n'), ids: b.ids.filter(Boolean), key: b.key })
      .catch((e) => logEvent('error', 'wa_bot', `${m.phone}: ${e.message}`));
  }, BURST_MS * SPEED);
  buffers.set(m.phone, b);
}

async function lastStaffAt(phone) {
  const mem = staffTyped.get(phone) || 0;
  const row = (await q(
    `SELECT MAX(m.created_at) t FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id WHERE c.phone = ? AND m.sender = 'staff'`,
    [phone],
  ))[0];
  const db = row?.t ? new Date(row.t.replace(' ', 'T') + '+05:30').getTime() : 0;
  return Math.max(mem, db);
}

/** Staff typed within the last 2 hours, or at any time today (IST). */
async function humanChatting(phone, since = null) {
  const t = await lastStaffAt(phone);
  if (!t) return false;
  if (since !== null) return t > since;
  return Date.now() - t < 2 * 3600000 || istNow(new Date(t)).ymd === istNow().ymd;
}

/** A registered customer, or anyone who has had a job card on this number. */
async function findCustomer(phone) {
  const c = (await q(
    `SELECT id, customer_name AS full_name, mobile_no AS phone FROM customers
     WHERE ${last10('mobile_no')} = ? ORDER BY id DESC LIMIT 1`,
    [phone],
  ))[0];
  if (c) return c;
  const j = (await q(
    `SELECT customer_id AS id, owner_name AS full_name, mobile_no AS phone FROM job_cards
     WHERE is_deleted = 0 AND ${last10('mobile_no')} = ? ORDER BY id DESC LIMIT 1`,
    [phone],
  ))[0];
  return j || null;
}

async function audienceOf(phone, customer, lead, text) {
  if (customer) return 'customer';
  if (lead) return 'lead';
  const r = (await q(
    `SELECT COUNT(*) n FROM wa_inbox WHERE phone = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 90 DAY)
     AND (auto_reply IS NOT NULL AND auto_reply <> '' OR lead_id IS NOT NULL OR customer_id IS NOT NULL)`,
    [phone],
  ))[0];
  if (Number(r.n) > 0) return 'lead';
  return hasStudioWords(text) ? 'new_lead' : 'unknown';
}

/** Next upcoming pending/confirmed booking for this number: reminded ones first, then the earliest slot. */
async function targetBooking(phone) {
  const b = (await q(
    `SELECT id, booking_no AS booking_ref, customer_name, car_name, reg_no AS car_number, service_type AS concerns,
            booking_date, booking_time, status, notes
     FROM advance_bookings
     WHERE ${last10('mobile_no')} = ? AND status IN ('pending','confirmed') AND booking_date >= CURDATE()
     ORDER BY booking_date ASC, booking_time ASC LIMIT 1`,
    [phone],
  ))[0];
  if (!b) return null;
  const d = new Date(`${b.booking_date}T00:00:00+05:30`);
  b.date_text = d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  b.time_text = String(b.booking_time || '').slice(0, 5);
  return b;
}

const STAGE_TEXT = {
  rfe: 'waiting for estimate', estimation: 'estimate being prepared', spares_pending: 'waiting for spare parts',
  wip: 'work in progress', active: 'work in progress', ready: 'ready for delivery',
};

async function customerContext(customer, lead, booking, phone) {
  const ctx = {};
  if (customer) {
    ctx.name = customer.full_name;
    if (customer.id) {
      ctx.cars = await q('SELECT make AS brand, model, reg_no FROM vehicles WHERE customer_id = ? ORDER BY id DESC LIMIT 3', [customer.id]);
    }
    // the car that is in the garage right now (matched by phone, so quick job cards count too)
    const job = (await q(
      `SELECT job_no, status, public_token, estimated_delivery, car_name, reg_no, service_type
       FROM job_cards WHERE is_deleted = 0 AND ${last10('mobile_no')} = ? AND status IN (${OPEN_JOB})
       ORDER BY id DESC LIMIT 1`,
      [phone],
    ))[0];
    if (job) {
      ctx.car_in_garage_now = {
        car: [job.car_name, job.reg_no].filter(Boolean).join(' '),
        job_no: job.job_no,
        work: job.service_type,
        stage: STAGE_TEXT[job.status] || job.status,
        expected_delivery: job.estimated_delivery,
        tracking_link: job.public_token ? `${PUBLIC_URL}/track/${job.public_token}` : null,
      };
    }
    const last = (await q(
      `SELECT job_no, car_name, reg_no, service_type, DATE(COALESCE(closed_at, job_date)) AS done_on FROM job_cards
       WHERE is_deleted = 0 AND ${last10('mobile_no')} = ? AND status IN ('delivered','invoiced','done')
       ORDER BY id DESC LIMIT 1`,
      [phone],
    ))[0];
    if (last) ctx.last_service = last;
    const warranty = (await q(
      `SELECT product_name, work_type, coverage, warranty_months, start_date, end_date, next_visit_date, reg_no
       FROM job_warranties WHERE ${last10('customer_mobile')} = ? ORDER BY id DESC LIMIT 1`,
      [phone],
    ).catch(() => []))[0];
    if (warranty) ctx.warranty = warranty;
  } else if (lead) {
    ctx.name = lead.full_name;
    if (lead.vehicle_make || lead.vehicle_model) ctx.car = [lead.vehicle_make, lead.vehicle_model].filter(Boolean).join(' ');
    if (lead.requirement) ctx.enquired_about = lead.requirement;
  }
  if (booking) {
    ctx.next_booking = {
      id: booking.booking_ref, service: booking.concerns, car: [booking.car_name, booking.car_number].filter(Boolean).join(' '),
      date: booking.booking_date, time: booking.time_text, status: booking.status,
    };
  }
  // Customer-facing prices come only from the price sheet (studio.price_sheet_and_info) on the WhatsApp page.
  // The service catalog holds internal billing rates and is not shown to customers.
  ctx.phone = phone;
  return ctx;
}

function studioInfo(s) {
  return {
    studio_name: s.studio_name,
    address: s.studio_address,
    area: s.studio_area,
    mobile: s.studio_mobile,
    hours: s.studio_hours,
    pickup: s.pickup_info,
    bookings_paused: Boolean(s.bookings_paused),
    ...(s.bookings_paused ? { pause_message: s.bookings_pause_message } : {}),
    price_sheet_and_info: s.business_profile, // the ONLY source for prices
  };
}

async function history(phone) {
  const rows = (await q(
    `SELECT m.direction, m.body FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id
     WHERE c.phone = ? ORDER BY m.id DESC LIMIT 7`,
    [phone],
  )).reverse();
  rows.pop(); // the current message is sent separately
  return rows.slice(-6).map((r) => ({ role: r.direction === 'in' ? 'user' : 'assistant', content: r.body }));
}

async function alertStaff(title, body, leadId) {
  await notifyManagers(title, body, leadId);
}

/** The full decision flow for one (burst-joined) incoming message. */
export async function handleIncoming({ phone, jid, name, text, ids = [], key = null, simulate = false }) {
  const s = await getSettings();
  const row = { phone, name, text, customer_id: null, lead_id: null, booking_id: null, audience: null, category: null, auto_reply: null, auto_action: null, status: 'handled' };
  const save = async () => {
    await q(
      `INSERT INTO wa_inbox (phone, name, text, audience, customer_id, lead_id, booking_id, category, auto_reply, auto_action, status, msg_ids)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [phone, row.name, String(text).slice(0, 4000), row.audience, row.customer_id, row.lead_id, row.booking_id, row.category, row.auto_reply, row.auto_action, row.status, ids.join(',').slice(0, 500)],
    );
  };

  // 1. duplicate check
  if (!simulate && ids.length) {
    const seen = await q('SELECT msg_id FROM wa_processed WHERE msg_id IN (?)', [ids]);
    if (seen.length === ids.length) return { skipped: 'duplicate' };
    await q('INSERT IGNORE INTO wa_processed (msg_id) VALUES ?', [ids.map((i) => [i])]);
  }

  // 2. who is it
  const customer = await findCustomer(phone);
  let lead = await findLeadByPhone(phone);
  row.customer_id = customer?.id || null;
  row.lead_id = lead?.id || null;
  const conv = await getOrCreateConversation(phone, jid, lead?.id || null);
  if (!simulate) {
    await saveMessage(conv.id, 'in', 'customer', text, ids[ids.length - 1] || null);
    await q('UPDATE wa_conversations SET last_inbound_at = NOW(), next_followup_at = NULL WHERE id = ?', [conv.id]);
    await q("INSERT INTO automation_daily (day, replies_received) VALUES (CURDATE(), 1) ON DUPLICATE KEY UPDATE replies_received = replies_received + 1");
  }
  row.audience = await audienceOf(phone, customer, lead, text);

  // 3. a human is chatting in this chat
  if (!simulate && (await humanChatting(phone))) {
    Object.assign(row, { status: 'needs_attention', auto_action: 'human_chatting' });
    await save();
    return row;
  }

  // 4. admin switches
  if ((s.wa_bot_blocklist || []).includes(phone)) {
    Object.assign(row, { status: 'ignored', auto_action: 'blocked_number' });
    await save();
    return row;
  }
  if (!s.ai_replies_enabled) {
    Object.assign(row, { status: 'needs_attention', auto_action: 'bot_off' });
    await save();
    if (row.audience !== 'unknown') await alertStaff('WhatsApp needs a reply', `${name || phone}: "${text.slice(0, 150)}" (bot is off)`, lead?.id);
    return row;
  }

  // opt-out (customers and leads only - friends saying "stop" are not our business)
  if (row.audience !== 'unknown' && isOptOut(text)) {
    await optOut(conv, lead?.id, text.slice(0, 80));
    Object.assign(row, { status: 'handled', auto_action: 'opted_out', category: 'other' });
    await save();
    return row;
  }
  if (conv.status === 'opted_out') {
    Object.assign(row, { status: 'needs_attention', auto_action: 'opted_out_customer' });
    await save();
    if (row.audience !== 'unknown') await alertStaff('WhatsApp needs a reply', `${name || phone} (opted out earlier) wrote: "${text.slice(0, 150)}"`, lead?.id);
    return row;
  }

  // 5. wait so a human can answer first
  if (!simulate) {
    const startedAt = Date.now();
    const wait = row.audience === 'customer' ? Number(process.env.WA_REPLY_WAIT_CUSTOMER_MS || s.reply_wait_customer_ms) : Number(process.env.WA_REPLY_WAIT_LEAD_MS || s.reply_wait_lead_ms);
    await sleep(wait);
    if (await humanChatting(phone, startedAt)) {
      Object.assign(row, { status: 'needs_attention', auto_action: 'human_chatting' });
      await save();
      return row;
    }
  }

  // 6. target booking (customers and leads with a booking on this number)
  const booking = row.audience === 'unknown' ? null : await targetBooking(phone);
  row.booking_id = booking?.id || null;

  // 7. AI agent
  const chattedBefore = Number((await q('SELECT COUNT(*) n FROM wa_messages WHERE conversation_id = ?', [conv.id]))[0].n) > 1;
  const ctx = { studio: studioInfo(s), customer: await customerContext(customer, lead, booking, phone), audience: row.audience, chattedBefore };
  let d = await decide(s, ctx, await history(phone), text);
  let usedRules = false;

  if (!d) {
    // every model failed -> old keyword rules (never for unknown numbers)
    usedRules = true;
    d = fallbackRule(text, { audience: row.audience, booking, studio: ctx.studio, trackingLink: ctx.customer.car_in_garage_now?.tracking_link });
    if (!d && row.audience !== 'unknown') {
      const last = genericSentAt.get(phone) || 0;
      d = Date.now() - last > 12 * 3600000 ? { reply: 'Thanks for your message! Our team will reply shortly.', intent: 'other', action: 'handoff', generic: true } : { reply: '', intent: 'other', action: 'handoff' };
    }
    if (d) d.about_studio = row.audience !== 'unknown';
  }

  // unknown numbers: silence unless clearly about the studio (friends and family)
  if (row.audience === 'unknown' && (!d || d.about_studio === false)) {
    Object.assign(row, { status: 'ignored', auto_action: 'not_for_bot', category: d?.intent || null });
    await save();
    return row;
  }
  if (!d) {
    Object.assign(row, { status: 'needs_attention', auto_action: 'ai_down' });
    await save();
    return row;
  }
  row.category = d.intent;

  // a genuine new lead -> CRM lead (so the team sees it on the Leads page)
  if (!simulate && !lead && !customer && (row.audience === 'new_lead' || d.about_studio) && s.reply_to_unknown_numbers && isValidIndianMobile(phone)) {
    lead = await createLead(phone, name, text);
    row.lead_id = lead?.id || null;
    if (lead) await q('UPDATE wa_conversations SET lead_id = ? WHERE id = ?', [lead.id, conv.id]);
  }

  // 8. the AI only suggests; the server decides
  let reply = sanitize(d.reply);
  let action = d.action;
  let status = 'handled';
  const bare = isBareAck(text);
  if (bare && ['confirm_booking', 'cancel_booking'].includes(action)) action = 'none';
  if (action === 'book_visit' && booking) action = 'reschedule'; // one upcoming visit per number: move it
  const visitName = booking?.customer_name || customer?.full_name || lead?.full_name || name;
  // Book or move a visit (never in the test box: it only shows what would be sent)
  const book = async (verb) => {
    const args = { phone, name: visitName, carName: [lead?.vehicle_make, lead?.vehicle_model].filter(Boolean).join(' ') || null, concerns: lead?.requirement || null, date: d.visit.date, time: d.visit.time, source: 'WhatsApp', leadId: lead?.id || null, note: `Customer: "${text.slice(0, 200)}"` };
    const b = simulate ? { booking_ref: 'TEST', booking_date: args.date, booking_time: args.time, moved: verb === 'moved' } : await bookVisit(args);
    row.booking_id = b.id || row.booking_id;
    return confirmationText(b, s, visitName);
  };

  if (['confirm_booking', 'cancel_booking', 'reschedule'].includes(action) && !booking) {
    reply = "I can't see an upcoming booking on this number. Which date was it for?";
    action = 'no_booking_found';
    status = 'needs_attention';
  } else if (action === 'confirm_booking') {
    await q("UPDATE advance_bookings SET status = 'confirmed' WHERE id = ? AND status = 'pending'", [booking.id]);
    action = 'booking_confirmed';
  } else if (action === 'cancel_booking') {
    if (isExplicitCancel(text)) {
      await q("UPDATE advance_bookings SET status = 'cancelled', notes = CONCAT(COALESCE(notes, ''), ?) WHERE id = ?", [`\n[WhatsApp ${istNow().text}] Cancelled by customer: "${text.slice(0, 200)}"`, booking.id]);
      reply = `${reply ? `${reply}\n` : ''}Your booking #${booking.booking_ref} on ${booking.date_text} is cancelled.`;
      action = 'booking_cancelled';
      status = 'needs_attention';
      await alertStaff('WhatsApp booking cancelled', `${booking.customer_name || phone} cancelled booking #${booking.booking_ref} (${booking.date_text})`, lead?.id);
    } else {
      reply = `Just to confirm — cancel your booking #${booking.booking_ref} on ${booking.date_text}? Reply CANCEL and it's done.`;
      action = 'cancel_confirm_asked';
    }
  } else if (action === 'reschedule' && d.visit && !slotProblem(d.visit.date, d.visit.time, s)) {
    reply = await book('moved');
    action = 'visit_moved';
  } else if (action === 'reschedule') {
    await q('UPDATE advance_bookings SET notes = CONCAT(COALESCE(notes, \'\'), ?) WHERE id = ?', [`\n[WhatsApp ${istNow().text}] Customer asked to reschedule: "${text.slice(0, 200)}"`, booking.id]);
    action = 'reschedule_requested';
    status = 'needs_attention';
  } else if (action === 'book_visit') {
    const problem = d.visit ? slotProblem(d.visit.date, d.visit.time, s) : 'missing date or time';
    if (!problem) {
      reply = await book('booked');
      action = 'visit_booked';
    } else if (problem === 'bookings paused') {
      reply = s.bookings_pause_message || 'Bookings are paused right now - the team will get back to you shortly.';
      action = 'bookings_paused';
      status = 'needs_attention';
    } else if (problem === 'outside studio hours') {
      reply = `We are open ${s.studio_hours}. Which time in that window suits you?`;
      action = 'visit_time_asked';
    } else {
      reply = reply || 'Which day and time would suit you to bring the car in?';
      action = 'visit_time_asked';
    }
  } else if (action === 'handoff' || d.intent === 'complaint') {
    status = 'needs_attention';
  }

  if (!reply) {
    Object.assign(row, { status: status === 'needs_attention' ? status : 'handled', auto_action: action === 'none' ? 'no_reply_needed' : action });
    await save();
    if (status === 'needs_attention') await alertStaff('WhatsApp needs a reply', `${name || phone}: "${text.slice(0, 150)}"`, lead?.id);
    return row;
  }

  // 9. send through the reply queue
  if (!simulate) {
    try {
      const id = await enqueue('reply', { jid, phone, text: reply });
      await saveMessage(conv.id, 'out', 'ai', reply, id);
      await q('UPDATE wa_conversations SET last_outbound_at = NOW() WHERE id = ?', [conv.id]);
      await q('INSERT INTO automation_daily (day, ai_replies) VALUES (CURDATE(), 1) ON DUPLICATE KEY UPDATE ai_replies = ai_replies + 1');
      if (d.generic) genericSentAt.set(phone, Date.now());
    } catch (e) {
      Object.assign(row, { status: 'needs_attention', auto_action: `send_failed: ${e.message}`.slice(0, 60), auto_reply: reply });
      await save();
      await alertStaff('WhatsApp needs a reply', `${name || phone}: "${text.slice(0, 150)}" (bot could not send: ${e.message})`, lead?.id);
      return row;
    }
  }
  Object.assign(row, { auto_reply: reply, auto_action: `${action}${usedRules ? ' (rules)' : ''}`, status });
  await save();
  const hasVisit = ['visit_booked', 'visit_moved'].includes(action) || (!simulate && Boolean(await upcomingBooking(phone)));
  if (hasVisit && !simulate) await q('UPDATE wa_conversations SET next_followup_at = NULL WHERE id = ?', [conv.id]);
  if (lead && !hasVisit && (s.followup_statuses || []).includes(lead.status === 'new' ? 'contacted' : lead.status)) {
    const mins = Math.round((s.followup_after_hours_min + Math.random() * (s.followup_after_hours_max - s.followup_after_hours_min)) * 60);
    await q('UPDATE wa_conversations SET outreach_stage = 1, next_followup_at = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?', [mins, conv.id]);
  }
  if (lead) {
    if (lead.status === 'new') await q("UPDATE crm_leads SET lead_status = 'contacted' WHERE id = ? AND lead_status = 'new'", [lead.id]);
    await leadActivity(lead.id, 'whatsapp_ai_reply', `Customer: "${text.slice(0, 150)}" → AI: "${reply.slice(0, 200)}"`);
  }
  if (status === 'needs_attention') await alertStaff('WhatsApp needs a reply', `${name || phone}: "${text.slice(0, 150)}" → ${action}`, lead?.id);
  return row;
}

async function createLead(phone, name, firstText) {
  const existing = await findLeadByPhone(phone);
  if (existing) return existing;
  const r = await q(
    "INSERT INTO crm_leads (customer_name, mobile_no, source, lead_status, notes) VALUES (?, ?, 'whatsapp', 'new', ?)",
    [(name || 'WhatsApp Customer').slice(0, 150), phone, `First WhatsApp message: ${String(firstText).slice(0, 500)}`],
  );
  await leadActivity(r.insertId, 'created', 'Lead created automatically from an incoming WhatsApp message (AI bot)');
  await notifyManagers('New WhatsApp lead', `${name || phone} messaged on WhatsApp. The AI is replying.`, r.insertId);
  return (await q(`SELECT ${LEAD_COLS} FROM crm_leads WHERE id = ?`, [r.insertId]))[0] || null;
}

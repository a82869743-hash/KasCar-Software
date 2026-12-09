import { q } from './db.js';

/** All bot behaviour is editable from the CRM's WhatsApp page (Settings tab). */
export const DEFAULTS = {
  // Master switches - everything starts OFF until an admin turns it on in the CRM
  wa_enabled: false, // connect + reply to customers
  outreach_enabled: false, // proactively message new leads
  ai_replies_enabled: true, // AI answers incoming chats (when wa_enabled)
  reply_to_unknown_numbers: true, // new numbers that message us become CRM leads

  // Anti-ban safety
  working_hours_start: '10:00',
  working_hours_end: '19:30',
  working_days: [1, 2, 3, 4, 5, 6, 0], // 0 = Sunday
  warmup_start_per_day: 10, // first day's max new chats
  warmup_increment_per_day: 5, // added each day the number has been active
  max_new_chats_per_day: 50, // hard ceiling after warm-up
  min_gap_minutes: 4, // random gap between two new-lead messages
  max_gap_minutes: 12,
  max_messages_per_minute: 6, // across all chats
  followup_after_hours_min: 44, // gap between follow-ups if no reply
  followup_after_hours_max: 72,
  max_followups: 3, // WhatsApp follow-ups per lead while they stay silent
  followup_statuses: ['new', 'contacted'], // crm_leads.lead_status values the AI follows up
  human_takeover_pause_hours: 24, // staff typed in a chat -> AI stays quiet
  lead_backfill_days: 30, // also follow up leads active in the last N days (0 = only leads created after switching on)
  min_reply_rate_pct: 8, // below this (after 25 chats) daily cap is halved

  // Campaigns are never a blast
  campaign_min_days: 7, // every campaign is spread over at least this many working days
  campaign_max_per_day: 10, // campaign messages per day, all campaigns together
  max_bulk_per_hour: 4, // campaigns + AI lead follow-ups together, per hour
  max_bulk_per_day: 20, // campaigns + AI lead follow-ups together, per day
  campaign_pause_reply_pct: 5, // after 15 sends, a campaign with fewer replies than this % pauses itself
  campaign_optout_line: 'Reply STOP if you do not want these messages.', // added to every campaign message ('' = off)
  cooldown_hours_after_restriction: 48, // no campaigns / follow-ups for this long after WhatsApp lifts a restriction
  service_hours_start: '08:00', // job card messages, reminders and bills are held overnight
  service_hours_end: '21:30',
  gateway_min_gap_seconds: 60, // gap between website / lead-welcome / warranty messages
  campaign_unique_messages: true, // AI rewrites each campaign message for each person (same facts, fresh wording)
  bulk_paused_until: null, // set automatically after a WhatsApp restriction (ISO time)
  outreach_activated_at: null,

  // Reply bot (the garage phone may also be the owner's personal number)
  wa_bot_blocklist: [], // 10-digit numbers the bot never replies to (friends, family, staff)
  reply_wait_customer_ms: 20000, // wait so a human can answer first
  reply_wait_lead_ms: 75000,
  studio_name: 'Your Garage Name',
  business_type: 'a car service and detailing garage in <city>', // one line used in AI prompts
  studio_address: 'Full address here',
  studio_area: 'Area, City',
  studio_mobile: '+91 00000 00000',
  studio_hours: 'Every day 9 AM - 9 PM',
  pickup_info: '',
  bookings_paused: false,
  visit_hours_start: '09:00', // the AI only books garage visits in this window
  visit_hours_end: '20:30',
  bookings_pause_message: '',

  // AI
  groq_model: 'openai/gpt-oss-120b',
  groq_fallback_model: 'openai/gpt-oss-20b',
  agent_name: 'Riya',
  business_profile: `<Garage name> - car service, repair and detailing in <city>. Since <year>.
Address: <full address>. Open <days/hours>.
Phone/WhatsApp: <number>. Website: <site>
General service: from <price>. Car wash: from <price>.
Ceramic coating: from <price>, <years> warranty. PPF: from <price>, <years> warranty.
Also: denting & painting, AC service, batteries, tyres, insurance claims, pick-up & drop.
Offer: <current offer, or delete this line>.
Prices are starting prices - exact quote after inspecting the car.`,
  links: {
    website: 'https://example.com',
    location: 'https://maps.google.com/?q=Your+Business',
  },
  goal: 'Answer service questions and book a garage visit (date + time) for the customer.',

};

let cache = null;
let cacheAt = 0;

export async function getSettings() {
  if (cache && Date.now() - cacheAt < 15000) return cache;
  const rows = await q('SELECT k, v FROM automation_settings');
  // v is JSON text (MariaDB has no real JSON type); a decoded value is accepted too
  const parse = (v) => {
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return v; }
  };
  const stored = Object.fromEntries(rows.map((r) => [r.k, parse(r.v)]));
  cache = { ...DEFAULTS, ...stored };
  cacheAt = Date.now();
  return cache;
}

export async function updateSettings(patch) {
  const allowed = Object.keys(DEFAULTS);
  for (const [k, v] of Object.entries(patch || {})) {
    if (!allowed.includes(k)) continue;
    await q('INSERT INTO automation_settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [
      k,
      JSON.stringify(v),
    ]);
  }
  // first time outreach is switched on: remember when, so old leads are never blasted
  if (patch?.outreach_enabled === true) {
    const s = await getSettings();
    if (!s.outreach_activated_at) {
      await q('INSERT INTO automation_settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v = VALUES(v)', [
        'outreach_activated_at',
        JSON.stringify(new Date().toISOString()),
      ]);
    }
  }
  cache = null;
  return getSettings();
}

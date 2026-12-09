// Pure WhatsApp bot rules (no I/O) - unit tested in test/rules.test.js

/** Words that mean the message is about the garage (English, Hinglish, Hindi, Gujarati). */
// Customise for your business: product names, common questions, your brand name.
const STUDIO_WORDS = [
  'price', 'prices', 'rate', 'rates', 'kitna', 'kitne', 'cost', 'charges', 'fees', 'book', 'booking', 'slot', 'appointment',
  'service', 'package', 'plan', 'offer', 'discount', 'warranty', 'delivery', 'pickup', 'pick up', 'drop', 'timing', 'open',
  'address', 'location', 'available', 'details', 'info', 'demo', 'visit',
  'car', 'gaadi', 'gadi', 'repair', 'wash', 'washing', 'polish', 'ceramic', 'coating', 'ppf', 'detailing', 'denting', 'dent',
  'painting', 'scratch', 'battery', 'tyre', 'tire', 'brake', 'clutch', 'engine', 'oil', 'ac', 'insurance', 'claim',
  'estimate', 'invoice', 'bill', 'ready', 'status', 'garage', 'mechanic',
  'रेट', 'कितना', 'बुकिंग', 'सर्विस', 'गाड़ी', 'ભાવ', 'બુકિંગ', 'ગાડી',
];

export function hasStudioWords(text) {
  const t = ` ${String(text || '').toLowerCase()} `;
  return STUDIO_WORDS.some((w) => t.includes(w.trim().length <= 3 ? ` ${w.trim()} ` : w));
}

/** Explicit cancel wording - only then is a booking cancelled without asking. */
const CANCEL_RE = /(cancel|cancle|cancl|radd|रद्द|nahi aa (paunga|paungi|sakta|sakti|payenge)|nahi aa paye?nge|mat aana|nai aavi shakis|nahi aavi shak)/i;
export const isExplicitCancel = (text) => CANCEL_RE.test(String(text || ''));

/** A bare "no / ok / yes" alone is never a confirm or cancel. */
const BARE = /^\s*(no+|nahi+|nahin|na|nope|ok+|okay|okk+|k|yes+|ya+|haa*n?|ji|hmm+|👍|🙏|👌)\s*[.!]*\s*$/i;
export const isBareAck = (text) => BARE.test(String(text || ''));

/** Keyword fallback when every AI model is down. Returns {reply, intent, action} or null. */
export function fallbackRule(text, { audience, booking, studio, trackingLink }) {
  if (audience === 'unknown') return null;
  const t = String(text || '').toLowerCase();
  const has = (re) => re.test(t);
  if (isBareAck(t)) return { reply: '', intent: 'other', action: 'none' };
  if (has(/\b(yes|confirm|confirmed|done|pakka|aa raha|aa rahi|aaunga|aaungi|coming)\b/) && booking) {
    return { reply: `Great, see you on ${booking.date_text} at ${booking.time_text}.`, intent: 'confirmation', action: 'confirm_booking' };
  }
  if (isExplicitCancel(t)) return { reply: '', intent: 'cancellation', action: 'cancel_booking' };
  if (has(/(reschedule|postpone|change (the )?(date|time|slot)|dusre din|kal aa|another day|date badal)/)) {
    return { reply: 'Sure, our team will call you to fix a new slot.', intent: 'reschedule', action: 'reschedule' };
  }
  if (has(/(status|ready|kab tak|kab milegi|done kya|ho gaya|update)/)) {
    if (trackingLink) return { reply: `You can see live status of your car here: ${trackingLink}`, intent: 'status_query', action: 'none' };
    return { reply: 'Let me check with the team and update you shortly.', intent: 'status_query', action: 'handoff' };
  }
  if (has(/(price|rate|kitna|kitne|cost|charges|package)/)) {
    return { reply: `Prices depend on the car size and package. Share your car model and the team will send the exact rate.`, intent: 'pricing_query', action: 'handoff' };
  }
  if (has(/(book|booking|slot|appointment)/)) {
    return { reply: 'Sure! Which day and time suits you, and which car is it?', intent: 'booking_query', action: 'handoff' };
  }
  if (has(/(complain|complaint|bad|worst|damage|scratch(ed)? (hua|ho gaya)|refund|kharab|problem)/)) {
    return { reply: 'Really sorry about this. Our team will call you shortly to sort it out.', intent: 'complaint', action: 'handoff' };
  }
  if (has(/(thank|thanks|thx|dhanyavad|shukriya|aabhar)/)) return { reply: 'Welcome 🙏', intent: 'feedback', action: 'none' };
  if (has(/^(hi+|hello|hey|hii+|namaste|kem cho|good (morning|evening|afternoon))\b/)) {
    return { reply: `Hi! This is ${studio?.studio_name || 'the garage'}. How can we help you?`, intent: 'greeting', action: 'none' };
  }
  return null;
}

/** Clean text before sending: no markdown, no AI disclaimers, sane length. */
export function sanitize(text) {
  let t = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/\[(.+?)\]\((https?:\/\/[^)]+)\)/g, '$1: $2')
    .replace(/(as an ai|i am an ai|i'm an ai|language model|i am a bot|i'm a bot)[^.!?]*[.!?]?/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (t.length > 900) t = t.slice(0, 900).replace(/\s+\S*$/, '') + '…';
  return t;
}

export const INTENTS = ['confirmation', 'cancellation', 'reschedule', 'booking_query', 'pricing_query', 'status_query', 'complaint', 'feedback', 'greeting', 'other'];
export const ACTIONS = ['none', 'confirm_booking', 'cancel_booking', 'reschedule', 'book_visit', 'handoff'];

/** Parse the agent's JSON safely. */
export function parseDecision(raw) {
  const clean = String(raw || '').replace(/<think>[\s\S]*?<\/think>/g, '');
  const m = clean.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    return {
      reply: typeof o.reply === 'string' ? o.reply : '',
      intent: INTENTS.includes(o.intent) ? o.intent : 'other',
      action: ACTIONS.includes(o.action) ? o.action : 'none',
      about_studio: o.about_studio !== false,
      visit: o.visit && typeof o.visit === 'object' ? { date: String(o.visit.date || '').slice(0, 10), time: String(o.visit.time || '').slice(0, 5) } : null,
    };
  } catch {
    return null;
  }
}

/** IST helpers */
export function istNow(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'long' });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, text: `${p.weekday}, ${p.day}-${p.month}-${p.year} ${p.hour}:${p.minute}` };
}

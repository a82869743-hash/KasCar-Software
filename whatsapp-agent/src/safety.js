// Pure anti-ban rules (no I/O) - unit tested in test/safety.test.js

const TZ = 'Asia/Kolkata';

export function istParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
  });
  const p = Object.fromEntries(f.formatToParts(date).map((x) => [x.type, x.value]));
  const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return { day: days[p.weekday], minutes: Number(p.hour) * 60 + Number(p.minute), ymd: `${p.year}-${p.month}-${p.day}` };
}

const toMin = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + (m || 0);
};

export function inWorkingHours(s, date = new Date()) {
  const { day, minutes } = istParts(date);
  return s.working_days.includes(day) && minutes >= toMin(s.working_hours_start) && minutes < toMin(s.working_hours_end);
}

/** Service messages (job card updates, reminders, bills): any day, but never at night. */
export function inServiceHours(s, date = new Date()) {
  const { minutes } = istParts(date);
  return minutes >= toMin(s.service_hours_start || '08:00') && minutes < toMin(s.service_hours_end || '21:30');
}

/** Warm-up: new numbers start low and grow slowly - the #1 protection for a fresh number. */
export function dailyCap(s, activeDays, waQuota = null, replyRatePct = null, sentTotal = 0) {
  let cap = Math.min(s.max_new_chats_per_day, s.warmup_start_per_day + Math.max(0, activeDays) * s.warmup_increment_per_day);
  if (replyRatePct !== null && sentTotal >= 25 && replyRatePct < s.min_reply_rate_pct) cap = Math.floor(cap / 2);
  if (waQuota && Number.isFinite(waQuota.total) && Number.isFinite(waQuota.used)) {
    // never go above 70% of WhatsApp's own new-chat quota for this cycle
    cap = Math.min(cap, Math.max(0, Math.floor(waQuota.total * 0.7) - waQuota.used + (waQuota.sentToday || 0)));
  }
  return Math.max(0, cap);
}

export function randomGapMs(s, rnd = Math.random) {
  const min = s.min_gap_minutes * 60000;
  const max = s.max_gap_minutes * 60000;
  return Math.round(min + rnd() * (max - min));
}

/** How long a human would take to read + type this reply. */
export function typingDelayMs(text, rnd = Math.random) {
  const chars = String(text).length;
  const think = 2500 + rnd() * 4000;
  const type = Math.min(14000, chars * (45 + rnd() * 35));
  return Math.round(think + type);
}

const OPT_OUT = [
  /\bstop\b/i, /\bunsubscribe\b/i, /don'?t (message|msg|text|call)/i, /not interested/i, /no thanks?\b/i,
  /\bband karo\b/i, /\bmat (bhejo|karo|bhejna)\b/i, /\bnahi chahiye\b/i, /\bnahin chahiye\b/i,
  /\bspam\b/i, /\bnathi joitu\b/i, /\bnai joie\b/i, /\bmessage na kar/i, /नहीं चाहिए/, /मत भेज/, /बंद करो/, /નથી જોઈતું/,
];

export function isOptOut(text) {
  return OPT_OUT.some((r) => r.test(String(text || '')));
}

export function normalizePhone(raw) {
  const d = String(raw || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) return d.slice(2);
  if (d.length === 11 && d.startsWith('0')) return d.slice(1);
  return d.slice(-10);
}

export const isValidIndianMobile = (p) => /^[6-9]\d{9}$/.test(p);

/** Clean AI output so it reads like a person typed it on WhatsApp. */
export function humanize(text) {
  let t = String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/g, '')
    .replace(/^#+\s*/gm, '') // markdown headings
    .replace(/\*\*(.+?)\*\*/g, '*$1*') // **bold** -> WhatsApp *bold*
    .replace(/^\s*[-•]\s+/gm, '• ')
    .replace(/\[(.+?)\]\((https?:\/\/[^)]+)\)/g, '$1: $2') // markdown links -> plain
    .replace(/\n{3,}/g, '\n\n')
    .replace(/(as an ai|i am an ai language model|i'm just an ai)[^.]*\.?/gi, '')
    .trim();
  if (t.length > 700) t = t.slice(0, 700).replace(/\s+\S*$/, '') + '…';
  return t;
}

/** Long replies become 2 natural bubbles, like people do. */
export function splitBubbles(text) {
  const t = String(text).trim();
  if (t.length < 260) return [t];
  const parts = t.split(/\n\n+/);
  if (parts.length >= 2) {
    const mid = Math.ceil(parts.length / 2);
    return [parts.slice(0, mid).join('\n\n'), parts.slice(mid).join('\n\n')];
  }
  return [t];
}

/** First contact must never contain links or media - the strongest spam signal for new chats. */
export function stripLinks(text) {
  return String(text).replace(/https?:\/\/\S+/g, '').replace(/www\.\S+/g, '').replace(/[ \t]{2,}/g, ' ').trim();
}

const HONORIFICS = /^(mr|mrs|ms|miss|mst|dr|shri|shree|smt|sri|prof|er|adv|capt|col|m\/s|ms\.)$/i;

/** "MR MEET  PATEL" -> "Meet", "Dr. A" -> null. Null when there is no usable first name. */
export function firstName(raw) {
  const words = String(raw || '')
    .replace(/\(.*?\)/g, ' ')
    .split(/[\s.,]+/)
    .filter(Boolean)
    .filter((w) => !HONORIFICS.test(w));
  const w = words[0];
  if (!w || w.length < 2 || !/^[\p{L}]+$/u.test(w)) return null;
  return w[0].toUpperCase() + w.slice(1).toLowerCase();
}

/** Put the customer's first name into a message. "Hi {name}," becomes "Hi," when there is no usable name. */
export function personalize(message, rawName) {
  const n = firstName(rawName);
  if (n) return String(message).replaceAll('{name}', n);
  return String(message)
    .replace(/[ \t]*\{name\}[ \t]*([,!])/g, '$1')
    .replaceAll('{name}', '')
    .replace(/[ \t]{2,}/g, ' ');
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * Campaign pacing: never a blast. Recipients are spread over at least `minDays` working days
 * (more days when the list is long, so no day goes above `perDay`), at random times inside working hours.
 * Returns one IST 'YYYY-MM-DD HH:MM:SS' send-not-before time per recipient, in order.
 */
export function spreadSchedule(count, s, { minDays = 7, perDay = 10, now = new Date(), rnd = Math.random } = {}) {
  if (count <= 0) return [];
  const days = Math.max(minDays, Math.ceil(count / Math.max(1, perDay)));
  const start = toMin(s.working_hours_start);
  const end = toMin(s.working_hours_end);
  // the working days to use, starting today if at least 2 working hours are left
  const slots = [];
  for (let i = 0; slots.length < days && i < days * 3 + 14; i++) {
    const d = new Date(now.getTime() + i * 86400000);
    const p = istParts(d);
    if (!s.working_days.includes(p.day)) continue;
    const from = i === 0 ? Math.max(start, p.minutes + 15) : start;
    if (end - from < 120) continue;
    slots.push({ ymd: p.ymd, from });
  }
  const out = [];
  for (let k = 0; k < count; k++) {
    const slot = slots[Math.floor((k * slots.length) / count)];
    const m = Math.floor(slot.from + rnd() * (end - slot.from - 10));
    out.push(`${slot.ymd} ${pad(Math.floor(m / 60))}:${pad(m % 60)}:${pad(Math.floor(rnd() * 60))}`);
  }
  return out.sort();
}

/** IST time string `minutes` from now, for not_before columns. */
export function istIn(minutes, now = new Date()) {
  return new Date(now.getTime() + minutes * 60000).toLocaleString('sv-SE', { timeZone: TZ });
}

/** Facts that a reworded campaign message must keep word for word: numbers, %, CAPITAL keywords, links. */
export function campaignFacts(text) {
  const t = String(text || '');
  const nums = (t.match(/\d[\d,.]*\d|\d/g) || []).map((n) => n.replace(/[,]/g, '').replace(/\.$/, ''));
  const caps = t.match(/\b[A-Z]{3,}\b/g) || [];
  const links = t.match(/https?:\/\/\S+|www\.\S+/g) || [];
  return { nums: [...new Set(nums)], caps: [...new Set(caps)], links: [...new Set(links)] };
}

/** True when `variant` keeps every fact of `base` and adds no new number or link. */
export function keepsFacts(base, variant) {
  const a = campaignFacts(base);
  const b = campaignFacts(variant);
  const v = String(variant || '');
  if (!a.nums.every((n) => b.nums.includes(n))) return false;
  if (!a.caps.every((w) => v.includes(w))) return false;
  if (!a.links.every((l) => v.includes(l))) return false;
  if (b.links.some((l) => !a.links.includes(l))) return false;
  if (b.nums.some((n) => !a.nums.includes(n))) return false; // no invented prices or dates
  return true;
}

const words = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
const trigrams = (t) => {
  const w = words(t);
  const out = new Set();
  for (let i = 0; i + 2 < w.length; i++) out.add(`${w[i]} ${w[i + 1]} ${w[i + 2]}`);
  return out;
};

/** 0..1 overlap of 3-word phrases. Two campaign messages above 0.5 read as the same message. */
export function similarity(a, b) {
  const x = trigrams(a);
  const y = trigrams(b);
  if (!x.size || !y.size) return words(a).join(' ') === words(b).join(' ') ? 1 : 0;
  let common = 0;
  for (const g of x) if (y.has(g)) common++;
  return common / Math.min(x.size, y.size);
}

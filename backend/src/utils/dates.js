// Business-local dates. toISOString() is UTC, which in India gives yesterday's
// date between 00:00 and 05:30 — wrong for job, invoice and estimate numbers.
const TZ = process.env.APP_TZ || 'Asia/Kolkata';

const pad = (n) => String(n).padStart(2, '0');

function parts(d = new Date()) {
  const o = {};
  for (const p of new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(d)) o[p.type] = p.value;
  return o;
}

/** 'YYYY-MM-DD' for today (or the given instant) in the business time zone. */
function todayLocal(d = new Date()) {
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day}`;
}

/** 'YYYY-MM-DD HH:MM:SS' in the business time zone. */
function nowLocalDateTime(d = new Date()) {
  const p = parts(d);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** Last day of a month as 'YYYY-MM-DD' (month is 1-12). */
function monthEnd(year, month) {
  const y = parseInt(year, 10), m = parseInt(month, 10);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad(m)}-${pad(last)}`;
}

module.exports = { TZ, todayLocal, nowLocalDateTime, monthEnd };

// One place to write cash-book entries, so every entry carries its payment mode
// (cash / UPI / card / bank / cheque). Cash goes to the Cash book, the rest to the UPI & Bank book.
const { nowLocalDateTime } = require('./dates');

const MODES = ['cash', 'upi', 'card', 'bank', 'cheque', 'other'];

/** Normalise the many ways a mode is written ("GPay", "NEFT", "Online"...) to one of MODES. */
function normMode(m) {
  const s = String(m || '').toLowerCase().trim();
  if (!s) return 'cash';
  if (/cash/.test(s)) return 'cash';
  if (/upi|gpay|google ?pay|phone ?pe|paytm|bhim|qr/.test(s)) return 'upi';
  if (/card|credit|debit|swipe|pos/.test(s)) return 'card';
  if (/cheque|check|chq/.test(s)) return 'cheque';
  if (/bank|neft|rtgs|imps|transfer|online|net ?banking|account/.test(s)) return 'bank';
  return MODES.includes(s) ? s : 'other';
}

/** Book a mode belongs to. */
const bookOf = (mode) => (normMode(mode) === 'cash' ? 'cash' : 'bank');

/** Turn 'YYYY-MM-DD' (or empty) into a local 'YYYY-MM-DD HH:MM:SS'. */
function entryDateTime(date) {
  const now = nowLocalDateTime();
  if (!date) return now;
  const d = String(date);
  return d.length === 10 ? `${d} ${now.slice(11)}` : d.replace('T', ' ').slice(0, 19);
}

/**
 * Insert one cash-book entry. `conn` may be the pool or a transaction connection.
 * Returns the new id.
 */
async function addCashEntry(conn, { type, amount, category, description, date, mode, source = null, staffId = null }) {
  if (!['in', 'out'].includes(type)) throw new Error('type must be in or out');
  const amt = Math.round(Number(amount) * 100) / 100;
  if (!(amt > 0)) throw new Error('amount must be more than 0');
  const [r] = await conn.execute(
    `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode, source, staff_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [type, amt, String(category || 'Other').slice(0, 100), String(description || '').slice(0, 500), entryDateTime(date), normMode(mode), source, staffId]
  );
  return r.insertId;
}

module.exports = { MODES, normMode, bookOf, entryDateTime, addCashEntry };

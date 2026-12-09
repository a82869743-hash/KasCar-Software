// Garage visits booked by the AI on WhatsApp become real rows in Advance Bookings,
// and the customer gets a WhatsApp confirmation.
import { leadActivity, logEvent, notifyManagers, q } from './db.js';
import { getOrCreateConversation, last10, saveMessage } from './inbox.js';
import { enqueue } from './queue.js';
import { istNow } from './rules.js';
import { getSettings } from './settings.js';
import { isValidIndianMobile, normalizePhone } from './safety.js';
import { lookup, wa } from './whatsapp.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)(?::\d{2})?$/;

/** Next pending/confirmed visit for this number (today or later). */
export async function upcomingBooking(phone) {
  return (await q(
    `SELECT *, booking_no AS booking_ref FROM advance_bookings
     WHERE ${last10('mobile_no')} = ? AND status IN ('pending','confirmed') AND booking_date >= CURDATE()
     ORDER BY booking_date ASC, booking_time ASC LIMIT 1`,
    [normalizePhone(phone)],
  ))[0] || null;
}

const minutesOf = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

/** Why this slot can't be booked (null = fine). */
export function slotProblem(date, time, s, now = new Date()) {
  if (!DATE_RE.test(String(date || '')) || !TIME_RE.test(String(time || ''))) return 'missing date or time';
  if (s.bookings_paused) return 'bookings paused';
  const today = istNow(now).ymd;
  if (date < today) return 'date in the past';
  const max = istNow(new Date(now.getTime() + 60 * 86400000)).ymd;
  if (date > max) return 'more than 60 days ahead';
  const t = minutesOf(time);
  if (t < minutesOf(s.visit_hours_start || '09:00') || t > minutesOf(s.visit_hours_end || '21:00')) return 'outside studio hours'; // label checked in bot.js
  if (date === today) {
    const nowParts = istNow(now).text.slice(-5);
    if (t < minutesOf(nowParts) + 30) return 'time already passed';
  }
  return null;
}

export function whenText(date, time) {
  const d = new Date(`${String(date).slice(0, 10)}T${String(time).slice(0, 5)}:00+05:30`);
  const day = d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const t = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase();
  return `${day}, ${t}`;
}

// Same numbering as the CRM's Advance Bookings page: GMS-BK-YYMMDD-NNN
async function newRef() {
  const ymd = istNow().ymd.replace(/-/g, '').slice(2);
  const n = Number((await q('SELECT COUNT(*) c FROM advance_bookings WHERE DATE(created_at) = CURDATE()'))[0].c);
  return (i) => `${process.env.BOOKING_CODE_PREFIX || 'GMS-BK'}-${ymd}-${String(n + 1 + i).padStart(3, '0')}`;
}

/**
 * Book (or move) a studio visit. One upcoming visit per number: an existing one is moved, not duplicated.
 * Returns the booking row plus {created|moved: true}.
 */
export async function bookVisit({ phone, name, carName = null, concerns = null, date, time, source, leadId = null, note = '' }) {
  phone = normalizePhone(phone);
  if (!isValidIndianMobile(phone)) throw new Error('invalid phone');
  const hhmm = String(time).slice(0, 5).padStart(5, '0');
  const stamp = `[${source} ${istNow().text}]`;
  const existing = await upcomingBooking(phone);
  let booking;
  if (existing) {
    await q(
      "UPDATE advance_bookings SET booking_date = ?, booking_time = ?, notes = CONCAT(COALESCE(notes, ''), ?) WHERE id = ?",
      [date, `${hhmm}:00`, `\n${stamp} Visit moved to ${date} ${hhmm}. ${note}`.slice(0, 1000), existing.id],
    );
    booking = { ...existing, booking_date: date, booking_time: `${hhmm}:00`, moved: true };
  } else {
    const ref = await newRef();
    for (let i = 0; i < 20 && !booking; i++) {
      try {
        const r = await q(
          `INSERT INTO advance_bookings (booking_no, customer_name, mobile_no, car_name, service_type, booking_date, booking_time, status, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
          [ref(i), (name || 'Customer').slice(0, 200), phone, carName, concerns ? String(concerns).slice(0, 150) : null, date, `${hhmm}:00`, `${stamp} Garage visit booked by the AI on WhatsApp. ${note}`.slice(0, 1000)],
        );
        booking = (await q('SELECT *, booking_no AS booking_ref FROM advance_bookings WHERE id = ?', [r.insertId]))[0];
        booking.created = true;
      } catch (e) {
        if (e.code !== 'ER_DUP_ENTRY') throw e;
      }
    }
    if (!booking) throw new Error('could not create a booking reference');
  }
  const when = whenText(date, hhmm);
  if (leadId) {
    await leadActivity(leadId, 'visit_booked', `${booking.moved ? 'Garage visit moved' : 'Garage visit booked'} by AI (${source}): ${when}, ref ${booking.booking_ref}`);
    // a booked lead is Scheduled, never chased as New/Contacted again
    await q("UPDATE crm_leads SET lead_status = 'scheduled' WHERE id = ? AND lead_status IN ('new','contacted')", [leadId]);
  }
  await notifyManagers(
    booking.moved ? '📅 Visit moved by AI' : '📅 Visit booked by AI',
    `${name || phone} (${phone}) - ${when} - ref ${booking.booking_ref} (${source})${concerns ? ` - ${concerns}` : ''}`.slice(0, 900),
    leadId,
  );
  return booking;
}

export function confirmationText(b, s, name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  const lines = [
    `${first && first !== 'Customer' ? `Hi ${first}! ` : 'Hi! '}Your visit to ${s.studio_name} is ${b.moved ? 'moved to' : 'booked for'} ${whenText(b.booking_date, b.booking_time)} ✅`,
    `📍 ${s.studio_address}`,
    s.links?.location || '',
    `Ref: ${b.booking_ref}. Our team will inspect the car and share the exact work and price. Reply here if you need to change the time.`,
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Send the booking confirmation on WhatsApp. Never throws: if WhatsApp is not linked or the
 * number is not on WhatsApp, the team is told to confirm by phone.
 */
export async function sendConfirmation(b, { phone, name, leadId }) {
  const s = await getSettings();
  phone = normalizePhone(phone);
  const text = confirmationText(b, s, name);
  try {
    if (!wa.sock || !['connected', 'restricted'].includes(wa.status)) throw new Error('WhatsApp is not linked');
    const jid = await lookup(phone);
    if (!jid) throw new Error('number is not on WhatsApp');
    const conv = await getOrCreateConversation(phone, jid, leadId);
    const id = await enqueue('reply', { jid, phone, text });
    await saveMessage(conv.id, 'out', 'ai', text, id);
    // booked: no more "are you still interested?" follow-ups
    await q('UPDATE wa_conversations SET last_outbound_at = NOW(), next_followup_at = NULL WHERE id = ?', [conv.id]);
    if (leadId) await leadActivity(leadId, 'whatsapp_booking_confirmation', `Booking confirmation sent on WhatsApp (ref ${b.booking_ref}).`);
    return true;
  } catch (e) {
    await logEvent('warn', 'booking_confirmation', `${b.booking_ref}: ${e.message}`);
    if (leadId) await leadActivity(leadId, 'whatsapp_booking_confirmation', `WhatsApp confirmation NOT sent (${e.message}) - please confirm ref ${b.booking_ref} by phone.`);
    await notifyManagers('⚠️ Send booking confirmation', `${name || phone} (${phone}) booked ${whenText(b.booking_date, b.booking_time)} (ref ${b.booking_ref}) but the WhatsApp confirmation could not be sent: ${e.message}. Please confirm by phone.`, leadId);
    return false;
  }
}

// Shared lead helpers: history entries and marking a lead converted when its job card is opened.
const db = require('../config/db');
const { todayLocal } = require('./dates');

const OPEN_STATUSES = ['new', 'contacted', 'quoted', 'scheduled'];
const SOURCES = ['walk_in', 'call', 'whatsapp', 'instagram', 'facebook', 'google', 'website', 'referral', 'other'];
const ACTIVITY_TYPES = ['call', 'whatsapp', 'sms', 'visit', 'note'];
const LOST_REASONS = ['Price too high', 'Went to another garage', 'Not interested now', 'No reply', 'Sold the car', 'Wrong number', 'Other'];

/** Last 10 digits of an Indian mobile number, or '' when it is not one. */
function normMobile(v) {
  const d = String(v || '').replace(/\D/g, '').slice(-10);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}

const MOBILE_SQL = (col) => `RIGHT(REPLACE(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), '+', ''), 10)`;

async function logActivity(conn, leadId, type, notes, userId) {
  await (conn || db).query(
    "INSERT INTO crm_followups (lead_id, followup_date, followup_type, notes, status, created_by) VALUES (?, ?, ?, ?, 'completed', ?)",
    [leadId, todayLocal(), type, String(notes || '').slice(0, 2000) || null, userId || null]
  );
}

/**
 * A job card was opened: mark its lead converted. Uses the lead the job was made from, or else the
 * newest open lead with the same mobile number from the last 120 days. Never throws.
 */
async function linkLeadToJob({ leadId = null, mobile = '', jobId, jobNo = '', userId = null }) {
  try {
    let lead = null;
    if (leadId) {
      [[lead]] = await db.query('SELECT id, lead_status FROM crm_leads WHERE id = ?', [leadId]);
    }
    const m = normMobile(mobile);
    if (!lead && m) {
      [[lead]] = await db.query(
        `SELECT id, lead_status FROM crm_leads
         WHERE ${MOBILE_SQL('mobile_no')} = ? AND lead_status IN (?) AND created_at >= DATE_SUB(NOW(), INTERVAL 120 DAY)
         ORDER BY id DESC LIMIT 1`, [m, OPEN_STATUSES]);
    }
    if (!lead || lead.lead_status === 'converted') return null;
    await db.query(
      "UPDATE crm_leads SET lead_status = 'converted', job_card_id = ?, converted_at = NOW(), next_followup_date = NULL, lost_reason = NULL WHERE id = ?",
      [jobId, lead.id]);
    await logActivity(null, lead.id, 'converted', `Job card ${jobNo || jobId} opened`, userId);
    return lead.id;
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE' && err.code !== 'ER_BAD_FIELD_ERROR') console.error('Lead link failed:', err.message);
    return null;
  }
}

module.exports = { OPEN_STATUSES, SOURCES, ACTIVITY_TYPES, LOST_REASONS, normMobile, MOBILE_SQL, logActivity, linkLeadToJob };

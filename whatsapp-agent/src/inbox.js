// Conversation log helpers shared by the bot, outreach and campaigns.
import { leadActivity, q } from './db.js';

// KasCar keeps WhatsApp leads in crm_leads; columns are renamed here to what the bot expects.
export const LEAD_COLS = `id, CONCAT('LEAD-', id) AS lead_code, customer_name AS full_name, mobile_no AS phone,
  NULL AS vehicle_make, car_model AS vehicle_model, notes AS requirement, source, lead_status AS status, notes, reg_no`;

export const last10 = (col) => `RIGHT(REPLACE(REPLACE(${col}, ' ', ''), '-', ''), 10)`;

export async function findLeadByPhone(phone) {
  const rows = await q(
    `SELECT ${LEAD_COLS} FROM crm_leads
     WHERE lead_status NOT IN ('converted','lost') AND ${last10('mobile_no')} = ?
     ORDER BY id DESC LIMIT 1`,
    [phone],
  );
  return rows[0] || null;
}

export async function getOrCreateConversation(phone, jid, leadId = null) {
  await q(
    `INSERT INTO wa_conversations (phone, jid, lead_id) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE jid = COALESCE(VALUES(jid), jid), lead_id = COALESCE(lead_id, VALUES(lead_id))`,
    [phone, jid, leadId],
  );
  return (await q('SELECT * FROM wa_conversations WHERE phone = ?', [phone]))[0];
}

export async function saveMessage(convId, direction, sender, body, waMsgId = null) {
  await q('INSERT INTO wa_messages (conversation_id, direction, sender, body, wa_msg_id) VALUES (?, ?, ?, ?, ?)', [
    convId, direction, String(sender).slice(0, 40), String(body).slice(0, 4000), waMsgId,
  ]);
}

export async function optOut(conv, leadId, reason) {
  await q("UPDATE wa_conversations SET status = 'opted_out', next_followup_at = NULL WHERE id = ?", [conv.id]);
  await leadActivity(leadId, 'whatsapp_opt_out', `Customer asked not to be messaged (${reason}). WhatsApp bot, follow-ups and campaigns stopped for this number.`);
}

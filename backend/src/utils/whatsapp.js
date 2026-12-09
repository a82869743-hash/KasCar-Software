const BRAND = require('../config/brand');
/**
 * whatsapp.js — WhatsApp Business Cloud API integration
 *
 * Sends messages via Meta's WhatsApp Cloud API.
 * Falls back to wa.me deep link if API credentials are not configured.
 *
 * Setup:
 *   1. Go to https://developers.facebook.com
 *   2. Create a Meta Business App → Add WhatsApp product
 *   3. In WhatsApp → API Setup, get your:
 *      - Phone Number ID  → WA_PHONE_NUMBER_ID
 *      - Temporary/Permanent Access Token → WA_ACCESS_TOKEN
 *   4. Add a phone number (your details) and verify it
 *   5. Fill these values in your .env file
 */

const axios = require('axios');

const WA_API_URL = 'https://graph.facebook.com/v21.0';

const { agentConfigured, queueAgentText } = require('./automation');

function isCloudConfigured() {
  return !!(process.env.WA_PHONE_NUMBER_ID && process.env.WA_ACCESS_TOKEN);
}

/**
 * Can messages be sent automatically? True with the WhatsApp agent (Baileys, preferred)
 * or with the Cloud API.
 */
function isWaConfigured() {
  return agentConfigured() || isCloudConfigured();
}

/**
 * Send a plain text WhatsApp message via Cloud API
 * @param {string} to - Phone number (10-digit Indian or with country code)
 * @param {string} message - Text message to send
 * @returns {Promise<{success: boolean, messageId?: string, error?: string, fallbackUrl?: string}>}
 */
async function sendWhatsAppMessage(to, message, { source = 'crm' } = {}) {
  // Clean phone number — ensure 91 prefix
  let phone = String(to || '').replace(/\D/g, '');
  if (phone.length === 10) phone = '91' + phone;
  if (!phone.startsWith('91')) phone = '91' + phone;

  // 1. WhatsApp agent (Baileys): the message is saved in its outbox and sent through the linked number
  if (agentConfigured()) {
    try {
      const r = await queueAgentText(phone.slice(-10), message, source);
      if (r.status === 'skipped') {
        return { success: false, skipped: true, error: r.reason || 'skipped', fallbackUrl: `https://wa.me/${phone}?text=${encodeURIComponent(message)}` };
      }
      return { success: true, queued: true, messageId: r.id ? `outbox:${r.id}` : null, status: r.status };
    } catch (err) {
      console.error('WhatsApp agent send failed:', err.message);
      if (!isCloudConfigured()) {
        return { success: false, error: err.message, fallbackUrl: `https://wa.me/${phone}?text=${encodeURIComponent(message)}` };
      }
      // else fall through to the Cloud API
    }
  }

  // If API not configured, return fallback URL
  if (!isCloudConfigured()) {
    const fallbackUrl = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
    return {
      success: false,
      error: 'WhatsApp API not configured. Using fallback link.',
      fallbackUrl
    };
  }

  try {
    const res = await axios.post(
      `${WA_API_URL}/${process.env.WA_PHONE_NUMBER_ID}/messages`,
      {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: phone,
        type: 'text',
        text: {
          preview_url: false,
          body: message
        }
      },
      {
        headers: {
          'Authorization': `Bearer ${process.env.WA_ACCESS_TOKEN}`,
          'Content-Type': 'application/json'
        }
      }
    );

    const msgId = res.data?.messages?.[0]?.id;
    console.log(`✅ WhatsApp sent to ${phone} | ID: ${msgId}`);
    return { success: true, messageId: msgId };

  } catch (err) {
    const errMsg = err.response?.data?.error?.message || err.message;
    console.error(`❌ WhatsApp failed to ${phone}:`, errMsg);

    // Return fallback URL so frontend can open wa.me
    const fallbackUrl = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
    return {
      success: false,
      error: errMsg,
      fallbackUrl
    };
  }
}

/**
 * Build service reminder message
 */
function buildReminderMessage(reminder) {
  const name = reminder.customer_name || 'Customer';
  const vehicle = reminder.vehicle_reg_no || '';
  const type = reminder.reminder_type || 'service';
  const date = reminder.reminder_date
    ? new Date(reminder.reminder_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : 'upcoming';
  const notes = reminder.notes || '';
  const km = reminder.km_at_next ? `${Number(reminder.km_at_next).toLocaleString()} km` : '';
  const bizNumber = process.env.WA_BUSINESS_NUMBER || BRAND.phone2;

  let msg = `Hello ${name},\n\nThis is a friendly reminder from *${BRAND.name}* regarding your vehicle *${vehicle}*.\n\n`;
  msg += `🔧 *Service:* ${type}\n`;
  msg += `📅 *Due:* ${date}\n`;
  if (km) msg += `📏 *Next service at:* ${km}\n`;
  if (notes) msg += `📝 *Note:* ${notes}\n`;
  msg += `\nPlease schedule your visit at your convenience.\n📞 +91 ${bizNumber.replace(/(\d{5})(\d{5})/, '$1 $2')}\n\nThank you,\n*${BRAND.name}, ${BRAND.city}*`;
  return msg;
}

module.exports = { sendWhatsAppMessage, buildReminderMessage, isWaConfigured };

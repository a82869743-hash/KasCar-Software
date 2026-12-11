/**
 * Live brand details.
 *
 * config/brand.js holds the starting values. Anything saved in Super Admin →
 * Business Profile (settings table) is copied over them here, so every route
 * that uses BRAND picks up the new name / address / bank details without a
 * code change or restart.
 */
const db = require('../config/db');
const BRAND = require('../config/brand');

// settings key → BRAND field
const MAP = {
  business_name: 'name',
  business_city: 'city',
  business_address: 'address',
  business_phone: 'phone',
  business_phone2: 'phone2',
  business_email: 'email',
  business_gstin: 'gstin',
  bank_account: 'bankAccount',
  bank_ifsc: 'bankIfsc',
  bank_name: 'bankName',
  upi_id: 'upiId',
  msg91_sender_id: 'smsSenderId',
  doc_terms_jobcard: 'termsJobcard',
  doc_terms_invoice: 'termsInvoice',
  doc_footer: 'docFooter',
};

const ORIGINAL = { ...BRAND };

// Fields anyone may read (printed on documents shared with customers anyway)
const PUBLIC_FIELDS = [
  'name', 'city', 'address', 'phone', 'phone2', 'email', 'gstin',
  'bankAccount', 'bankIfsc', 'bankName', 'upiId',
  'termsJobcard', 'termsInvoice', 'docFooter',
];

async function refreshBrand() {
  try {
    const keys = Object.keys(MAP);
    const [rows] = await db.query(
      `SELECT setting_key, setting_value FROM settings WHERE setting_key IN (${keys.map(() => '?').join(',')})`,
      keys
    );
    const next = { ...ORIGINAL };
    for (const r of rows) {
      const field = MAP[r.setting_key];
      const v = r.setting_value == null ? '' : String(r.setting_value).trim();
      // The name and SMS sender id fall back to the starting values when cleared;
      // anything else (second phone, bank, UPI, terms, footer) may be left blank on purpose.
      if (v || !['name', 'smsSenderId'].includes(field)) next[field] = v;
    }
    Object.assign(BRAND, next);
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') console.error('Brand refresh failed:', err.message);
  }
  return BRAND;
}

function publicBrand() {
  const out = {};
  for (const k of PUBLIC_FIELDS) out[k] = BRAND[k] || '';
  return out;
}

module.exports = { refreshBrand, publicBrand, BRAND_SETTING_KEYS: Object.keys(MAP) };

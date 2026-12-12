/**
 * Place of supply: a customer in another state is charged IGST instead of CGST + SGST.
 * The garage's state code comes from Super Admin (business_state_code, else its GSTIN);
 * the customer's from their saved state code, else the first two digits of their GSTIN.
 * When either is unknown, the bill stays CGST + SGST.
 */
const db = require('../config/db');

const code2 = (v) => {
  const m = String(v || '').trim().match(/^(\d{2})/);
  return m && m[1] !== '00' ? m[1] : null;
};

async function garageStateCode() {
  const [rows] = await db.query(
    "SELECT setting_key, setting_value FROM settings WHERE setting_key IN ('business_state_code', 'business_gstin')");
  const s = Object.fromEntries(rows.map((r) => [r.setting_key, r.setting_value]));
  return code2(s.business_state_code) || code2(s.business_gstin);
}

/** job: a job_cards row (customer_id, gstin). Returns true when IGST applies. */
async function isInterState(job) {
  if (!job) return false;
  const garage = await garageStateCode();
  if (!garage) return false;
  let cust = null;
  if (job.customer_id) {
    const [[c]] = await db.query('SELECT state_code, gstin FROM customers WHERE id = ?', [job.customer_id]);
    if (c) cust = code2(c.state_code) || code2(c.gstin);
  }
  cust = cust || code2(job.gstin);
  return !!cust && cust !== garage;
}

module.exports = { isInterState, garageStateCode };

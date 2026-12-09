/**
 * ╔══════════════════════════════════════════════════════════════╗
 *   BRAND SETTINGS — edit this ONE file for each new client.
 *   Also edit backend/src/config/brand.js with the same values.
 * ╚══════════════════════════════════════════════════════════════╝
 * Business name / address / phone / GSTIN saved in the app's
 * Settings page override these on printed documents.
 */
export const BRAND = {
  name: 'Your Garage Name',
  city: 'Your City',
  address: 'Shop Address, Area, City, State - 000000',
  phone: '9000000000',
  phone2: '9000000001',
  email: 'info@yourgarage.com',
  gstin: '00XXXXX0000X0XX',
  // Bank / UPI details printed on invoices
  bankAccount: '000000000000',
  bankIfsc: 'XXXX0000000',
  bankName: 'Your Bank',
  upiId: 'yourupi@bank',
  // SMS (MSG91 DLT) sender id — 6 letters approved on DLT portal
  smsSenderId: 'GARAGE',
};

export default BRAND;

/**
 * Starting brand details (keep in step with backend/src/config/brand.js).
 * The garage's real details, bank / UPI, logo and printed terms are entered in
 * Super Admin → Business Profile; they are loaded at start-up (utils/brand.ts)
 * and replace these values everywhere, without a rebuild.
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
  // Printed terms, one per line. {name} and {city} are filled in when printed.
  // These are only the starting text: edit them in Super Admin → Business Profile.
  termsJobcard: "Customer accepts that the vehicle condition indicated is true and correct, and consents to the work being carried out using necessary parts and material.\nCustomer agrees to pay for labour, spare parts and materials at the repairer's current rates. The repairer shall not be liable for loss / damage to the vehicle, its accessories or contents while garaged or driven in connection with the work.\nIf delivery is not taken from {name}, storage charges of Rs. 250/- per day will apply from the date of work completion till physical delivery.",
  termsInvoice: "All disputes are subject to {city} jurisdiction only.\nGoods once sold will not be taken back or exchanged.\nInterest @18% p.a. will be charged if payment is not made within due date.",
  // Footer line on printed documents; leave empty for address | phones | email
  docFooter: '',
};

export default BRAND;

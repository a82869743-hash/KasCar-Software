// Cars & Earnings: how many cars came in and went out for a date range, by type of work
// (wash, detailing, PPF, coating, denting & painting, mechanical), what was billed and collected
// (by payment mode), and what is still due on the bills made in the range.
//
// Money follows the same rules as Accounts → Turnover:
//   billed    = GST invoices + non-GST invoices + estimates that are the final bill (not converted
//               to a job and not on a job that has an invoice), by the date the bill was made
//   collected = customer payments (not 'discount', not cancelled) + advance payments, by payment date
//               (money really received, so it counts even if the job card was deleted later)
//   due       = for bills made in the range: bill − everything paid on it (discounts count as paid)
// A job with more than one type of work counts as a car under each type; its money is shared
// between the types in proportion to its service lines.
const db = require('../config/db');

const TYPES = [
  { key: 'wash', label: 'Wash' },
  { key: 'detailing', label: 'Detailing' },
  { key: 'ppf', label: 'PPF' },
  { key: 'coating', label: 'Ceramic / coating' },
  { key: 'denting', label: 'Denting & painting' },
  { key: 'mechanical', label: 'Mechanical & service' },
  { key: 'other', label: 'Other / not set' },
];
const TYPE_KEYS = TYPES.map((t) => t.key);

const MODES = [
  { key: 'cash', label: 'Cash' },
  { key: 'upi', label: 'UPI' },
  { key: 'card', label: 'Card' },
  { key: 'bank_transfer', label: 'Bank transfer' },
  { key: 'other', label: 'Other / not set' },
];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Keyword rules, strongest first. "Paint protection" is PPF, not painting.
const RULES = [
  ['ppf', /\bppf\b|paint protection|protection film/],
  ['coating', /ceramic|graphene|coating|teflon|nano/],
  ['detailing', /detail|polish|\bwax|rubbing|compound|interior|deep clean|upholster|headlight restor|leather|odou?r|steam/],
  ['wash', /wash|foam|vacuum|clean|shampoo|tyre shine/],
  ['denting', /dent|paint|scratch|body ?shop|bumper repair/],
  ['mechanical', /mechanic|service|oil|brake|\bac\b|a\/c|tyre|tire|battery|engine|clutch|suspension|general|alignment|balanc|filter|spark|coolant|gear|repair/],
];
// Package types chosen in Super Admin → Wash & Detailing Prices
const PACKAGE_TYPE = { wash: 'wash', detailing: 'detailing', interior: 'detailing', coating: 'coating' };

function byKeyword(text) {
  const t = String(text || '').toLowerCase();
  if (!t.trim()) return null;
  for (const [key, re] of RULES) if (re.test(t)) return key;
  return null;
}

/** Type of one service line from its own name / package, or null if the line does not say. */
function lineType(line, packages) {
  const pkg = packages.get(String(line.service_name || '').trim().toLowerCase());
  if (pkg && PACKAGE_TYPE[pkg]) {
    // A coating package named "PPF ..." is PPF
    return pkg === 'coating' && byKeyword(line.service_name) === 'ppf' ? 'ppf' : PACKAGE_TYPE[pkg];
  }
  return byKeyword([line.job_category, line.package_name, line.service_name].filter(Boolean).join(' '));
}

/**
 * Share of a job's value for each type: { wash: 0.6, detailing: 0.4 }.
 * Lines that do not say their type (a wiper blade, a part) follow the job: its category or service
 * type, else the type with the most money on it, else wash for a quick job, else 'other'.
 */
function shares(lines, job, packages) {
  const typed = lines.map((l) => ({ k: lineType(l, packages), w: Math.max(0, Number(l.amount) || 0) }));
  const own = {};
  for (const t of typed) if (t.k) own[t.k] = (own[t.k] || 0) + t.w;
  const main = Object.entries(own).sort((a, b) => b[1] - a[1])[0];
  const fallback = byKeyword([job && job.job_category, job && job.service_type].filter(Boolean).join(' '))
    || (main && main[0]) || (job && job.is_quick_job ? 'wash' : 'other');
  const sum = {};
  let total = 0;
  for (const t of typed) {
    const k = t.k || fallback;
    sum[k] = (sum[k] || 0) + t.w;
    total += t.w;
  }
  if (!lines.length) return { [fallback]: 1 };
  if (total <= 0) {
    // Free lines only: split evenly between the types present
    const keys = [...new Set(typed.map((t) => t.k || fallback))];
    return Object.fromEntries(keys.map((k) => [k, 1 / keys.length]));
  }
  return Object.fromEntries(Object.entries(sum).filter(([, v]) => v > 0).map(([k, v]) => [k, v / total]));
}

const modeKey = (m) => {
  const v = String(m || '').toLowerCase().replace(/\s+/g, '_');
  if (['cash', 'upi', 'card', 'bank_transfer'].includes(v)) return v;
  if (['bank', 'neft', 'rtgs', 'imps', 'cheque', 'transfer'].includes(v)) return 'bank_transfer';
  if (['gpay', 'phonepe', 'paytm'].includes(v)) return 'upi';
  return 'other';
};

function eachDay(from, to) {
  const out = [];
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

async function report(from, to) {
  const [pk] = await db.query('SELECT service_name, category FROM quick_services').catch(() => [[]]);
  const packages = new Map(pk.map((p) => [String(p.service_name || '').trim().toLowerCase(), p.category]));

  // ── Bills made in the range ──
  const NOT_DEL = 'jc.is_deleted = 0';
  const [gst] = await db.query(
    `SELECT i.job_card_id, i.invoice_no bill_no, i.total_amount total, DATE_FORMAT(i.created_at, '%Y-%m-%d') d, 'GST invoice' kind
     FROM invoices i JOIN job_cards jc ON jc.id = i.job_card_id WHERE ${NOT_DEL} AND DATE(i.created_at) BETWEEN ? AND ?`, [from, to]);
  const [ngst] = await db.query(
    `SELECT i.job_card_id, i.invoice_no bill_no, i.total_amount total, DATE_FORMAT(i.created_at, '%Y-%m-%d') d, 'Bill' kind
     FROM invoices_non_gst i JOIN job_cards jc ON jc.id = i.job_card_id
     WHERE i.deleted_at IS NULL AND ${NOT_DEL} AND DATE(i.created_at) BETWEEN ? AND ?`, [from, to]);
  const [est] = await db.query(
    `SELECT e.id estimate_id, e.job_card_id, e.estimate_no bill_no, COALESCE(e.total_amount, e.subtotal) total,
            DATE_FORMAT(e.created_at, '%Y-%m-%d') d, 'Estimate bill' kind
     FROM estimates e LEFT JOIN job_cards jc ON jc.id = e.job_card_id
     WHERE (e.job_card_id IS NULL OR jc.is_deleted = 0)
       AND e.id NOT IN (SELECT estimate_id FROM estimate_job_mapping)
       AND NOT EXISTS (SELECT 1 FROM invoices bi WHERE bi.job_card_id = e.job_card_id)
       AND NOT EXISTS (SELECT 1 FROM invoices_non_gst bn WHERE bn.job_card_id = e.job_card_id AND bn.deleted_at IS NULL)
       AND DATE(e.created_at) BETWEEN ? AND ?`, [from, to]);
  const bills = [...gst, ...ngst, ...est].map((b) => ({ ...b, total: r2(b.total) }));

  // ── Money received in the range ──
  const [pays] = await db.query(
    `SELECT cp.job_card_id, cp.estimate_id, cp.amount, cp.payment_mode mode, DATE_FORMAT(cp.payment_date, '%Y-%m-%d') d
     FROM customer_payments cp
     WHERE (cp.is_deleted IS NULL OR cp.is_deleted = 0) AND cp.payment_mode <> 'discount' AND cp.payment_date BETWEEN ? AND ?`, [from, to]);
  const [advs] = await db.query(
    `SELECT ap.job_card_id, NULL estimate_id, ap.amount, COALESCE(ap.payment_type, 'cash') mode,
            DATE_FORMAT(COALESCE(ap.payment_date, ap.created_at), '%Y-%m-%d') d
     FROM advance_payments ap
     WHERE DATE(COALESCE(ap.payment_date, ap.created_at)) BETWEEN ? AND ?`, [from, to]);
  const received = [...pays, ...advs].map((p) => ({ ...p, amount: r2(p.amount) }));
  const [[disc]] = await db.query(
    `SELECT COALESCE(SUM(amount), 0) t FROM customer_payments
     WHERE (is_deleted IS NULL OR is_deleted = 0) AND payment_mode = 'discount' AND payment_date BETWEEN ? AND ?`, [from, to]);
  const [prod] = await db.query(
    `SELECT price amount, payment_mode mode, DATE_FORMAT(sale_date, '%Y-%m-%d') d FROM product_sales WHERE DATE(sale_date) BETWEEN ? AND ?`, [from, to]);
  const [parts] = await db.query(
    `SELECT total_amount amount, payment_mode mode, DATE_FORMAT(sale_date, '%Y-%m-%d') d FROM parts_sales WHERE DATE(sale_date) BETWEEN ? AND ?`, [from, to]);
  const counter = [...prod, ...parts].map((p) => ({ ...p, amount: r2(p.amount) }));

  // ── Cars in and out ──
  const [inJobs] = await db.query(
    `SELECT id FROM job_cards WHERE is_deleted = 0 AND status <> 'cancelled' AND DATE(COALESCE(job_date, created_at)) BETWEEN ? AND ?`, [from, to]);
  const [outJobs] = await db.query(
    `SELECT id FROM job_cards WHERE is_deleted = 0 AND status IN ('delivered', 'invoiced') AND DATE(closed_at) BETWEEN ? AND ?`, [from, to]);
  // Walk-in estimate bills without a job card are cars too (in and out the same day)
  const walkIns = bills.filter((b) => !b.job_card_id && b.estimate_id);

  // ── Details of every job / estimate touched ──
  const jobIds = [...new Set([
    ...inJobs.map((j) => j.id), ...outJobs.map((j) => j.id),
    ...bills.map((b) => b.job_card_id), ...received.map((p) => p.job_card_id),
  ].filter(Boolean))];
  const estIds = [...new Set([...walkIns.map((b) => b.estimate_id), ...received.filter((p) => !p.job_card_id).map((p) => p.estimate_id)].filter(Boolean))];

  const jobs = new Map();
  if (jobIds.length) {
    const [rows] = await db.query(
      `SELECT id, job_no, reg_no, car_name, owner_name, status, is_quick_job, job_category, service_type,
              DATE_FORMAT(COALESCE(job_date, created_at), '%Y-%m-%d') received, DATE_FORMAT(closed_at, '%Y-%m-%d') delivered
       FROM job_cards WHERE id IN (?)`, [jobIds]);
    const [lines] = await db.query(
      `SELECT job_card_id, service_name, job_category, package_name, amount FROM job_card_services
       WHERE job_card_id IN (?) AND (is_selected IS NULL OR is_selected = 1)`, [jobIds]);
    for (const j of rows) {
      const own = lines.filter((l) => l.job_card_id === j.id);
      jobs.set(j.id, { ...j, shares: shares(own, j, packages), value: r2(own.reduce((a, l) => a + Number(l.amount || 0), 0)) });
    }
  }
  const ests = new Map();
  if (estIds.length) {
    const [rows] = await db.query(
      `SELECT id, estimate_no, reg_no, car_name, customer_name, COALESCE(total_amount, subtotal) total,
              DATE_FORMAT(created_at, '%Y-%m-%d') received FROM estimates WHERE id IN (?)`, [estIds]);
    const [lines] = await db.query('SELECT estimate_id, service_name, amount FROM estimate_services WHERE estimate_id IN (?)', [estIds]);
    for (const e of rows) ests.set(e.id, { ...e, shares: shares(lines.filter((l) => l.estimate_id === e.id), null, packages) });
  }
  const sharesOf = (jobId, estId) => (jobId ? jobs.get(jobId)?.shares : ests.get(estId)?.shares) || { other: 1 };

  // Everything ever paid on a bill (for what is still due)
  const paidAll = new Map();
  const billJobIds = bills.filter((b) => b.job_card_id).map((b) => b.job_card_id);
  const billEstIds = bills.filter((b) => !b.job_card_id).map((b) => b.estimate_id);
  if (billJobIds.length) {
    const [rows] = await db.query(
      `SELECT job_card_id id, SUM(amount) t FROM (
         SELECT job_card_id, amount FROM customer_payments WHERE (is_deleted IS NULL OR is_deleted = 0) AND job_card_id IN (?)
         UNION ALL SELECT job_card_id, amount FROM advance_payments WHERE job_card_id IN (?)) x GROUP BY job_card_id`, [billJobIds, billJobIds]);
    for (const r of rows) paidAll.set(`j${r.id}`, r2(r.t));
  }
  if (billEstIds.length) {
    const [rows] = await db.query(
      `SELECT estimate_id id, SUM(amount) t FROM customer_payments
       WHERE (is_deleted IS NULL OR is_deleted = 0) AND job_card_id IS NULL AND estimate_id IN (?) GROUP BY estimate_id`, [billEstIds]);
    for (const r of rows) paidAll.set(`e${r.id}`, r2(r.t));
  }

  // ── Totals by type ──
  const types = Object.fromEntries(TYPES.map((t) => [t.key, { ...t, cars_in: 0, cars_out: 0, billed: 0, collected: 0 }]));
  const typesOf = (s) => Object.keys(s).filter((k) => s[k] > 0);
  for (const { id } of inJobs) for (const k of typesOf(sharesOf(id))) types[k].cars_in += 1;
  for (const { id } of outJobs) for (const k of typesOf(sharesOf(id))) types[k].cars_out += 1;
  for (const b of walkIns) for (const k of typesOf(sharesOf(null, b.estimate_id))) { types[k].cars_in += 1; types[k].cars_out += 1; }
  for (const b of bills) for (const [k, s] of Object.entries(sharesOf(b.job_card_id, b.estimate_id))) types[k].billed += b.total * s;
  for (const p of received) for (const [k, s] of Object.entries(sharesOf(p.job_card_id, p.estimate_id))) types[k].collected += p.amount * s;
  for (const t of Object.values(types)) { t.billed = r2(t.billed); t.collected = r2(t.collected); }

  // ── By payment mode ──
  const modes = Object.fromEntries(MODES.map((m) => [m.key, { ...m, cars: 0, counter: 0 }]));
  for (const p of received) modes[modeKey(p.mode)].cars += p.amount;
  for (const p of counter) modes[modeKey(p.mode)].counter += p.amount;
  for (const m of Object.values(modes)) { m.cars = r2(m.cars); m.counter = r2(m.counter); m.total = r2(m.cars + m.counter); }

  // ── Day by day ──
  const days = eachDay(from, to).map((d) => ({ date: d, cars_in: 0, cars_out: 0, billed: 0, collected: 0 }));
  const day = new Map(days.map((x) => [x.date, x]));
  for (const { id } of inJobs) { const x = day.get(jobs.get(id)?.received); if (x) x.cars_in += 1; }
  for (const { id } of outJobs) { const x = day.get(jobs.get(id)?.delivered); if (x) x.cars_out += 1; }
  for (const b of walkIns) { const x = day.get(b.d); if (x) { x.cars_in += 1; x.cars_out += 1; } }
  for (const b of bills) { const x = day.get(b.d); if (x) x.billed = r2(x.billed + b.total); }
  for (const p of [...received, ...counter]) { const x = day.get(p.d); if (x) x.collected = r2(x.collected + p.amount); }

  // ── Car list: every car received, delivered, billed or paid in the range ──
  const label = Object.fromEntries(TYPES.map((t) => [t.key, t.label]));
  const billByJob = new Map(bills.filter((b) => b.job_card_id).map((b) => [b.job_card_id, b]));
  const paidInRange = new Map();
  for (const p of received) {
    const k = p.job_card_id ? `j${p.job_card_id}` : `e${p.estimate_id}`;
    paidInRange.set(k, r2((paidInRange.get(k) || 0) + p.amount));
  }
  const cars = [];
  for (const j of jobs.values()) {
    const bill = billByJob.get(j.id);
    const paid = bill ? paidAll.get(`j${j.id}`) || 0 : null;
    cars.push({
      ref: j.job_no, job_card_id: j.id, reg_no: j.reg_no, car: j.car_name, customer: j.owner_name, status: j.status,
      types: typesOf(j.shares).map((k) => label[k]).join(', '),
      received: j.received, delivered: j.delivered,
      bill_no: bill ? bill.bill_no : null, bill_kind: bill ? bill.kind : null, billed: bill ? bill.total : null,
      paid_in_range: paidInRange.get(`j${j.id}`) || 0,
      due: bill ? Math.max(0, r2(bill.total - paid)) : null,
      job_value: j.value,
    });
  }
  for (const e of ests.values()) {
    const bill = bills.find((b) => !b.job_card_id && b.estimate_id === e.id);
    const paid = bill ? paidAll.get(`e${e.id}`) || 0 : null;
    cars.push({
      ref: e.estimate_no, job_card_id: null, reg_no: e.reg_no, car: e.car_name, customer: e.customer_name, status: 'billed',
      types: typesOf(e.shares).map((k) => label[k]).join(', '),
      received: e.received, delivered: e.received,
      bill_no: bill ? bill.bill_no : null, bill_kind: bill ? bill.kind : null, billed: bill ? bill.total : null,
      paid_in_range: paidInRange.get(`e${e.id}`) || 0,
      due: bill ? Math.max(0, r2(bill.total - paid)) : null,
      job_value: r2(e.total),
    });
  }
  cars.sort((a, b) => String(b.received || '').localeCompare(String(a.received || '')) || String(b.ref).localeCompare(String(a.ref)));

  // Cars in the workshop right now (not delivered yet), whatever the range
  const [[workshop]] = await db.query(
    "SELECT COUNT(*) n FROM job_cards WHERE is_deleted = 0 AND status NOT IN ('delivered', 'invoiced', 'cancelled')");
  const sum = (list, k = 'amount') => r2(list.reduce((a, x) => a + Number(x[k] || 0), 0));
  const billedTotal = sum(bills, 'total');
  const carsIn = inJobs.length + walkIns.length;
  const billsDue = cars.filter((c) => c.due > 0);
  return {
    from, to,
    summary: {
      cars_in: carsIn,
      cars_out: outJobs.length + walkIns.length,
      bills: bills.length,
      billed: billedTotal,
      avg_bill: bills.length ? r2(billedTotal / bills.length) : 0,
      collected_cars: sum(received),
      counter_sales: sum(counter),
      collected: r2(sum(received) + sum(counter)),
      discounts: r2(disc.t),
      due: r2(billsDue.reduce((a, c) => a + c.due, 0)),
      bills_due: billsDue.length,
      in_workshop: Number(workshop.n),
    },
    types: TYPE_KEYS.map((k) => types[k]),
    modes: MODES.map((m) => modes[m.key]),
    days,
    cars,
  };
}

module.exports = { report, lineType, shares, byKeyword, TYPES, MODES };

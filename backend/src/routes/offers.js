// Offers and discounts: flat ₹ or % off, valid between dates, on all work, labour, parts or chosen
// services. Staff put an offer on a job card; it becomes the line discount (so GST is worked out on
// the discounted price, as before). Each use is recorded for the usage report.
const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { denyTechnician } = require('../middleware/roles');
const { requirePerm } = require('../middleware/permissions');
const { todayLocal } = require('../utils/dates');
const { normMobile } = require('../utils/leads');

const router = express.Router();
router.use(auth);
router.use(denyTechnician);
const manage = requirePerm('perm_settings');

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
const txt = (v, n) => (String(v ?? '').trim().slice(0, n) || null);
const fail = (status, message) => Object.assign(new Error(message), { status });
const wrap = (label, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    if (!err.status) console.error(label, err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Something went wrong' });
  }
};

const TYPES = ['percent', 'flat'];
const APPLIES = ['all', 'labour', 'parts', 'selected'];
const CLOSED = ['delivered', 'invoiced', 'done', 'cancelled'];

function parseServices(v) {
  try {
    const list = Array.isArray(v) ? v : JSON.parse(v || '[]');
    return list.map((x) => String(x || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

function shape(o) {
  return { ...o, value: Number(o.value), max_discount: o.max_discount === null ? null : Number(o.max_discount), min_bill: o.min_bill === null ? null : Number(o.min_bill), services: parseServices(o.services), is_active: !!o.is_active };
}

/** Short text for the job card, WhatsApp campaigns and the list. */
function offerLabel(o) {
  const amt = o.discount_type === 'percent' ? `${Number(o.value)}% off` : `₹${Number(o.value)} off`;
  const on = { all: '', labour: ' on labour', parts: ' on parts', selected: ` on ${parseServices(o.services).join(', ')}` }[o.applies_to] || '';
  const cap = o.discount_type === 'percent' && o.max_discount ? ` (up to ₹${Number(o.max_discount)})` : '';
  const min = o.min_bill ? `, on bills of ₹${Number(o.min_bill)} or more` : '';
  return `${amt}${on}${cap}${min}`;
}

function readOffer(body) {
  const o = {
    title: txt(body.title, 120),
    code: txt(String(body.code || '').toUpperCase().replace(/[^A-Z0-9_-]/g, ''), 30),
    description: txt(body.description, 500),
    discount_type: String(body.discount_type || 'percent'),
    value: r2(body.value),
    max_discount: body.max_discount === '' || body.max_discount === null || body.max_discount === undefined ? null : r2(body.max_discount),
    min_bill: body.min_bill === '' || body.min_bill === null || body.min_bill === undefined ? null : r2(body.min_bill),
    applies_to: String(body.applies_to || 'all'),
    services: JSON.stringify(parseServices(body.services).slice(0, 50).map((s) => s.slice(0, 120))),
    valid_from: body.valid_from || null,
    valid_to: body.valid_to || null,
    usage_limit: body.usage_limit === '' || body.usage_limit === null || body.usage_limit === undefined ? null : parseInt(body.usage_limit, 10),
    per_customer_limit: body.per_customer_limit === '' || body.per_customer_limit === null || body.per_customer_limit === undefined ? null : parseInt(body.per_customer_limit, 10),
    is_active: body.is_active === undefined ? 1 : (body.is_active ? 1 : 0),
  };
  if (!o.title) throw fail(400, 'Give the offer a name');
  if (!TYPES.includes(o.discount_type)) throw fail(400, 'Pick % off or ₹ off');
  if (!(o.value > 0)) throw fail(400, 'Enter how much off');
  if (o.discount_type === 'percent' && o.value > 100) throw fail(400, 'A % offer cannot be more than 100%');
  if (!APPLIES.includes(o.applies_to)) throw fail(400, 'Pick what the offer is on');
  if (o.applies_to === 'selected' && !parseServices(o.services).length) throw fail(400, 'Add at least one service the offer is on');
  if (o.applies_to !== 'selected') o.services = '[]';
  if (o.max_discount !== null && o.max_discount <= 0) throw fail(400, 'Maximum discount must be more than 0');
  if (o.min_bill !== null && o.min_bill < 0) throw fail(400, 'Minimum bill cannot be negative');
  if (o.valid_from && !isDate(o.valid_from)) throw fail(400, 'Start date is not valid');
  if (o.valid_to && !isDate(o.valid_to)) throw fail(400, 'End date is not valid');
  if (o.valid_from && o.valid_to && o.valid_from > o.valid_to) throw fail(400, 'The offer ends before it starts');
  for (const k of ['usage_limit', 'per_customer_limit']) {
    if (o[k] !== null && !(o[k] >= 1)) throw fail(400, 'Limits must be 1 or more (leave empty for no limit)');
  }
  return o;
}

const USAGE = `(SELECT COUNT(*) FROM offer_redemptions r JOIN job_cards j ON j.id = r.job_card_id
    WHERE r.offer_id = o.id AND r.status = 'applied' AND j.is_deleted = 0) AS used,
  (SELECT COALESCE(SUM(r.discount_amount), 0) FROM offer_redemptions r JOIN job_cards j ON j.id = r.job_card_id
    WHERE r.offer_id = o.id AND r.status = 'applied' AND j.is_deleted = 0) AS discount_given`;

// ─── List ───
// ?status=active (valid today) | all
router.get('/', wrap('GET /offers', async (req, res) => {
  const today = todayLocal();
  const where = String(req.query.status || 'all') === 'active'
    ? 'WHERE o.is_active = 1 AND (o.valid_from IS NULL OR o.valid_from <= ?) AND (o.valid_to IS NULL OR o.valid_to >= ?)'
    : '';
  const [rows] = await db.query(`SELECT o.*, ${USAGE} FROM offers o ${where} ORDER BY o.is_active DESC, o.valid_to IS NULL, o.valid_to DESC, o.id DESC`, where ? [today, today] : []);
  res.json(rows.map((o) => {
    const s = shape(o);
    const state = !o.is_active ? 'off' : (o.valid_from && o.valid_from > today) ? 'upcoming' : (o.valid_to && o.valid_to < today) ? 'ended'
      : (o.usage_limit && Number(o.used) >= o.usage_limit) ? 'used_up' : 'running';
    return { ...s, used: Number(o.used), discount_given: Number(o.discount_given), state, label: offerLabel(o) };
  }));
}));

router.post('/', manage, wrap('POST /offers', async (req, res) => {
  const o = readOffer(req.body || {});
  const cols = Object.keys(o);
  try {
    const [r] = await db.query(`INSERT INTO offers (${cols.join(', ')}, created_by) VALUES (${cols.map(() => '?').join(', ')}, ?)`, [...cols.map((c) => o[c]), req.user.id]);
    res.status(201).json({ id: r.insertId });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw fail(409, `Another offer already uses the code ${o.code}`);
    throw err;
  }
}));

router.put('/:id(\\d+)', manage, wrap('PUT /offers/:id', async (req, res) => {
  const [[cur]] = await db.query('SELECT id FROM offers WHERE id = ?', [req.params.id]);
  if (!cur) throw fail(404, 'Offer not found');
  const o = readOffer(req.body || {});
  const cols = Object.keys(o);
  try {
    await db.query(`UPDATE offers SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map((c) => o[c]), req.params.id]);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw fail(409, `Another offer already uses the code ${o.code}`);
    throw err;
  }
  res.json({ ok: true });
}));

// Never used: deleted. Used: switched off, so the report keeps it.
router.delete('/:id(\\d+)', manage, wrap('DELETE /offers/:id', async (req, res) => {
  const [[used]] = await db.query('SELECT COUNT(*) n FROM offer_redemptions WHERE offer_id = ?', [req.params.id]);
  if (Number(used.n)) {
    await db.query('UPDATE offers SET is_active = 0 WHERE id = ?', [req.params.id]);
    return res.json({ ok: true, switched_off: true });
  }
  await db.query('DELETE FROM offers WHERE id = ?', [req.params.id]);
  res.json({ ok: true, deleted: true });
}));

// ─── Usage report ───
router.get('/report', requirePerm('perm_reports'), wrap('GET /offers/report', async (req, res) => {
  const today = todayLocal();
  const from = isDate(req.query.from) ? req.query.from : `${today.slice(0, 7)}-01`;
  const to = isDate(req.query.to) ? req.query.to : today;
  if (from > to) throw fail(400, 'From date is after the to date');
  const [byOffer] = await db.query(
    `SELECT o.id, o.title, o.code, COUNT(r.id) uses, COALESCE(SUM(r.discount_amount), 0) discount,
            COALESCE(SUM(j.final_amount), 0) billed, COUNT(DISTINCT r.customer_mobile) customers
     FROM offer_redemptions r JOIN offers o ON o.id = r.offer_id JOIN job_cards j ON j.id = r.job_card_id
     WHERE r.status = 'applied' AND j.is_deleted = 0 AND DATE(r.applied_at) BETWEEN ? AND ?
     GROUP BY o.id ORDER BY discount DESC`, [from, to]);
  const [recent] = await db.query(
    `SELECT r.id, r.applied_at, r.discount_amount, r.base_amount, o.title, o.code, j.id job_card_id, j.job_no, j.owner_name, j.reg_no, j.status, j.final_amount,
            u.username applied_by
     FROM offer_redemptions r JOIN offers o ON o.id = r.offer_id JOIN job_cards j ON j.id = r.job_card_id
     LEFT JOIN admin_users u ON u.id = r.applied_by
     WHERE r.status = 'applied' AND j.is_deleted = 0 AND DATE(r.applied_at) BETWEEN ? AND ?
     ORDER BY r.applied_at DESC LIMIT 200`, [from, to]);
  const n = (r) => ({ ...r, uses: Number(r.uses), discount: Number(r.discount), billed: Number(r.billed), customers: Number(r.customers) });
  const rows = byOffer.map(n);
  res.json({
    from, to, by_offer: rows, recent,
    totals: { uses: rows.reduce((a, r) => a + r.uses, 0), discount: r2(rows.reduce((a, r) => a + r.discount, 0)), billed: r2(rows.reduce((a, r) => a + r.billed, 0)) },
  });
}));

// ─── On a job card ───

/** The offer on a job card right now, if any. */
async function activeRedemption(jobId) {
  const [[r]] = await db.query(
    `SELECT r.*, o.title, o.code, o.discount_type, o.value, o.applies_to, o.services, o.max_discount, o.min_bill
     FROM offer_redemptions r JOIN offers o ON o.id = r.offer_id WHERE r.job_card_id = ? AND r.status = 'applied' ORDER BY r.id DESC LIMIT 1`, [jobId]);
  if (!r) return null;
  let lines = [];
  try { lines = JSON.parse(r.line_detail || '[]'); } catch { lines = []; }
  return { id: r.id, offer_id: r.offer_id, title: r.title, code: r.code, label: offerLabel(r), discount_amount: Number(r.discount_amount), base_amount: Number(r.base_amount), applied_at: r.applied_at, lines };
}

router.get('/job/:jobId(\\d+)', wrap('GET /offers/job/:jobId', async (req, res) => {
  res.json({ applied: await activeRedemption(req.params.jobId) });
}));

function lineMatches(o, line) {
  const type = line.item_type === 'labour' ? 'labour' : 'part';
  if (o.applies_to === 'labour') return type === 'labour';
  if (o.applies_to === 'parts') return type === 'part';
  if (o.applies_to === 'selected') {
    const name = String(line.service_name || '').toLowerCase();
    return parseServices(o.services).some((s) => name.includes(s.toLowerCase()));
  }
  return true;
}

/**
 * Checks the offer can be used on this job and works out the discount % for each matching line.
 * lines: [{ idx, service_name, item_type, base (qty x rate before discount and GST), pct (current discount %) }]
 */
async function quote({ offerId, code, jobId, lines }) {
  const today = todayLocal();
  let o;
  if (offerId) [[o]] = await db.query('SELECT * FROM offers WHERE id = ?', [offerId]);
  else if (code) [[o]] = await db.query('SELECT * FROM offers WHERE code = ?', [String(code).trim().toUpperCase()]);
  if (!o) throw fail(404, code ? `No offer has the code ${String(code).toUpperCase()}` : 'Offer not found');
  if (!o.is_active) throw fail(400, 'This offer is switched off');
  if (o.valid_from && o.valid_from > today) throw fail(400, `This offer starts on ${o.valid_from}`);
  if (o.valid_to && o.valid_to < today) throw fail(400, `This offer ended on ${o.valid_to}`);

  const [[job]] = await db.query('SELECT id, job_no, status, mobile_no, is_deleted FROM job_cards WHERE id = ?', [jobId]);
  if (!job || job.is_deleted) throw fail(404, 'Job card not found');
  if (CLOSED.includes(job.status)) throw fail(400, 'The bill for this job is already made, so an offer cannot be added now');

  const mobile = normMobile(job.mobile_no);
  if (o.usage_limit) {
    const [[u]] = await db.query(
      `SELECT COUNT(*) n FROM offer_redemptions r JOIN job_cards j ON j.id = r.job_card_id
       WHERE r.offer_id = ? AND r.status = 'applied' AND j.is_deleted = 0 AND r.job_card_id <> ?`, [o.id, job.id]);
    if (Number(u.n) >= o.usage_limit) throw fail(400, `This offer has been used its full ${o.usage_limit} time${o.usage_limit === 1 ? '' : 's'}`);
  }
  if (o.per_customer_limit && mobile) {
    const [[u]] = await db.query(
      `SELECT COUNT(*) n FROM offer_redemptions r JOIN job_cards j ON j.id = r.job_card_id
       WHERE r.offer_id = ? AND r.status = 'applied' AND j.is_deleted = 0 AND r.job_card_id <> ? AND r.customer_mobile = ?`, [o.id, job.id, mobile]);
    if (Number(u.n) >= o.per_customer_limit) throw fail(400, `This customer has already used this offer${o.per_customer_limit > 1 ? ` ${o.per_customer_limit} times` : ''}`);
  }

  const clean = (Array.isArray(lines) ? lines : []).map((l) => ({
    idx: Number(l.idx), service_name: String(l.service_name || ''), item_type: l.item_type, base: Math.max(0, r2(l.base)), pct: r2(l.pct),
  })).filter((l) => Number.isInteger(l.idx) && l.idx >= 0);
  const billBase = r2(clean.reduce((a, l) => a + l.base, 0));
  if (o.min_bill && billBase < Number(o.min_bill)) throw fail(400, `This offer needs a bill of at least ₹${Number(o.min_bill)} (now ₹${billBase} before discount and GST)`);
  const matching = clean.filter((l) => l.base > 0 && lineMatches(o, l));
  const matchBase = r2(matching.reduce((a, l) => a + l.base, 0));
  if (!matching.length || matchBase <= 0) {
    throw fail(400, { labour: 'There is no labour on this job for the offer', parts: 'There are no parts on this job for the offer', selected: 'None of the services this offer is for are on the job' }[o.applies_to] || 'Add work to the job first');
  }
  let disc = o.discount_type === 'percent' ? matchBase * Number(o.value) / 100 : Math.min(Number(o.value), matchBase);
  if (o.discount_type === 'percent' && o.max_discount) disc = Math.min(disc, Number(o.max_discount));
  const pct = Math.min(100, Math.round((disc / matchBase) * 10000) / 100); // discount_pct holds 2 decimals
  const out = matching.map((l) => ({ idx: l.idx, service_name: l.service_name, prev_pct: l.pct, pct }));
  const discount = r2(matching.reduce((a, l) => a + l.base * pct / 100, 0));
  return { offer: o, job, mobile, pct, lines: out, discount, base: matchBase, replaced: clean.filter((l) => out.some((x) => x.idx === l.idx) && l.pct > 0).length };
}

router.post('/quote', wrap('POST /offers/quote', async (req, res) => {
  const q = await quote({ offerId: Number(req.body.offer_id) || null, code: req.body.code, jobId: Number(req.body.job_card_id), lines: req.body.lines });
  res.json({ offer_id: q.offer.id, title: q.offer.title, label: offerLabel(q.offer), pct: q.pct, lines: q.lines, discount: q.discount, base: q.base, replaced: q.replaced });
}));

// Record that the offer is on the job (the job card page sets the line discounts and saves them).
router.post('/apply', wrap('POST /offers/apply', async (req, res) => {
  const q = await quote({ offerId: Number(req.body.offer_id) || null, code: req.body.code, jobId: Number(req.body.job_card_id), lines: req.body.lines });
  const prev = await activeRedemption(q.job.id);
  // a second offer replaces the first; keep the discounts from before the first offer for undo
  const prevPct = new Map((prev?.lines || []).map((l) => [l.idx, l.prev_pct]));
  const lines = q.lines.map((l) => ({ ...l, prev_pct: prevPct.has(l.idx) ? prevPct.get(l.idx) : l.prev_pct }));
  if (prev) await db.query("UPDATE offer_redemptions SET status = 'removed', removed_by = ?, removed_at = NOW() WHERE id = ?", [req.user.id, prev.id]);
  const [r] = await db.query(
    `INSERT INTO offer_redemptions (offer_id, job_card_id, customer_mobile, base_amount, discount_amount, line_detail, applied_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [q.offer.id, q.job.id, q.mobile || null, q.base, q.discount, JSON.stringify(lines), req.user.id]);
  res.json({ id: r.insertId, offer_id: q.offer.id, title: q.offer.title, label: offerLabel(q.offer), pct: q.pct, lines, discount: q.discount, base: q.base, replaced_offer: prev ? prev.title : null });
}));

// Take the offer off. Returns the lines with the discount they had before, for the page to put back.
router.post('/remove', wrap('POST /offers/remove', async (req, res) => {
  const jobId = Number(req.body?.job_card_id);
  if (!Number.isInteger(jobId) || jobId <= 0) throw fail(400, 'job_card_id is required');
  const [[job]] = await db.query('SELECT status FROM job_cards WHERE id = ?', [jobId]);
  if (!job) throw fail(404, 'Job card not found');
  if (CLOSED.includes(job.status)) throw fail(400, 'The bill for this job is already made');
  const cur = await activeRedemption(jobId);
  if (!cur) throw fail(400, 'There is no offer on this job');
  await db.query("UPDATE offer_redemptions SET status = 'removed', removed_by = ?, removed_at = NOW() WHERE id = ?", [req.user.id, cur.id]);
  res.json({ ok: true, lines: cur.lines });
}));

module.exports = router;
module.exports.offerLabel = offerLabel;

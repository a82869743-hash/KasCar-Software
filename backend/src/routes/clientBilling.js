/**
 * Client Billing — pending payments per client, combined monthly statement,
 * and one payment for many job cards (split oldest first).
 *
 * A "client" is the job card's customer record; job cards without one are grouped
 * by mobile number (or, failing that, by owner name).
 * Billed / paid per job card follow the same rules as Payments → Outstanding:
 * billed = GST invoice → estimate invoice → estimate → job card final amount,
 * paid = advance payments + customer payments.
 */
const express = require('express');
const db = require('../config/db');
const { normMode } = require('../utils/ledger');
const auth = require('../middleware/auth');
const { sendWhatsAppMessage } = require('../utils/whatsapp');
const BRAND = require('../config/brand');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_view_payments'));

const CLIENT_KEY_SQL = `CASE
  WHEN jc.customer_id IS NOT NULL THEN CONCAT('c', jc.customer_id)
  WHEN jc.mobile_no IS NOT NULL AND jc.mobile_no <> '' THEN CONCAT('m', jc.mobile_no)
  ELSE CONCAT('n', LOWER(TRIM(jc.owner_name))) END`;

// One row per billed job card (not deleted, not cancelled)
const JOBS_SQL = `
  SELECT * FROM (
    SELECT jc.id AS job_card_id, jc.job_no, jc.reg_no, jc.car_name, jc.owner_name, jc.mobile_no, jc.customer_id,
           ${CLIENT_KEY_SQL} AS client_key,
           c.customer_name, c.company_name, c.mobile_no AS customer_mobile, c.gstin, c.customer_type,
           COALESCE(c.billing_cycle, 'per_job') AS billing_cycle,
           inv.invoice_no AS gst_no, ngst.invoice_no AS ngst_no, est.estimate_no,
           COALESCE(inv.total_amount, ngst.total_amount, est.total_amount, jc.final_amount, 0) AS billed,
           COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = jc.id), 0) +
           COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = jc.id), 0) AS paid,
           DATE(COALESCE(inv.created_at, ngst.created_at, est.created_at, jc.closed_at, jc.job_date)) AS bill_date,
           (SELECT GROUP_CONCAT(service_name ORDER BY id SEPARATOR ', ') FROM job_card_services
             WHERE job_card_id = jc.id AND (is_selected = 1 OR is_selected IS NULL)) AS work_done
    FROM job_cards jc
    LEFT JOIN customers c ON c.id = jc.customer_id
    LEFT JOIN invoices inv ON inv.id = (SELECT MAX(id) FROM invoices WHERE job_card_id = jc.id)
    LEFT JOIN invoices_non_gst ngst ON ngst.id = (SELECT MAX(id) FROM invoices_non_gst WHERE job_card_id = jc.id AND deleted_at IS NULL)
    LEFT JOIN estimates est ON est.id = (SELECT MAX(id) FROM estimates WHERE job_card_id = jc.id)
    WHERE jc.is_deleted = 0 AND jc.status <> 'cancelled'
  ) j
  WHERE j.billed > 0`;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const isYmd = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const toRow = (r) => ({
  ...r,
  billed: round2(r.billed),
  paid: round2(r.paid),
  balance: round2(Math.max(0, r.billed - r.paid)),
  bill_no: r.gst_no || r.ngst_no || r.estimate_no || r.job_no,
  bill_type: r.gst_no ? 'GST Invoice' : r.ngst_no ? 'Estimate Invoice' : r.estimate_no ? 'Estimate' : 'Job Card',
});
const clientName = (r) => r.company_name || r.customer_name || r.owner_name || 'Unknown';

async function jobsForClient(conn, key) {
  const [rows] = await conn.query(`${JOBS_SQL} AND j.client_key = ? ORDER BY j.bill_date, j.job_card_id`, [key]);
  return rows.map(toRow);
}

// ═══ GET /api/client-billing/clients — everyone who owes money ═══
router.get('/clients', async (req, res) => {
  try {
    const { search, monthly_only } = req.query;
    const [rows] = await db.query(`${JOBS_SQL} AND (j.billed - j.paid) > 0.5 ORDER BY j.bill_date`);
    const clients = new Map();
    for (const raw of rows) {
      const r = toRow(raw);
      let c = clients.get(r.client_key);
      if (!c) {
        c = {
          client_key: r.client_key, customer_id: r.customer_id, name: clientName(r),
          contact: r.customer_name || r.owner_name, mobile: r.customer_mobile || r.mobile_no,
          customer_type: r.customer_type, billing_cycle: r.billing_cycle,
          jobs: 0, cars: new Set(), billed: 0, paid: 0, balance: 0, oldest: r.bill_date,
        };
        clients.set(r.client_key, c);
      }
      c.jobs += 1;
      c.cars.add(r.reg_no);
      c.billed += r.billed; c.paid += r.paid; c.balance += r.balance;
      if (r.bill_date && r.bill_date < c.oldest) c.oldest = r.bill_date;
    }
    let list = [...clients.values()].map(c => ({
      ...c, cars: c.cars.size, billed: round2(c.billed), paid: round2(c.paid), balance: round2(c.balance),
    }));
    if (monthly_only === 'true') list = list.filter(c => c.billing_cycle === 'monthly');
    if (search) {
      const q = String(search).toLowerCase();
      list = list.filter(c => [c.name, c.contact, c.mobile].some(v => (v || '').toLowerCase().includes(q)));
    }
    list.sort((a, b) => b.balance - a.balance);
    res.json({
      data: list,
      totals: { clients: list.length, balance: round2(list.reduce((s, c) => s + c.balance, 0)) },
    });
  } catch (err) {
    console.error('GET /client-billing/clients error:', err);
    res.status(500).json({ error: 'Failed to load clients' });
  }
});

// ═══ GET /api/client-billing/clients/:key/statement?from=&to= ═══
// Rows billed in the period, plus the unpaid balance of earlier bills as "previous balance".
async function buildStatement(key, from, to) {
  const all = await jobsForClient(db, key);
  if (all.length === 0) return null;
  const inPeriod = all.filter(r => (!from || r.bill_date >= from) && (!to || r.bill_date <= to));
  const earlier = all.filter(r => from && r.bill_date < from && r.balance > 0.5);
  const first = all[0];
  const sum = (rows, k) => round2(rows.reduce((s, r) => s + r[k], 0));
  const previous = sum(earlier, 'balance');
  return {
    client: {
      client_key: key, customer_id: first.customer_id, name: clientName(first),
      contact: first.customer_name || first.owner_name, mobile: first.customer_mobile || first.mobile_no,
      gstin: first.gstin, billing_cycle: first.billing_cycle,
    },
    period: { from: from || null, to: to || null },
    rows: inPeriod,
    previous_rows: earlier,
    totals: {
      billed: sum(inPeriod, 'billed'),
      paid: sum(inPeriod, 'paid'),
      balance: sum(inPeriod, 'balance'),
      previous_balance: previous,
      total_due: round2(sum(inPeriod, 'balance') + previous),
      all_time_due: sum(all, 'balance'),
    },
  };
}

router.get('/clients/:key/statement', async (req, res) => {
  try {
    const { from, to } = req.query;
    if ((from && !isYmd(from)) || (to && !isYmd(to))) return res.status(400).json({ error: 'Dates must be YYYY-MM-DD' });
    const st = await buildStatement(req.params.key, from, to);
    if (!st) return res.status(404).json({ error: 'No bills found for this client' });
    const [history] = await db.query(
      'SELECT * FROM client_statements WHERE client_key = ? ORDER BY id DESC LIMIT 24', [req.params.key]
    );
    res.json({ ...st, statements: history });
  } catch (err) {
    console.error('GET /client-billing/statement error:', err);
    res.status(500).json({ error: 'Failed to build statement' });
  }
});

// ═══ POST /api/client-billing/clients/:key/statements — issue a numbered statement ═══
async function issueStatement(key, from, to, userId) {
  const st = await buildStatement(key, from, to);
  if (!st) return null;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const d = new Date();
    const prefix = `STM-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}-`;
    const [last] = await conn.query(
      'SELECT statement_no FROM client_statements WHERE statement_no LIKE ? ORDER BY id DESC LIMIT 1 FOR UPDATE', [`${prefix}%`]
    );
    const next = last.length ? parseInt(last[0].statement_no.split('-').pop(), 10) + 1 : 1;
    const statementNo = `${prefix}${String(next).padStart(3, '0')}`;
    await conn.execute(
      `INSERT INTO client_statements (statement_no, client_key, customer_id, client_name, period_from, period_to,
         jobs_count, total_billed, total_paid, previous_balance, total_due, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [statementNo, key, st.client.customer_id || null, st.client.name, from || null, to || null, st.rows.length,
       st.totals.billed, st.totals.paid, st.totals.previous_balance, st.totals.total_due, userId || null]
    );
    await conn.commit();
    return { ...st, statement_no: statementNo };
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }
}

router.post('/clients/:key/statements', async (req, res) => {
  try {
    const { from, to } = req.body || {};
    if ((from && !isYmd(from)) || (to && !isYmd(to))) return res.status(400).json({ error: 'Dates must be YYYY-MM-DD' });
    const st = await issueStatement(req.params.key, from, to, req.user?.id);
    if (!st) return res.status(404).json({ error: 'No bills found for this client' });
    res.status(201).json(st);
  } catch (err) {
    console.error('POST /client-billing/statements error:', err);
    res.status(500).json({ error: 'Failed to create statement' });
  }
});

// ═══ POST /api/client-billing/clients/:key/send-whatsapp — statement summary to the client ═══
router.post('/clients/:key/send-whatsapp', async (req, res) => {
  try {
    const { from, to } = req.body || {};
    const st = await issueStatement(req.params.key, from, to, req.user?.id);
    if (!st) return res.status(404).json({ error: 'No bills found for this client' });
    if (!st.client.mobile) return res.status(400).json({ error: 'No mobile number for this client' });

    let bizName = BRAND.name;
    try {
      const [[s]] = await db.query("SELECT setting_value FROM settings WHERE setting_key = 'business_name'");
      if (s && s.setting_value) bizName = s.setting_value;
    } catch { /* optional */ }
    const inr = (n) => `₹${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const fmt = (ymd) => (ymd ? new Date(`${ymd}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
    let msg = `Hello ${st.client.contact || st.client.name},\n\nYour statement *${st.statement_no}* from *${bizName}*`;
    if (from || to) msg += ` for ${fmt(from) || 'start'} to ${fmt(to) || 'today'}`;
    msg += `:\n\n`;
    st.rows.slice(0, 40).forEach((r, i) => {
      msg += `${i + 1}. ${fmt(r.bill_date)} · ${r.reg_no} · ${r.bill_no} · ${inr(r.billed)}${r.balance > 0.5 && r.paid > 0 ? ` (due ${inr(r.balance)})` : r.balance <= 0.5 ? ' (paid)' : ''}\n`;
    });
    if (st.rows.length > 40) msg += `…and ${st.rows.length - 40} more\n`;
    msg += `\nBilled this period: *${inr(st.totals.billed)}*`;
    if (st.totals.paid > 0) msg += `\nPaid: ${inr(st.totals.paid)}`;
    if (st.totals.previous_balance > 0) msg += `\nPrevious balance: ${inr(st.totals.previous_balance)}`;
    msg += `\n*Total due: ${inr(st.totals.total_due)}*`;
    if (BRAND.upiId) msg += `\n\nUPI: ${BRAND.upiId}`;
    msg += `\n\nThank you,\n*${bizName}*`;

    const result = await sendWhatsAppMessage(st.client.mobile, msg, { source: 'statement' });
    res.json({ ...result, statement_no: st.statement_no });
  } catch (err) {
    console.error('POST /client-billing/send-whatsapp error:', err);
    res.status(500).json({ error: 'Failed to send statement' });
  }
});

// ═══ POST /api/client-billing/clients/:key/receive — one payment, split oldest bill first ═══
router.post('/clients/:key/receive', async (req, res) => {
  const { amount, payment_mode, payment_date, transaction_id, remarks, statement_no } = req.body || {};
  const amt = round2(amount);
  if (!Number.isFinite(Number(amount)) || amt <= 0) return res.status(400).json({ error: 'Amount must be greater than zero' });
  if (!['cash', 'upi', 'card', 'bank_transfer'].includes(payment_mode)) return res.status(400).json({ error: 'Invalid payment mode' });
  if (payment_date && !isYmd(payment_date)) return res.status(400).json({ error: 'Payment date must be YYYY-MM-DD' });
  const now = new Date();
  const pDate = payment_date || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    // Lock this client's job cards so two people can't split the same balance twice
    const [lockRows] = await conn.query(`SELECT jc.id FROM job_cards jc WHERE ${CLIENT_KEY_SQL} = ? FOR UPDATE`, [req.params.key]);
    if (lockRows.length === 0) { await conn.rollback(); return res.status(404).json({ error: 'Client not found' }); }

    const unpaid = (await jobsForClient(conn, req.params.key)).filter(r => r.balance > 0.5);
    const due = round2(unpaid.reduce((s, r) => s + r.balance, 0));
    if (unpaid.length === 0) { await conn.rollback(); return res.status(400).json({ error: 'Nothing is due for this client' }); }
    if (amt > due + 0.5) {
      await conn.rollback();
      return res.status(400).json({ error: `Amount is more than the total due (₹${due.toFixed(2)})` });
    }

    const ref = statement_no ? `Statement ${statement_no}` : 'Client billing';
    const note = [ref, remarks].filter(Boolean).join(' — ');
    let left = amt;
    const allocations = [];
    for (const r of unpaid) {
      if (left <= 0.004) break;
      const part = round2(Math.min(left, r.balance));
      left = round2(left - part);
      const [ins] = await conn.execute(
        `INSERT INTO customer_payments (job_card_id, amount, payment_mode, transaction_id, payment_date, remarks, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [r.job_card_id, part, payment_mode, transaction_id || null, pDate, note, req.user?.id || null]
      );
      await conn.execute(
        `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode, source)
         VALUES ('in', ?, 'Customer Payment', ?, ?, ?, ?)`,
        [part, `Payment received for Job Card ${r.job_no} (Mode: ${payment_mode}) — ${ref}`, `${pDate} ${new Date().toTimeString().slice(0, 8)}`, normMode(payment_mode), `cp:${ins.insertId}`]
      );
      const fullyPaid = part >= r.balance - 0.5;
      if (fullyPaid) {
        await conn.execute(
          "UPDATE invoices SET payment_status = 'approved', payment_mode = ? WHERE job_card_id = ?",
          [payment_mode, r.job_card_id]
        );
        await conn.execute(
          "UPDATE invoices_non_gst SET payment_status = 'approved', payment_mode = ? WHERE job_card_id = ? AND deleted_at IS NULL",
          [payment_mode, r.job_card_id]
        );
      }
      await conn.execute('UPDATE job_cards SET payment_mode = ? WHERE id = ?', [payment_mode, r.job_card_id]);
      allocations.push({ job_card_id: r.job_card_id, job_no: r.job_no, reg_no: r.reg_no, bill_no: r.bill_no, amount: part, payment_id: ins.insertId, fully_paid: fullyPaid });
    }
    await conn.commit();
    res.status(201).json({
      message: `₹${amt.toFixed(2)} recorded across ${allocations.length} job card(s)`,
      allocations,
      remaining_due: round2(due - amt),
    });
  } catch (err) {
    await conn.rollback();
    console.error('POST /client-billing/receive error:', err);
    res.status(500).json({ error: 'Failed to record payment' });
  } finally {
    conn.release();
  }
});

// ═══ PATCH /api/client-billing/customers/:id/billing-cycle — monthly credit on/off ═══
router.patch('/customers/:id(\\d+)/billing-cycle', async (req, res) => {
  try {
    const cycle = req.body?.billing_cycle === 'monthly' ? 'monthly' : 'per_job';
    const [r] = await db.execute('UPDATE customers SET billing_cycle = ? WHERE id = ?', [cycle, req.params.id]);
    if (r.affectedRows === 0) return res.status(404).json({ error: 'Customer not found' });
    res.json({ billing_cycle: cycle });
  } catch (err) {
    console.error('PATCH /client-billing/billing-cycle error:', err);
    res.status(500).json({ error: 'Failed to update billing cycle' });
  }
});

module.exports = router;

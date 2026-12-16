const BRAND = require('../config/brand');
const express = require('express');
const crypto = require('crypto');
const db = require('../config/db');
const { normMode } = require('../utils/ledger');
const auth = require('../middleware/auth');
const { requireAdmin, denyTechnician } = require('../middleware/roles');
const { requirePerm, hasPerm } = require('../middleware/permissions');
const { planEstimatePurge, estimateKillSwitchHandler } = require('../utils/estimatePurge');
const { createExcelResponse } = require('../utils/excel');
const { sendWhatsAppMessage } = require('../utils/whatsapp');
const jobMessages = require('../utils/jobMessages');
const { agentConfigured } = require('../utils/automation');
const { upsertCompanyRecord } = require('./companies');
const { todayLocal } = require('../utils/dates');
const { linkLeadToJob } = require('../utils/leads');
const { refreshOfferDiscount } = require('../utils/offers');
const { syncJobStock } = require('../utils/stock');
const { isInterState } = require('../utils/taxPlace');
const { gate: checksGate, gateError: checksGateError, approvalGate } = require('../utils/vehicleChecks');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);

// Helper to normalize empty strings, 'null', 'undefined' to null for MySQL compatibility
const nullIfEmpty = (val) => (val === '' || val === undefined || val === 'null' || val === null) ? null : val;

// Helper to map and sanitize incoming fuel types to database-supported enum values
const normalizeFuelType = (fuel) => {
  if (fuel === '' || fuel === undefined || fuel === 'null' || fuel === null) return 'petrol';
  const f = String(fuel).toLowerCase().trim();
  if (f === 'ev' || f === 'electric') return 'electric';
  if (['petrol', 'diesel', 'cng', 'electric', 'hybrid'].includes(f)) {
    return f;
  }
  return 'petrol';
};

// ═══════════════════════════════════════════════════════════════
// VALID_TRANSITIONS — Enforced pipeline status flow
// Pipeline: rfe → estimation → spares_pending → wip → ready → delivered → invoiced
// 'cancelled' is reachable from any non-terminal state.
// ═══════════════════════════════════════════════════════════════
const VALID_TRANSITIONS = {
  rfe:             ['estimation', 'wip', 'ready', 'delivered', 'invoiced', 'cancelled'],
  estimation:      ['wip', 'ready', 'delivered', 'invoiced', 'cancelled'],
  spares_pending:  ['wip', 'ready', 'delivered', 'invoiced', 'cancelled'],
  wip:             ['ready', 'delivered', 'invoiced', 'cancelled', 'estimation'],
  ready:           ['wip', 'delivered', 'invoiced', 'cancelled'],
  delivered:       ['invoiced', 'ready'],
  invoiced:        ['delivered'],
  cancelled:       ['estimation', 'wip', 'ready'],
  active:          ['estimation', 'wip', 'ready', 'delivered', 'invoiced', 'cancelled'],
  done:            ['invoiced', 'delivered', 'ready', 'wip'],
};


// ───── Number Generators ─────
async function generateJobNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `GMS-J${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT job_no FROM job_cards WHERE job_no LIKE ? ORDER BY job_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].job_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

async function generateRfeNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `RFE-${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT rfe_no FROM job_cards WHERE rfe_no LIKE ? ORDER BY rfe_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].rfe_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

async function generateInvoiceNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `INV-${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT invoice_no FROM invoices WHERE invoice_no LIKE ? ORDER BY invoice_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].invoice_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

async function generateNonGstInvoiceNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `NGST-${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT invoice_no FROM invoices_non_gst WHERE invoice_no LIKE ? ORDER BY invoice_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].invoice_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

async function generateEstimateNo(conn = db) {
  const today = todayLocal();
  const dateStr = today.replace(/-/g, '');
  const prefix = `EST-${dateStr.slice(2)}-`;
  const [rows] = await conn.query(
    "SELECT estimate_no FROM estimates WHERE estimate_no LIKE ? ORDER BY estimate_no DESC LIMIT 1 FOR UPDATE",
    [`${prefix}%`]
  );
  const next = rows.length === 0 ? 1 : parseInt(rows[0].estimate_no.split('-').pop()) + 1;
  return `${prefix}${String(next).padStart(3, '0')}`;
}

// One bill per job card. Making the same kind of bill again updates it; making a different
// kind replaces the old one, but only when the request says so (replace_existing) and the
// role may delete invoices. A GST invoice, once issued, is never replaced by another kind.
// Returns null when the bill may be made, or { status, body } to send back.
async function checkOtherBills(conn, req, jobId, want) {
  const [[gst]] = await conn.query('SELECT id, invoice_no FROM invoices WHERE job_card_id = ? ORDER BY id LIMIT 1', [jobId]);
  const [ngst] = await conn.query('SELECT id, invoice_no FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [jobId]);
  const [ests] = await conn.query('SELECT id, estimate_no FROM estimates WHERE job_card_id = ?', [jobId]);
  if (gst && want !== 'gst') {
    return { status: 409, body: { code: 'gst_invoice_issued', error: `This job already has GST invoice ${gst.invoice_no}. An issued GST invoice can't be replaced by another kind of bill.` } };
  }
  const others = [
    ...(want !== 'ngst' ? ngst.map((r) => ({ kind: 'ngst', id: r.id, no: r.invoice_no, label: `non-GST invoice ${r.invoice_no}` })) : []),
    ...(want !== 'estimate' ? ests.map((r) => ({ kind: 'estimate', id: r.id, no: r.estimate_no, label: `estimate ${r.estimate_no}` })) : []),
  ];
  if (!others.length) return null;
  const list = others.map((o) => o.label).join(', ');
  if (!req.body || !req.body.replace_existing) {
    return { status: 409, body: { code: 'has_other_bill', error: `This job already has ${list}. Making this bill will replace it.`, replaces: others.map((o) => o.no) } };
  }
  if (!(await hasPerm(req, 'perm_delete_invoice'))) {
    return { status: 403, body: { error: `This job already has ${list}. Only a role that may delete invoices can replace it.` } };
  }
  for (const o of others) {
    if (o.kind === 'ngst') {
      await conn.execute('UPDATE invoices_non_gst SET deleted_at = NOW() WHERE id = ?', [o.id]);
    } else {
      await conn.execute('DELETE FROM estimate_services WHERE estimate_id = ?', [o.id]);
      await conn.execute('DELETE FROM estimates WHERE id = ?', [o.id]);
      try {
        await conn.execute(
          'INSERT INTO estimate_audit_log (estimate_id, action, user_id, user_name, details) VALUES (?, ?, ?, ?, ?)',
          [o.id, 'replaced', req.user?.id || null, req.user?.username || 'System', `Replaced by a new bill on job card ${jobId}`]
        );
      } catch { /* audit table may not exist */ }
    }
  }
  return null;
}

// GST on each line is always worked out from its taxable amount and GST % when a GST bill
// is made, never taken from a saved figure that may be stale or missing (e.g. lines copied
// from an estimate, or saved without the edit page). Updates the saved lines to match.
async function refreshLineTax(conn, services) {
  for (const s of services) {
    const pct = s.tax_pct === null || s.tax_pct === undefined ? 18 : (Number(s.tax_pct) || 0);
    const tax = pct > 0 ? parseFloat(((Number(s.amount) || 0) * pct / 100).toFixed(2)) : 0;
    if (Math.abs(tax - (Number(s.tax_amount) || 0)) > 0.004) {
      await conn.execute('UPDATE job_card_services SET tax_amount = ? WHERE id = ?', [tax, s.id]);
    }
    s.tax_amount = tax;
  }
}

// ── Billed jobs ──
// A job is "billed" once it has a GST invoice, a live non-GST invoice or an estimate.
// Only roles that may delete invoices can change a billed job, and every change is logged.
async function billOf(conn, jobId) {
  const [[r]] = await conn.query(
    `SELECT (SELECT invoice_no FROM invoices WHERE job_card_id = ? ORDER BY id LIMIT 1) AS gst_no,
            (SELECT invoice_no FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL ORDER BY id LIMIT 1) AS ngst_no,
            (SELECT estimate_no FROM estimates WHERE job_card_id = ? ORDER BY id LIMIT 1) AS est_no`,
    [jobId, jobId, jobId]);
  if (r.gst_no) return `GST invoice ${r.gst_no}`;
  if (r.ngst_no) return `invoice ${r.ngst_no}`;
  if (r.est_no) return `estimate ${r.est_no}`;
  return null;
}

// Returns { status, body } to refuse the change, or { bill } (bill is null when not billed).
async function billedEditGuard(req, jobId) {
  const bill = await billOf(db, jobId);
  if (bill && !(await hasPerm(req, 'perm_delete_invoice'))) {
    return { status: 423, body: { code: 'job_billed', error: `This job already has ${bill}. Only a role that may delete invoices can change it.` } };
  }
  return { bill };
}

async function logJobEdit(req, jobId, action, details) {
  try {
    await db.execute(
      'INSERT INTO job_edit_log (job_card_id, user_id, user_name, action, details) VALUES (?, ?, ?, ?, ?)',
      [jobId, req.user?.id || null, req.user?.username || null, action, String(details || '').slice(0, 4000)]);
  } catch (e) { console.error('job_edit_log:', e.message); }
}

// Money on the job's lines, for the edit log
async function jobLinesSummary(jobId) {
  const [[r]] = await db.query(
    `SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS amt, COALESCE(SUM(tax_amount), 0) AS tax
     FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)`, [jobId]);
  const [[j]] = await db.query('SELECT final_amount FROM job_cards WHERE id = ?', [jobId]);
  return `${r.n} lines, ₹${Number(r.amt).toFixed(2)} + GST ₹${Number(r.tax).toFixed(2)}, bill ₹${Number(j?.final_amount || 0).toFixed(2)}`;
}

// After a billed job's parts change, take or give back stock to match. Returns a warning
// (not an error) when stock is short, since the change itself is already saved.
async function resyncBilledStock(req, jobId) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await syncJobStock(conn, jobId, req.user?.id);
    await conn.commit();
    return null;
  } catch (e) {
    await conn.rollback().catch(() => {});
    if (e.code === 'STOCK_SHORT') return `Saved, but stock was not taken: ${e.message}`;
    throw e;
  } finally {
    conn.release();
  }
}

// ── Line limits ──
const GST_RATES = [0, 5, 12, 18, 28];
function lineError(svc) {
  const name = String(svc.service_name || 'a line').trim();
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const tax = num(svc.tax_pct), disc = num(svc.discount_pct), rate = num(svc.rate), amt = num(svc.amount), qty = num(svc.qty);
  if (tax !== null && !GST_RATES.includes(tax)) return `GST on "${name}" must be 0, 5, 12, 18 or 28%.`;
  if (disc !== null && (!Number.isFinite(disc) || disc < 0 || disc > 100)) return `Discount on "${name}" must be between 0 and 100%.`;
  if (rate !== null && (!Number.isFinite(rate) || rate < 0)) return `Price of "${name}" can't be negative.`;
  if (amt !== null && (!Number.isFinite(amt) || amt < 0)) return `Amount of "${name}" can't be negative.`;
  if (qty !== null && (!Number.isFinite(qty) || qty <= 0)) return `Quantity of "${name}" must be more than 0.`;
  return null;
}

function deduplicateServiceRows(servicesList) {
  if (!servicesList || !Array.isArray(servicesList)) return [];
  const seen = new Set();
  const deduped = [];
  for (const s of servicesList) {
    if (!s || !s.service_name || !s.service_name.trim()) continue;
    const sName = s.service_name.trim().toLowerCase();
    const sType = (s.item_type === 'part' || s.item_type === 'spare' || s.item_type === 'consumable') ? 'part' : 'labour';
    const sPkg = (s.package_name || '').trim().toLowerCase();
    const sCat = (s.job_category || '').trim().toLowerCase();
    const sRate = parseFloat(s.rate !== undefined && s.rate !== null && s.rate !== '' ? s.rate : (s.amount || 0));
    const sQty = parseFloat(s.qty !== undefined && s.qty !== null && s.qty !== '' ? s.qty : 1);
    const key = `${sPkg}|${sName}|${sType}|${sCat}|${sRate}|${sQty}`;
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(s);
    }
  }
  return deduped;
}

// LIKE pattern for the cash-ledger line of one job card's document.
// Anchored on "Job Card <no> (<kind>:" so GMS-J1 never matches GMS-J10, and
// "GST Invoice" never matches "Non-GST Invoice".
const likeEscape = (v) => String(v).replace(/[\\%_]/g, '\\$&');
const ledgerLike = (jobNo, kind) => `Payment received for Job Card ${likeEscape(jobNo)} (${kind}:%`;

// Keep an "Automatically recorded on …" payment equal to what is still owed after the
// customer's other payments and advances, instead of the full bill (which double counts).
// remarkPrefix e.g. 'Automatically recorded on GST Invoice'; ledgerKind e.g. 'GST Invoice'.
async function syncAutoPayment(conn, jobCard, remarkPrefix, ledgerKind, total) {
  const [autoRows] = await conn.query(
    'SELECT id, amount FROM customer_payments WHERE job_card_id = ? AND remarks LIKE ? ORDER BY id',
    [jobCard.id, `${remarkPrefix}%`]
  );
  if (autoRows.length === 0) return;
  const autoIds = autoRows.map((r) => r.id);
  const [[other]] = await conn.query(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM customer_payments WHERE job_card_id = ? AND id NOT IN (${autoIds.map(() => '?').join(',')})`,
    [jobCard.id, ...autoIds]
  );
  const [[adv]] = await conn.query(
    'SELECT COALESCE(SUM(amount), 0) AS total FROM advance_payments WHERE job_card_id = ?', [jobCard.id]
  );
  const amount = parseFloat(Math.max(0, total - parseFloat(other.total) - parseFloat(adv.total)).toFixed(2));
  const [keep, ...extra] = autoIds;
  if (extra.length) {
    await conn.query(`DELETE FROM customer_payments WHERE id IN (${extra.map(() => '?').join(',')})`, extra);
  }
  const [ledger] = await conn.query(
    'SELECT id FROM cash_ledger WHERE description LIKE ? ORDER BY id', [ledgerLike(jobCard.job_no, ledgerKind)]
  );
  if (amount <= 0) {
    await conn.execute('DELETE FROM customer_payments WHERE id = ?', [keep]);
    if (ledger.length) await conn.query(`DELETE FROM cash_ledger WHERE id IN (${ledger.map(() => '?').join(',')})`, ledger.map((l) => l.id));
    return;
  }
  await conn.execute('UPDATE customer_payments SET amount = ? WHERE id = ?', [amount, keep]);
  if (ledger.length) {
    await conn.execute('UPDATE cash_ledger SET amount = ? WHERE id = ?', [amount, ledger[0].id]);
    if (ledger.length > 1) {
      await conn.query(`DELETE FROM cash_ledger WHERE id IN (${ledger.slice(1).map(() => '?').join(',')})`, ledger.slice(1).map((l) => l.id));
    }
  }
}

async function recalculateJobCardTotals(jobCardId, conn = db) {
  await refreshOfferDiscount(jobCardId, conn);
  // 1. Fetch job card
  const [jobRows] = await conn.query('SELECT * FROM job_cards WHERE id = ?', [jobCardId]);
  if (jobRows.length === 0) return;
  const jobCard = jobRows[0];

  // 2. Fetch active services (deduplicated against legacy database dupes)
  const [rawServices] = await conn.query(
    'SELECT * FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)', [jobCardId]
  );
  const services = deduplicateServiceRows(rawServices);

  const services_subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount || 0), 0);
  const non_gst_services_subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount || 0) + parseFloat(s.tax_amount || 0), 0);
  const cat_amount = parseFloat(jobCard.job_category_amount || 0);
  const subtotal = services_subtotal + cat_amount;
  const non_gst_subtotal = non_gst_services_subtotal + cat_amount;

  // 3. Check for GST invoice
  const [invRows] = await conn.query('SELECT * FROM invoices WHERE job_card_id = ?', [jobCardId]);
  if (invRows.length > 0) {
    const inv = invRows[0];
    const gst_pct = parseFloat(inv.gst_percent || 18);
    await refreshLineTax(conn, services);
    const services_gst = services.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0);
    const cat_gst_pct = jobCard.job_category_gst_pct !== null && jobCard.job_category_gst_pct !== undefined ? parseFloat(jobCard.job_category_gst_pct) : 18.00;
    const cat_gst = parseFloat((cat_amount * cat_gst_pct / 100).toFixed(2));
    const gst_amount = parseFloat((services_gst + cat_gst).toFixed(2));
    const total_amount = parseFloat((subtotal + gst_amount).toFixed(2));

    await conn.execute(
      'UPDATE invoices SET subtotal = ?, gst_amount = ?, total_amount = ? WHERE id = ?',
      [subtotal, gst_amount, total_amount, inv.id]
    );
    await conn.execute(
      'UPDATE job_cards SET final_amount = ? WHERE id = ?',
      [total_amount, jobCardId]
    );
    await syncAutoPayment(conn, jobCard, 'Automatically recorded on GST Invoice', 'GST Invoice', total_amount);
  }

  // 4. Check for Non-GST invoice
  const [ngstRows] = await conn.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [jobCardId]);
  if (ngstRows.length > 0) {
    const ngst = ngstRows[0];
    const total_amount = parseFloat(non_gst_subtotal.toFixed(2));

    await conn.execute(
      'UPDATE invoices_non_gst SET subtotal = ?, total_amount = ? WHERE id = ?',
      [total_amount, total_amount, ngst.id]
    );
    await conn.execute(
      'UPDATE job_cards SET final_amount = ? WHERE id = ?',
      [total_amount, jobCardId]
    );
    await syncAutoPayment(conn, jobCard, 'Automatically recorded on Non-GST Invoice', 'Non-GST Invoice', total_amount);
  }

  // 5. Check for Estimate
  const [estRows] = await conn.query('SELECT * FROM estimates WHERE job_card_id = ?', [jobCardId]);
  if (estRows.length > 0) {
    const est = estRows[0];
    const gst_pct = parseFloat(est.gst_percentage || 0);
    const isNonGstEst = gst_pct === 0 || est.estimate_type === 'non_gst_estimate';
    const effectiveSubtotal = isNonGstEst ? non_gst_subtotal : subtotal;
    const services_gst = gst_pct > 0 ? services.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0) : 0;
    const cat_gst_pct = gst_pct > 0 ? (jobCard.job_category_gst_pct !== null && jobCard.job_category_gst_pct !== undefined ? parseFloat(jobCard.job_category_gst_pct) : 18.00) : 0;
    const cat_gst = parseFloat((cat_amount * cat_gst_pct / 100).toFixed(2));
    const gst_amount = parseFloat((services_gst + cat_gst).toFixed(2));
    const total_amount = parseFloat((effectiveSubtotal + gst_amount).toFixed(2));

    await conn.execute(
      'UPDATE estimates SET subtotal = ?, gst_amount = ?, total_amount = ? WHERE id = ?',
      [effectiveSubtotal, gst_amount, total_amount, est.id]
    );
    await conn.execute(
      'UPDATE job_cards SET final_amount = ? WHERE id = ?',
      [total_amount, jobCardId]
    );
    await syncAutoPayment(conn, jobCard, 'Automatically recorded on Estimate', 'Estimate', total_amount);

    // Sync estimate_services table
    await conn.execute('DELETE FROM estimate_services WHERE estimate_id = ?', [est.id]);
    for (const svc of services) {
      await conn.execute(
        `INSERT INTO estimate_services (estimate_id, service_name, item_type, part_code, qty, rate, amount, hsn_sac)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [est.id, svc.service_name, svc.item_type, svc.part_code, svc.qty, svc.rate, svc.amount, svc.hsn_sac]
      );
    }
  }
}

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards — List with full search + pipeline filters (GST ONLY)
// ═══════════════════════════════════════════════════════════════
router.get('/', async (req, res) => {
  try {
    const { status, completion_type, date, search, page = 1, limit = 50 } = req.query;
    const pg = Math.max(1, parseInt(page, 10) || 1);
    const lim = Math.min(5000, Math.max(1, parseInt(limit, 10) || 50));
    let where = 'WHERE jc.id NOT IN (SELECT job_card_id FROM invoices_non_gst WHERE deleted_at IS NULL) AND jc.is_deleted = 0';
    const params = [];

    if (status && status !== 'all') {
      if (status === 'active') {
        where += " AND jc.status IN ('estimation','wip','ready')";
      } else {
        where += ' AND jc.status = ?';
        params.push(status);
      }
    }
    if (completion_type && completion_type !== 'all') {
      where += ' AND jc.completion_type = ?';
      params.push(completion_type);
    }
    if (date) {
      where += ' AND DATE(jc.job_date) = ?';
      params.push(date);
    }
    if (search) {
      where += ' AND (jc.reg_no LIKE ? OR jc.car_name LIKE ? OR jc.owner_name LIKE ? OR jc.mobile_no LIKE ? OR jc.job_no LIKE ? OR jc.rfe_no LIKE ? OR c.customer_name LIKE ? OR c.mobile_no LIKE ?)';
      const q = `%${search}%`;
      params.push(q, q, q, q, q, q, q, q);
    }

    const offset = (pg - 1) * lim;

    const [countRows] = await db.query(
      `SELECT COUNT(*) as total FROM job_cards jc LEFT JOIN customers c ON jc.customer_id = c.id ${where}`,
      params
    );

    const [rows] = await db.query(
      `SELECT jc.*, s.full_name as assigned_staff_name, 
              c.customer_name as cust_name, c.mobile_no as cust_mobile, c.customer_type,
              v.make as vehicle_make, v.model as vehicle_model, v.fuel_type as vehicle_fuel,
              inv.invoice_no, inv.total_amount as invoice_total,
              ngst.invoice_no as non_gst_invoice_no, ngst.total_amount as non_gst_total
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       LEFT JOIN invoices inv ON inv.job_card_id = jc.id
       LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = jc.id AND ngst.deleted_at IS NULL
       ${where}
       ORDER BY jc.created_at DESC
       LIMIT ? OFFSET ?`,
      [...params, lim, offset]
    );

    // Attach services for each job card
    for (const job of rows) {
      const [services] = await db.query(
        'SELECT id, service_name, item_type, part_code, qty, rate, amount, discount_pct, hsn_sac, tax_pct, tax_amount, unit FROM job_card_services WHERE job_card_id = ? ORDER BY id',
        [job.id]
      );
      job.services = services;
      job.subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount || 0), 0) + parseFloat(job.job_category_amount || 0);

      if (job.completion_type === 'invoice') {
        const [inv] = await db.query('SELECT * FROM invoices WHERE job_card_id = ?', [job.id]);
        if (inv.length > 0) {
          job.invoice = inv[0];
        } else {
          const [ngst] = await db.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [job.id]);
          job.invoice = ngst[0] || null;
        }
      } else if (job.completion_type === 'estimate') {
        const [est] = await db.query('SELECT * FROM estimates WHERE job_card_id = ?', [job.id]);
        job.estimate = est[0] || null;
      }
    }

    res.json({ data: rows, total: countRows[0].total, page: pg });
  } catch (err) {
    console.error('GET /job-cards error:', err);
    res.status(500).json({ error: 'Failed to fetch job cards' });
  }
});

// ───── GET /api/job-cards/recycle-bin/list ─────
router.get('/recycle-bin/list', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT jc.*, s.full_name as assigned_staff_name, 
              c.customer_name as cust_name, c.mobile_no as cust_mobile,
              v.make as vehicle_make, v.model as vehicle_model
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       WHERE jc.is_deleted = 1
       ORDER BY jc.updated_at DESC`
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /job-cards/recycle-bin/list error:', err);
    res.status(500).json({ error: 'Failed to fetch recycle bin' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Fix 5: PATCH /api/job-cards/bulk-status — Bulk status update
// IMPORTANT: Must be BEFORE any /:id routes to avoid Express matching
// ═══════════════════════════════════════════════════════════════
router.patch('/bulk-status', async (req, res) => {
  try {
    const { ids, status } = req.body;
    const validStatuses = ['estimation', 'wip', 'ready', 'delivered', 'invoiced', 'cancelled'];

    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Array of job card IDs required' });
    }
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid target status' });
    }

    const results = { updated: [], skipped: [] };

    for (const id of ids) {
      const [rows] = await db.query('SELECT status FROM job_cards WHERE id = ?', [id]);
      if (rows.length === 0) {
        results.skipped.push({ id, reason: 'Not found' });
        continue;
      }

      const currentStatus = rows[0].status;
      const allowed = VALID_TRANSITIONS[currentStatus] || [];

      if (!allowed.includes(status)) {
        results.skipped.push({ id, reason: `Cannot transition from "${currentStatus}" to "${status}"` });
        continue;
      }
      const checksErr = await checksGateError(id, status);
      if (checksErr) {
        results.skipped.push({ id, reason: checksErr.error });
        continue;
      }

      const closedAt = ['delivered', 'invoiced'].includes(status) ? 'NOW()' : 'NULL';
      await db.execute(`UPDATE job_cards SET status = ?, closed_at = ${closedAt} WHERE id = ?`, [status, id]);
      results.updated.push(id);
      jobMessages.onJobStatus(id, status, req.user?.id);
    }

    res.json({
      message: `${results.updated.length} updated, ${results.skipped.length} skipped`,
      ...results
    });
  } catch (err) {
    console.error('PATCH /job-cards/bulk-status error:', err);
    res.status(500).json({ error: 'Bulk update failed' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/export/estimates
// ═══════════════════════════════════════════════════════════════
router.get('/export/estimates', async (req, res) => {
  try {
    const { month, year } = req.query;
    const m = parseInt(month) || new Date().getMonth() + 1;
    const y = parseInt(year) || new Date().getFullYear();

    const [rows] = await db.query(
      `SELECT 
        e.estimate_no as 'Estimate No',
        jc.job_no as 'Job Card No',
        jc.rfe_no as 'RFE No',
        jc.reg_no as 'Reg No',
        jc.car_name as 'Car Name',
        v.make as 'Make',
        v.model as 'Model',
        v.variant as 'Variant',
        v.year as 'Year',
        v.fuel_type as 'Fuel Type',
        jc.charging_pct as 'Charging Percentage (%)',
        jc.odometer as 'Odometer (KM)',
        e.customer_name as 'Owner Name',
        e.mobile_no as 'Mobile No',
        c.email as 'Email',
        c.company_name as 'Company Name',
        c.gstin as 'GSTIN',
        c.address_line as 'Address',
        c.pincode as 'Pin Code',
        s.full_name as 'Assigned Staff',
        e.subtotal as 'Subtotal (excl. Tax) ₹',
        e.gst_percentage as 'GST %',
        e.gst_amount as 'GST Amount ₹',
        e.total_amount as 'Total Amount (incl. Tax) ₹',
        e.payment_mode as 'Payment Mode',
        IF(e.estimate_type = 'gst_estimate', 'GST Estimate', 'Non-GST Estimate') as 'Estimate Type',
        DATE_FORMAT(e.created_at, '%d-%m-%Y %H:%i') as 'Estimate Date',
        jc.notes as 'Remarks / Notes',
        jc.pointers as 'Pointers / Scratches',
        IF(jc.spare_wheel = 1, 'Yes', 'No') as 'Spare Wheel Present',
        jc.insurance_company as 'Insurance Company',
        jc.insurance_claim_no as 'Insurance Claim No',
        DATE_FORMAT(v.insurance_expiry, '%d-%m-%Y') as 'Insurance Expiry',
        DATE_FORMAT(jc.accident_date, '%d-%m-%Y') as 'Accident Date',
        DATE_FORMAT(jc.delivery_date, '%d-%m-%Y') as 'Accident Delivery Date',
        jc.approval_status as 'Insurance Approval Status',
        DATE_FORMAT(jc.approval_date, '%d-%m-%Y') as 'Insurance Approval Date',
        GROUP_CONCAT(CONCAT(jcs.service_name, ' (x', jcs.qty, '): ₹', jcs.amount) SEPARATOR ' | ') as 'Services & Parts'
       FROM estimates e
       JOIN job_cards jc ON e.job_card_id = jc.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN job_card_services jcs ON jcs.job_card_id = jc.id AND (jcs.is_selected = 1 OR jcs.is_selected IS NULL)
       WHERE MONTH(e.created_at) = ? AND YEAR(e.created_at) = ?
       GROUP BY e.id 
       ORDER BY e.created_at DESC`,
      [m, y]
    );

    createExcelResponse(res, `estimates_${y}_${String(m).padStart(2, '0')}.xlsx`, [
      { sheetName: 'Estimates Detail', data: rows.length ? rows : [{ 'No Data': 'No estimates found for this period' }] }
    ]);
  } catch (err) {
    console.error('Export estimates error:', err);
    res.status(500).json({ error: 'Failed to export' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/non-gst-list — Paginated list of Non-GST job cards
// ═══════════════════════════════════════════════════════════════
router.get('/non-gst-list', async (req, res) => {
  try {
    const { search, page = 1, limit = 50 } = req.query;
    const pg = Math.max(1, parseInt(page, 10) || 1);
    const lim = Math.min(5000, Math.max(1, parseInt(limit, 10) || 50));
    let where = 'WHERE ngst.deleted_at IS NULL AND jc.is_deleted = 0';
    const params = [];

    if (search) {
      where += ' AND (jc.reg_no LIKE ? OR jc.car_name LIKE ? OR jc.owner_name LIKE ? OR ngst.invoice_no LIKE ?)';
      const q = `%${search}%`;
      params.push(q, q, q, q);
    }

    const offset = (pg - 1) * lim;
    const [countRows] = await db.query(`SELECT COUNT(*) as total FROM invoices_non_gst ngst JOIN job_cards jc ON ngst.job_card_id = jc.id ${where}`, params);
    const [rows] = await db.query(
      `SELECT ngst.*, jc.job_no, jc.reg_no, jc.car_name, jc.owner_name, jc.mobile_no, jc.job_date, jc.service_type, jc.status,
              COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = jc.id), 0) +
              COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = jc.id), 0) AS total_paid,
              COALESCE((SELECT payment_mode FROM customer_payments WHERE job_card_id = jc.id AND payment_mode != 'pending' ORDER BY id DESC LIMIT 1), ngst.payment_mode) AS latest_payment_mode
       FROM invoices_non_gst ngst
       JOIN job_cards jc ON ngst.job_card_id = jc.id
       ${where}
       ORDER BY ngst.created_at DESC LIMIT ? OFFSET ?`,
      [...params, lim, offset]
    );

    const mappedRows = rows.map(r => {
      const totalAmount = parseFloat(r.total_amount || 0);
      const totalPaid = parseFloat(r.total_paid || 0);
      const isPaid = r.payment_status === 'approved' || (totalAmount > 0 && totalPaid >= totalAmount - 0.5);
      let mode = r.payment_mode;
      if (isPaid && (mode === 'pending' || !mode)) {
        mode = r.latest_payment_mode && r.latest_payment_mode !== 'pending' ? r.latest_payment_mode : 'cash';
      }
      return {
        ...r,
        payment_mode: mode,
        is_paid: isPaid,
        total_paid: totalPaid,
        outstanding: Math.max(0, totalAmount - totalPaid)
      };
    });

    res.json({ data: mappedRows, total: countRows[0].total, page: pg });
  } catch (err) {
    console.error('GET /non-gst-list error:', err);
    res.status(500).json({ error: 'Failed to fetch non-GST job cards' });
  }
});

// DELETE /api/job-cards/non-gst/:id — Soft-delete an individual Non-GST estimate entry
router.delete('/non-gst/:id(\\d+)', requirePerm('perm_delete_invoice'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT id, job_card_id FROM invoices_non_gst WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [req.params.id]
    );
    if (rows.length === 0) {
      await conn.rollback();
      return res.status(404).json({ error: 'Estimate record not found or already deleted' });
    }
    await conn.execute('UPDATE invoices_non_gst SET deleted_at = NOW() WHERE id = ?', [req.params.id]);

    // Un-bill the job card (unless it also has a GST invoice), so it returns to the Job Cards
    // list as delivered-but-unbilled and stops showing as owed in Pending Payments.
    // Payments already received are kept: that money really came in.
    const jobId = rows[0].job_card_id;
    const [gst] = await conn.query('SELECT id FROM invoices WHERE job_card_id = ? LIMIT 1', [jobId]);
    if (gst.length === 0) {
      await conn.execute(
        `UPDATE job_cards
         SET completion_type = NULL, final_amount = NULL,
             status = CASE WHEN status = 'invoiced' THEN 'delivered' ELSE status END
         WHERE id = ?`,
        [jobId]
      );
    }
    await conn.commit();
    res.json({ message: 'Estimate entry deleted successfully' });
  } catch (err) {
    await conn.rollback();
    console.error('DELETE /non-gst/:id error:', err);
    res.status(500).json({ error: 'Failed to delete estimate record' });
  } finally {
    conn.release();
  }
});

// ═══════════════════════════════════════════════════════════════
// DELETE /api/job-cards/non-gst/kill-switch — Purge all non-GST invoice records
// ═══════════════════════════════════════════════════════════════
router.get('/non-gst/kill-switch/preview', requireAdmin, async (req, res) => {
  try {
    const plan = await planEstimatePurge(db);
    res.json({
      estimates: plan.estimateIds.length, estimate_job_cards: plan.estimateJobIds.length,
      invoices_non_gst: plan.ngstIds.length, customer_payments: plan.paymentIds.length,
      cash_ledger: plan.cashIds.length, staff_ledger: plan.staffLedgerIds.length,
      mixed_job_cards_kept: plan.mixedJobNos,
    });
  } catch (err) {
    console.error('Kill switch preview error:', err);
    res.status(500).json({ error: 'Preview failed' });
  }
});

router.delete('/non-gst/kill-switch', requireAdmin, estimateKillSwitchHandler);

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/non-gst/export-excel — Excel download for Non-GST
router.get('/non-gst/export-excel', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT ngst.invoice_no as 'Invoice No',
              jc.job_no as 'Job Card No',
              jc.reg_no as 'Reg No',
              jc.car_name as 'Car Name',
              jc.owner_name as 'Owner Name',
              jc.mobile_no as 'Mobile',
              ngst.subtotal as 'Subtotal ₹',
              ngst.total_amount as 'Total Amount ₹',
              ngst.payment_mode as 'Payment Mode',
              DATE_FORMAT(ngst.created_at, '%d-%m-%Y') as 'Invoice Date'
       FROM invoices_non_gst ngst
       JOIN job_cards jc ON ngst.job_card_id = jc.id
       WHERE ngst.deleted_at IS NULL
       ORDER BY ngst.created_at DESC`
    );

    createExcelResponse(res, `non_gst_invoices_${todayLocal()}.xlsx`, [
      { sheetName: 'Non-GST Invoices', data: rows.length ? rows : [{ 'No Data': 'No invoices' }] }
    ]);
  } catch (err) {
    console.error('Non-GST export error:', err);
    res.status(500).json({ error: 'Export failed' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/:id/services — List services for a job card
// ═══════════════════════════════════════════════════════════════
router.get('/:id/services', async (req, res) => {
  try {
    const [services] = await db.query(
      `SELECT id, service_name, item_type, part_code, part_no, labour_code, qty, rate, amount, 
              discount_pct, hsn_sac, tax_pct, tax_amount, price_type, is_selected, sort_order, unit, old_part
       FROM job_card_services WHERE job_card_id = ? ORDER BY sort_order, id`,
      [req.params.id]
    );

    // Compute totals for selected services
    const selected = services.filter(s => s.is_selected === 1 || s.is_selected === undefined);
    const totals = {
      parts_excl_tax:  selected.filter(s => s.item_type === 'part').reduce((sum, s) => sum + parseFloat(s.amount || 0), 0),
      labour_excl_tax: selected.filter(s => s.item_type === 'labour').reduce((sum, s) => sum + parseFloat(s.amount || 0), 0),
      tax_total:       selected.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0),
      grand_total:     selected.reduce((sum, s) => sum + parseFloat(s.amount || 0) + parseFloat(s.tax_amount || 0), 0),
      selected_count:  selected.length,
      total_count:     services.length,
    };

    // Normalize is_selected to 0|1 integers
    const normalized = services.map(s => ({ ...s, is_selected: s.is_selected ?? 1 }));

    res.json({ data: normalized, services: normalized, totals });
  } catch (err) {
    console.error('GET /job-cards/:id/services error:', err);
    res.status(500).json({ error: 'Failed to fetch services' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/:id — Single job card with full details
// ═══════════════════════════════════════════════════════════════
router.get('/:id(\\d+)', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT jc.*, jc.public_token, s.full_name as assigned_staff_name,
              c.customer_name as cust_name, c.mobile_no as cust_mobile, c.customer_type,
              c.company_name, c.gstin, c.email as cust_email, c.alt_mobile,
              c.address_line, c.colony_street, c.city, c.state, c.pincode, c.contact_person, c.driver_name,
              v.make, v.model as vehicle_model, v.year as vehicle_year, v.variant, v.vin, v.engine_no, v.fuel_type, v.vehicle_color, v.insurance_expiry
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       WHERE jc.id = ?`,
      [req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Job card not found' });

    const job = rows[0];

    // Services (deduplicated against legacy duplicate entries in DB)
    const [rawServices] = await db.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? ORDER BY id', [job.id]
    );
    const services = deduplicateServiceRows(rawServices);
    job.services = services;
    job.subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount || 0), 0) + parseFloat(job.job_category_amount || 0);

    // Concerns
    const [concerns] = await db.query(
      'SELECT * FROM customer_concerns WHERE job_card_id = ? ORDER BY id', [job.id]
    );
    job.concerns = concerns;

    // Advance payments
    const [advances] = await db.query(
      'SELECT * FROM advance_payments WHERE job_card_id = ? ORDER BY id', [job.id]
    );
    job.advance_payments = advances;

    // Customer payments
    const [customerPayments] = await db.query(
      'SELECT * FROM customer_payments WHERE job_card_id = ? ORDER BY id', [job.id]
    );
    job.customer_payments = customerPayments;

    // Invoice or Estimate
    const [inv] = await db.query('SELECT * FROM invoices WHERE job_card_id = ?', [job.id]);
    if (inv.length > 0) {
      job.invoice = inv[0];
    } else {
      const [ngst] = await db.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [job.id]);
      if (ngst.length > 0) {
        job.invoice = ngst[0];
        job.is_non_gst = true;
      }
    }

    const [est] = await db.query('SELECT * FROM estimates WHERE job_card_id = ?', [job.id]);
    if (est.length > 0) {
      job.estimate = est[0];
    }

    // Resolve payment mode if invoice is paid or approved
    if (job.invoice) {
      const totBill = parseFloat(job.invoice.total_amount || 0);
      const advTotal = advances.reduce((s, a) => s + (parseFloat(a.amount) || 0), 0);
      const cpTotal = customerPayments.reduce((s, c) => s + (parseFloat(c.amount) || 0), 0);
      const totPaid = advTotal + cpTotal;
      const isPaid = job.invoice.payment_status === 'approved' || (totBill > 0 && totPaid >= totBill - 0.5);
      if (isPaid && (job.invoice.payment_mode === 'pending' || !job.invoice.payment_mode)) {
        const latestCp = customerPayments.slice().reverse().find(c => c.payment_mode && c.payment_mode !== 'pending');
        job.invoice.payment_mode = latestCp ? latestCp.payment_mode : 'cash';
      }
    }

    // Normalize customer field aliases for template rendering
    job.customer_name = job.cust_name || job.customer_name || job.owner_name || '';
    job.email = job.cust_email || job.email || '';
    job.mobile_no = job.cust_mobile || job.mobile_no || '';
    job.address = [job.address_line, job.colony_street, job.city, job.state, job.pincode].filter(Boolean).join(', ');
    job.is_igst = await isInterState(job);

    res.json(job);
  } catch (err) {
    console.error('GET /job-cards/:id error:', err);
    res.status(500).json({ error: 'Failed to fetch job card' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/suggestions — Auto-complete suggestions
// ═══════════════════════════════════════════════════════════════
router.get('/suggestions', async (req, res) => {
  try {
    const { q = '', type = '' } = req.query;
    if (!q || q.length < 1) {
      return res.json({ data: [] });
    }
    const params = [`${q}%`];
    let typeFilter = '';
    if (type && ['service_name', 'part_name', 'category'].includes(type)) {
      typeFilter = ' AND suggestion_type = ?';
      params.push(type);
    }
    params.push(20); // limit
    const [rows] = await db.query(
      `SELECT hsn_sac, tax_pct, suggestion_text, suggestion_type, usage_count
       FROM service_suggestions
       WHERE suggestion_text LIKE ?${typeFilter}
       ORDER BY usage_count DESC, suggestion_text ASC
       LIMIT ?`,
      params
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /job-cards/suggestions error:', err);
    res.status(500).json({ error: 'Failed to fetch suggestions' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards — Create (multi-step CRM flow)
// ═══════════════════════════════════════════════════════════════
router.post('/', requirePerm('perm_create_job_card'), async (req, res) => {
  if (Array.isArray(req.body?.services)) {
    for (const svc of req.body.services) {
      if (!svc || !svc.service_name || !String(svc.service_name).trim()) continue;
      const bad = lineError(svc);
      if (bad) return res.status(400).json({ error: bad });
    }
  }
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const {
      // Vehicle
      reg_no, car_name, odometer, avg_km_day, service_type, service_advisor,
      estimated_delivery, is_inhouse, vehicle_id,
      // Vehicle details for new vehicle
      make, model, year, variant, vin, engine_no, fuel_type, vehicle_color,
      // Customer
      customer_id, owner_name, mobile_no,
      // Customer details for new customer
      customer_type, customer_name, company_name, gstin, ref_no, alt_mobile, email,
      contact_person, driver_name, address_line, colony_street, city, state, state_code, pincode, birth_date, is_sez,
      // Job
      assigned_staff_id, notes, services, concerns,
      job_category, job_category_desc, job_category_amount, job_category_gst_pct,
      // Insurance
      insurance_company, insurance_claim_no, claim_no, accident_date, delivery_date, approval_status, approval_date,
      // Fuel
      fuel_level,
      // Advance payment
      advance_payment,
      // Custom new fields
      insurance_expiry, spare_wheel, pointers, charging_pct
    } = req.body;

    if (!reg_no || !car_name) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Registration number and car name required' });
    }

    // 1. Create or link customer
    let finalCustomerId = customer_id || null;
    if (!finalCustomerId && (customer_name || owner_name) && mobile_no) {
      const [existing] = await conn.query(
        'SELECT id FROM customers WHERE mobile_no = ? LIMIT 1', [mobile_no]
      );
      if (existing.length > 0) {
        finalCustomerId = existing[0].id;
      } else {
        const [custResult] = await conn.execute(
          `INSERT INTO customers (customer_type, customer_name, company_name, gstin, ref_no,
            mobile_no, alt_mobile, email, contact_person, driver_name,
            address_line, colony_street, city, state, state_code, pincode, birth_date, is_sez)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            customer_type || 'individual', customer_name || owner_name, nullIfEmpty(company_name),
            nullIfEmpty(gstin), nullIfEmpty(ref_no), mobile_no, nullIfEmpty(alt_mobile), nullIfEmpty(email),
            nullIfEmpty(contact_person), nullIfEmpty(driver_name), nullIfEmpty(address_line),
            nullIfEmpty(colony_street), nullIfEmpty(city), nullIfEmpty(state), nullIfEmpty(state_code),
            nullIfEmpty(pincode), nullIfEmpty(birth_date), is_sez ? 1 : 0
          ]
        );
        finalCustomerId = custResult.insertId;
      }
      if (company_name || gstin) {
        upsertCompanyRecord({
          company_name, gstin, address_line, colony_street, city, state, state_code, pincode
        }, conn).catch(e => console.warn('Company auto-save error:', e));
      }
    }

    // 2. Create or link vehicle
    let finalVehicleId = vehicle_id || null;
    if (!finalVehicleId && reg_no) {
      const [existingV] = await conn.query('SELECT id FROM vehicles WHERE reg_no = ?', [reg_no.toUpperCase().trim()]);
      if (existingV.length > 0) {
        finalVehicleId = existingV[0].id;
        // Update vehicle details if provided
        if (make || model || insurance_expiry) {
          await conn.execute(
            'UPDATE vehicles SET make = COALESCE(?, make), model = COALESCE(?, model), year = COALESCE(?, year), variant = COALESCE(?, variant), vin = COALESCE(?, vin), engine_no = COALESCE(?, engine_no), fuel_type = COALESCE(?, fuel_type), vehicle_color = COALESCE(?, vehicle_color), customer_id = COALESCE(?, customer_id), insurance_expiry = COALESCE(?, insurance_expiry) WHERE id = ?',
            [nullIfEmpty(make), nullIfEmpty(model), nullIfEmpty(year), nullIfEmpty(variant), nullIfEmpty(vin), nullIfEmpty(engine_no), normalizeFuelType(fuel_type), nullIfEmpty(vehicle_color), finalCustomerId, nullIfEmpty(insurance_expiry), finalVehicleId]
          );
        }
      } else {
        const [vResult] = await conn.execute(
          `INSERT INTO vehicles (customer_id, reg_no, make, model, year, variant, vin, engine_no, fuel_type, vehicle_color, insurance_expiry)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [finalCustomerId, reg_no.toUpperCase().trim(), nullIfEmpty(make), nullIfEmpty(model), nullIfEmpty(year),
           nullIfEmpty(variant), nullIfEmpty(vin), nullIfEmpty(engine_no), normalizeFuelType(fuel_type), nullIfEmpty(vehicle_color), nullIfEmpty(insurance_expiry)]
        );
        finalVehicleId = vResult.insertId;
      }
    }

    // 3. Create job card (with retry for duplicate key safety)
    let job_no, rfe_no, jobId;
    const public_token = crypto.randomBytes(32).toString('hex');
    const MAX_RETRIES = 3;

    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        job_no = await generateJobNo(conn);
        rfe_no = await generateRfeNo(conn);

        const [result] = await conn.execute(
          `INSERT INTO job_cards (job_no, rfe_no, reg_no, car_name, owner_name, mobile_no,
            customer_id, vehicle_id, odometer, avg_km_day, service_type, service_advisor,
            estimated_delivery, is_inhouse, assigned_staff_id, notes,
            job_category, job_category_desc, job_category_amount, job_category_gst_pct,
            status,
            insurance_company, insurance_claim_no, claim_no, accident_date, delivery_date,
            approval_status, approval_date, fuel_level, public_token, spare_wheel, pointers, charging_pct)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'estimation', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            job_no, rfe_no, reg_no.toUpperCase().trim(), car_name,
            customer_name || owner_name || '', mobile_no || '',
            finalCustomerId, finalVehicleId,
            nullIfEmpty(odometer), nullIfEmpty(avg_km_day) || 25, nullIfEmpty(service_type), nullIfEmpty(service_advisor),
            nullIfEmpty(estimated_delivery), is_inhouse ? 1 : 0,
            nullIfEmpty(assigned_staff_id), nullIfEmpty(notes),
            nullIfEmpty(job_category), nullIfEmpty(job_category_desc), job_category_amount ? parseFloat(job_category_amount) : 0,
            job_category_gst_pct !== undefined && job_category_gst_pct !== null && job_category_gst_pct !== '' ? parseFloat(job_category_gst_pct) : 18.00,
            nullIfEmpty(insurance_company), nullIfEmpty(insurance_claim_no),
            nullIfEmpty(claim_no), nullIfEmpty(accident_date), nullIfEmpty(delivery_date),
            nullIfEmpty(approval_status), nullIfEmpty(approval_date), nullIfEmpty(fuel_level),
            public_token,
            spare_wheel !== undefined ? (spare_wheel ? 1 : 0) : 0,
            nullIfEmpty(pointers),
            nullIfEmpty(charging_pct)
          ]
        );
        jobId = result.insertId;
        break; // Success — exit retry loop
      } catch (dupErr) {
        if (dupErr.errno === 1062 && attempt < MAX_RETRIES) {
          console.warn(`[JobCard] Duplicate key on attempt ${attempt}, retrying...`);
          continue; // Retry with new job_no/rfe_no
        }
        throw dupErr; // Not a dup error or exhausted retries
      }
    }

    // 4. Insert services
    if (services && Array.isArray(services)) {
      for (const svc of services) {
        if (svc.service_name && svc.amount !== undefined && svc.amount !== '') {
          const finalItemType = (svc.item_type === 'part' || svc.item_type === 'spare' || svc.item_type === 'consumable') ? 'part' : 'labour';
          const qty = (svc.qty !== undefined && svc.qty !== '') ? parseFloat(svc.qty) : 1;
          const rate = (svc.rate !== undefined && svc.rate !== '') ? parseFloat(svc.rate) : (parseFloat(svc.amount) || 0);
          const amount = parseFloat(svc.amount) || 0;
          const discount_pct = (svc.discount_pct !== undefined && svc.discount_pct !== '') ? parseFloat(svc.discount_pct) : 0;
          const tax_pct = (svc.tax_pct !== undefined && svc.tax_pct !== '') ? parseFloat(svc.tax_pct) : 18;
          const tax_amount = (svc.tax_amount !== undefined && svc.tax_amount !== '' && parseFloat(svc.tax_amount) !== 0) ? parseFloat(svc.tax_amount) : parseFloat((amount * tax_pct / 100).toFixed(2));
          const finalHsnSac = (svc.hsn_sac && svc.hsn_sac.trim()) ? svc.hsn_sac.trim() : (finalItemType === 'part' ? '8708' : '998714');

          await conn.execute(
            `INSERT INTO job_card_services (job_card_id, service_name, item_type, part_code, qty, rate, amount, discount_pct, hsn_sac, tax_pct, tax_amount, unit, job_category, price_type, old_part)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              jobId, svc.service_name, finalItemType, svc.part_code || null,
              qty, rate, amount, discount_pct, finalHsnSac,
              tax_pct, tax_amount, svc.unit || 'pc', svc.job_category || null,
              svc.price_type || 'price', svc.old_part ? 1 : 0
            ]
          );
        }
      }
    }

    // 4a. Upsert service suggestions for auto-complete (non-blocking)
    if (services && Array.isArray(services)) {
      try {
        const seen = new Set();
        for (const svc of services) {
          // Upsert service name
          if (svc.service_name && svc.service_name.trim()) {
            const sType = (svc.item_type === 'part') ? 'part_name' : 'service_name';
            const key = `${svc.service_name.trim()}|${sType}`;
            if (!seen.has(key)) {
              seen.add(key);
              const finalItemType = (svc.item_type === 'part' || svc.item_type === 'spare' || svc.item_type === 'consumable') ? 'part' : 'labour';
              const finalHsnSac = (svc.hsn_sac && svc.hsn_sac.trim()) ? svc.hsn_sac.trim() : (finalItemType === 'part' ? '8708' : '998714');
              await conn.execute(
                `INSERT INTO service_suggestions (suggestion_text, suggestion_type, hsn_sac, tax_pct, usage_count)
                 VALUES (?, ?, ?, ?, 1)
                 ON DUPLICATE KEY UPDATE 
                   usage_count = usage_count + 1,
                   hsn_sac = VALUES(hsn_sac),
                   tax_pct = VALUES(tax_pct)`,
                [
                  svc.service_name.trim(),
                  sType,
                  finalHsnSac,
                  svc.tax_pct !== undefined && svc.tax_pct !== '' ? parseFloat(svc.tax_pct) : 18.00
                ]
              );
            }
          }
          // Upsert category
          if (svc.job_category && svc.job_category.trim()) {
            const catKey = `${svc.job_category.trim()}|category`;
            if (!seen.has(catKey)) {
              seen.add(catKey);
              await conn.execute(
                `INSERT INTO service_suggestions (suggestion_text, suggestion_type, usage_count)
                 VALUES (?, 'category', 1)
                 ON DUPLICATE KEY UPDATE usage_count = usage_count + 1`,
                [svc.job_category.trim()]
              );
            }
          }
        }
      } catch (suggErr) {
        console.warn('[Suggestions] Failed to upsert (non-fatal):', suggErr.message);
      }
    }

    // 5. Insert concerns
    if (concerns && Array.isArray(concerns)) {
      for (const c of concerns) {
        if (c.trim()) {
          await conn.execute('INSERT INTO customer_concerns (job_card_id, concern_text) VALUES (?, ?)', [jobId, c.trim()]);
        }
      }
    }

    // 6. Insert advance payment
    if (advance_payment && advance_payment.amount > 0) {
      await conn.execute(
        'INSERT INTO advance_payments (job_card_id, payment_type, bank_name, cheque_no, amount, payment_date) VALUES (?, ?, ?, ?, ?, ?)',
        [
          jobId, advance_payment.payment_type || 'cash', advance_payment.bank_name || null,
          advance_payment.cheque_no || null, advance_payment.amount,
          advance_payment.payment_date || todayLocal()
        ]
      );

      // Record in cash ledger
      await conn.execute(
        `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          'in',
          parseFloat(advance_payment.amount),
          'Customer Payment',
          `Advance payment received for Job Card ${job_no} (Mode: ${advance_payment.payment_type || 'cash'})`,
          (advance_payment.payment_date || todayLocal()) + ' 00:00:00',
          normMode(advance_payment.payment_type)
        ]
      );
    }

    await conn.commit();
    conn.release();
    // Jobs opened from now on need the vehicle checks (older jobs are never blocked)
    db.query('UPDATE job_cards SET checks_required = 1 WHERE id = ?', [jobId]).catch((e) => console.warn('checks_required:', e.message));
    // The enquiry this job came from (or an open one with the same number) is now converted
    linkLeadToJob({ leadId: Number(req.body.lead_id) || null, mobile: mobile_no, jobId, jobNo: job_no, userId: req.user?.id });
    jobMessages.onJobCreated(jobId, req.user?.id);

    // Non-blocking SMS — Job Card Opened
    // Fire after response is sent; never block or throw
    const baseUrl = process.env.BASE_URL || 'http://localhost:5173';
    const trackingUrl = `${baseUrl}/track/${public_token}`;
    setImmediate(async () => {
      try {
        const { sendJobOpenedSMS } = require('../utils/msg91');
        if (mobile_no) {
          await sendJobOpenedSMS({
            ownerName: customer_name || owner_name || 'Customer',
            regNo: reg_no.toUpperCase().trim(),
            carName: car_name,
            trackingUrl,
            mobile: mobile_no,
            jobCardId: jobId,
            userId: req.user?.id || null
          });
        }
      } catch (smsErr) {
        console.warn('[SMS] Job opened SMS failed (non-fatal):', smsErr.message);
      }
    });

    res.status(201).json({ id: jobId, job_no, rfe_no, public_token, message: 'Job card created' });
  } catch (err) {
    await conn.rollback();
    conn.release();
    console.error('POST /job-cards error:', err);
    res.status(500).json({ error: 'Failed to create job card' });
  }
});

// ───── PUT /api/job-cards/:id — Update ─────
router.put('/:id', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [existing] = await db.query('SELECT status, vehicle_id FROM job_cards WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Job card not found' });
    if (['done'].includes(existing[0].status)) {
      return res.status(400).json({ error: 'Cannot edit a completed job card' });
    }
    const billGuard = await billedEditGuard(req, req.params.id);
    if (billGuard.status) return res.status(billGuard.status).json(billGuard.body);
    if (Array.isArray(req.body.services)) {
      for (const svc of req.body.services) {
        if (!svc || !svc.service_name || !String(svc.service_name).trim()) continue;
        const bad = lineError(svc);
        if (bad) return res.status(400).json({ error: bad });
      }
    }
    const linesBefore = billGuard.bill ? await jobLinesSummary(req.params.id) : null;

    const { reg_no, car_name, owner_name, mobile_no, assigned_staff_id, notes, services,
            odometer, avg_km_day, service_type, service_advisor, estimated_delivery, concerns,
            make, model, year, variant, fuel_type, vehicle_color, vin, engine_no,
            fuel_level, insurance_company, insurance_claim_no, claim_no, accident_date,
            delivery_date, approval_status, approval_date,
            job_category, job_category_desc, job_category_amount, job_category_gst_pct,
            spare_wheel, pointers, insurance_expiry, charging_pct,
            customer_id, vehicle_id, alt_mobile, email, address_line, colony_street,
            city, state, pincode, company_name, gstin, customer_type, customer_name } = req.body;

    const updates = [];
    const values = [];

    const custNameInput = customer_name || owner_name;

    if (customer_id !== undefined) { updates.push('customer_id = ?'); values.push(nullIfEmpty(customer_id)); }
    if (vehicle_id !== undefined) { updates.push('vehicle_id = ?'); values.push(nullIfEmpty(vehicle_id)); }
    if (reg_no !== undefined) { updates.push('reg_no = ?'); values.push(reg_no.toUpperCase().trim()); }

    let targetCarName = car_name;
    if (!targetCarName && (make || model)) {
      targetCarName = [make, model, variant].filter(Boolean).join(' ');
    }
    if (targetCarName !== undefined) { updates.push('car_name = ?'); values.push(nullIfEmpty(targetCarName)); }
    if (custNameInput !== undefined) { updates.push('owner_name = ?'); values.push(nullIfEmpty(custNameInput)); }
    if (mobile_no !== undefined) { updates.push('mobile_no = ?'); values.push(nullIfEmpty(mobile_no)); }
    if (assigned_staff_id !== undefined) { updates.push('assigned_staff_id = ?'); values.push(nullIfEmpty(assigned_staff_id)); }
    if (notes !== undefined) { updates.push('notes = ?'); values.push(nullIfEmpty(notes)); }
    if (odometer !== undefined) { updates.push('odometer = ?'); values.push(nullIfEmpty(odometer)); }
    if (avg_km_day !== undefined) { updates.push('avg_km_day = ?'); values.push(nullIfEmpty(avg_km_day)); }
    if (service_type !== undefined) { updates.push('service_type = ?'); values.push(nullIfEmpty(service_type)); }
    if (service_advisor !== undefined) { updates.push('service_advisor = ?'); values.push(nullIfEmpty(service_advisor)); }
    if (estimated_delivery !== undefined) { updates.push('estimated_delivery = ?'); values.push(nullIfEmpty(estimated_delivery)); }
    if (fuel_level !== undefined) { updates.push('fuel_level = ?'); values.push(nullIfEmpty(fuel_level)); }
    if (insurance_company !== undefined) { updates.push('insurance_company = ?'); values.push(nullIfEmpty(insurance_company)); }
    if (insurance_claim_no !== undefined) { updates.push('insurance_claim_no = ?'); values.push(nullIfEmpty(insurance_claim_no)); }
    if (claim_no !== undefined) { updates.push('claim_no = ?'); values.push(nullIfEmpty(claim_no)); }
    if (accident_date !== undefined) { updates.push('accident_date = ?'); values.push(nullIfEmpty(accident_date)); }
    if (delivery_date !== undefined) { updates.push('delivery_date = ?'); values.push(nullIfEmpty(delivery_date)); }
    if (approval_status !== undefined) { updates.push('approval_status = ?'); values.push(nullIfEmpty(approval_status)); }
    if (approval_date !== undefined) { updates.push('approval_date = ?'); values.push(nullIfEmpty(approval_date)); }
    if (job_category !== undefined) { updates.push('job_category = ?'); values.push(nullIfEmpty(job_category)); }
    if (job_category_desc !== undefined) { updates.push('job_category_desc = ?'); values.push(nullIfEmpty(job_category_desc)); }
    if (job_category_amount !== undefined) { updates.push('job_category_amount = ?'); values.push(job_category_amount !== '' && job_category_amount !== null ? parseFloat(job_category_amount) : 0); }
    if (job_category_gst_pct !== undefined) { updates.push('job_category_gst_pct = ?'); values.push(job_category_gst_pct !== '' && job_category_gst_pct !== null ? parseFloat(job_category_gst_pct) : 18.00); }
    if (spare_wheel !== undefined) { updates.push('spare_wheel = ?'); values.push(spare_wheel ? 1 : 0); }
    if (pointers !== undefined) { updates.push('pointers = ?'); values.push(nullIfEmpty(pointers)); }
    if (charging_pct !== undefined) { updates.push('charging_pct = ?'); values.push(nullIfEmpty(charging_pct)); }

    // Check customer link / creation
    let targetCustId = customer_id || existing[0].customer_id;
    const hasCustFields = custNameInput !== undefined || mobile_no !== undefined || alt_mobile !== undefined || email !== undefined || address_line !== undefined || colony_street !== undefined || city !== undefined || state !== undefined || pincode !== undefined || company_name !== undefined || gstin !== undefined || customer_type !== undefined;

    if (!targetCustId && (mobile_no || custNameInput)) {
      const mobToFind = mobile_no || existing[0].mobile_no;
      if (mobToFind) {
        const [foundCust] = await db.query('SELECT id FROM customers WHERE mobile_no = ? AND mobile_no IS NOT NULL AND mobile_no != "" LIMIT 1', [mobToFind]);
        if (foundCust.length > 0) {
          targetCustId = foundCust[0].id;
        } else if (custNameInput) {
          const [cIns] = await db.execute(
            `INSERT INTO customers (customer_type, customer_name, company_name, gstin, mobile_no, alt_mobile, email, address_line, colony_street, city, state, pincode)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              customer_type || 'individual', custNameInput, company_name || null, gstin || null,
              mobToFind || null, alt_mobile || null, email || null, address_line || null,
              colony_street || null, city || null, state || null, pincode || null
            ]
          );
          targetCustId = cIns.insertId;
        }
      }
      if (targetCustId && customer_id === undefined) {
        updates.push('customer_id = ?');
        values.push(targetCustId);
      }
    }

    if (targetCustId && hasCustFields) {
      const cUpdates = [];
      const cValues = [];
      if (custNameInput !== undefined) { cUpdates.push('customer_name = ?'); cValues.push(custNameInput); }
      if (mobile_no !== undefined) { cUpdates.push('mobile_no = ?'); cValues.push(mobile_no); }
      if (alt_mobile !== undefined) { cUpdates.push('alt_mobile = ?'); cValues.push(nullIfEmpty(alt_mobile)); }
      if (email !== undefined) { cUpdates.push('email = ?'); cValues.push(nullIfEmpty(email)); }
      if (address_line !== undefined) { cUpdates.push('address_line = ?'); cValues.push(nullIfEmpty(address_line)); }
      if (colony_street !== undefined) { cUpdates.push('colony_street = ?'); cValues.push(nullIfEmpty(colony_street)); }
      if (city !== undefined) { cUpdates.push('city = ?'); cValues.push(nullIfEmpty(city)); }
      if (state !== undefined) { cUpdates.push('state = ?'); cValues.push(nullIfEmpty(state)); }
      if (pincode !== undefined) { cUpdates.push('pincode = ?'); cValues.push(nullIfEmpty(pincode)); }
      if (company_name !== undefined) { cUpdates.push('company_name = ?'); cValues.push(nullIfEmpty(company_name)); }
      if (gstin !== undefined) { cUpdates.push('gstin = ?'); cValues.push(nullIfEmpty(gstin)); }
      if (customer_type !== undefined) { cUpdates.push('customer_type = ?'); cValues.push(customer_type); }

      if (cUpdates.length > 0) {
        cValues.push(targetCustId);
        await db.execute(`UPDATE customers SET ${cUpdates.join(', ')} WHERE id = ?`, cValues);
      }
      if (company_name || gstin) {
        upsertCompanyRecord({
          company_name, gstin, address_line, colony_street, city, state, pincode
        }).catch(e => console.warn('Company auto-save error:', e));
      }
    }

    // Check vehicle link / creation
    let targetVehId = vehicle_id || existing[0].vehicle_id;
    const regNoToUse = (reg_no !== undefined ? reg_no : (existing[0].reg_no || '')).toUpperCase().trim();
    const hasVehFields = make !== undefined || model !== undefined || year !== undefined || variant !== undefined || fuel_type !== undefined || vehicle_color !== undefined || vin !== undefined || engine_no !== undefined || insurance_expiry !== undefined;

    if (!targetVehId && regNoToUse) {
      const [foundVeh] = await db.query('SELECT id FROM vehicles WHERE reg_no = ? LIMIT 1', [regNoToUse]);
      if (foundVeh.length > 0) {
        targetVehId = foundVeh[0].id;
      } else {
        const [vIns] = await db.execute(
          `INSERT INTO vehicles (reg_no, customer_id, make, model, year, variant, fuel_type, vehicle_color, vin, engine_no, insurance_expiry)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            regNoToUse, targetCustId || null, make || null, model || null, year || null,
            variant || null, normalizeFuelType(fuel_type), vehicle_color || null, vin || null,
            engine_no || null, insurance_expiry || null
          ]
        );
        targetVehId = vIns.insertId;
      }
      if (targetVehId && vehicle_id === undefined) {
        updates.push('vehicle_id = ?');
        values.push(targetVehId);
      }
    }

    if (targetVehId && (hasVehFields || regNoToUse)) {
      const vUpdates = [];
      const vValues = [];
      if (regNoToUse) { vUpdates.push('reg_no = ?'); vValues.push(regNoToUse); }
      if (targetCustId) { vUpdates.push('customer_id = ?'); vValues.push(targetCustId); }
      if (make !== undefined) { vUpdates.push('make = ?'); vValues.push(nullIfEmpty(make)); }
      if (model !== undefined) { vUpdates.push('model = ?'); vValues.push(nullIfEmpty(model)); }
      if (year !== undefined) { vUpdates.push('year = ?'); vValues.push(nullIfEmpty(year)); }
      if (variant !== undefined) { vUpdates.push('variant = ?'); vValues.push(nullIfEmpty(variant)); }
      if (fuel_type !== undefined) { vUpdates.push('fuel_type = ?'); vValues.push(normalizeFuelType(fuel_type)); }
      if (vehicle_color !== undefined) { vUpdates.push('vehicle_color = ?'); vValues.push(nullIfEmpty(vehicle_color)); }
      if (vin !== undefined) { vUpdates.push('vin = ?'); vValues.push(nullIfEmpty(vin)); }
      if (engine_no !== undefined) { vUpdates.push('engine_no = ?'); vValues.push(nullIfEmpty(engine_no)); }
      if (insurance_expiry !== undefined) { vUpdates.push('insurance_expiry = ?'); vValues.push(nullIfEmpty(insurance_expiry)); }

      if (vUpdates.length > 0) {
        vValues.push(targetVehId);
        await db.execute(`UPDATE vehicles SET ${vUpdates.join(', ')} WHERE id = ?`, vValues);
      }
    }

    if (updates.length > 0) {
      values.push(req.params.id);
      await db.execute(`UPDATE job_cards SET ${updates.join(', ')} WHERE id = ?`, values);
    }

    // Sync cached customer & vehicle columns in invoices_non_gst
    const ngstUpdates = [];
    const ngstValues = [];
    if (custNameInput !== undefined) { ngstUpdates.push('customer_name = ?'); ngstValues.push(custNameInput); }
    if (mobile_no !== undefined) { ngstUpdates.push('mobile_no = ?'); ngstValues.push(mobile_no); }
    if (reg_no !== undefined) { ngstUpdates.push('reg_no = ?'); ngstValues.push(reg_no.toUpperCase().trim()); }
    if (targetCarName !== undefined) { ngstUpdates.push('car_name = ?'); ngstValues.push(nullIfEmpty(targetCarName)); }

    if (ngstUpdates.length > 0) {
      ngstValues.push(req.params.id);
      await db.execute(`UPDATE invoices_non_gst SET ${ngstUpdates.join(', ')} WHERE job_card_id = ? AND deleted_at IS NULL`, ngstValues);
    }

    let newConcernIds = [];
    if (concerns !== undefined) {
      await db.execute('DELETE FROM customer_concerns WHERE job_card_id = ?', [req.params.id]);
      if (concerns && Array.isArray(concerns)) {
        const seenConcerns = new Set();
        for (const c of concerns) {
          let text = '';
          let isComp = 0;
          if (typeof c === 'string') {
            text = c.trim();
          } else if (c && typeof c === 'object' && c.concern_text) {
            text = c.concern_text.trim();
            isComp = c.is_completed ? 1 : 0;
          }

          if (text) {
            const concernKey = text.toLowerCase();
            if (seenConcerns.has(concernKey)) {
              continue; // Skip duplicate concern
            }
            seenConcerns.add(concernKey);
            const [res] = await db.execute(
              'INSERT INTO customer_concerns (job_card_id, concern_text, is_completed) VALUES (?, ?, ?)',
              [req.params.id, text, isComp]
            );
            newConcernIds.push(res.insertId);
          } else {
            newConcernIds.push(null);
          }
        }
      }
    } else {
      const [existingConcerns] = await db.query(
        'SELECT id FROM customer_concerns WHERE job_card_id = ? ORDER BY id', [req.params.id]
      );
      newConcernIds = existingConcerns.map(c => c.id);
    }

    // Replace services
    if (services !== undefined) {
      await db.execute('DELETE FROM job_card_services WHERE job_card_id = ?', [req.params.id]);
      if (services && Array.isArray(services)) {
        const seenServices = new Set();
        for (const svc of services) {
          if (svc.service_name && svc.service_name.trim()) {
            const finalItemType = (svc.item_type === 'part' || svc.item_type === 'spare' || svc.item_type === 'consumable') ? 'part' : 'labour';
            const sNameTrimmed = svc.service_name.trim();
            const pkgNameTrimmed = (svc.package_name || '').trim();
            const catTrimmed = (svc.job_category || '').trim();

            // Deduplicate: same package, same service name, same item type, same category should not be inserted twice
            const dedupeKey = `${pkgNameTrimmed.toLowerCase()}|${sNameTrimmed.toLowerCase()}|${finalItemType}|${catTrimmed.toLowerCase()}`;
            if (seenServices.has(dedupeKey)) {
              continue; // Skip duplicate service
            }
            seenServices.add(dedupeKey);

            const qty = (svc.qty !== undefined && svc.qty !== '') ? parseFloat(svc.qty) : 1;
            const rate = (svc.rate !== undefined && svc.rate !== '') ? parseFloat(svc.rate) : (parseFloat(svc.amount) || 0);
            const amount = (svc.amount !== undefined && svc.amount !== '') ? parseFloat(svc.amount) : 0;
            const discount_pct = (svc.discount_pct !== undefined && svc.discount_pct !== '') ? parseFloat(svc.discount_pct) : 0;
            const tax_pct = (svc.tax_pct !== undefined && svc.tax_pct !== '') ? parseFloat(svc.tax_pct) : 18;
            const tax_amount = (svc.tax_amount !== undefined && svc.tax_amount !== '' && parseFloat(svc.tax_amount) !== 0) ? parseFloat(svc.tax_amount) : parseFloat((amount * tax_pct / 100).toFixed(2));
            const finalHsnSac = (svc.hsn_sac && svc.hsn_sac.trim()) ? svc.hsn_sac.trim() : (finalItemType === 'part' ? '8708' : '998714');

            let concernId = null;
            if (svc.concern_index !== undefined && svc.concern_index !== null) {
              const idx = parseInt(svc.concern_index);
              if (idx >= 0 && idx < newConcernIds.length) {
                concernId = newConcernIds[idx];
              }
            } else if (svc.concern_id !== undefined && svc.concern_id !== null) {
              concernId = parseInt(svc.concern_id);
            }

            await db.execute(
              `INSERT INTO job_card_services (job_card_id, concern_id, service_name, item_type, part_code, qty, rate, amount, discount_pct, hsn_sac, tax_pct, tax_amount, unit, job_category, price_type, package_name, old_part)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                req.params.id, concernId, sNameTrimmed, finalItemType, svc.part_code || null,
                qty, rate, amount, discount_pct, finalHsnSac,
                tax_pct, tax_amount, svc.unit || 'pc', catTrimmed || null,
                svc.price_type || 'price', pkgNameTrimmed || null, svc.old_part ? 1 : 0
              ]
            );
          }
        }
      }
    }

    // 4a. Upsert service suggestions for auto-complete (non-blocking)
    if (services !== undefined && Array.isArray(services)) {
      try {
        const seen = new Set();
        for (const svc of services) {
          if (svc.service_name && svc.service_name.trim()) {
            const sType = (svc.item_type === 'part' || svc.item_type === 'spare' || svc.item_type === 'consumable') ? 'part_name' : 'service_name';
            const key = `${svc.service_name.trim()}|${sType}`;
            if (!seen.has(key)) {
              seen.add(key);
              const finalItemType = (svc.item_type === 'part' || svc.item_type === 'spare' || svc.item_type === 'consumable') ? 'part' : 'labour';
              const finalHsnSac = (svc.hsn_sac && svc.hsn_sac.trim()) ? svc.hsn_sac.trim() : (finalItemType === 'part' ? '8708' : '998714');
              await db.execute(
                `INSERT INTO service_suggestions (suggestion_text, suggestion_type, hsn_sac, tax_pct, usage_count)
                 VALUES (?, ?, ?, ?, 1)
                 ON DUPLICATE KEY UPDATE 
                   usage_count = usage_count + 1,
                   hsn_sac = VALUES(hsn_sac),
                   tax_pct = VALUES(tax_pct)`,
                [
                  svc.service_name.trim(),
                  sType,
                  finalHsnSac,
                  svc.tax_pct !== undefined && svc.tax_pct !== '' ? parseFloat(svc.tax_pct) : 18.00
                ]
              );
            }
          }
          if (svc.job_category && svc.job_category.trim()) {
            const catKey = `${svc.job_category.trim()}|category`;
            if (!seen.has(catKey)) {
              seen.add(catKey);
              await db.execute(
                `INSERT INTO service_suggestions (suggestion_text, suggestion_type, usage_count)
                 VALUES (?, 'category', 1)
                 ON DUPLICATE KEY UPDATE usage_count = usage_count + 1`,
                [svc.job_category.trim()]
              );
            }
          }
        }
      } catch (suggErr) {
        console.warn('[Suggestions] Failed to upsert in PUT (non-fatal):', suggErr.message);
      }
    }

    // Recalculate invoice / estimate totals if already invoiced or saved as estimate
    await recalculateJobCardTotals(req.params.id);
    let stockWarning = null;
    if (billGuard.bill) {
      stockWarning = await resyncBilledStock(req, req.params.id);
      const linesAfter = await jobLinesSummary(req.params.id);
      if (linesAfter !== linesBefore) {
        await logJobEdit(req, req.params.id, 'edit_billed', `${billGuard.bill}: ${linesBefore} → ${linesAfter}`);
      }
    }

    const [newServices] = await db.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? ORDER BY id', [req.params.id]
    );
    const [newConcerns] = await db.query(
      'SELECT * FROM customer_concerns WHERE job_card_id = ? ORDER BY id', [req.params.id]
    );

    // Fetch updated invoice / estimate
    let invoice = null;
    let estimate = null;
    const [jobRows] = await db.query('SELECT completion_type FROM job_cards WHERE id = ?', [req.params.id]);
    if (jobRows.length > 0) {
      const completion_type = jobRows[0].completion_type;
      if (completion_type === 'invoice') {
        const [inv] = await db.query('SELECT * FROM invoices WHERE job_card_id = ?', [req.params.id]);
        if (inv.length > 0) {
          invoice = inv[0];
        } else {
          const [ngst] = await db.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [req.params.id]);
          invoice = ngst[0] || null;
        }
      } else if (completion_type === 'estimate') {
        const [est] = await db.query('SELECT * FROM estimates WHERE job_card_id = ?', [req.params.id]);
        estimate = est[0] || null;
      }
    }

    res.json({ 
      message: 'Job card updated', 
      stock_warning: stockWarning || undefined,
      services: newServices, 
      concerns: newConcerns,
      invoice,
      estimate
    });
  } catch (err) {
    console.error('PUT /job-cards/:id error:', err);
    res.status(500).json({ error: 'Failed to update job card' });
  }
});

// ═══════════════════════════════════════════════════════════════
// PATCH /api/job-cards/services/:serviceId — Auto-save single field
// ═══════════════════════════════════════════════════════════════
router.patch('/services/:serviceId', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    // Verify service exists and job is not completed
    const [svc] = await db.query(
      `SELECT jcs.id, jcs.job_card_id, jc.status 
       FROM job_card_services jcs
       JOIN job_cards jc ON jcs.job_card_id = jc.id
       WHERE jcs.id = ?`,
      [req.params.serviceId]
    );
    if (svc.length === 0) return res.status(404).json({ error: 'Service not found' });
    if (['done'].includes(svc[0].status)) {
      return res.status(400).json({ error: 'Cannot edit services on a completed job' });
    }
    const billGuard = await billedEditGuard(req, svc[0].job_card_id);
    if (billGuard.status) return res.status(billGuard.status).json(billGuard.body);
    const bad = lineError({ ...req.body, service_name: req.body.service_name || `line ${req.params.serviceId}` });
    if (bad) return res.status(400).json({ error: bad });
    const linesBefore = billGuard.bill ? await jobLinesSummary(svc[0].job_card_id) : null;

    const allowedFields = ['service_name', 'item_type', 'part_code', 'part_no', 'labour_code',
      'qty', 'rate', 'amount', 'discount_pct', 'hsn_sac', 'tax_pct', 'tax_amount',
      'price_type', 'is_selected', 'sort_order', 'unit', 'old_part'];

    const updates = [];
    const values = [];

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates.push(`${field} = ?`);
        values.push(req.body[field]);
      }
    }

    if (updates.length === 0) return res.status(400).json({ error: 'No fields to update' });

    // Auto-compute amount if rate or qty changes
    if ((req.body.rate !== undefined || req.body.qty !== undefined) && req.body.amount === undefined) {
      const rate = req.body.rate !== undefined ? parseFloat(req.body.rate) : null;
      const qty = req.body.qty !== undefined ? parseFloat(req.body.qty) : null;

      if (rate !== null || qty !== null) {
        const [current] = await db.query('SELECT rate, qty FROM job_card_services WHERE id = ?', [req.params.serviceId]);
        const finalRate = rate !== null ? rate : parseFloat(current[0].rate);
        const finalQty = qty !== null ? qty : parseFloat(current[0].qty);
        updates.push('amount = ?');
        values.push(finalRate * finalQty);
      }
    }

    values.push(req.params.serviceId);
    await db.execute(`UPDATE job_card_services SET ${updates.join(', ')} WHERE id = ?`, values);

    // Return updated service
    const [updated] = await db.query('SELECT * FROM job_card_services WHERE id = ?', [req.params.serviceId]);
    await recalculateJobCardTotals(svc[0].job_card_id);
    let stockWarning = null;
    if (billGuard.bill) {
      stockWarning = await resyncBilledStock(req, svc[0].job_card_id);
      await logJobEdit(req, svc[0].job_card_id, 'edit_billed_line', `${billGuard.bill}: "${updated[0]?.service_name}" changed. ${linesBefore} → ${await jobLinesSummary(svc[0].job_card_id)}`);
    }

    res.json({ data: updated[0], message: 'Service updated', stock_warning: stockWarning || undefined });
  } catch (err) {
    console.error('PATCH /job-cards/services/:serviceId error:', err);
    res.status(500).json({ error: 'Failed to update service' });
  }
});

// ═══════════════════════════════════════════════════════════════
// DELETE /api/job-cards/services/:serviceId — Remove a service
// ═══════════════════════════════════════════════════════════════
router.delete('/services/:serviceId', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [svc] = await db.query(
      `SELECT jcs.id, jcs.job_card_id, jcs.service_name, jc.status 
       FROM job_card_services jcs
       JOIN job_cards jc ON jcs.job_card_id = jc.id
       WHERE jcs.id = ?`,
      [req.params.serviceId]
    );
    if (svc.length === 0) return res.status(404).json({ error: 'Service not found' });
    if (['done'].includes(svc[0].status)) {
      return res.status(400).json({ error: 'Cannot delete services on a completed job' });
    }

    const billGuard = await billedEditGuard(req, svc[0].job_card_id);
    if (billGuard.status) return res.status(billGuard.status).json(billGuard.body);
    const linesBefore = billGuard.bill ? await jobLinesSummary(svc[0].job_card_id) : null;
    await db.execute('DELETE FROM job_card_services WHERE id = ?', [req.params.serviceId]);
    await recalculateJobCardTotals(svc[0].job_card_id);
    let stockWarning = null;
    if (billGuard.bill) {
      stockWarning = await resyncBilledStock(req, svc[0].job_card_id);
      await logJobEdit(req, svc[0].job_card_id, 'delete_billed_line', `${billGuard.bill}: "${svc[0].service_name}" removed. ${linesBefore} → ${await jobLinesSummary(svc[0].job_card_id)}`);
    }
    res.json({ message: 'Service deleted', stock_warning: stockWarning || undefined });
  } catch (err) {
    console.error('DELETE /job-cards/services/:serviceId error:', err);
    res.status(500).json({ error: 'Failed to delete service' });
  }
});

// ═══════════════════════════════════════════════════════════════
// PATCH /api/job-cards/:id/status — Pipeline status transition
// ═══════════════════════════════════════════════════════════════
router.patch('/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    const validStatuses = ['estimation', 'wip', 'ready', 'delivered', 'invoiced', 'cancelled'];
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }

    // ── Enforce VALID_TRANSITIONS guard (safe: fallback if is_quick_job column missing) ──
    let currentRows;
    try {
      [currentRows] = await db.query('SELECT status, is_quick_job FROM job_cards WHERE id = ?', [req.params.id]);
    } catch (colErr) {
      // is_quick_job column might not exist on live DB — fallback to just status
      [currentRows] = await db.query('SELECT status FROM job_cards WHERE id = ?', [req.params.id]);
    }
    if (!currentRows || currentRows.length === 0) return res.status(404).json({ error: 'Job card not found' });

    const currentStatus = (currentRows[0].status || 'estimation').toLowerCase().trim();
    const targetStatus = status.toLowerCase().trim();
    const isQuickJob = currentRows[0].is_quick_job === 1;
    const allowedNextStatuses = VALID_TRANSITIONS[currentStatus] || ['estimation', 'wip', 'ready', 'delivered', 'invoiced', 'cancelled'];

    const isAllowedTransition = allowedNextStatuses.includes(targetStatus) || 
      (isQuickJob && targetStatus === 'delivered' && !['invoiced', 'done'].includes(currentStatus)) ||
      !VALID_TRANSITIONS[currentStatus];

    if (!isAllowedTransition) {
      return res.status(400).json({
        error: `Invalid transition: "${currentStatus}" → "${targetStatus}". Allowed: [${allowedNextStatuses.join(', ')}]`
      });
    }

    // Vehicle checks: arrival photos and checks before work, closing check before Ready, handover before delivery
    const checksErr = await checksGateError(req.params.id, targetStatus);
    if (checksErr) return res.status(409).json(checksErr);

    // Feature 15: Check inspection before delivery (safe: skip if table missing)
    if (status === 'delivered') {
      try {
        const [insp] = await db.query('SELECT * FROM post_service_inspection WHERE job_card_id = ?', [req.params.id]);
        if (insp.length > 0) {
          const i = insp[0];
          if (!(i.concern_resolved && i.vehicle_cleaned && i.photos_uploaded && i.quality_check)) {
            return res.status(400).json({ error: 'Post-service inspection not complete. All checklist items must be verified before delivery.' });
          }
        }
      } catch (inspErr) {
        // post_service_inspection table might not exist on live DB — skip check
        console.warn('Post-service inspection check skipped (table may not exist):', inspErr.message);
      }
    }

    const closedStatuses = ['delivered', 'invoiced'];
    const closedAt = closedStatuses.includes(status) ? new Date() : null;

    // Try updating with closed_at; fallback to just status if closed_at column missing
    try {
      await db.execute(
        `UPDATE job_cards SET status = ?, closed_at = ? WHERE id = ?`,
        [status, closedAt, req.params.id]
      );
    } catch (updateErr) {
      // closed_at column might not exist — fallback to simple status update
      await db.execute(
        `UPDATE job_cards SET status = ? WHERE id = ?`,
        [status, req.params.id]
      );
    }

    // With the WhatsApp agent (Baileys) linked, job card messages come from utils/jobMessages.js
    // (editable templates, once per job); the old MSG91 status messages below are skipped.
    jobMessages.onJobStatus(req.params.id, status, req.user?.id);

    // Feature 3: Send WhatsApp status notification (entirely non-blocking)
    if (!agentConfigured()) try {
      const [jobRows] = await db.query('SELECT owner_name, mobile_no, reg_no, car_name FROM job_cards WHERE id = ?', [req.params.id]);
      if (jobRows.length > 0 && jobRows[0].mobile_no) {
        const job = jobRows[0];
        const statusMessages = {
          estimation: `Dear ${job.owner_name}, the estimation for your vehicle ${job.reg_no} is being prepared.`,
          wip: `Dear ${job.owner_name}, your vehicle ${job.reg_no} (${job.car_name}) is under service at ${BRAND.name}.`,
          ready: `Dear ${job.owner_name}, your vehicle ${job.reg_no} (${job.car_name}) is ready for delivery at ${BRAND.name}!`,
          delivered: `Dear ${job.owner_name}, your vehicle ${job.reg_no} has been delivered. Thank you for choosing ${BRAND.name}!`,
          invoiced: `Dear ${job.owner_name}, the invoice for your vehicle ${job.reg_no} has been generated. Thank you!`,
          cancelled: `Dear ${job.owner_name}, the service for vehicle ${job.reg_no} has been cancelled.`
        };

        const message = statusMessages[status] || `Status update for ${job.reg_no}: ${status}`;

        // Log notification (skip if table missing)
        try {
          await db.execute(
            `INSERT INTO status_notifications (job_card_id, status, message, recipient_no, dispatch_type, created_by) VALUES (?, ?, ?, ?, 'whatsapp', ?)`,
            [req.params.id, status, message, job.mobile_no, req.user?.id || null]
          );
        } catch (logErr) {
          console.warn('status_notifications table missing or insert failed (non-fatal):', logErr.message);
        }

        // Send WhatsApp (non-blocking)
        try {
          const { sendWhatsApp } = require('../utils/msg91');
          sendWhatsApp({
            to: job.mobile_no,
            templateName: process.env.MSG91_STATUS_TEMPLATE || 'status_update',
            params: [{ type: 'text', text: message }],
            jobCardId: parseInt(req.params.id),
            userId: req.user?.id || null
          }).catch(err => console.warn('Status WhatsApp failed:', err.message));
        } catch (waErr) {
          console.warn('WhatsApp send skipped:', waErr.message);
        }

        // Send SMS (non-blocking)
        try {
          const { sendStatusSMS } = require('../utils/msg91');
          sendStatusSMS({
            status,
            ownerName: job.owner_name || 'Customer',
            regNo: job.reg_no,
            carName: job.car_name,
            mobile: job.mobile_no,
            jobCardId: parseInt(req.params.id),
            userId: req.user?.id || null
          }).catch(err => console.warn('Status SMS failed (non-fatal):', err.message));
        } catch (smsErr) {
          console.warn('[SMS] Status SMS block error (non-fatal):', smsErr.message);
        }
      }
    } catch (notifErr) {
      console.warn('Status notification error (non-blocking):', notifErr.message);
    }

    res.json({ message: `Status updated to ${status}` });
  } catch (err) {
    console.error('PATCH /job-cards/:id/status error:', err);
    res.status(500).json({ error: err.message || 'Failed to update status' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/generate-invoice
// ═══════════════════════════════════════════════════════════════
router.post('/:id/generate-invoice', checksGate('invoiced'), approvalGate(), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const { payment_mode, gst_percent, invoice_no: manual_invoice_no } = req.body;
    if (!payment_mode || !['cash', 'upi', 'card', 'bank', 'bank_transfer', 'cheque', 'pending', 'manual_settlement'].includes(payment_mode)) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Valid payment mode required' });
    }

    const gst = gst_percent !== undefined ? parseFloat(gst_percent) : 18;
    const [existing] = await conn.query('SELECT * FROM job_cards WHERE id = ? FOR UPDATE', [req.params.id]);
    if (existing.length === 0) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ error: 'Job card not found' });
    }
    if (['done'].includes(existing[0].status)) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Job already completed' });
    }

    // Retrieve active services
    const billBlock = await checkOtherBills(conn, req, req.params.id, 'gst');
    if (billBlock) { await conn.rollback(); conn.release(); return res.status(billBlock.status).json(billBlock.body); }

    const [services] = await conn.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)', [req.params.id]
    );

    // Take parts from stock: only what this job has not taken already (never twice)
    try {
      await syncJobStock(conn, req.params.id, req.user?.id);
    } catch (e) {
      if (e.code !== 'STOCK_SHORT') throw e;
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: e.message });
    }

    await refreshLineTax(conn, services);
    const services_subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount), 0);
    const services_gst = services.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0);
    
    const cat_amount = parseFloat(existing[0].job_category_amount || 0);
    const cat_gst_pct = existing[0].job_category_gst_pct !== null && existing[0].job_category_gst_pct !== undefined ? parseFloat(existing[0].job_category_gst_pct) : 18.00;
    const cat_gst = parseFloat((cat_amount * cat_gst_pct / 100).toFixed(2));

    const subtotal = services_subtotal + cat_amount;
    if (subtotal <= 0) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'No services/job categories or subtotal is 0' });
    }

    const gst_amount = parseFloat((services_gst + cat_gst).toFixed(2));
    const total_amount = parseFloat((subtotal + gst_amount).toFixed(2));

    const [existingInvoice] = await conn.query('SELECT * FROM invoices WHERE job_card_id = ?', [req.params.id]);
    let invoice_no = manual_invoice_no ? manual_invoice_no.trim() : null;

    if (existingInvoice.length > 0) {
      const invId = existingInvoice[0].id;
      if (!invoice_no) {
        invoice_no = existingInvoice[0].invoice_no;
      } else if (invoice_no !== existingInvoice[0].invoice_no) {
        const [dupInv] = await conn.query('SELECT id FROM invoices WHERE invoice_no = ? AND id != ?', [invoice_no, invId]);
        if (dupInv.length > 0) {
          await conn.rollback(); conn.release();
          return res.status(400).json({ error: `Invoice number ${invoice_no} already exists.` });
        }
      }

      await conn.execute(
        `UPDATE invoices SET invoice_no = ?, subtotal = ?, gst_percent = ?, gst_amount = ?, total_amount = ?, payment_mode = ? WHERE id = ?`,
        [invoice_no, subtotal, gst, gst_amount, total_amount, payment_mode, invId]
      );

      await conn.execute(
        `UPDATE job_cards SET status = 'invoiced', completion_type = 'invoice', final_amount = ?, payment_mode = ? WHERE id = ?`,
        [total_amount, payment_mode, req.params.id]
      );

      // NOTE: No automatic customer_payment / cash_ledger entry on update.
      // Payment status approval is managed from Payments page by admin.
    } else {
      if (invoice_no) {
        const [dupInv] = await conn.query('SELECT id FROM invoices WHERE invoice_no = ?', [invoice_no]);
        if (dupInv.length > 0) {
          await conn.rollback(); conn.release();
          return res.status(400).json({ error: `Invoice number ${invoice_no} already exists.` });
        }
      } else {
        invoice_no = await generateInvoiceNo(conn);
      }

      await conn.execute(
        `UPDATE job_cards SET status = 'invoiced', completion_type = 'invoice', final_amount = ?, payment_mode = ?, closed_at = NOW() WHERE id = ?`,
        [total_amount, payment_mode, req.params.id]
      );

      await conn.execute(
        `INSERT INTO invoices (job_card_id, invoice_no, subtotal, gst_percent, gst_amount, total_amount, payment_mode, gst_type, payment_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outstanding')`,
        [req.params.id, invoice_no, subtotal, gst, gst_amount, total_amount, payment_mode, 'with_gst']
      );

      // NOTE: No automatic customer_payment / cash_ledger entry.
      // Invoice goes to 'outstanding' status. Admin approves payment from Payments page.
    }

    await conn.commit();
    conn.release();
    jobMessages.onJobStatus(req.params.id, 'invoiced', req.user?.id);

    res.json({ message: 'Invoice generated', invoice_no, subtotal, gst_percent: gst, gst_amount, total_amount, payment_mode });
  } catch (err) {
    await conn.rollback();
    conn.release();
    console.error('Generate invoice error:', err);
    res.status(500).json({ error: 'Failed to generate invoice' });
  }
});


// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/generate-invoice-with-gst — Complete with GST
// ═══════════════════════════════════════════════════════════════
router.post('/:id/generate-invoice-with-gst', checksGate('invoiced'), approvalGate(), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const payment_mode = req.body.payment_mode || 'pending';
    const { gst_percent, invoice_no: manual_invoice_no } = req.body;
    if (!['cash', 'upi', 'card', 'bank', 'bank_transfer', 'cheque', 'pending', 'manual_settlement'].includes(payment_mode)) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Valid payment mode required' });
    }

    const gst = gst_percent !== undefined ? parseFloat(gst_percent) : 18;
    const [existing] = await conn.query('SELECT * FROM job_cards WHERE id = ? FOR UPDATE', [req.params.id]);
    if (existing.length === 0) {
      await conn.rollback();
      conn.release();
      return res.status(404).json({ error: 'Job card not found' });
    }
    if (['done'].includes(existing[0].status)) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'Job already completed' });
    }

    // Retrieve active services
    const billBlock = await checkOtherBills(conn, req, req.params.id, 'gst');
    if (billBlock) { await conn.rollback(); conn.release(); return res.status(billBlock.status).json(billBlock.body); }

    const [services] = await conn.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)', [req.params.id]
    );

    // Take parts from stock: only what this job has not taken already (never twice)
    try {
      await syncJobStock(conn, req.params.id, req.user?.id);
    } catch (e) {
      if (e.code !== 'STOCK_SHORT') throw e;
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: e.message });
    }

    await refreshLineTax(conn, services);
    const services_subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount), 0);
    const services_gst = services.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0);
    
    const cat_amount = parseFloat(existing[0].job_category_amount || 0);
    const cat_gst_pct = existing[0].job_category_gst_pct !== null && existing[0].job_category_gst_pct !== undefined ? parseFloat(existing[0].job_category_gst_pct) : 18.00;
    const cat_gst = parseFloat((cat_amount * cat_gst_pct / 100).toFixed(2));

    const subtotal = services_subtotal + cat_amount;
    if (subtotal <= 0) {
      await conn.rollback();
      conn.release();
      return res.status(400).json({ error: 'No services/job categories or subtotal is 0' });
    }

    const gst_amount = parseFloat((services_gst + cat_gst).toFixed(2));
    const total_amount = parseFloat((subtotal + gst_amount).toFixed(2));

    // Making the GST invoice again updates the same invoice (same number unless a new one is given)
    const [[ownInv]] = await conn.query('SELECT id, invoice_no FROM invoices WHERE job_card_id = ? ORDER BY id LIMIT 1', [req.params.id]);
    let invoice_no = manual_invoice_no ? manual_invoice_no.trim() : (ownInv ? ownInv.invoice_no : null);
    if (invoice_no && !(ownInv && invoice_no === ownInv.invoice_no)) {
      const [existingInv] = await conn.query('SELECT id FROM invoices WHERE invoice_no = ?', [invoice_no]);
      if (existingInv.length > 0) {
        await conn.rollback(); conn.release();
        return res.status(400).json({ error: `Invoice number ${invoice_no} already exists.` });
      }
    } else if (!invoice_no) {
      invoice_no = await generateInvoiceNo(conn);
    }

    await conn.execute(
      `UPDATE job_cards SET status = 'invoiced', completion_type = 'invoice', final_amount = ?, payment_mode = ?, closed_at = NOW() WHERE id = ?`,
      [total_amount, payment_mode, req.params.id]
    );

    if (ownInv) {
      await conn.execute(
        'UPDATE invoices SET invoice_no = ?, subtotal = ?, gst_percent = ?, gst_amount = ?, total_amount = ?, payment_mode = ? WHERE id = ?',
        [invoice_no, subtotal, gst, gst_amount, total_amount, payment_mode, ownInv.id]
      );
    } else {
      await conn.execute(
        `INSERT INTO invoices (job_card_id, invoice_no, subtotal, gst_percent, gst_amount, total_amount, payment_mode, gst_type, payment_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outstanding')`,
        [req.params.id, invoice_no, subtotal, gst, gst_amount, total_amount, payment_mode, 'with_gst']
      );
    }


    // NOTE: No automatic customer_payment / cash_ledger entry.
    // Invoice goes to 'outstanding' status. Admin approves payment from Payments page.

    await conn.commit();
    conn.release();
    jobMessages.onJobStatus(req.params.id, 'invoiced', req.user?.id);

    res.json({ message: 'Invoice generated', invoice_no, subtotal, gst_percent: gst, gst_amount, total_amount, payment_mode });
  } catch (err) {
    await conn.rollback();
    conn.release();
    console.error('Generate invoice error:', err);
    res.status(500).json({ error: 'Failed to generate invoice' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/generate-invoice-without-gst — Complete without GST
// ═══════════════════════════════════════════════════════════════
router.post('/:id/generate-invoice-without-gst', checksGate('invoiced'), approvalGate(), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const payment_mode = req.body.payment_mode || 'pending';
    const { invoice_no: manual_invoice_no } = req.body;
    if (!['cash', 'upi', 'card', 'bank', 'bank_transfer', 'cheque', 'pending', 'manual_settlement'].includes(payment_mode)) {
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: 'Valid payment mode required' });
    }

    const [existing] = await conn.query('SELECT * FROM job_cards WHERE id = ? FOR UPDATE', [req.params.id]);
    if (existing.length === 0) { await conn.rollback(); conn.release(); return res.status(404).json({ error: 'Job card not found' }); }
    if (['done'].includes(existing[0].status)) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Job already completed' }); }

    // Remove GST from Labour items only (Parts retain GST in estimate billing)
    await conn.execute("UPDATE job_card_services SET tax_pct = 0, tax_amount = 0 WHERE job_card_id = ? AND item_type != 'part'", [req.params.id]);

    // Recalculate GST for Part items if tax_pct > 0
    const [partSvcs] = await conn.query("SELECT id, amount, tax_pct FROM job_card_services WHERE job_card_id = ? AND item_type = 'part'", [req.params.id]);
    for (const ps of partSvcs) {
      const taxPct = (ps.tax_pct !== null && ps.tax_pct !== undefined && parseFloat(ps.tax_pct) > 0) ? parseFloat(ps.tax_pct) : 18;
      const amt = parseFloat(ps.amount) || 0;
      const taxAmt = parseFloat((amt * taxPct / 100).toFixed(2));
      await conn.execute("UPDATE job_card_services SET tax_pct = ?, tax_amount = ? WHERE id = ?", [taxPct, taxAmt, ps.id]);
    }

    const billBlock = await checkOtherBills(conn, req, req.params.id, 'ngst');
    if (billBlock) { await conn.rollback(); conn.release(); return res.status(billBlock.status).json(billBlock.body); }

    const [services] = await conn.query('SELECT * FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)', [req.params.id]);

    // Take parts from stock: only what this job has not taken already (never twice)
    try {
      await syncJobStock(conn, req.params.id, req.user?.id);
    } catch (e) {
      if (e.code !== 'STOCK_SHORT') throw e;
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: e.message });
    }

    // Subtotal: Parts include their GST amount, Labour has 0 GST
    const partsTotal = services.filter(s => s.item_type === 'part').reduce((sum, s) => sum + parseFloat(s.amount || 0) + parseFloat(s.tax_amount || 0), 0);
    const labourTotal = services.filter(s => s.item_type !== 'part').reduce((sum, s) => sum + parseFloat(s.amount || 0), 0);
    const catAmt = parseFloat(existing[0].job_category_amount || 0);

    const subtotal = parseFloat((partsTotal + labourTotal + catAmt).toFixed(2));
    if (subtotal <= 0) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'No services/job categories or subtotal is 0' }); }

    const total_amount = subtotal;
    
    const [existingInvoice] = await conn.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [req.params.id]);
    let invoice_no = manual_invoice_no ? manual_invoice_no.trim() : null;

    if (existingInvoice.length > 0) {
      const invId = existingInvoice[0].id;
      if (!invoice_no) {
        invoice_no = existingInvoice[0].invoice_no;
      } else if (invoice_no !== existingInvoice[0].invoice_no) {
        const [dupInv] = await conn.query('SELECT id FROM invoices_non_gst WHERE invoice_no = ? AND id != ? AND deleted_at IS NULL', [invoice_no, invId]);
        if (dupInv.length > 0) {
          await conn.rollback(); conn.release();
          return res.status(400).json({ error: `Invoice number ${invoice_no} already exists.` });
        }
      }

      await conn.execute(
        `UPDATE invoices_non_gst SET invoice_no = ?, subtotal = ?, total_amount = ?, payment_mode = ? WHERE id = ?`,
        [invoice_no, subtotal, total_amount, payment_mode, invId]
      );

      await conn.execute(
        `UPDATE job_cards SET status = 'invoiced', completion_type = 'invoice', final_amount = ?, payment_mode = ? WHERE id = ?`,
        [total_amount, payment_mode, req.params.id]
      );

      // NOTE: No automatic customer_payment / cash_ledger entry on re-invoice.
      // Payment is managed from Payments page by admin.
    } else {
      if (invoice_no) {
        const [dupInv] = await conn.query('SELECT id FROM invoices_non_gst WHERE invoice_no = ? AND deleted_at IS NULL', [invoice_no]);
        if (dupInv.length > 0) {
          await conn.rollback(); conn.release();
          return res.status(400).json({ error: `Invoice number ${invoice_no} already exists.` });
        }
      } else {
        invoice_no = await generateNonGstInvoiceNo(conn);
      }

      await conn.execute(
        `UPDATE job_cards SET status = 'invoiced', completion_type = 'invoice', final_amount = ?, payment_mode = ?, closed_at = NOW() WHERE id = ?`,
        [total_amount, payment_mode, req.params.id]
      );

      await conn.execute(
        `INSERT INTO invoices_non_gst (job_card_id, invoice_no, subtotal, total_amount, payment_mode, customer_name, mobile_no, reg_no, car_name, created_by, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'outstanding')`,
        [req.params.id, invoice_no, subtotal, total_amount, payment_mode,
         existing[0].owner_name, existing[0].mobile_no, existing[0].reg_no, existing[0].car_name,
         req.user?.id || null]
      );

      // NOTE: No automatic customer_payment / cash_ledger entry.
      // Estimate invoice goes to 'outstanding' status. Admin approves payment from Payments page.
    }

    await conn.commit(); conn.release();
    jobMessages.onJobStatus(req.params.id, 'invoiced', req.user?.id);
    res.json({ message: 'Non-GST invoice generated', invoice_no, subtotal, total_amount, payment_mode });
  } catch (err) {
    await conn.rollback(); conn.release();
    console.error('Generate non-GST invoice error:', err);
    res.status(500).json({ error: 'Failed to generate non-GST invoice' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/save-estimate — Save estimate (GST or Non-GST)
// ═══════════════════════════════════════════════════════════════
router.post('/:id/save-estimate', requirePerm('perm_edit_estimate'), checksGate('delivered'), approvalGate(), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const { payment_mode, estimate_type, gst_percentage } = req.body;
    const type = estimate_type || 'non_gst_estimate';
    if (!['gst_estimate', 'non_gst_estimate'].includes(type)) {
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: 'estimate_type must be gst_estimate or non_gst_estimate' });
    }
    if (!payment_mode || !['cash', 'upi', 'card', 'bank'].includes(payment_mode)) {
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: 'Valid payment mode required' });
    }

    const [existing] = await conn.query('SELECT * FROM job_cards WHERE id = ? FOR UPDATE', [req.params.id]);
    if (existing.length === 0) { await conn.rollback(); conn.release(); return res.status(404).json({ error: 'Job card not found' }); }
    if (['done'].includes(existing[0].status)) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'Job already completed' }); }

    const billBlock = await checkOtherBills(conn, req, req.params.id, 'estimate');
    if (billBlock) { await conn.rollback(); conn.release(); return res.status(billBlock.status).json(billBlock.body); }

    const [services] = await conn.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? AND (is_selected = 1 OR is_selected IS NULL)', [req.params.id]
    );

    // Take parts from stock: only what this job has not taken already (never twice)
    try {
      await syncJobStock(conn, req.params.id, req.user?.id);
    } catch (e) {
      if (e.code !== 'STOCK_SHORT') throw e;
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: e.message });
    }

    if (type === 'gst_estimate') await refreshLineTax(conn, services);
    const services_subtotal = services.reduce((sum, s) => sum + parseFloat(s.amount), 0);
    const gst_pct = type === 'gst_estimate' ? (parseFloat(gst_percentage) || 18) : 0;
    const services_gst = gst_pct > 0 ? services.reduce((sum, s) => sum + parseFloat(s.tax_amount || 0), 0) : 0;
    
    const cat_amount = parseFloat(existing[0].job_category_amount || 0);
    const cat_gst_pct = type === 'gst_estimate' ? (existing[0].job_category_gst_pct !== null && existing[0].job_category_gst_pct !== undefined ? parseFloat(existing[0].job_category_gst_pct) : 18.00) : 0;
    const cat_gst = parseFloat((cat_amount * cat_gst_pct / 100).toFixed(2));

    const subtotal = services_subtotal + cat_amount;
    if (subtotal <= 0) { await conn.rollback(); conn.release(); return res.status(400).json({ error: 'No services/job categories or subtotal is 0' }); }

    const gst_amt = parseFloat((services_gst + cat_gst).toFixed(2));
    const total = parseFloat((subtotal + gst_amt).toFixed(2));
    // Saving the estimate again replaces the old one and keeps its number
    const [oldEst] = await conn.query('SELECT id, estimate_no FROM estimates WHERE job_card_id = ? ORDER BY id', [req.params.id]);
    const estimate_no = oldEst.length ? oldEst[0].estimate_no : await generateEstimateNo(conn);
    for (const o of oldEst) {
      await conn.execute('DELETE FROM estimate_services WHERE estimate_id = ?', [o.id]);
      await conn.execute('DELETE FROM estimates WHERE id = ?', [o.id]);
    }

    await conn.execute(
      `UPDATE job_cards SET status = 'delivered', completion_type = 'estimate', final_amount = ?, payment_mode = ?, closed_at = NOW() WHERE id = ?`,
      [total, payment_mode, req.params.id]
    );

    const [estResult] = await conn.execute(
      `INSERT INTO estimates (job_card_id, estimate_no, subtotal, payment_mode, estimate_type, gst_percentage, gst_amount, total_amount,
        customer_name, mobile_no, reg_no, car_name, vehicle_make, vehicle_model, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [req.params.id, estimate_no, subtotal, payment_mode, type, gst_pct, gst_amt, total,
       existing[0].owner_name, existing[0].mobile_no, existing[0].reg_no, existing[0].car_name,
       existing[0].vehicle_make, existing[0].vehicle_model, req.user?.id || null]
    );

    const estimateId = estResult.insertId;

    // Copy services to estimate_services
    for (const svc of services) {
      await conn.execute(
        `INSERT INTO estimate_services (estimate_id, service_name, item_type, part_code, qty, rate, amount, hsn_sac)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [estimateId, svc.service_name, svc.item_type, svc.part_code, svc.qty, svc.rate, svc.amount, svc.hsn_sac]
      );
    }

    // Audit log
    try {
      await conn.execute(
        'INSERT INTO estimate_audit_log (estimate_id, action, user_id, user_name, details) VALUES (?, ?, ?, ?, ?)',
        [estimateId, 'created', req.user?.id || null, req.user?.full_name || 'System', `From Job Card — ${type} — ₹${total}`]
      );
    } catch (e) { /* audit table may not exist yet */ }

    // Record customer payment only if no payment recorded for this job card yet and mode is not pending
    if (payment_mode && payment_mode !== 'pending') {
      const [existingPay] = await conn.query('SELECT id FROM customer_payments WHERE job_card_id = ?', [req.params.id]);
      const [[advPaid]] = await conn.query('SELECT COALESCE(SUM(amount), 0) AS total FROM advance_payments WHERE job_card_id = ?', [req.params.id]);
      const due = parseFloat(Math.max(0, total - parseFloat(advPaid.total)).toFixed(2));
      if (existingPay.length === 0 && due > 0) {
        const [cpIns] = await conn.execute(
          `INSERT INTO customer_payments (job_card_id, amount, payment_mode, payment_date, remarks, created_by)
           VALUES (?, ?, ?, CURRENT_DATE(), ?, ?)`,
          [req.params.id, due, payment_mode, `Automatically recorded on Estimate generation: ${estimate_no}`, req.user?.id || null]
        );

        await conn.execute(
          `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode, source)
           VALUES (?, ?, ?, ?, NOW(), ?, ?)`,
          ['in', due, 'Customer Payment', `Payment received for Job Card ${existing[0].job_no} (Estimate: ${estimate_no}) via ${payment_mode}`, normMode(payment_mode), `cp:${cpIns.insertId}`]
        );
      }
    }

    await conn.commit(); conn.release();
    jobMessages.onJobStatus(req.params.id, 'delivered', req.user?.id);
    res.json({ message: 'Estimate saved', estimate_no, estimate_type: type, subtotal, gst_percentage: gst_pct, gst_amount: gst_amt, total_amount: total, payment_mode });
  } catch (err) {
    await conn.rollback(); conn.release();
    console.error('Save estimate error:', err);
    res.status(500).json({ error: 'Failed to save estimate' });
  }
});


// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/services — Add a service line item
// ═══════════════════════════════════════════════════════════════
router.post('/:id/services', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [job] = await db.query('SELECT id, status FROM job_cards WHERE id = ?', [req.params.id]);
    if (job.length === 0) return res.status(404).json({ error: 'Job card not found' });
    if (['done'].includes(job[0].status)) {
      return res.status(400).json({ error: 'Cannot add services to a completed job' });
    }

    const { service_name, item_type, part_code, part_no, labour_code, qty, rate, amount,
            discount_pct, hsn_sac, tax_pct, tax_amount, price_type, is_selected, sort_order, unit } = req.body;

    if (!service_name) return res.status(400).json({ error: 'Service name is required' });
    const billGuard = await billedEditGuard(req, req.params.id);
    if (billGuard.status) return res.status(billGuard.status).json(billGuard.body);
    const bad = lineError(req.body);
    if (bad) return res.status(400).json({ error: bad });
    const linesBefore = billGuard.bill ? await jobLinesSummary(req.params.id) : null;

    const finalRate = parseFloat(rate) || parseFloat(amount) || 0;
    const finalQty = parseFloat(qty) || 1;
    const finalAmount = parseFloat(amount) || (finalRate * finalQty);
    const finalItemType = (item_type === 'part' || item_type === 'spare' || item_type === 'consumable') ? 'part' : 'labour';
    const finalHsnSac = (hsn_sac && hsn_sac.trim()) ? hsn_sac.trim() : (finalItemType === 'part' ? '8708' : '998714');

    const [result] = await db.execute(
      `INSERT INTO job_card_services 
        (job_card_id, service_name, item_type, part_code, part_no, labour_code, qty, rate, amount, 
         discount_pct, hsn_sac, tax_pct, tax_amount, price_type, is_selected, sort_order, unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.params.id, service_name, finalItemType, part_code || null,
        part_no || null, labour_code || null, finalQty, finalRate, finalAmount,
        discount_pct || 0, finalHsnSac, tax_pct !== undefined ? tax_pct : 18,
        tax_amount || 0, price_type || 'fixed', is_selected !== undefined ? is_selected : 1,
        sort_order || 0, unit || 'pc'
      ]
    );

    // Fetch the created service
    const [created] = await db.query('SELECT * FROM job_card_services WHERE id = ?', [result.insertId]);
    await recalculateJobCardTotals(req.params.id);
    let stockWarning = null;
    if (billGuard.bill) {
      stockWarning = await resyncBilledStock(req, req.params.id);
      await logJobEdit(req, req.params.id, 'add_billed_line', `${billGuard.bill}: "${service_name}" added. ${linesBefore} → ${await jobLinesSummary(req.params.id)}`);
    }

    res.status(201).json({ data: created[0], message: 'Service added', stock_warning: stockWarning || undefined });
  } catch (err) {
    console.error('POST /job-cards/:id/services error:', err);
    res.status(500).json({ error: 'Failed to add service' });
  }
});


// ═══════════════════════════════════════════════════════════════
// PATCH /api/job-cards/concerns/:concernId/toggle — Toggle concern status
// ═══════════════════════════════════════════════════════════════
router.patch('/concerns/:concernId/toggle', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const { is_completed } = req.body;
    const [existing] = await db.query('SELECT is_completed FROM customer_concerns WHERE id = ?', [req.params.concernId]);
    if (existing.length === 0) return res.status(404).json({ error: 'Concern not found' });

    const nextVal = is_completed !== undefined ? (is_completed ? 1 : 0) : (existing[0].is_completed ? 0 : 1);
    await db.execute('UPDATE customer_concerns SET is_completed = ? WHERE id = ?', [nextVal, req.params.concernId]);
    res.json({ message: 'Concern completion updated', is_completed: nextVal });
  } catch (err) {
    console.error('PATCH /job-cards/concerns/:concernId/toggle error:', err);
    res.status(500).json({ error: 'Failed to update concern status' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/dispatch — Send invoice via WhatsApp/SMS
// ═══════════════════════════════════════════════════════════════
router.post('/:id/dispatch', async (req, res) => {
  try {
    const { channel } = req.body; // 'whatsapp' | 'sms' | 'both'
    if (!channel || !['whatsapp', 'sms', 'both'].includes(channel)) {
      return res.status(400).json({ error: 'Valid channel required: whatsapp, sms, or both' });
    }

    const [job] = await db.query(
      `SELECT jc.*, c.customer_name, c.mobile_no as cust_mobile, c.email as cust_email,
              inv.invoice_no, inv.total_amount, inv.subtotal, inv.gst_amount,
              est.estimate_no, est.subtotal as est_subtotal
       FROM job_cards jc
       LEFT JOIN customers c ON jc.customer_id = c.id  
       LEFT JOIN invoices inv ON inv.job_card_id = jc.id
       LEFT JOIN estimates est ON est.job_card_id = jc.id
       WHERE jc.id = ?`,
      [req.params.id]
    );
    if (job.length === 0) return res.status(404).json({ error: 'Job card not found' });

    const j = job[0];
    const mobile = j.cust_mobile || j.mobile_no;
    if (!mobile) return res.status(400).json({ error: 'No mobile number found for customer' });

    const msg91 = require('../utils/msg91');
    const results = {};

    const docType = j.invoice_no ? 'Invoice' : 'Estimate';
    const docNo = j.invoice_no || j.estimate_no || j.job_no;
    const totalAmt = j.total_amount || j.est_subtotal || j.final_amount || 0;

    if (channel === 'whatsapp' || channel === 'both') {
      results.whatsapp = await msg91.sendWhatsApp({
        to: mobile,
        templateName: process.env.MSG91_WA_TEMPLATE_NAME || 'invoice_notification',
        params: [
          { type: 'text', text: j.customer_name || j.owner_name || 'Customer' },
          { type: 'text', text: docNo },
          { type: 'text', text: `₹${totalAmt.toLocaleString('en-IN')}` },
          { type: 'text', text: j.car_name || '' },
          { type: 'text', text: j.reg_no || '' }
        ],
        jobCardId: req.params.id,
        userId: req.user?.id || null
      });
    }

    if (channel === 'sms' || channel === 'both') {
      const smsMsg = `Dear ${j.customer_name || j.owner_name || 'Customer'}, your ${docType} ${docNo} for ${j.car_name} (${j.reg_no}) totalling Rs.${totalAmt} has been generated. Thank you - ${BRAND.name}`;
      results.sms = await msg91.sendSMS({
        to: mobile,
        message: smsMsg,
        jobCardId: req.params.id,
        userId: req.user?.id || null
      });
    }

    res.json({ message: `${docType} dispatched via ${channel}`, results });
  } catch (err) {
    console.error('POST /job-cards/:id/dispatch error:', err);
    res.status(500).json({ error: 'Failed to dispatch' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/send-invoice-sms — Manual invoice SMS
// Called by admin after invoice is generated
// ═══════════════════════════════════════════════════════════════
router.post('/:id/send-invoice-sms', async (req, res) => {
  try {
    const { channel = 'sms' } = req.body; // 'sms' | 'whatsapp' | 'both'

    const [jobRows] = await db.query(
      `SELECT jc.id, jc.owner_name, jc.reg_no, jc.car_name, jc.mobile_no, jc.status,
              c.customer_name, c.mobile_no as cust_mobile,
              inv.invoice_no, inv.total_amount,
              ngst.invoice_no as ngst_invoice_no, ngst.total_amount as ngst_total
       FROM job_cards jc
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN invoices inv ON inv.job_card_id = jc.id
       LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = jc.id AND ngst.deleted_at IS NULL
       WHERE jc.id = ?`,
      [req.params.id]
    );

    if (jobRows.length === 0) return res.status(404).json({ error: 'Job card not found' });
    const j = jobRows[0];

    const mobile = j.cust_mobile || j.mobile_no;
    if (!mobile) return res.status(400).json({ error: 'No mobile number on record for this customer' });

    const invoiceNo = j.invoice_no || j.ngst_invoice_no;
    const totalAmount = j.total_amount || j.ngst_total || 0;
    if (!invoiceNo) return res.status(400).json({ error: 'No invoice found for this job card. Generate an invoice first.' });

    const ownerName = j.customer_name || j.owner_name || 'Customer';
    const msg91 = require('../utils/msg91');
    const results = {};

    if (channel === 'sms' || channel === 'both') {
      results.sms = await msg91.sendInvoiceSMS({
        ownerName,
        regNo: j.reg_no,
        carName: j.car_name,
        invoiceNo,
        totalAmount: parseFloat(totalAmount).toLocaleString('en-IN'),
        mobile,
        jobCardId: parseInt(req.params.id),
        userId: req.user?.id || null
      });
    }

    if (channel === 'whatsapp' || channel === 'both') {
      results.whatsapp = await msg91.sendWhatsApp({
        to: mobile,
        templateName: process.env.MSG91_WA_TEMPLATE_NAME || 'invoice_notification',
        params: [
          { type: 'text', text: ownerName },
          { type: 'text', text: invoiceNo },
          { type: 'text', text: `₹${parseFloat(totalAmount).toLocaleString('en-IN')}` },
          { type: 'text', text: j.car_name || '' },
          { type: 'text', text: j.reg_no || '' }
        ],
        jobCardId: parseInt(req.params.id),
        userId: req.user?.id || null
      });
    }

    // Log dispatch to bill_dispatch_log
    await db.execute(
      `INSERT INTO bill_dispatch_log (job_card_id, dispatch_type, recipient_no, template_name, trigger_event, status)
       VALUES (?, ?, ?, ?, 'invoice_manual', 'sent')`,
      [req.params.id, channel, mobile, `invoice_${invoiceNo}`]
    );

    res.json({
      message: `Invoice SMS dispatched successfully`,
      invoice_no: invoiceNo,
      recipient: mobile,
      results
    });
  } catch (err) {
    console.error('POST /job-cards/:id/send-invoice-sms error:', err);
    res.status(500).json({ error: 'Failed to send invoice SMS: ' + err.message });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/:id/dispatch-history — Get dispatch log
// ═══════════════════════════════════════════════════════════════
router.get('/:id/dispatch-history', async (req, res) => {
  try {
    const msg91 = require('../utils/msg91');
    const history = await msg91.getDispatchHistory(req.params.id);
    res.json({ data: history });
  } catch (err) {
    console.error('GET /job-cards/:id/dispatch-history error:', err);
    res.status(500).json({ error: 'Failed to fetch dispatch history' });
  }
});

// ═══════════════════════════════════════════════════════════════
// ── MEDIA UPLOADS (Before/After Photos) ──
// ═══════════════════════════════════════════════════════════════
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const MEDIA_EXTENSIONS = {
  'image/jpeg': '.jpeg', 'image/png': '.png', 'image/gif': '.gif', 'image/webp': '.webp', 'image/heic': '.heic',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/x-m4v': '.m4v', 'video/3gpp': '.3gp',
};

const mediaStorage = multer.diskStorage({
  destination: (req, _file, cb) => {
    const jobId = parseInt(req.params.id, 10);
    if (!Number.isInteger(jobId) || jobId <= 0) return cb(new Error('Invalid job card id'));
    const dir = path.join(__dirname, '../../uploads/media', String(jobId));
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (_req, file, cb) => {
    // Extension comes from the validated MIME type, never from the client's filename
    const ext = MEDIA_EXTENSIONS[file.mimetype];
    const stamp = Date.now() + '-' + Math.round(Math.random() * 1e6);
    cb(null, `${stamp}${ext}`);
  },
});
const uploadMedia = multer({
  storage: mediaStorage,
  limits: { fileSize: 30 * 1024 * 1024 }, // 30 MB max: videos are recorded at 720p (~5 MB a minute), photos are shrunk on the phone first
  fileFilter: (_req, file, cb) => {
    if (MEDIA_EXTENSIONS[file.mimetype]) {
      cb(null, true);
    } else {
      cb(new Error('Only image and video files are allowed'));
    }
  },
});

// GET /api/job-cards/:id/media — List media for a job card
router.get('/:id/media', async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT * FROM job_card_media WHERE job_card_id = ? ORDER BY stage, created_at DESC',
      [req.params.id]
    );
    res.json({ data: rows });
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE') return res.json({ data: [] });
    console.error('GET /job-cards/:id/media error:', err);
    res.status(500).json({ error: 'Failed to fetch media: ' + err.message });
  }
});

// POST /api/job-cards/:id/media — Upload media file
router.post('/:id/media', (req, res, next) => {
  uploadMedia.single('media')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'This file is bigger than 30 MB. Record a shorter video (1 to 2 minutes) and try again.' });
    }
    if (err) {
      console.error('Multer error:', err);
      return res.status(500).json({ error: 'File upload failed: ' + err.message });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });

    const mediaType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    const stage = ['before', 'after', 'other'].includes(req.body.stage) ? req.body.stage : 'before';
    const filePath = `uploads/media/${parseInt(req.params.id, 10)}/${req.file.filename}`;

    // Required shots: front / back / left / right photos and the walk-around video.
    // A new file for a shot replaces the old one.
    // Inspection items (slot item_<id>) take any number of photos and videos.
    const { PHOTO_SLOTS, VIDEO_SLOT, ITEM_SLOT } = require('../utils/vehicleChecks');
    let slot = null;
    if (req.body.slot && ITEM_SLOT.test(String(req.body.slot))) {
      slot = String(req.body.slot);
      if (stage === 'other') {
        fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: 'Inspection photos belong to the pre- or post-inspection' });
      }
    } else if (req.body.slot) {
      slot = String(req.body.slot);
      const okSlot = (PHOTO_SLOTS.includes(slot) && mediaType === 'image') || (slot === VIDEO_SLOT && mediaType === 'video');
      if (!okSlot || stage === 'other') {
        fs.unlink(req.file.path, () => {});
        return res.status(400).json({ error: slot === VIDEO_SLOT ? 'The walk-around must be a video' : 'This shot must be a photo' });
      }
      const [old] = await db.query('SELECT id, file_path FROM job_card_media WHERE job_card_id = ? AND stage = ? AND slot = ?', [req.params.id, stage, slot]);
      for (const o of old) {
        const abs = path.join(__dirname, '../..', o.file_path);
        if (abs.startsWith(path.join(__dirname, '../../uploads/media'))) fs.unlink(abs, () => {});
        await db.query('DELETE FROM job_card_media WHERE id = ?', [o.id]);
      }
    }

    const [result] = await db.execute(
      `INSERT INTO job_card_media (job_card_id, media_type, stage, file_name, file_path, mime_type, file_size, caption, uploaded_by, slot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.params.id, mediaType, stage,
        req.file.originalname, filePath,
        req.file.mimetype, req.file.size,
        req.body.caption || null,
        req.user?.id || null,
        slot,
      ]
    );

    if (slot) require('../utils/inspectionReport').queueReports(Number(req.params.id), req.user?.id || null);
    res.status(201).json({ id: result.insertId, file_path: filePath, slot, message: 'Media uploaded' });
  } catch (err) {
    console.error('POST /job-cards/:id/media error:', err);
    res.status(500).json({ error: 'Failed to upload media: ' + err.message });
  }
});

// DELETE /api/job-cards/:id/media/:mediaId — Delete a media file
router.delete('/:id/media/:mediaId', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT file_path FROM job_card_media WHERE id = ? AND job_card_id = ?',
      [req.params.mediaId, req.params.id]
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Media not found' });

    // Delete from disk
    const fullPath = path.join(__dirname, '../..', rows[0].file_path);
    if (fullPath.startsWith(path.join(__dirname, '../../uploads/media')) && fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
    }

    await db.execute('DELETE FROM job_card_media WHERE id = ?', [req.params.mediaId]);
    res.json({ message: 'Media deleted' });
  } catch (err) {
    console.error('DELETE /job-cards/:id/media error:', err);
    res.status(500).json({ error: 'Failed to delete media' });
  }
});

// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/:id/invoice-html — Render printable invoice
// ═══════════════════════════════════════════════════════════════
// HTML-escape values from the database before they go into the invoice page,
// so text such as a customer name can never run as script.
const escHtml = (v) => (typeof v === 'string'
  ? v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  : v);
const escRow = (row) => (row ? Object.fromEntries(Object.entries(row).map(([k, v]) => [k, escHtml(v)])) : row);

async function renderInvoiceHtml(req, res) {
  try {
    // ── Load logo as base64 ──
    const fs = require('fs');
    const path = require('path');
    let logoBase64 = '';
    try {
      const logoPath = path.join(__dirname, '../../uploads/logo.png');
      if (fs.existsSync(logoPath)) {
        logoBase64 = fs.readFileSync(logoPath).toString('base64');
      }
    } catch { /* ignore */ }

    // ── Fetch business settings ──
    let businessName = BRAND.name;
    let businessAddress = BRAND.address;
    let businessGstin = BRAND.gstin;
    let businessPhone = BRAND.phone;
    let businessEmail = BRAND.email;
    try {
      const [settingsRows] = await db.query('SELECT setting_key, setting_value FROM settings');
      for (const row of settingsRows) {
        if (row.setting_key === 'business_name') businessName = row.setting_value || businessName;
        if (row.setting_key === 'business_address') businessAddress = row.setting_value || businessAddress;
        if (row.setting_key === 'business_gstin') businessGstin = row.setting_value || businessGstin;
        if (row.setting_key === 'business_phone') businessPhone = row.setting_value || businessPhone;
        if (row.setting_key === 'business_email') businessEmail = row.setting_value || businessEmail;
      }
    } catch (err) {
      console.error('Error fetching settings for HTML invoice:', err);
    }
    businessName = escHtml(businessName);
    businessAddress = escHtml(businessAddress);
    businessGstin = escHtml(businessGstin);
    businessPhone = escHtml(businessPhone);
    businessEmail = escHtml(businessEmail);

    // ── Fetch job card ──
    const [jobs] = await db.query(
      `SELECT jc.*, s.full_name as advisor_name
       FROM job_cards jc
       LEFT JOIN staff s ON jc.assigned_staff_id = s.id
       WHERE jc.id = ?`, [req.params.id]
    );
    if (jobs.length === 0) return res.status(404).send('Job card not found');
    const job = escRow(jobs[0]);

    // ── Fetch invoice or estimate ──
    let invoice = null;
    let estimate = null;
    let isNonGst = false;
    let isEstimate = false;
    try {
      const [inv] = await db.query('SELECT * FROM invoices WHERE job_card_id = ? ORDER BY id DESC LIMIT 1', [req.params.id]);
      if (inv.length > 0) {
        invoice = escRow(inv[0]);
      } else {
        const [ngst] = await db.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1', [req.params.id]);
        if (ngst.length > 0) {
          invoice = escRow(ngst[0]);
          isNonGst = true;
        }
      }
    } catch { /* table may not exist */ }
    // Check if this is an estimate
    if (job.completion_type === 'estimate' || (!invoice && job.completion_type !== 'invoice')) {
      try {
        const [est] = await db.query('SELECT * FROM estimates WHERE job_card_id = ? ORDER BY id DESC LIMIT 1', [req.params.id]);
        if (est.length > 0) {
          estimate = escRow(est[0]);
          isEstimate = true;
          if (!invoice) {
            isNonGst = est[0].estimate_type === 'non_gst_estimate';
          }
        }
      } catch { /* table may not exist */ }
    }

    // ── Fetch services (deduplicated against legacy duplicate entries in DB) ──
    const [rawServices] = await db.query(
      'SELECT * FROM job_card_services WHERE job_card_id = ? ORDER BY sort_order ASC, id ASC',
      [req.params.id]
    );
    const services = deduplicateServiceRows(rawServices).map(escRow);

    // ── Fetch customer ──
    let customer = {};
    try {
      const [cust] = await db.query('SELECT * FROM customers WHERE id = ?', [job.customer_id]);
      if (cust.length > 0) customer = escRow(cust[0]);
    } catch { /* noop */ }

    const custName = customer.customer_name || job.owner_name || '—';
    const custMobile = customer.mobile_no || job.mobile_no || '';
    const custEmail = customer.email || job.cust_email || job.email || '';
    const custGstin = customer.gstin || job.gstin || '';
    const custCompany = customer.company_name || job.company_name || '';
    const custAltMobile = customer.alt_mobile || job.alt_mobile || '';
    const addressParts = [
      customer.address_line || job.address_line,
      customer.colony_street || job.colony_street,
      customer.city || job.city,
      customer.state || job.state,
      customer.pincode || job.pincode
    ].filter(Boolean);
    const custAddress = addressParts.length > 0 ? addressParts.join(', ') : (job.address || '');

    // ── Separate parts and labour ──
    const parts = services.filter(s => (s.item_type || '').toLowerCase() === 'part');
    const labours = services.filter(s => (s.item_type || '').toLowerCase() !== 'part');
    if (job.job_category && parseFloat(job.job_category_amount || 0) > 0) {
      const catGstPct = isNonGst ? 0 : (job.job_category_gst_pct !== null && job.job_category_gst_pct !== undefined ? parseFloat(job.job_category_gst_pct) : 18.00);
      const catGstAmt = isNonGst ? 0 : parseFloat(((parseFloat(job.job_category_amount) || 0) * catGstPct / 100).toFixed(2));
      labours.push({
        service_name: job.job_category,
        description: job.job_category_desc || '',
        item_type: 'labour',
        qty: 1,
        rate: job.job_category_amount || 0,
        amount: job.job_category_amount || 0,
        tax_pct: catGstPct,
        tax_amount: catGstAmt,
        hsn_sac: '998714'
      });
    }

    const calcRows = (rows) => {
      let taxableVal = 0, gstTotal = 0, discTotal = 0;
      rows.forEach(s => {
        const lineAmt = (parseFloat(s.amount) || 0);
        const taxAmt = isNonGst ? 0 : (parseFloat(s.tax_amount) || 0);
        const fullTax = (parseFloat(s.tax_amount) || 0);
        taxableVal += isNonGst ? (lineAmt + fullTax) : lineAmt;
        gstTotal += taxAmt;
        const discPct = parseFloat(s.discount_pct) || 0;
        discTotal += (discPct > 0 && discPct < 100) ? (lineAmt / (1 - discPct / 100) - lineAmt) : 0;
      });
      return { taxableVal, gstTotal, discTotal, roundOff: Math.round(taxableVal + gstTotal) };
    };

    const partsTotals = calcRows(parts);
    const labourTotals = calcRows(labours);

    const partsTotal = partsTotals.roundOff;
    const labourTotal = labourTotals.roundOff;
    const totalGst = partsTotals.gstTotal + labourTotals.gstTotal;
    const grandTotal = partsTotal + labourTotal;
    const totalTaxable = partsTotals.taxableVal + labourTotals.taxableVal;

    // Use estimate number/date if this is an estimate, otherwise invoice
    const docLabel = (isEstimate || isNonGst) ? 'Estimate' : 'Tax Invoice';
    const docNoLabel = (isEstimate || isNonGst) ? 'Estimate No' : 'Invoice No';
    const invNo = isEstimate ? (estimate ? estimate.estimate_no : (job.job_no || '—')) : (invoice ? invoice.invoice_no : (job.job_no || '—'));
    const invDate = isEstimate ? (estimate ? new Date(estimate.created_at) : new Date()) : (invoice ? new Date(invoice.created_at) : new Date());

    // ── Fetch advance payments ──
    let advancePayments = [];
    let totalAdvance = 0;
    try {
      const [advRows] = await db.query('SELECT * FROM advance_payments WHERE job_card_id = ? ORDER BY id', [req.params.id]);
      advancePayments = advRows.map(escRow);
      totalAdvance = advRows.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
    } catch { /* table may not exist */ }
    const balanceDue = grandTotal - totalAdvance;

    let balanceLabel = 'Balance';
    let balanceValue = grandTotal;
    let balanceWordsAmount = grandTotal;

    if (totalAdvance > 0) {
      if (balanceDue > 0) {
        balanceLabel = 'Balance Due';
        balanceValue = balanceDue;
        balanceWordsAmount = balanceDue;
      } else if (balanceDue < 0) {
        balanceLabel = 'Refund / Credit Due';
        balanceValue = Math.abs(balanceDue);
        balanceWordsAmount = Math.abs(balanceDue);
      } else {
        balanceLabel = 'Balance Due';
        balanceValue = 0;
        balanceWordsAmount = 0;
      }
    }

    const balanceWordsSuffix = (totalAdvance > 0 && balanceDue < 0) ? ' Rupees Refund / Credit Only' : ' Rupees Only';

    // ── Formatters ──
    const fmtCurrency = (n) => '₹ ' + (n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fmtDate = (d) => {
      const dt = new Date(d);
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return `${months[dt.getMonth()]} ${String(dt.getDate()).padStart(2,'0')} ${dt.getFullYear()}`;
    };

    // ── Amount to words ──
    function numberToWords(num) {
      if (num === 0) return 'Zero';
      const ones = ['','One','Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Eleven','Twelve','Thirteen','Fourteen','Fifteen','Sixteen','Seventeen','Eighteen','Nineteen'];
      const tens = ['','','Twenty','Thirty','Forty','Fifty','Sixty','Seventy','Eighty','Ninety'];
      function convert(n) {
        if (n < 20) return ones[n];
        if (n < 100) return tens[Math.floor(n/10)] + (n%10 ? ' ' + ones[n%10] : '');
        if (n < 1000) return ones[Math.floor(n/100)] + ' Hundred' + (n%100 ? ' and ' + convert(n%100) : '');
        if (n < 100000) return convert(Math.floor(n/1000)) + ' Thousand' + (n%1000 ? ' ' + convert(n%1000) : '');
        if (n < 10000000) return convert(Math.floor(n/100000)) + ' Lakh' + (n%100000 ? ' ' + convert(n%100000) : '');
        return convert(Math.floor(n/10000000)) + ' Crore' + (n%10000000 ? ' ' + convert(n%10000000) : '');
      }
      const intPart = Math.floor(Math.abs(num));
      return 'INR ' + convert(intPart) + balanceWordsSuffix;
    }

    // ── Build combined services and parts rows HTML (parts first, then labour) ──
    let servicesRowsHtml = '';
    let globalIdx = 1;
    const colCount = isNonGst ? 6 : 9;

    if (parts.length > 0) {
      servicesRowsHtml += `<tr style="background: #FEF9C3;">
        <td colSpan="${colCount}" style="padding: 7px 10px; font-size: 10px; font-weight: 800; color: #92400E; letter-spacing: 1px; text-transform: uppercase; border-bottom: 2px solid #F59E0B; border: 1px solid #999;">
          ⚙️ Spare Parts
        </td>
      </tr>`;

      parts.forEach((s) => {
        const lineAmt = (parseFloat(s.amount) || 0);
        const taxAmt = parseFloat(s.tax_amount) || 0;
        const lineFull = lineAmt + taxAmt;
        const descVal = s.description || 'Part';
        const qtyVal = parseFloat(s.qty || 1);
        const unitRate = isNonGst ? (qtyVal > 0 ? lineFull / qtyVal : (parseFloat(s.rate) || lineFull)) : (qtyVal > 0 ? lineAmt / qtyVal : (parseFloat(s.rate) || 0));
        if (isNonGst) {
          servicesRowsHtml += `<tr>
            <td style="text-align:center;">${globalIdx++}</td>
            <td style="font-weight:600;">${s.service_name || ''}</td>
            <td>${descVal}</td>
            <td style="text-align:center;">${qtyVal.toFixed(2)}</td>
            <td style="text-align:right;">${unitRate.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace;">${lineFull.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
          </tr>`;
        } else {
          servicesRowsHtml += `<tr>
            <td style="text-align:center;">${globalIdx++}</td>
            <td style="font-weight:600;">${s.service_name || ''}</td>
            <td>${descVal}</td>
            <td style="text-align:center;">${s.hsn_sac || '8708'}</td>
            <td style="text-align:right;">${s.tax_pct || 18}%</td>
            <td style="text-align:center;">${qtyVal.toFixed(2)}</td>
            <td style="text-align:right;">${unitRate.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace;">${lineAmt.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace; font-weight:bold;">${(lineAmt + taxAmt).toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
          </tr>`;
        }
      });

      // Subtotals for parts (white background!)
      if (!isNonGst) {
        servicesRowsHtml += `
        <tr style="background: #fff;">
          <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #92400E; padding: 4px 8px; border: 1px solid #ccc;">Parts Taxable Value</td>
          <td style="text-align: right; font-family: monospace; color: #92400E; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(partsTotals.taxableVal)}</td>
        </tr>`;
      }
      if (!isNonGst) {
        servicesRowsHtml += `
        <tr style="background: #fff;">
          <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #92400E; padding: 4px 8px; border: 1px solid #ccc;">Parts GST Total</td>
          <td style="text-align: right; font-family: monospace; color: #92400E; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(partsTotals.gstTotal)}</td>
        </tr>`;
      }
      servicesRowsHtml += `
      <tr style="background: #fff;">
        <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #92400E; padding: 4px 8px; border: 1px solid #ccc;">Parts Discount Total</td>
        <td style="text-align: right; font-family: monospace; color: #92400E; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(partsTotals.discTotal)}</td>
      </tr>
      <tr style="background: #fff;">
        <td colSpan="${colCount - 1}" style="text-align: right; font-weight: 800; font-size: 10px; color: #92400E; padding: 4px 8px; border: 1px solid #ccc;">Parts Subtotal ${isNonGst ? '' : '(Incl. GST)'}</td>
        <td style="text-align: right; font-weight: 800; font-family: monospace; color: #92400E; border-bottom: 2px solid #F59E0B; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(partsTotals.taxableVal + partsTotals.gstTotal)}</td>
      </tr>`;
    }

    if (labours.length > 0) {
      servicesRowsHtml += `<tr style="background: #EFF6FF;">
        <td colSpan="${colCount}" style="padding: 7px 10px; font-size: 10px; font-weight: 800; color: #1E40AF; letter-spacing: 1px; text-transform: uppercase; border-bottom: 2px solid #3B82F6; border: 1px solid #999;">
          🔧 Labour / Services
        </td>
      </tr>`;

      labours.forEach((s) => {
        const lineAmt = (parseFloat(s.amount) || 0);
        const taxAmt = parseFloat(s.tax_amount) || 0;
        const lineFull = lineAmt + taxAmt;
        const descVal = s.description || 'Labour';
        const qtyVal = parseFloat(s.qty || 1);
        const unitRate = isNonGst ? (qtyVal > 0 ? lineFull / qtyVal : (parseFloat(s.rate) || lineFull)) : (qtyVal > 0 ? lineAmt / qtyVal : (parseFloat(s.rate) || 0));
        if (isNonGst) {
          servicesRowsHtml += `<tr>
            <td style="text-align:center;">${globalIdx++}</td>
            <td style="font-weight:600;">${s.service_name || ''}</td>
            <td>${descVal}</td>
            <td style="text-align:center;">${qtyVal.toFixed(2)}</td>
            <td style="text-align:right;">${unitRate.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace;">${lineFull.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
          </tr>`;
        } else {
          servicesRowsHtml += `<tr>
            <td style="text-align:center;">${globalIdx++}</td>
            <td style="font-weight:600;">${s.service_name || ''}</td>
            <td>${descVal}</td>
            <td style="text-align:center;">${s.hsn_sac || '998714'}</td>
            <td style="text-align:right;">${s.tax_pct || 18}%</td>
            <td style="text-align:center;">${qtyVal.toFixed(2)}</td>
            <td style="text-align:right;">${unitRate.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace;">${lineAmt.toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
            <td style="text-align:right; font-family:monospace; font-weight:bold;">${(lineAmt + taxAmt).toLocaleString('en-IN', {minimumFractionDigits:2})}</td>
          </tr>`;
        }
      });

      // Subtotals for labour (white background!)
      if (!isNonGst) {
        servicesRowsHtml += `
        <tr style="background: #fff;">
          <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #1E40AF; padding: 4px 8px; border: 1px solid #ccc;">Labour Taxable Value</td>
          <td style="text-align: right; font-family: monospace; color: #1E40AF; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(labourTotals.taxableVal)}</td>
        </tr>`;
      }
      if (!isNonGst) {
        servicesRowsHtml += `
        <tr style="background: #fff;">
          <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #1E40AF; padding: 4px 8px; border: 1px solid #ccc;">Labour GST Total</td>
          <td style="text-align: right; font-family: monospace; color: #1E40AF; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(labourTotals.gstTotal)}</td>
        </tr>`;
      }
      servicesRowsHtml += `
      <tr style="background: #fff;">
        <td colSpan="${colCount - 1}" style="text-align: right; font-size: 9px; color: #1E40AF; padding: 4px 8px; border: 1px solid #ccc;">Labour Discount Total</td>
        <td style="text-align: right; font-family: monospace; color: #1E40AF; font-size: 9.5px; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(labourTotals.discTotal)}</td>
      </tr>
      <tr style="background: #fff;">
        <td colSpan="${colCount - 1}" style="text-align: right; font-weight: 800; font-size: 10px; color: #1E40AF; padding: 4px 8px; border: 1px solid #ccc;">Labour Subtotal ${isNonGst ? '' : '(Incl. GST)'}</td>
        <td style="text-align: right; font-weight: 800; font-family: monospace; color: #1E40AF; border-bottom: 2px solid #3B82F6; padding: 4px 8px; border: 1px solid #ccc;">${fmtCurrency(labourTotals.taxableVal + labourTotals.gstTotal)}</td>
      </tr>`;
    }

    // ── Group services & category amounts dynamically by tax rate ──
    const taxGroups = {};
    services.forEach(s => {
      if (isNonGst) return;
      const rate = parseFloat(s.tax_pct !== undefined ? s.tax_pct : 18);
      const taxableAmt = parseFloat(s.amount || 0);
      const taxAmt = parseFloat(s.tax_amount || 0);
      if (!taxGroups[rate]) {
        taxGroups[rate] = { taxableVal: 0, taxAmt: 0 };
      }
      taxGroups[rate].taxableVal += taxableAmt;
      taxGroups[rate].taxAmt += taxAmt;
    });

    if (job.job_category && parseFloat(job.job_category_amount || 0) > 0 && !isNonGst) {
      const rate = parseFloat(job.job_category_gst_pct !== null && job.job_category_gst_pct !== undefined ? job.job_category_gst_pct : 18.00);
      const taxableAmt = parseFloat(job.job_category_amount || 0);
      const taxAmt = parseFloat(((taxableAmt * rate) / 100).toFixed(2));
      if (!taxGroups[rate]) {
        taxGroups[rate] = { taxableVal: 0, taxAmt: 0 };
      }
      taxGroups[rate].taxableVal += taxableAmt;
      taxGroups[rate].taxAmt += taxAmt;
    }

    const isIgst = await isInterState(jobs[0]);
    let igstRowsHtml = '';
    let taxTableRowsHtml = '';
    let totalTaxableCalculated = 0;
    let totalCgstCalculated = 0;
    let totalSgstCalculated = 0;
    Object.keys(taxGroups).forEach(rateStr => {
      const rate = parseFloat(rateStr);
      const group = taxGroups[rateStr];
      const cgstRateGroup = rate / 2;
      const sgstRateGroup = rate / 2;
      const cgstAmtGroup = parseFloat((group.taxAmt / 2).toFixed(2));
      const sgstAmtGroup = parseFloat((group.taxAmt / 2).toFixed(2));
      totalTaxableCalculated += group.taxableVal;
      totalCgstCalculated += cgstAmtGroup;
      totalSgstCalculated += sgstAmtGroup;

      igstRowsHtml += `<tr>
        <td>${group.taxableVal.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
        <td>${rate}%</td>
        <td>${group.taxAmt.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
      </tr>`;
      taxTableRowsHtml += `<tr>
        <td>${group.taxableVal.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
        <td>${cgstRateGroup}%</td>
        <td>${cgstAmtGroup.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
        <td>${sgstRateGroup}%</td>
        <td>${sgstAmtGroup.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</td>
      </tr>`;
    });

    // ── Insurance info (only show for internal use, not customer-facing) ──
    let insuranceHtml = '';

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${(() => {
    const vehModelName = [job.vehicle_make || job.make || '', job.vehicle_model || job.model || ''].filter(Boolean).join(' ') || job.car_name || '';
    const regNum = job.reg_no || '';
    let docPdfPrefix = 'Invoice';
    if (isEstimate) docPdfPrefix = 'Estimate';
    else if (isNonGst) docPdfPrefix = 'Invoice';
    const pdfNameParts = [docPdfPrefix];
    if (vehModelName) pdfNameParts.push(vehModelName);
    if (regNum) pdfNameParts.push(regNum);
    if (docPdfPrefix === 'Invoice' && invNo) pdfNameParts.push(invNo);
    return pdfNameParts.join(' - ');
  })()}</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, Helvetica, sans-serif; font-size: 12px; color: #000; background: #f5f5f5; }
    .page { max-width: 800px; margin: 20px auto; background: #fff; padding: 30px 40px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
    
    /* Header */
    .header { text-align: center; border-bottom: 2px solid #000; padding-bottom: 15px; margin-bottom: 5px; }
    .header-top { display: flex; align-items: center; justify-content: center; gap: 20px; margin-bottom: 8px; }
    .header-logo { width: 100px; height: auto; }
    .header-text h1 { font-size: 20px; font-weight: 900; letter-spacing: 1px; margin-bottom: 3px; }
    .header-text p { font-size: 11px; line-height: 1.5; color: #333; }
    .header-text .gstin { font-weight: 700; font-size: 12px; }
    .tax-invoice-title { font-size: 16px; font-weight: 700; text-decoration: underline; margin-top: 8px; }

    /* Info Section */
    .info-section { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid #000; margin-bottom: 15px; }
    .info-left { border-right: 1px solid #000; padding: 0; }
    .info-right { padding: 0; }
    .info-left .company-block { padding: 10px; border-bottom: 1px solid #000; }
    .info-left .company-block p { font-size: 11px; line-height: 1.6; }
    .info-left .customer-block { padding: 10px; }
    .info-left .customer-block p { font-size: 11px; line-height: 1.6; }
    .info-right table { width: 100%; border-collapse: collapse; }
    .info-right td { padding: 6px 10px; font-size: 11px; border-bottom: 1px solid #ccc; }
    .info-right td:first-child { font-weight: 600; white-space: nowrap; width: 45%; }
    .info-right .vehicle-block { padding: 10px; border-top: 1px solid #000; }
    .info-right .vehicle-block p { font-size: 11px; line-height: 1.6; }
    .info-right .insurance-block { padding: 10px; border-top: 1px solid #000; }
    .info-right .insurance-block p { font-size: 11px; line-height: 1.6; }

    /* Tables */
    .section-table { width: 100%; border-collapse: collapse; margin-bottom: 5px; }
    .section-table th { background: #e8e8e8; padding: 6px 8px; font-size: 10px; font-weight: 700; text-align: left; border: 1px solid #999; text-transform: uppercase; }
    .section-table td { padding: 5px 8px; font-size: 11px; border: 1px solid #ccc; }
    .section-table tr:nth-child(even) { background: #fafafa; }
    
    /* Subtotals */
    .sub-totals { width: 100%; margin-bottom: 15px; }
    .sub-totals td { padding: 4px 10px; font-size: 11px; }
    .sub-totals .label { text-align: right; font-weight: 600; padding-right: 15px; }
    .sub-totals .value { text-align: right; font-weight: 600; width: 120px; font-family: monospace; }

    /* Grand Summary */
    .summary-container { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; margin-bottom: 15px; page-break-inside: avoid; }
    .bank-details-box { flex: 1; border: 1px solid #000; border-radius: 6px; padding: 10px 12px; background: #fff; min-height: 100px; display: flex; gap: 15px; box-sizing: border-box; }
    .bank-info { flex: 1; font-size: 9px; line-height: 1.4; color: #000; text-align: left; }
    .bank-info-title { font-size: 9px; font-weight: 900; text-transform: uppercase; margin-bottom: 6px; border-bottom: 1px solid #000; padding-bottom: 3px; margin-top: 0; letter-spacing: 0.5px; }
    .qr-container { display: flex; flex-direction: column; align-items: center; justify-content: center; width: 90px; border-left: 1px solid #ddd; padding-left: 10px; }
    .qr-container img { width: 70px; height: 70px; display: block; }
    .qr-text { font-size: 7px; font-weight: bold; margin-top: 4px; color: #555; white-space: nowrap; }
    .grand-summary { width: 46%; border: 1px solid #000; border-collapse: collapse; margin-bottom: 0; }
    .grand-summary td { padding: 6px 12px; font-size: 12px; border-bottom: 1px solid #ccc; }
    .grand-summary .label { font-weight: 700; }
    .grand-summary .value { text-align: right; font-family: monospace; font-weight: 600; }
    .grand-summary tr:last-child td { border-bottom: none; font-weight: 900; font-size: 13px; background: #f0f0f0; }

    /* Tax Table */
    .tax-table { width: 100%; border-collapse: collapse; margin-bottom: 20px; border: 1px solid #000; }
    .tax-table th { background: #e8e8e8; padding: 6px 8px; font-size: 10px; font-weight: 700; text-align: center; border: 1px solid #999; }
    .tax-table td { padding: 6px 10px; font-size: 11px; border: 1px solid #ccc; text-align: center; font-family: monospace; }
    .tax-table tr:last-child { font-weight: 900; background: #f5f5f5; }

    /* Footer */
    .amount-words { font-size: 12px; margin: 15px 0 10px; }
    .amount-words strong { font-weight: 700; }
    .certification { font-size: 11px; line-height: 1.6; margin-bottom: 40px; }
    .signatures { display: flex; justify-content: space-between; margin-top: 50px; padding-top: 0; }
    .sig-block { text-align: center; min-width: 180px; }
    .sig-block .line { border-top: 1px solid #000; margin-bottom: 5px; width: 180px; }
    .sig-block p { font-size: 10px; }

    /* Print */
    .no-print { text-align: center; padding: 15px; }
    .no-print button { background: #1e3a5f; color: #fff; border: none; padding: 10px 28px; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: pointer; margin: 0 5px; }
    .no-print button:hover { background: #0f172a; }
    .no-print button.sec { background: #e5e7eb; color: #374151; }
    .no-print button.sec:hover { background: #d1d5db; }

    @media print {
      body { background: #fff; }
      .page { box-shadow: none; margin: 0; padding: 20px 30px; }
      .no-print { display: none !important; }
      @page { margin: 8mm; size: A4; }
    }
  </style>
</head>
<body>
  <div class="no-print">
    <button onclick="window.print()">🖨️ Print / Save as PDF</button>
    <button class="sec" onclick="window.close()">✕ Close</button>
  </div>

  <div class="page">
    <!-- ═══ HEADER ═══ -->
    <div class="header">
      <div class="header-top">
        ${logoBase64 ? `<img src="data:image/png;base64,${logoBase64}" class="header-logo" alt="Logo" />` : ''}
        <div class="header-text">
          <h1>${businessName.toUpperCase()}</h1>
          <p>${businessAddress}</p>
          ${isNonGst ? '' : `<p class="gstin">GSTIN: ${businessGstin}</p>`}
        </div>
      </div>
      <div class="tax-invoice-title">${docLabel}</div>
    </div>

    <!-- ═══ INFO SECTION ═══ -->
    <div class="info-section">
      <div class="info-left">
        <div class="company-block">
          <p><strong>${businessName.toUpperCase()}</strong></p>
          <p>${businessAddress}</p>
          ${isNonGst ? '' : `<p>GSTIN: ${businessGstin}</p>`}
          <p>Contact: ${businessPhone}</p>
          <p>Email: ${businessEmail}</p>
        </div>
        <div class="customer-block">
          <p style="font-weight: 700; color: #1e3a8a; border-bottom: 1px solid #ddd; padding-bottom: 4px; margin-bottom: 6px; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px;">Customer Details (Bill To)</p>
          <p><strong>Name:</strong> ${custName}</p>
          ${custCompany ? `<p><strong>Company:</strong> ${custCompany}</p>` : ''}
          ${custGstin ? `<p><strong>GSTIN:</strong> ${custGstin}</p>` : ''}
          <p><strong>PH:</strong> ${custMobile}</p>
          ${custAltMobile ? `<p><strong>Alt PH:</strong> ${custAltMobile}</p>` : ''}
          ${custEmail ? `<p><strong>Email:</strong> ${custEmail}</p>` : ''}
          ${custAddress ? `<p><strong>Address:</strong> ${custAddress}</p>` : ''}
        </div>
      </div>
      <div class="info-right">
        <table>
          <tr><td>${docNoLabel}:</td><td>${invNo}</td></tr>
          <tr><td>Date:</td><td>${fmtDate(invDate)}</td></tr>
          <tr><td>Job Card No:</td><td>${job.job_no} (${fmtDate(job.job_date || job.created_at)})</td></tr>
          <tr><td>Vehicle No:</td><td>${job.reg_no}</td></tr>
          <tr><td>Advisor Name:</td><td>${job.advisor_name || ''}</td></tr>
          <tr><td>Service Type:</td><td>${job.service_type || 'General Service'}</td></tr>
        </table>
        <div class="vehicle-block">
          <p style="font-weight: 700; color: #1e3a8a; border-bottom: 1px solid #ddd; padding-bottom: 4px; margin-bottom: 6px; text-transform: uppercase; font-size: 10px; letter-spacing: 0.5px;">Vehicle Details</p>
          <p><strong>Vehicle:</strong> ${job.car_name || '—'}</p>
          <p><strong>Kilometer:</strong> ${job.odometer ? parseInt(job.odometer).toLocaleString() : '—'}</p>
          <p><strong>Color:</strong> ${job.vehicle_color || '—'}</p>
          <p><strong>Fuel:</strong> ${job.fuel_type || '—'}</p>
        </div>
        ${insuranceHtml ? `
        <div class="insurance-block">
          ${insuranceHtml}
        </div>
        ` : ''}
      </div>
    </div>

    <!-- ═══ SERVICES & PARTS TABLE ═══ -->
    ${(parts.length > 0 || labours.length > 0) ? `
    <table class="section-table">
      <thead>
        <tr>
          <th style="width:30px;">#</th>
          <th>Service / Spares</th>
          <th style="width:120px;">Description</th>
          ${isNonGst ? '' : `
          <th style="width:70px;">HSN / SAC</th>
          <th style="width:70px;">GST Rate (%)</th>
          `}
          <th style="width:60px;">Quantity</th>
          <th style="width:90px;">Unit Price (₹)</th>
          ${isNonGst ? '' : `
          <th style="width:90px;">Taxable (₹)</th>
          `}
          <th style="width:100px;">Total (₹)</th>
        </tr>
      </thead>
      <tbody>
        ${servicesRowsHtml}
      </tbody>
    </table>
    ` : ''}

    <!-- ═══ GRAND SUMMARY WITH BANK DETAILS ═══ -->
    <div class="summary-container">
      <!-- Left Box: Bank Details -->
      <div class="bank-details-box">
        ${(BRAND.bankAccount || BRAND.bankName) ? `<div class="bank-info">
          <p class="bank-info-title">🏦 Bank Account Details</p>
          <strong>A/C Name:</strong> ${escHtml(BRAND.name)}<br />
          ${BRAND.bankAccount ? `<strong>A/C No:</strong> ${escHtml(BRAND.bankAccount)}<br />` : ''}
          ${BRAND.bankIfsc ? `<strong>IFSC Code:</strong> ${escHtml(BRAND.bankIfsc)}<br />` : ''}
          ${BRAND.bankName ? `<strong>Bank:</strong> ${escHtml(BRAND.bankName)}` : ''}
        </div>` : ''}
        ${BRAND.upiId ? `<div class="qr-container">
          <img
            src="https://api.qrserver.com/v1/create-qr-code/?size=80x80&data=${encodeURIComponent(
              `upi://pay?pa=${BRAND.upiId}&pn=${encodeURIComponent(BRAND.name)}&am=${balanceValue > 0 ? balanceValue : grandTotal}&cu=INR`
            )}"
            alt="UPI QR Code"
          />
          <span class="qr-text">Scan to Pay via UPI</span>
        </div>` : ''}
      </div>

      <table class="grand-summary">
        <tr><td class="label">Parts Total</td><td class="value">${fmtCurrency(partsTotal)}</td></tr>
        <tr><td class="label">Labour Total</td><td class="value">${fmtCurrency(labourTotal)}</td></tr>
        ${isNonGst ? '' : `<tr><td class="label">GST Total</td><td class="value">${fmtCurrency(totalGst)}</td></tr>`}
        <tr><td class="label">Grand Total</td><td class="value">${fmtCurrency(partsTotal + labourTotal)}</td></tr>
        <tr><td class="label">Round off</td><td class="value">${fmtCurrency(grandTotal)}</td></tr>
        ${advancePayments.length > 0 ? advancePayments.map(ap => `
        <tr><td class="label" style="color:#059669;">Advance Paid <span style="font-weight:400;font-size:10px;">(${ap.payment_type || 'cash'}${ap.payment_date ? ' · ' + fmtDate(ap.payment_date) : ''})</span></td><td class="value" style="color:#059669;">−${fmtCurrency(ap.amount)}</td></tr>
        `).join('') : ''}
        <tr><td class="label">${balanceLabel}</td><td class="value">${fmtCurrency(balanceValue)}</td></tr>
      </table>
    </div>

    <!-- ═══ IGST (customer in another state) ═══ -->
    ${(!isNonGst && totalGst > 0 && isIgst) ? `
    <table class="tax-table">
      <thead>
        <tr><th rowspan="2">Taxable Value (₹)</th><th colspan="2">IGST</th></tr>
        <tr><th>%</th><th>Amt (₹)</th></tr>
      </thead>
      <tbody>
        ${igstRowsHtml}
        <tr>
          <td><strong>${totalTaxableCalculated.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</strong></td>
          <td></td>
          <td><strong>${(totalCgstCalculated + totalSgstCalculated).toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</strong></td>
        </tr>
      </tbody>
    </table>
    ` : ''}

    <!-- ═══ CGST / SGST TAX BREAKDOWN ═══ -->
    ${(!isNonGst && totalGst > 0 && !isIgst) ? `
    <table class="tax-table">
      <thead>
        <tr>
          <th rowspan="2">Taxable Value (₹)</th>
          <th colspan="2">CGST</th>
          <th colspan="2">SGST</th>
        </tr>
        <tr>
          <th>%</th>
          <th>Amt (₹)</th>
          <th>%</th>
          <th>Amt (₹)</th>
        </tr>
      </thead>
      <tbody>
        ${taxTableRowsHtml}
        <tr>
          <td><strong>${totalTaxableCalculated.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</strong></td>
          <td></td>
          <td><strong>${totalCgstCalculated.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</strong></td>
          <td></td>
          <td><strong>${totalSgstCalculated.toLocaleString('en-IN', {minimumFractionDigits:2, maximumFractionDigits:2})}</strong></td>
        </tr>
      </tbody>
    </table>
    ` : ''}

    <!-- ═══ AMOUNT IN WORDS ═══ -->
    <p class="amount-words"><strong>Amount ( in Words ):</strong> ${numberToWords(balanceWordsAmount)}</p>

    <!-- ═══ CERTIFICATION ═══ -->
    <p class="certification">
      I certify that the work has been done to my satisfaction and that I have taken delivery of the vehicle in good
      condition, with all items /valuables and parts intact
    </p>

    <!-- ═══ SIGNATURES ═══ -->
    <div class="signatures">
      <div class="sig-block">
        <div class="line"></div>
        <p>Customer / Authorized Signatory</p>
      </div>
      <div class="sig-block">
        <div class="line"></div>
        <p>Service Advisor Signature</p>
      </div>
      <div class="sig-block">
        <div class="line"></div>
        <p>Cashier / Authorized Signature</p>
      </div>
    </div>
  </div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('GET /job-cards/:id/invoice-html error:', err);
    res.status(500).send('Failed to generate invoice');
  }
}

router.get('/:id/invoice-html', renderInvoiceHtml);

// ═══════════════════════════════════════════════════════════════
// Feature 1: PATCH /api/job-cards/:id/fuel — Update fuel level
// ═══════════════════════════════════════════════════════════════
router.patch('/:id/fuel', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const { fuel_level_percent, fuel_photo } = req.body;
    const updates = [];
    const values = [];

    if (fuel_level_percent !== undefined) {
      updates.push('fuel_level_percent = ?');
      values.push(Math.max(0, Math.min(100, parseInt(fuel_level_percent) || 0)));
    }
    if (fuel_photo !== undefined) {
      updates.push('fuel_photo = ?');
      values.push(fuel_photo);
    }

    if (updates.length === 0) return res.status(400).json({ error: 'No fuel data provided' });
    values.push(req.params.id);

    await db.execute(`UPDATE job_cards SET ${updates.join(', ')} WHERE id = ?`, values);
    res.json({ message: 'Fuel level updated' });
  } catch (err) {
    console.error('PATCH /job-cards/:id/fuel error:', err);
    res.status(500).json({ error: 'Failed to update fuel level' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Feature 5: POST /api/job-cards/:id/log-download — Log invoice download
// ═══════════════════════════════════════════════════════════════
router.post('/:id/log-download', async (req, res) => {
  try {
    const [invRows] = await db.query('SELECT id FROM invoices WHERE job_card_id = ?', [req.params.id]);
    if (invRows.length === 0) return res.status(404).json({ error: 'No invoice found for this job card' });

    await db.execute(
      'INSERT INTO invoice_download_log (invoice_id, downloaded_by) VALUES (?, ?)',
      [invRows[0].id, req.user.id]
    );
    res.json({ message: 'Download logged' });
  } catch (err) {
    console.error('POST /job-cards/:id/log-download error:', err);
    res.status(500).json({ error: 'Failed to log download' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Feature 3: GET /api/job-cards/:id/notifications — Status notification history
// ═══════════════════════════════════════════════════════════════
router.get('/:id/notifications', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT sn.*, au.full_name as sent_by_name
       FROM status_notifications sn
       LEFT JOIN admin_users au ON sn.created_by = au.id
       WHERE sn.job_card_id = ?
       ORDER BY sn.created_at DESC`,
      [req.params.id]
    );
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /job-cards/:id/notifications error:', err);
    res.status(500).json({ error: 'Failed to fetch notifications' });
  }
});

// ═══════════════════════════════════════════════════════════════
// DELETE /api/job-cards/:id — Soft delete job card
// ═══════════════════════════════════════════════════════════════
// GET /api/job-cards/:id/edit-log — changes made after the job was billed
router.get('/:id/edit-log', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT id, user_name, action, details, created_at FROM job_edit_log WHERE job_card_id = ? ORDER BY id DESC', [req.params.id]);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /job-cards/:id/edit-log error:', err);
    res.status(500).json({ error: 'Failed to load edit log' });
  }
});

router.delete('/:id', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [existing] = await db.query('SELECT status FROM job_cards WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Job card not found' });

    // Deleting an invoiced job card also removes its invoice from the books.
    const bill = await billOf(db, req.params.id);
    if (bill && !(await hasPerm(req, 'perm_delete_invoice'))) {
      return res.status(403).json({ error: `This job card has ${bill}; your role cannot delete bills` });
    }

    // Soft delete, and put back any parts it took from stock (restoring takes them again)
    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute('UPDATE job_cards SET is_deleted = 1 WHERE id = ?', [req.params.id]);
      await syncJobStock(conn, req.params.id, req.user?.id, { release: true });
      await conn.commit();
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    } finally {
      conn.release();
    }
    if (bill) await logJobEdit(req, req.params.id, 'delete_billed_job', `Job with ${bill} deleted; parts returned to stock`);
    res.json({ message: 'Job card deleted' });
  } catch (err) {
    console.error('DELETE /job-cards/:id error:', err);
    res.status(500).json({ error: err.message || 'Failed to delete job card' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/restore — Restore soft-deleted job card
// ═══════════════════════════════════════════════════════════════
router.post('/:id/restore', requirePerm('perm_edit_job_card'), async (req, res) => {
  try {
    const [existing] = await db.query('SELECT id FROM job_cards WHERE id = ?', [req.params.id]);
    if (existing.length === 0) return res.status(404).json({ error: 'Job card not found' });
    
    await db.execute('UPDATE job_cards SET is_deleted = 0 WHERE id = ?', [req.params.id]);
    const bill = await billOf(db, req.params.id);
    let stockWarning = null;
    if (bill) {
      stockWarning = await resyncBilledStock(req, req.params.id);
      await logJobEdit(req, req.params.id, 'restore_billed_job', `Job with ${bill} restored${stockWarning ? ' (stock short)' : '; parts taken from stock again'}`);
    }
    res.json({ message: 'Job card restored successfully', stock_warning: stockWarning || undefined });
  } catch (err) {
    console.error('POST /job-cards/:id/restore error:', err);
    res.status(500).json({ error: 'Failed to restore job card' });
  }
});


// ═══════════════════════════════════════════════════════════════
// PATCH /api/job-cards/:id/invoice-number — Update generated invoice number
// ═══════════════════════════════════════════════════════════════
router.patch('/:id/invoice-number', requirePerm('perm_delete_invoice'), async (req, res) => {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const { invoice_no } = req.body;
    if (!invoice_no || !invoice_no.trim()) {
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: 'Invoice number is required' });
    }
    const newInvNo = invoice_no.trim();

    // 1. Fetch job card
    const [jobRows] = await conn.query('SELECT * FROM job_cards WHERE id = ? FOR UPDATE', [req.params.id]);
    if (jobRows.length === 0) {
      await conn.rollback(); conn.release();
      return res.status(404).json({ error: 'Job card not found' });
    }
    const job = jobRows[0];

    // Check if it's a GST or Non-GST invoice or an Estimate
    const [gstRows] = await conn.query('SELECT * FROM invoices WHERE job_card_id = ?', [req.params.id]);
    const [ngstRows] = await conn.query('SELECT * FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [req.params.id]);
    const [estRows] = await conn.query('SELECT * FROM estimates WHERE job_card_id = ?', [req.params.id]);

    if (gstRows.length === 0 && ngstRows.length === 0 && estRows.length === 0) {
      await conn.rollback(); conn.release();
      return res.status(400).json({ error: 'No generated invoice/estimate found for this job card' });
    }

    if (gstRows.length > 0) {
      const oldInvNo = gstRows[0].invoice_no;
      // Check duplicate
      const [dup] = await conn.query('SELECT id FROM invoices WHERE invoice_no = ? AND job_card_id != ?', [newInvNo, req.params.id]);
      if (dup.length > 0) {
        await conn.rollback(); conn.release();
        return res.status(400).json({ error: `Invoice number ${newInvNo} already exists` });
      }

      // Update invoices
      await conn.execute('UPDATE invoices SET invoice_no = ? WHERE job_card_id = ?', [newInvNo, req.params.id]);

      // Update customer_payments
      await conn.execute(
        `UPDATE customer_payments SET remarks = ? WHERE job_card_id = ? AND remarks LIKE 'Automatically recorded on GST Invoice%'`,
        [`Automatically recorded on GST Invoice generation: ${newInvNo}`, req.params.id]
      );

      // Update cash_ledger
      await conn.execute(
        `UPDATE cash_ledger SET description = ? WHERE description LIKE ?`,
        [`Payment received for Job Card ${job.job_no} (GST Invoice: ${newInvNo}) via ${job.payment_mode || 'cash'}`, ledgerLike(job.job_no, 'GST Invoice')]
      );
    } else if (ngstRows.length > 0) {
      const oldInvNo = ngstRows[0].invoice_no;
      // Check duplicate
      const [dup] = await conn.query('SELECT id FROM invoices_non_gst WHERE invoice_no = ? AND job_card_id != ? AND deleted_at IS NULL', [newInvNo, req.params.id]);
      if (dup.length > 0) {
        await conn.rollback(); conn.release();
        return res.status(400).json({ error: `Invoice number ${newInvNo} already exists` });
      }

      // Update invoices_non_gst
      await conn.execute('UPDATE invoices_non_gst SET invoice_no = ? WHERE job_card_id = ? AND deleted_at IS NULL', [newInvNo, req.params.id]);

      // Update customer_payments
      await conn.execute(
        `UPDATE customer_payments SET remarks = ? WHERE job_card_id = ? AND remarks LIKE 'Automatically recorded on Non-GST Invoice%'`,
        [`Automatically recorded on Non-GST Invoice generation: ${newInvNo}`, req.params.id]
      );

      // Update cash_ledger
      await conn.execute(
        `UPDATE cash_ledger SET description = ? WHERE description LIKE ?`,
        [`Payment received for Job Card ${job.job_no} (Non-GST Invoice: ${newInvNo}) via ${job.payment_mode || 'cash'}`, ledgerLike(job.job_no, 'Non-GST Invoice')]
      );
    } else if (estRows.length > 0) {
      const oldEstNo = estRows[0].estimate_no;
      // Check duplicate
      const [dup] = await conn.query('SELECT id FROM estimates WHERE estimate_no = ? AND job_card_id != ?', [newInvNo, req.params.id]);
      if (dup.length > 0) {
        await conn.rollback(); conn.release();
        return res.status(400).json({ error: `Estimate number ${newInvNo} already exists` });
      }

      // Update estimates
      await conn.execute('UPDATE estimates SET estimate_no = ? WHERE job_card_id = ?', [newInvNo, req.params.id]);

      // Update customer_payments
      await conn.execute(
        `UPDATE customer_payments SET remarks = ? WHERE job_card_id = ? AND remarks LIKE 'Automatically recorded on Estimate%'`,
        [`Automatically recorded on Estimate: ${newInvNo}`, req.params.id]
      );

      // Update cash_ledger
      await conn.execute(
        `UPDATE cash_ledger SET description = ? WHERE description LIKE ?`,
        [`Payment received for Job Card ${job.job_no} (Estimate: ${newInvNo}) via ${job.payment_mode || 'cash'}`, ledgerLike(job.job_no, 'Estimate')]
      );
    }

    await conn.commit(); conn.release();
    res.json({ message: 'Invoice number updated successfully', invoice_no: newInvNo });
  } catch (err) {
    await conn.rollback(); conn.release();
    console.error('Update invoice number error:', err);
    res.status(500).json({ error: 'Failed to update invoice number' });
  }
});

// ═══════════════════════════════════════════════════════════════
// POST /api/job-cards/:id/share — Share Job Card/Estimate/Invoice via WhatsApp API
// ═══════════════════════════════════════════════════════════════
router.post('/:id/share', auth, async (req, res) => {
  try {
    const { type } = req.body;
    if (!type || !['job_card', 'estimate', 'invoice'].includes(type)) {
      return res.status(400).json({ error: 'Valid sharing type (job_card, estimate, invoice) is required' });
    }

    const [rows] = await db.query(
      `SELECT jc.*, v.reg_no, v.make, v.vehicle_model AS model, c.cust_name, c.mobile_no AS cust_mobile,
              i.id as invoice_id_gst, ngst.id as invoice_id_nongst,
              COALESCE(i.invoice_no, ngst.invoice_no) as invoice_no,
              COALESCE(i.total_amount, ngst.total_amount) as total_amount,
              e.estimate_no, e.subtotal AS estimate_subtotal
       FROM job_cards jc
       LEFT JOIN vehicles v ON jc.vehicle_id = v.id
       LEFT JOIN customers c ON jc.customer_id = c.id
       LEFT JOIN invoices i ON jc.id = i.job_card_id
       LEFT JOIN invoices_non_gst ngst ON jc.id = ngst.job_card_id AND ngst.deleted_at IS NULL
       LEFT JOIN estimates e ON jc.id = e.job_card_id
       WHERE jc.id = ?`,
      [req.params.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Job card not found' });
    }

    const job = rows[0];
    const phone = (job.mobile_no || job.cust_mobile || '').replace(/\D/g, '');
    if (!phone) {
      return res.status(400).json({ error: 'Customer mobile number is missing' });
    }

    const host = req.headers.origin || process.env.BASE_URL || 'http://localhost:5173';
    const docUrl = `${host}/view/${job.public_token}?type=${type}`;
    const clientName = job.owner_name || job.cust_name || 'Valued Customer';
    
    let text = '';
    if (type === 'job_card') {
      text = `Hello ${clientName},\n\nYour job card *${job.job_no}* for vehicle *${job.reg_no}* has been created at *${BRAND.name}*.\n\n📋 View your Job Card here:\n${docUrl}\n\nThank you for choosing ${BRAND.name}! 🚗`;
    } else if (type === 'estimate') {
      text = `Hello ${clientName},\n\nThe service estimation for your vehicle *${job.reg_no}* (Job: *${job.job_no}*) is ready.\n\n📝 View your Estimation here:\n${docUrl}\n\nPlease review and let us know if you'd like to proceed.\n\n${BRAND.name} 🔧`;
    } else if (type === 'invoice') {
      const isNgst = !!job.invoice_id_nongst;
      const docName = isNgst ? 'estimate' : 'invoice';
      const invoiceNo = job.invoice_no || '';
      const amount = job.total_amount || job.grand_total || '';
      text = `Hello ${clientName},\n\nYour ${docName} *${invoiceNo}* for vehicle *${job.reg_no}* (Job: *${job.job_no}*) has been generated.\n\n🧾 View & Download your ${isNgst ? 'Estimate' : 'Invoice'} here:\n${docUrl}\n\nTotal: ₹${amount}\n\nThank you for your business!\n${BRAND.name} 🚗✨`;
    }

    const waResult = await sendWhatsAppMessage(phone, text);
    if (waResult.success) {
      res.json({ success: true, messageId: waResult.messageId });
    } else {
      res.json({
        success: false,
        error: waResult.error,
        fallbackUrl: waResult.fallbackUrl || `https://wa.me/91${phone}?text=${encodeURIComponent(text)}`
      });
    }
  } catch (err) {
    console.error('Share via WhatsApp error:', err);
    res.status(500).json({ error: 'Failed to share job card' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Autocomplete Suggestions CRUD
// ═══════════════════════════════════════════════════════════════
router.post('/suggestions/record', auth, async (req, res) => {
  try {
    const { type, text } = req.body;
    if (!type || !text || !text.trim()) {
      return res.status(400).json({ error: 'Suggestion type and text are required' });
    }
    const cleanText = text.trim();
    await db.execute(
      `INSERT INTO global_suggestions (suggestion_type, suggestion_text, usage_count)
       VALUES (?, ?, 1)
       ON DUPLICATE KEY UPDATE usage_count = usage_count + 1`,
      [type, cleanText]
    );
    res.json({ success: true });
  } catch (err) {
    console.error('Record suggestion error:', err);
    res.status(500).json({ error: 'Failed to record suggestion' });
  }
});

router.get('/suggestions/list', auth, async (req, res) => {
  try {
    const { type, q } = req.query;
    if (!type) {
      return res.status(400).json({ error: 'Suggestion type is required' });
    }
    let query = 'SELECT suggestion_text FROM global_suggestions WHERE suggestion_type = ?';
    const params = [type];
    if (q && q.trim()) {
      query += ' AND suggestion_text LIKE ?';
      params.push(`%${q.trim()}%`);
    }
    query += ' ORDER BY usage_count DESC, suggestion_text ASC LIMIT 25';
    const [rows] = await db.query(query, params);
    res.json({ data: rows.map(r => r.suggestion_text) });
  } catch (err) {
    console.error('Get suggestions error:', err);
    res.status(500).json({ error: 'Failed to fetch suggestions' });
  }
});

// ═══════════════════════════════════════════════════════════════
// Advance Payment Management Module (Task 22)
// ═══════════════════════════════════════════════════════════════

// GET /api/job-cards/advances/history - Retrieve advance logs for customer or staff
router.get('/advances/history', auth, async (req, res) => {
  try {
    const { customer_id, staff_id, job_card_id } = req.query;
    let query = 'SELECT apl.*, jc.job_no, jc.reg_no, s.full_name as staff_name, c.customer_name FROM advance_payments_log apl LEFT JOIN job_cards jc ON apl.job_card_id = jc.id LEFT JOIN staff s ON apl.staff_id = s.id LEFT JOIN customers c ON apl.customer_id = c.id WHERE 1=1';
    const params = [];
    if (customer_id) { query += ' AND apl.customer_id = ?'; params.push(customer_id); }
    if (staff_id) { query += ' AND apl.staff_id = ?'; params.push(staff_id); }
    if (job_card_id) { query += ' AND apl.job_card_id = ?'; params.push(job_card_id); }
    query += ' ORDER BY apl.created_at DESC';
    const [rows] = await db.query(query, params);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET advances history error:', err);
    res.status(500).json({ error: 'Failed to retrieve advance payments log' });
  }
});

// POST /api/job-cards/advances - Record a new advance payment (Job Card, Next Month, Salary, etc.)
router.post('/advances', auth, async (req, res) => {
  try {
    const { job_card_id, staff_id, customer_id, advance_type, amount, reason, payment_date } = req.body;
    if (!amount || parseFloat(amount) <= 0 || !advance_type) {
      return res.status(400).json({ error: 'Valid amount and advance type are required' });
    }

    const amt = parseFloat(amount);
    const dateStr = payment_date || todayLocal();

    const [result] = await db.execute(
      `INSERT INTO advance_payments_log (job_card_id, staff_id, customer_id, advance_type, amount, remaining_amount, payment_date, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [job_card_id || null, staff_id || null, customer_id || null, advance_type, amt, amt, dateStr, reason || null]
    );

    // If linked to a job card, sync with the standard advance_payments table
    if (job_card_id) {
      await db.execute(
        'INSERT INTO advance_payments (job_card_id, payment_type, amount, payment_date) VALUES (?, ?, ?, ?)',
        [job_card_id, 'cash', amt, dateStr]
      );
    }

    // Insert cash ledger entry
    let ledgerDesc = `Advance payment received (Type: ${advance_type})`;
    if (job_card_id) {
      const [jc] = await db.query('SELECT job_no FROM job_cards WHERE id = ?', [job_card_id]);
      if (jc.length > 0) ledgerDesc += ` for Job Card ${jc[0].job_no}`;
    }
    if (staff_id) {
      const [s] = await db.query('SELECT full_name FROM staff WHERE id = ?', [staff_id]);
      if (s.length > 0) ledgerDesc = `Advance payment issued to staff member ${s[0].full_name} (${advance_type})`;
    }

    await db.execute(
      'INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date) VALUES (?, ?, ?, ?, ?)',
      [staff_id ? 'out' : 'in', amt, 'Advance Payment', ledgerDesc, dateStr + ' 00:00:00']
    );

    res.status(201).json({ id: result.insertId, message: 'Advance payment recorded successfully' });
  } catch (err) {
    console.error('POST advances error:', err);
    res.status(500).json({ error: 'Failed to record advance payment' });
  }
});

// PUT /api/job-cards/advances/:id - Adjust remaining balance / settle an advance log
router.put('/advances/:id', auth, async (req, res) => {
  try {
    const { remaining_amount, reason } = req.body;
    if (remaining_amount === undefined) {
      return res.status(400).json({ error: 'remaining_amount is required' });
    }
    await db.execute(
      'UPDATE advance_payments_log SET remaining_amount = ?, reason = COALESCE(?, reason) WHERE id = ?',
      [parseFloat(remaining_amount), reason || null, req.params.id]
    );
    res.json({ message: 'Advance payment log updated successfully' });
  } catch (err) {
    console.error('PUT /advances/:id error:', err);
    res.status(500).json({ error: 'Failed to update advance payment log' });
  }
});

module.exports = router;
module.exports.renderInvoiceHtml = renderInvoiceHtml;

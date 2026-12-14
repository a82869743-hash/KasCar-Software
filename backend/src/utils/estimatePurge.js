/**
 * Estimate kill switch — permanently removes ALL estimate business, end to end,
 * while leaving GST invoice ("billing") business untouched.
 *
 * Removed:
 *  - every standalone estimate (+ line items, audit log, history vault, job mappings)
 *  - every non-GST (estimate) invoice
 *  - estimate job cards: job cards billed as estimate / with a non-GST invoice and NO GST invoice,
 *    together with every child row that points at them (services, payments, concerns, media, ...)
 *  - customer payments for those estimates / estimate job cards
 *  - cash ledger "Customer Payment" / "Advance Payment" rows for those documents
 *  - staff ledger rows for those payments
 *
 * Kept: GST invoices and their job cards/payments, customers, vehicles, staff, parts, settings.
 * For a job card that has BOTH a GST invoice and a non-GST invoice, only the non-GST invoice
 * and the ledger rows naming that non-GST invoice number are removed.
 *
 * Ledger rows are matched by exact document-number tokens in the description
 * (so JC-1 never matches JC-10), and by cash_ledger_id / payment links where they exist.
 */

const LEDGER_CATEGORIES = ['Customer Payment', 'Advance Payment'];
// Rows kept but unlinked from a removed job card: stock really moved (deleting the log
// would break the stock history), and an enquiry and its calls belong to the customer.
const UNLINK_TABLES = ['stock_movements', 'crm_leads', 'crm_followups'];

const tokens = (text) => String(text || '').split(/[\s(),:;]+/).filter(Boolean);
const mentionsAny = (text, set) => tokens(text).some(t => set.has(t));
const inList = (ids) => (ids.length ? ids : [-1]);

async function tableColumns(conn) {
  const [rows] = await conn.query(
    'SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()'
  );
  const map = {};
  for (const r of rows) (map[r.t] = map[r.t] || new Set()).add(r.c);
  return map;
}

/**
 * Collects exactly what would be deleted. Read-only.
 */
async function planEstimatePurge(conn) {
  const cols = await tableColumns(conn);
  const has = (t, c) => !!(cols[t] && (!c || cols[t].has(c)));

  const [gstRows] = await conn.query('SELECT DISTINCT job_card_id FROM invoices WHERE job_card_id IS NOT NULL');
  const gstJobIds = new Set(gstRows.map(r => r.job_card_id));

  const [ngst] = has('invoices_non_gst')
    ? await conn.query('SELECT id, job_card_id, invoice_no FROM invoices_non_gst')
    : [[]];
  const ngstJobIds = new Set(ngst.map(r => r.job_card_id).filter(Boolean));

  const [jobs] = await conn.query('SELECT id, job_no, bill_mode FROM job_cards');
  const estimateJobs = jobs.filter(j => (j.bill_mode === 'estimate' || ngstJobIds.has(j.id)) && !gstJobIds.has(j.id));
  const mixedJobs = jobs.filter(j => ngstJobIds.has(j.id) && gstJobIds.has(j.id));
  const estimateJobIds = estimateJobs.map(j => j.id);

  const [estimates] = has('estimates') ? await conn.query('SELECT id, estimate_no FROM estimates') : [[]];
  const estimateIds = estimates.map(e => e.id);

  // Every estimate number ever issued (incl. ones already archived into the vault)
  const docNos = new Set();
  estimates.forEach(e => e.estimate_no && docNos.add(e.estimate_no));
  if (has('estimate_history_vault', 'estimate_no')) {
    const [v] = await conn.query('SELECT DISTINCT estimate_no FROM estimate_history_vault WHERE estimate_no IS NOT NULL');
    v.forEach(r => docNos.add(r.estimate_no));
  }
  estimateJobs.forEach(j => j.job_no && docNos.add(j.job_no));
  ngst.forEach(n => n.invoice_no && docNos.add(n.invoice_no));
  estimateIds.forEach(id => docNos.add(`#${id}`)); // fallback label used when an estimate had no number

  const [payments] = await conn.query(
    'SELECT id FROM customer_payments WHERE estimate_id IS NOT NULL OR job_card_id IN (?)',
    [inList(estimateJobIds)]
  );
  const paymentIds = payments.map(p => p.id);

  const [cashRows] = await conn.query(
    "SELECT id, description FROM cash_ledger WHERE category IN (?) AND entry_type = 'in'",
    [LEDGER_CATEGORIES]
  );
  const cashIds = cashRows.filter(r => mentionsAny(r.description, docNos)).map(r => r.id);
  const cashIdSet = new Set(cashIds);

  let staffLedgerIds = [];
  if (has('staff_ledger')) {
    const sl = cols.staff_ledger;
    const fields = ['id', 'description', ...['cash_ledger_id', 'estimate_id', 'job_card_id', 'payment_id'].filter(c => sl.has(c))];
    const [rows] = await conn.query(`SELECT ${fields.join(', ')} FROM staff_ledger`);
    const est = new Set(estimateIds), job = new Set(estimateJobIds), pay = new Set(paymentIds);
    staffLedgerIds = rows.filter(r =>
      (r.cash_ledger_id && cashIdSet.has(r.cash_ledger_id)) ||
      (r.estimate_id && est.has(r.estimate_id)) ||
      (r.job_card_id && job.has(r.job_card_id)) ||
      (r.payment_id && pay.has(r.payment_id)) ||
      mentionsAny(r.description, docNos)
    ).map(r => r.id);
  }

  // Every other table that hangs off a job card / estimate
  const jobChildTables = Object.keys(cols).filter(t => cols[t].has('job_card_id') && !['invoices', 'job_cards', 'customer_payments', 'staff_ledger', ...UNLINK_TABLES].includes(t));
  const unlinkTables = UNLINK_TABLES.filter(t => has(t, 'job_card_id'));
  const estimateChildTables = Object.keys(cols).filter(t => cols[t].has('estimate_id') && !['customer_payments', 'staff_ledger', 'estimates'].includes(t));

  return {
    estimateIds, estimateJobIds, paymentIds, cashIds, staffLedgerIds,
    ngstIds: ngst.map(n => n.id),
    estimateJobNos: estimateJobs.map(j => j.job_no),
    mixedJobNos: mixedJobs.map(j => j.job_no),
    jobChildTables, estimateChildTables, unlinkTables,
    hasVault: has('estimate_history_vault'),
  };
}

/**
 * Runs the purge inside the caller's transaction. Returns per-table deleted counts.
 */
async function executeEstimatePurge(conn, plan) {
  const deleted = {};
  const del = async (label, sql, params) => {
    const [r] = await conn.query(sql, params);
    deleted[label] = (deleted[label] || 0) + r.affectedRows;
  };

  await del('staff_ledger', 'DELETE FROM staff_ledger WHERE id IN (?)', [inList(plan.staffLedgerIds)]);
  await del('cash_ledger', 'DELETE FROM cash_ledger WHERE id IN (?)', [inList(plan.cashIds)]);
  await del('customer_payments', 'DELETE FROM customer_payments WHERE id IN (?)', [inList(plan.paymentIds)]);
  await del('invoices_non_gst', 'DELETE FROM invoices_non_gst WHERE id IN (?)', [inList(plan.ngstIds)]);

  // Only rows that belong to an estimate: some tables (e.g. the cancelled-payments log) also hold
  // rows for GST jobs with no estimate, and those must stay.
  for (const t of plan.estimateChildTables) {
    await del(t, `DELETE FROM \`${t}\` WHERE estimate_id IS NOT NULL`);
  }
  await del('estimates', 'DELETE FROM estimates');

  for (const t of plan.unlinkTables || []) {
    const [r] = await conn.query(`UPDATE \`${t}\` SET job_card_id = NULL WHERE job_card_id IN (?)`, [inList(plan.estimateJobIds)]);
    if (r.affectedRows) deleted[`${t} (unlinked)`] = r.affectedRows;
  }
  for (const t of plan.jobChildTables) {
    await del(t, `DELETE FROM \`${t}\` WHERE job_card_id IN (?)`, [inList(plan.estimateJobIds)]);
  }
  await del('job_cards', 'DELETE FROM job_cards WHERE id IN (?)', [inList(plan.estimateJobIds)]);

  return deleted;
}

module.exports = { planEstimatePurge, executeEstimatePurge };

/**
 * Express handler shared by the Job Cards "Delete" and Estimate Jobs "Killswitch" buttons.
 * 1) full backup to disk (aborts if it fails)  2) purge in one transaction  3) log + manifest
 */
const CONFIRM_WORD = 'DELETE ALL ESTIMATES';

async function estimateKillSwitchHandler(req, res) {
  // Wipes every estimate: the page must send the confirmation word, so a stray or replayed request does nothing
  if (String(req.body?.confirm || '') !== CONFIRM_WORD) {
    return res.status(400).json({ error: `Confirmation missing: send confirm = "${CONFIRM_WORD}"`, code: 'confirm_required' });
  }
  const db = require('../config/db');
  const fs = require('fs');
  const path = require('path');
  const { createFullBackup, BACKUP_DIR } = require('./sqlBackup');
  const who = req.user?.username || 'admin';

  let backup;
  try {
    backup = await createFullBackup({ label: 'before-estimate-delete', user: who });
  } catch (err) {
    console.error('Kill switch backup failed:', err);
    return res.status(500).json({ error: 'Backup failed — nothing was deleted. ' + err.message });
  }

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const plan = await planEstimatePurge(conn);
    const deleted = await executeEstimatePurge(conn, plan);
    const total = Object.entries(deleted).filter(([k]) => !k.endsWith('(unlinked)')).reduce((a, [, b]) => a + b, 0);

    try {
      await conn.execute(
        'INSERT INTO non_gst_kill_switch_log (deleted_by, deleted_by_name, records_deleted, ip_address) VALUES (?, ?, ?, ?)',
        [req.user?.id || null, who, total, req.ip || null]
      );
    } catch { /* log table missing — manifest below still records everything */ }

    await conn.commit();

    const manifest = {
      at: new Date().toISOString(), by: who, backup_file: backup.file, deleted,
      estimate_job_nos: plan.estimateJobNos, mixed_job_nos_kept: plan.mixedJobNos,
      ids: {
        estimates: plan.estimateIds, job_cards: plan.estimateJobIds, invoices_non_gst: plan.ngstIds,
        customer_payments: plan.paymentIds, cash_ledger: plan.cashIds, staff_ledger: plan.staffLedgerIds,
      },
    };
    fs.writeFileSync(path.join(BACKUP_DIR, backup.file.replace(/\.sql$/, '.deleted.json')), JSON.stringify(manifest, null, 2));

    res.json({
      message: `Deleted ${total} estimate record(s) permanently. Backup saved: ${backup.file}`,
      deleted_count: total, deleted, backup_file: backup.file,
    });
  } catch (err) {
    await conn.rollback();
    console.error('Kill switch error:', err);
    res.status(500).json({ error: 'Delete failed — nothing was deleted. ' + err.message, backup_file: backup.file });
  } finally {
    conn.release();
  }
}

module.exports.estimateKillSwitchHandler = estimateKillSwitchHandler;
module.exports.KILL_SWITCH_CONFIRM = CONFIRM_WORD;

/**
 * Customer Payments Routes
 * Feature 4: Payment management module
 */
const express = require('express');
const db = require('../config/db');
const { normMode } = require('../utils/ledger');
const auth = require('../middleware/auth');
const { todayLocal } = require('../utils/dates');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_view_payments'));

// ───── GET /api/customer-payments ─────
router.get('/', async (req, res) => {
  try {
    const { job_card_id, estimate_id, from, to, estimate_only, invoice_only } = req.query;
    let where = 'WHERE 1=1';
    const params = [];

    if (job_card_id) {
      where += ' AND (cp.job_card_id = ? OR est.job_card_id = ? OR ejm.job_card_id = ?)';
      params.push(job_card_id, job_card_id, job_card_id);
    }
    if (estimate_id) {
      where += ' AND cp.estimate_id = ?';
      params.push(estimate_id);
    }
    if (estimate_only === 'true') {
      where += ' AND (cp.estimate_id IS NOT NULL OR (cp.job_card_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM invoices WHERE job_card_id = cp.job_card_id)))';
    }
    if (invoice_only === 'true') {
      where += ' AND cp.job_card_id IS NOT NULL AND EXISTS (SELECT 1 FROM invoices WHERE job_card_id = cp.job_card_id)';
    }
    if (from) {
      where += ' AND cp.payment_date >= ?';
      params.push(from);
    }
    if (to) {
      where += ' AND cp.payment_date <= ?';
      params.push(to);
    }

    const [rows] = await db.query(
      `SELECT cp.*,
              COALESCE(cp.job_card_id, est.job_card_id, ejm.job_card_id) as resolved_job_card_id,
              COALESCE(jc.job_no, jc_est.job_no, jc_ejm.job_no) as job_no,
              est.estimate_no,
              COALESCE(inv.invoice_no, ngst.invoice_no, est.estimate_no, '—') as invoice_no,
              COALESCE(jc.reg_no, jc_est.reg_no, jc_ejm.reg_no, est.reg_no) as reg_no,
              COALESCE(jc.car_name, jc_est.car_name, jc_ejm.car_name, est.car_name) as car_name,
              COALESCE(jc.owner_name, jc_est.owner_name, jc_ejm.owner_name, est.customer_name) as owner_name,
              st.full_name as staff_name,
              au.full_name as created_by_name
       FROM customer_payments cp
       LEFT JOIN job_cards jc ON cp.job_card_id = jc.id
       LEFT JOIN estimates est ON cp.estimate_id = est.id
       LEFT JOIN job_cards jc_est ON est.job_card_id = jc_est.id
       LEFT JOIN estimate_job_mapping ejm ON ejm.estimate_id = est.id
       LEFT JOIN job_cards jc_ejm ON ejm.job_card_id = jc_ejm.id
       LEFT JOIN invoices inv ON inv.job_card_id = COALESCE(cp.job_card_id, est.job_card_id, ejm.job_card_id)
       LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = COALESCE(cp.job_card_id, est.job_card_id, ejm.job_card_id) AND ngst.deleted_at IS NULL
       LEFT JOIN staff st ON cp.staff_id = st.id
       LEFT JOIN admin_users au ON cp.created_by = au.id
       ${where}
       ORDER BY cp.created_at DESC`,
      params
    );

    const data = rows.map(r => ({
      ...r,
      job_card_id: r.resolved_job_card_id || r.job_card_id || null
    }));

    res.json({ data });
  } catch (err) {
    console.error('GET /customer-payments error:', err);
    res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// ───── GET /api/customer-payments/summary/estimate/:estimateId ─────
router.get('/summary/estimate/:estimateId', async (req, res) => {
  try {
    const estId = req.params.estimateId;
    const [estRows] = await db.query(
      'SELECT total_amount FROM estimates WHERE id = ?',
      [estId]
    );
    if (estRows.length === 0) return res.status(404).json({ error: 'Estimate not found' });
    const totalBill = parseFloat(estRows[0].total_amount || 0);

    // Get payments
    const [payments] = await db.query(
      'SELECT COALESCE(SUM(amount), 0) as total FROM customer_payments WHERE estimate_id = ?',
      [estId]
    );

    const totalPaid = parseFloat(payments[0].total);
    const outstanding = totalBill - totalPaid;

    // Get payment history
    const [history] = await db.query(
      `SELECT cp.*, au.full_name as created_by_name
       FROM customer_payments cp
       LEFT JOIN admin_users au ON cp.created_by = au.id
       WHERE cp.estimate_id = ?
       ORDER BY cp.payment_date DESC`,
      [estId]
    );

    res.json({
      total_bill: totalBill,
      advance_paid: 0,
      payments_made: totalPaid,
      total_paid: totalPaid,
      outstanding: outstanding > 0 ? outstanding : 0,
      is_settled: outstanding <= 0,
      history
    });
  } catch (err) {
    console.error('GET /customer-payments/summary/estimate error:', err);
    res.status(500).json({ error: 'Failed to fetch estimate payment summary' });
  }
});

// ───── GET /api/customer-payments/summary/:jobCardId ─────
router.get('/summary/:jobCardId', async (req, res) => {
  try {
    const jobId = req.params.jobCardId;

    // Get total bill amount
    const [jobRows] = await db.query(
      `SELECT jc.final_amount, inv.total_amount as invoice_total, COALESCE(est.total_amount, est.subtotal) as estimate_total,
              ngst.total_amount as non_gst_total
       FROM job_cards jc
       LEFT JOIN invoices inv ON inv.job_card_id = jc.id
       LEFT JOIN estimates est ON est.job_card_id = jc.id
       LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = jc.id AND ngst.deleted_at IS NULL
       WHERE jc.id = ?`,
      [jobId]
    );
    if (jobRows.length === 0) return res.status(404).json({ error: 'Job card not found' });

    const job = jobRows[0];
    const totalBill = parseFloat(job.invoice_total || job.non_gst_total || job.estimate_total || job.final_amount || 0);

    // Get advance payments
    const [advances] = await db.query(
      'SELECT COALESCE(SUM(amount), 0) as total FROM advance_payments WHERE job_card_id = ?',
      [jobId]
    );

    // Get customer payments
    const [payments] = await db.query(
      'SELECT COALESCE(SUM(amount), 0) as total FROM customer_payments WHERE job_card_id = ?',
      [jobId]
    );

    const totalPaid = parseFloat(advances[0].total) + parseFloat(payments[0].total);
    const outstanding = totalBill - totalPaid;

    // Get payment history
    const [history] = await db.query(
      `SELECT cp.*, au.full_name as created_by_name
       FROM customer_payments cp
       LEFT JOIN admin_users au ON cp.created_by = au.id
       WHERE cp.job_card_id = ?
       ORDER BY cp.payment_date DESC`,
      [jobId]
    );

    res.json({
      total_bill: totalBill,
      advance_paid: parseFloat(advances[0].total),
      payments_made: parseFloat(payments[0].total),
      total_paid: totalPaid,
      outstanding: outstanding > 0 ? outstanding : 0,
      is_settled: outstanding <= 0,
      history
    });
  } catch (err) {
    console.error('GET /customer-payments/summary error:', err);
    res.status(500).json({ error: 'Failed to fetch payment summary' });
  }
});

// Ensure staff_id column exists in customer_payments table
(async () => {
  try {
    await db.query("ALTER TABLE customer_payments ADD COLUMN staff_id INT UNSIGNED NULL AFTER estimate_id");
  } catch {
    // Column already exists
  }
})();

// What is still due on a bill. Returns null when there is no bill to check against yet.
async function billOutstanding(job_card_id, estimate_id) {
  if (job_card_id) {
    const [rows] = await db.query(
      `SELECT jc.final_amount,
              (SELECT total_amount FROM invoices WHERE job_card_id = jc.id ORDER BY id DESC LIMIT 1) AS invoice_total,
              (SELECT total_amount FROM invoices_non_gst WHERE job_card_id = jc.id AND deleted_at IS NULL ORDER BY id DESC LIMIT 1) AS non_gst_total,
              (SELECT COALESCE(total_amount, subtotal) FROM estimates WHERE job_card_id = jc.id ORDER BY id DESC LIMIT 1) AS estimate_total
       FROM job_cards jc WHERE jc.id = ?`, [job_card_id]);
    if (!rows.length) return null;
    const j = rows[0];
    const bill = Number(j.invoice_total || j.non_gst_total || j.estimate_total || j.final_amount || 0);
    if (!(bill > 0)) return null;
    const [[adv]] = await db.query('SELECT COALESCE(SUM(amount),0) t FROM advance_payments WHERE job_card_id = ?', [job_card_id]);
    const [[pay]] = await db.query('SELECT COALESCE(SUM(amount),0) t FROM customer_payments WHERE job_card_id = ?', [job_card_id]);
    return Math.round((bill - Number(adv.t) - Number(pay.t)) * 100) / 100;
  }
  const [rows] = await db.query('SELECT total_amount FROM estimates WHERE id = ?', [estimate_id]);
  if (!rows.length) return null;
  const bill = Number(rows[0].total_amount || 0);
  if (!(bill > 0)) return null;
  const [[pay]] = await db.query('SELECT COALESCE(SUM(amount),0) t FROM customer_payments WHERE estimate_id = ?', [estimate_id]);
  return Math.round((bill - Number(pay.t)) * 100) / 100;
}

// ───── POST /api/customer-payments ─────
router.post('/', async (req, res) => {
  try {
    const { job_card_id, estimate_id, staff_id, amount, payment_mode, transaction_id, payment_date, remarks } = req.body;

    if (!job_card_id && !estimate_id) {
      return res.status(400).json({ error: 'Job card ID or Estimate ID is required' });
    }
    if (!amount || !payment_mode) {
      return res.status(400).json({ error: 'Amount and payment mode are required' });
    }
    if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
      return res.status(400).json({ error: 'Amount must be a number greater than zero' });
    }

    const validModes = ['cash', 'upi', 'card', 'bank_transfer', 'discount'];
    if (!validModes.includes(payment_mode)) {
      return res.status(400).json({ error: 'Invalid payment mode' });
    }

    const pDate = payment_date || todayLocal();

    // Duplicate check (prevent rapid double submission within 10 seconds)
    const [recentDup] = await db.query(
      `SELECT id FROM customer_payments 
       WHERE (job_card_id <=> ? AND estimate_id <=> ?) 
         AND amount = ? AND payment_mode = ? AND payment_date = ?
         AND created_at >= NOW() - INTERVAL 10 SECOND`,
      [job_card_id || null, estimate_id || null, amount, payment_mode, pDate]
    );
    if (recentDup.length > 0) {
      return res.status(200).json({ id: recentDup[0].id, message: 'Payment already recorded recently' });
    }

    // Never take more than is due on the bill
    const due = await billOutstanding(job_card_id, estimate_id);
    if (due !== null && Number(amount) > due + 0.009) {
      const fmt = (n) => '\u20b9' + Math.max(0, n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
      return res.status(400).json({
        code: 'overpayment',
        outstanding: Math.max(0, due),
        error: due <= 0
          ? 'This bill is already fully paid.'
          : `Only ${fmt(due)} is due on this bill. You entered ${fmt(Number(amount))}.`
      });
    }

    const [result] = await db.execute(
      `INSERT INTO customer_payments (job_card_id, estimate_id, staff_id, amount, payment_mode, transaction_id, payment_date, remarks, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        job_card_id || null,
        estimate_id || null,
        staff_id ? parseInt(staff_id) : null,
        amount, payment_mode,
        transaction_id || null,
        pDate,
        remarks || null,
        req.user.id
      ]
    );

    // Record in cash ledger (skip for discount type write-offs)
    let docNo = '';
    let regNo = '';
    if (payment_mode !== 'discount') {
      try {
        let desc = '';
        if (job_card_id) {
          const [jobRows] = await db.query('SELECT job_no, reg_no FROM job_cards WHERE id = ?', [job_card_id]);
          if (jobRows.length > 0) {
            docNo = jobRows[0].job_no;
            regNo = jobRows[0].reg_no;
          } else {
            docNo = `#${job_card_id}`;
          }
          desc = `Payment received for Job Card ${docNo} (Mode: ${payment_mode})`;
        } else {
          const [estRows] = await db.query('SELECT estimate_no, reg_no FROM estimates WHERE id = ?', [estimate_id]);
          if (estRows.length > 0) {
            docNo = estRows[0].estimate_no;
            regNo = estRows[0].reg_no;
          } else {
            docNo = `#${estimate_id}`;
          }
          desc = `Payment received for Estimate ${docNo} (Mode: ${payment_mode})`;
        }

        await db.execute(
          `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode, source)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            'in',
            parseFloat(amount),
            'Customer Payment',
            desc,
            (payment_date || todayLocal()) + ' 00:00:00',
            normMode(payment_mode),
            `cp:${result.insertId}`
          ]
        );
      } catch (e) {
        console.error('Failed to log customer payment to cash ledger:', e.message);
      }
    }

    // Auto-sync entry to Staff Ledger if staff_id is specified
    if (staff_id && payment_mode !== 'discount') {
      try {
        const [staffRows] = await db.query('SELECT full_name FROM staff WHERE id = ?', [staff_id]);
        if (staffRows.length > 0) {
          const staffName = staffRows[0].full_name;
          const pDate = payment_date || todayLocal();
          const ledgerDesc = `Payment collected for ${docNo ? docNo : 'Job Card / Estimate'} (Mode: ${payment_mode})`;

          await db.execute(
            `INSERT INTO staff_ledger (staff_id, staff_name, entry_date, veh_no, description, credit_amount, debit_amount, is_cash_ledger_synced, payment_id)
             VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?)`,
            [
              parseInt(staff_id),
              staffName,
              pDate,
              regNo || null,
              ledgerDesc,
              parseFloat(amount),
              result.insertId
            ]
          );
        }
      } catch (e) {
        console.error('Failed to sync payment to staff ledger:', e.message);
      }
    }

    // Auto-sync payment mode & status across invoices_non_gst, invoices, and job_cards
    try {
      const targetJcId = job_card_id || null;
      let effectiveJcId = targetJcId;

      if (!effectiveJcId && estimate_id) {
        const [mapRows] = await db.query(
          `SELECT job_card_id FROM estimates WHERE id = ? AND job_card_id IS NOT NULL
           UNION
           SELECT job_card_id FROM estimate_job_mapping WHERE estimate_id = ?
           LIMIT 1`,
          [estimate_id, estimate_id]
        );
        if (mapRows.length > 0 && mapRows[0].job_card_id) {
          effectiveJcId = mapRows[0].job_card_id;
        }
      }

      if (effectiveJcId) {
        const [ngstRows] = await db.query('SELECT id, total_amount, payment_status, payment_mode FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL', [effectiveJcId]);
        const [invRows] = await db.query('SELECT id, total_amount, payment_status, payment_mode FROM invoices WHERE job_card_id = ?', [effectiveJcId]);
        const [jobRows] = await db.query('SELECT id, final_amount, payment_mode FROM job_cards WHERE id = ?', [effectiveJcId]);

        const totalBilled = parseFloat(
          (invRows[0]?.total_amount) ||
          (ngstRows[0]?.total_amount) ||
          (jobRows[0]?.final_amount) || 0
        );

        const [advRows] = await db.query('SELECT COALESCE(SUM(amount), 0) as total FROM advance_payments WHERE job_card_id = ?', [effectiveJcId]);
        const [cpRows] = await db.query('SELECT COALESCE(SUM(amount), 0) as total FROM customer_payments WHERE job_card_id = ?', [effectiveJcId]);
        const totalPaid = parseFloat(advRows[0].total) + parseFloat(cpRows[0].total);
        const isFullyPaid = totalBilled > 0 && totalPaid >= (totalBilled - 0.5);

        const effectiveMode = (payment_mode !== 'discount') ? payment_mode : (ngstRows[0]?.payment_mode && ngstRows[0]?.payment_mode !== 'pending' ? ngstRows[0]?.payment_mode : 'cash');

        if (ngstRows.length > 0) {
          await db.execute(
            `UPDATE invoices_non_gst 
             SET payment_mode = ?, 
                 payment_status = CASE WHEN ? = 1 THEN 'approved' ELSE payment_status END 
             WHERE job_card_id = ? AND deleted_at IS NULL`,
            [effectiveMode, isFullyPaid ? 1 : 0, effectiveJcId]
          );
        }

        if (invRows.length > 0) {
          await db.execute(
            `UPDATE invoices 
             SET payment_mode = ?, 
                 payment_status = CASE WHEN ? = 1 THEN 'approved' ELSE payment_status END 
             WHERE job_card_id = ?`,
            [effectiveMode, isFullyPaid ? 1 : 0, effectiveJcId]
          );
        }

        await db.execute(
          `UPDATE job_cards SET payment_mode = ? WHERE id = ?`,
          [effectiveMode, effectiveJcId]
        );
      }

      if (estimate_id) {
        await db.execute(
          `UPDATE estimates SET payment_mode = ? WHERE id = ?`,
          [payment_mode, estimate_id]
        );
      }
    } catch (syncErr) {
      console.error('Failed to sync payment status to job card / invoice:', syncErr.message);
    }

    res.status(201).json({ id: result.insertId, message: 'Payment recorded' });
  } catch (err) {
    console.error('POST /customer-payments error:', err);
    res.status(500).json({ error: 'Failed to record payment' });
  }
});

// ───── GET /api/customer-payments/outstanding ─────
router.get('/outstanding', async (req, res) => {
  try {
    const { estimate_only, invoice_only } = req.query;

    let subquery1 = `
      SELECT jc.id as job_card_id, NULL as estimate_id, jc.job_no as doc_no, jc.reg_no, jc.car_name, jc.owner_name,
             COALESCE(inv.total_amount, ngst.total_amount, est.total_amount, est.subtotal, jc.final_amount) as total_billed,
             COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = jc.id), 0) +
             COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = jc.id), 0) as total_paid,
             CASE WHEN inv.id IS NOT NULL THEN 'GST Invoice' ELSE 'Estimate Invoice' END as type
      FROM job_cards jc
      LEFT JOIN invoices inv ON inv.job_card_id = jc.id
      LEFT JOIN estimates est ON est.job_card_id = jc.id
      LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = jc.id AND ngst.deleted_at IS NULL
      WHERE (inv.id IS NOT NULL OR est.id IS NOT NULL OR ngst.id IS NOT NULL OR jc.final_amount > 0)
        AND jc.is_deleted = 0 AND jc.status <> 'cancelled'
    `;

    let subquery2 = `
      SELECT COALESCE(e.job_card_id, ejm.job_card_id) as job_card_id, e.id as estimate_id, e.estimate_no as doc_no, e.reg_no, e.car_name, e.customer_name as owner_name,
             e.total_amount as total_billed,
             COALESCE((SELECT SUM(amount) FROM customer_payments WHERE estimate_id = e.id), 0) as total_paid,
             'Standalone Estimate' as type
      FROM estimates e
      LEFT JOIN estimate_job_mapping ejm ON ejm.estimate_id = e.id
      WHERE e.job_card_id IS NULL AND ejm.id IS NULL
    `;

    if (invoice_only === 'true') {
      // ONLY GST Invoices
      subquery1 = `
        SELECT jc.id as job_card_id, NULL as estimate_id, jc.job_no as doc_no, jc.reg_no, jc.car_name, jc.owner_name,
               inv.total_amount as total_billed,
               COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = jc.id), 0) +
               COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = jc.id), 0) as total_paid,
               'GST Invoice' as type
        FROM job_cards jc
        JOIN invoices inv ON inv.job_card_id = jc.id
        WHERE jc.is_deleted = 0 AND jc.status <> 'cancelled'
      `;
      subquery2 = null;
    } else if (estimate_only === 'true') {
      // ONLY Estimate Invoices (from job cards)
      subquery1 = `
        SELECT jc.id as job_card_id, NULL as estimate_id, jc.job_no as doc_no, jc.reg_no, jc.car_name, jc.owner_name,
               COALESCE(ngst.total_amount, est.total_amount, est.subtotal, jc.final_amount) as total_billed,
               COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = jc.id), 0) +
               COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = jc.id), 0) as total_paid,
               'Estimate Invoice' as type
        FROM job_cards jc
        LEFT JOIN estimates est ON est.job_card_id = jc.id
        LEFT JOIN invoices_non_gst ngst ON ngst.job_card_id = jc.id AND ngst.deleted_at IS NULL
        WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE job_card_id = jc.id)
          AND (est.id IS NOT NULL OR ngst.id IS NOT NULL OR jc.final_amount > 0)
          AND jc.is_deleted = 0 AND jc.status <> 'cancelled'
      `;
    }

    let query = '';
    if (subquery1 && subquery2) {
      query = `
        SELECT * FROM (
          ${subquery1}
          UNION ALL
          ${subquery2}
        ) as outstanding_payments
        WHERE (total_billed - total_paid) > 0
        ORDER BY total_billed - total_paid DESC
      `;
    } else if (subquery1) {
      query = `
        SELECT * FROM (
          ${subquery1}
        ) as outstanding_payments
        WHERE (total_billed - total_paid) > 0
        ORDER BY total_billed - total_paid DESC
      `;
    } else if (subquery2) {
      query = `
        SELECT * FROM (
          ${subquery2}
        ) as outstanding_payments
        WHERE (total_billed - total_paid) > 0
        ORDER BY total_billed - total_paid DESC
      `;
    }

    const [rows] = await db.query(query);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /customer-payments/outstanding error:', err);
    res.status(500).json({ error: 'Failed to fetch outstanding payments' });
  }
});

// ───── PATCH /api/customer-payments/approve-invoice ─────
router.patch('/approve-invoice', async (req, res) => {
  try {
    const { job_card_id, invoice_type = 'gst' } = req.body;
    if (!job_card_id) return res.status(400).json({ error: 'job_card_id is required' });

    let invoice = null;
    if (invoice_type === 'non_gst') {
      const [rows] = await db.query(
        'SELECT i.*, jc.job_no FROM invoices_non_gst i LEFT JOIN job_cards jc ON i.job_card_id = jc.id WHERE i.job_card_id = ? AND i.deleted_at IS NULL',
        [job_card_id]
      );
      if (rows.length > 0) invoice = rows[0];
      await db.execute(
        `UPDATE invoices_non_gst 
         SET payment_status = 'approved',
             payment_mode = CASE WHEN payment_mode = 'pending' OR payment_mode IS NULL OR payment_mode = '' THEN 'cash' ELSE payment_mode END
         WHERE job_card_id = ? AND deleted_at IS NULL`,
        [job_card_id]
      );
      await db.execute(
        `UPDATE job_cards 
         SET payment_mode = CASE WHEN payment_mode = 'pending' OR payment_mode IS NULL OR payment_mode = '' THEN 'cash' ELSE payment_mode END
         WHERE id = ?`,
        [job_card_id]
      );
    } else {
      const [rows] = await db.query(
        'SELECT i.*, jc.job_no FROM invoices i LEFT JOIN job_cards jc ON i.job_card_id = jc.id WHERE i.job_card_id = ?',
        [job_card_id]
      );
      if (rows.length > 0) invoice = rows[0];
      await db.execute(
        `UPDATE invoices 
         SET payment_status = 'approved',
             payment_mode = CASE WHEN payment_mode = 'pending' OR payment_mode IS NULL OR payment_mode = '' THEN 'cash' ELSE payment_mode END
         WHERE job_card_id = ?`,
        [job_card_id]
      );
      await db.execute(
        `UPDATE job_cards 
         SET payment_mode = CASE WHEN payment_mode = 'pending' OR payment_mode IS NULL OR payment_mode = '' THEN 'cash' ELSE payment_mode END
         WHERE id = ?`,
        [job_card_id]
      );
    }

    if (invoice) {
      const amount = parseFloat(invoice.total_amount || 0);
      const payMode = (invoice.payment_mode && invoice.payment_mode !== 'pending') ? invoice.payment_mode : 'cash';
      const invNo = invoice.invoice_no || '';
      const jobNo = invoice.job_no || '';

      // Record whatever is still unpaid (advances + earlier part-payments are subtracted),
      // so approving after a part-payment does not leave the balance unrecorded.
      const [[paidRow]] = await db.query(
        `SELECT COALESCE((SELECT SUM(amount) FROM customer_payments WHERE job_card_id = ?), 0) +
                COALESCE((SELECT SUM(amount) FROM advance_payments WHERE job_card_id = ?), 0) AS paid`,
        [job_card_id, job_card_id]
      );
      const balance = parseFloat((amount - parseFloat(paidRow.paid || 0)).toFixed(2));
      if (balance > 0.5) {
        const [cpIns] = await db.execute(
          `INSERT INTO customer_payments (job_card_id, amount, payment_mode, payment_date, remarks, created_by)
           VALUES (?, ?, ?, CURRENT_DATE(), ?, ?)`,
          [job_card_id, balance, payMode, `Admin approved payment for Invoice: ${invNo}`, req.user?.id || null]
        );

        await db.execute(
          `INSERT INTO cash_ledger (entry_type, amount, category, description, entry_date, payment_mode, source)
           VALUES ('in', ?, 'Customer Payment', ?, NOW(), ?, ?)`,
          [balance, `Payment received for Job Card ${jobNo} (Invoice: ${invNo}) via ${payMode}`, normMode(payMode), `cp:${cpIns.insertId}`]
        );
      }
    }

    res.json({ message: 'Payment status approved successfully' });
  } catch (err) {
    console.error('PATCH /customer-payments/approve-invoice error:', err);
    res.status(500).json({ error: 'Failed to approve payment status' });
  }
});

// ───── POST /api/customer-payments/:id/cancel ─────
// Takes a wrong payment back out. The row is kept in customer_payments_cancelled
// and removed from customer_payments, so every total stops counting it.
router.post('/:id/cancel', async (req, res) => {
  const { hasPerm } = require('../middleware/permissions');
  if (!(await hasPerm(req, 'perm_delete_invoice'))) {
    return res.status(403).json({ error: 'You do not have permission to cancel payments.' });
  }
  const reason = String(req.body?.reason || '').trim().slice(0, 500);
  if (reason.length < 3) return res.status(400).json({ error: 'Please give a reason for cancelling this payment.' });

  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query('SELECT * FROM customer_payments WHERE id = ? FOR UPDATE', [req.params.id]);
    if (!rows.length) { await conn.rollback(); return res.status(404).json({ error: 'Payment not found' }); }
    const p = rows[0];

    await conn.query(
      `INSERT INTO customer_payments_cancelled
         (payment_id, job_card_id, estimate_id, staff_id, amount, payment_mode, payment_date, transaction_id, remarks, created_by, created_at, reason, cancelled_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [p.id, p.job_card_id, p.estimate_id, p.staff_id, p.amount, p.payment_mode, p.payment_date, p.transaction_id, p.remarks, p.created_by, p.created_at, reason, req.user.id]
    );
    await conn.query('DELETE FROM customer_payments WHERE id = ?', [p.id]);

    // Cash book: the linked row, or for older payments the closest matching unlinked row
    if (p.payment_mode !== 'discount') {
      let [cl] = await conn.query("SELECT id FROM cash_ledger WHERE source = ? AND is_deleted = 0 LIMIT 1", [`cp:${p.id}`]);
      if (!cl.length) {
        const [[ref]] = await conn.query(
          `SELECT (SELECT job_no FROM job_cards WHERE id = ?) AS job_no, (SELECT estimate_no FROM estimates WHERE id = ?) AS est_no`,
          [p.job_card_id, p.estimate_id]);
        const doc = p.job_card_id ? `Job Card ${ref.job_no || '#' + p.job_card_id}` : `Estimate ${ref.est_no || '#' + p.estimate_id}`;
        [cl] = await conn.query(
          `SELECT id FROM cash_ledger
           WHERE category = 'Customer Payment' AND entry_type = 'in' AND is_deleted = 0
             AND (source IS NULL OR source = 'system') AND amount = ? AND DATE(entry_date) = ?
             AND description LIKE ?
           ORDER BY id DESC LIMIT 1`,
          [p.amount, p.payment_date, `Payment received for ${doc} %`]);
      }
      if (cl.length) {
        await conn.query('UPDATE cash_ledger SET is_deleted = 1, deleted_at = NOW(), deleted_by = ? WHERE id = ?', [req.user.id, cl[0].id]);
      }
    }

    // Staff ledger entry made when a staff member collected it
    if (p.staff_id) {
      const [sl] = await conn.query('SELECT id FROM staff_ledger WHERE payment_id = ? LIMIT 1', [p.id]);
      if (sl.length) {
        await conn.query('DELETE FROM staff_ledger WHERE id = ?', [sl[0].id]);
      } else {
        await conn.query(
          `DELETE FROM staff_ledger WHERE staff_id = ? AND payment_id IS NULL AND entry_date = ? AND credit_amount = ?
             AND description LIKE 'Payment collected for %' ORDER BY id DESC LIMIT 1`,
          [p.staff_id, p.payment_date, p.amount]);
      }
    }

    // If the bill is no longer fully paid, take it off "approved"
    let jcId = p.job_card_id;
    if (!jcId && p.estimate_id) {
      const [m] = await conn.query(
        `SELECT job_card_id FROM estimates WHERE id = ? AND job_card_id IS NOT NULL
         UNION SELECT job_card_id FROM estimate_job_mapping WHERE estimate_id = ? LIMIT 1`, [p.estimate_id, p.estimate_id]);
      jcId = m[0]?.job_card_id || null;
    }
    if (jcId) {
      const [[b]] = await conn.query(
        `SELECT COALESCE((SELECT total_amount FROM invoices WHERE job_card_id = ? ORDER BY id DESC LIMIT 1),
                         (SELECT total_amount FROM invoices_non_gst WHERE job_card_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1),
                         (SELECT final_amount FROM job_cards WHERE id = ?), 0) AS bill,
                (SELECT COALESCE(SUM(amount),0) FROM advance_payments WHERE job_card_id = ?)
              + (SELECT COALESCE(SUM(amount),0) FROM customer_payments WHERE job_card_id = ?) AS paid`,
        [jcId, jcId, jcId, jcId, jcId]);
      if (Number(b.paid) < Number(b.bill) - 0.5) {
        await conn.query("UPDATE invoices SET payment_status = 'outstanding' WHERE job_card_id = ? AND payment_status = 'approved'", [jcId]);
        await conn.query("UPDATE invoices_non_gst SET payment_status = 'outstanding' WHERE job_card_id = ? AND deleted_at IS NULL AND payment_status = 'approved'", [jcId]);
      }
    }

    await conn.commit();
    res.json({ message: 'Payment cancelled' });
  } catch (err) {
    await conn.rollback().catch(() => {});
    console.error('POST /customer-payments/:id/cancel error:', err);
    res.status(500).json({ error: 'Failed to cancel payment' });
  } finally {
    conn.release();
  }
});

// ───── GET /api/customer-payments/cancelled ─────
router.get('/cancelled', async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.*, jc.job_no, jc.reg_no, e.estimate_no, au.full_name AS cancelled_by_name
       FROM customer_payments_cancelled c
       LEFT JOIN job_cards jc ON jc.id = c.job_card_id
       LEFT JOIN estimates e ON e.id = c.estimate_id
       LEFT JOIN admin_users au ON au.id = c.cancelled_by
       ORDER BY c.cancelled_at DESC LIMIT 500`);
    res.json({ data: rows });
  } catch (err) {
    console.error('GET /customer-payments/cancelled error:', err);
    res.status(500).json({ error: 'Failed to fetch cancelled payments' });
  }
});

module.exports = router;

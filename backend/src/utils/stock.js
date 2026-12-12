// Every stock change goes through here, so each part has a full history:
// stock in from suppliers, parts used on jobs, counter sales and manual corrections.

/**
 * Change a part's stock and log it. `qty` is signed (+ in, − out).
 * `conn` may be the pool or a transaction connection. Returns the new balance.
 */
async function moveStock(conn, { partId, qty, type, unitCost = null, vendorId = null, vendorBillId = null, billNo = null, jobCardId = null, note = null, userId = null }) {
  const q = Math.round(Number(qty) * 100) / 100;
  if (!q) return null;
  await conn.execute('UPDATE parts SET stock_qty = stock_qty + ? WHERE id = ?', [q, partId]);
  const [[p]] = await conn.query('SELECT stock_qty FROM parts WHERE id = ?', [partId]);
  try {
    await conn.execute(
      `INSERT INTO stock_movements (part_id, move_type, qty, balance_after, unit_cost, vendor_id, vendor_bill_id, bill_no, job_card_id, note, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [partId, type, q, p ? p.stock_qty : null, unitCost, vendorId, vendorBillId, billNo, jobCardId, note, userId]
    );
  } catch (err) {
    // the stock change itself must not fail because the log table is missing
    if (err.code !== 'ER_NO_SUCH_TABLE') throw err;
  }
  return p ? Number(p.stock_qty) : null;
}

/** Parts used on a job card (by part code), when it is billed. */
async function useOnJob(conn, partCode, qty, jobCardId, userId) {
  const [[p]] = await conn.query('SELECT id FROM parts WHERE part_code = ?', [partCode]);
  if (!p) return null;
  return moveStock(conn, { partId: p.id, qty: -Math.abs(Number(qty)), type: 'job', jobCardId: Number(jobCardId) || null, userId: userId || null });
}

module.exports = { moveStock, useOnJob };

/**
 * Make the stock taken by a job match its billed part lines. Compares what the job's
 * selected part lines need with what stock movements say the job already took, and moves
 * only the difference: more parts → taken out, fewer parts → put back. Safe to call any
 * number of times, so billing twice never takes stock twice.
 *
 * opts.release: put everything back (job deleted). Jobs billed before stock history existed
 * (job_cards.stock_synced = 0) are left alone, since what they took was never logged.
 * Throws an error with code 'STOCK_SHORT' when a part does not have enough stock.
 */
async function syncJobStock(conn, jobCardId, userId, opts = {}) {
  const jobId = Number(jobCardId);
  const [[job]] = await conn.query('SELECT id, stock_synced FROM job_cards WHERE id = ?', [jobId]);
  if (!job || Number(job.stock_synced) === 0 && job.stock_synced !== null) return [];

  const need = new Map(); // part_id -> qty
  if (!opts.release) {
    const [lines] = await conn.query(
      `SELECT p.id AS part_id, SUM(s.qty) AS qty FROM job_card_services s JOIN parts p ON p.part_code = s.part_code
       WHERE s.job_card_id = ? AND s.item_type = 'part' AND s.part_code IS NOT NULL AND s.part_code <> ''
         AND (s.is_selected = 1 OR s.is_selected IS NULL)
       GROUP BY p.id`,
      [jobId]
    );
    for (const l of lines) need.set(Number(l.part_id), Number(l.qty) || 0);
  }
  const [taken] = await conn.query(
    `SELECT part_id, -SUM(qty) AS qty FROM stock_movements
     WHERE job_card_id = ? AND move_type IN ('job', 'job_return') GROUP BY part_id`,
    [jobId]
  );
  const had = new Map(taken.map((t) => [Number(t.part_id), Number(t.qty) || 0]));

  const changes = [];
  for (const partId of new Set([...need.keys(), ...had.keys()])) {
    const delta = Math.round(((need.get(partId) || 0) - (had.get(partId) || 0)) * 100) / 100;
    if (!delta) continue;
    if (delta > 0) {
      const [[p]] = await conn.query('SELECT part_name, stock_qty FROM parts WHERE id = ? FOR UPDATE', [partId]);
      if (p && Number(p.stock_qty) < delta) {
        const err = new Error(`Not enough stock for ${p.part_name}: need ${delta}, have ${Number(p.stock_qty)}`);
        err.code = 'STOCK_SHORT';
        throw err;
      }
      await moveStock(conn, { partId, qty: -delta, type: 'job', jobCardId: jobId, userId });
    } else {
      await moveStock(conn, { partId, qty: -delta, type: 'job_return', jobCardId: jobId, userId, note: opts.release ? 'Job card deleted' : 'Part removed from billed job' });
    }
    changes.push({ partId, delta });
  }
  await conn.execute('UPDATE job_cards SET stock_synced = 1 WHERE id = ?', [jobId]);
  return changes;
}

module.exports.syncJobStock = syncJobStock;

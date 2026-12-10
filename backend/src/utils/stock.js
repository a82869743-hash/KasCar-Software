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

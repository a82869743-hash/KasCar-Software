// Keeps the recorded discount of the offer on a job card in line with the job's saved lines,
// so the usage report shows what was really given even if lines change after the offer is added.
const db = require('../config/db');

async function refreshOfferDiscount(jobId, conn = db) {
  try {
    const [[r]] = await conn.query("SELECT id, line_detail FROM offer_redemptions WHERE job_card_id = ? AND status = 'applied' ORDER BY id DESC LIMIT 1", [jobId]);
    if (!r) return;
    let lines = [];
    try { lines = JSON.parse(r.line_detail || '[]'); } catch { lines = []; }
    const names = new Set(lines.map((l) => String(l.service_name || '').trim().toLowerCase()));
    const [rows] = await conn.query('SELECT service_name, qty, rate, amount, discount_pct FROM job_card_services WHERE job_card_id = ?', [jobId]);
    let disc = 0;
    for (const s of rows) {
      const pct = Number(s.discount_pct) || 0;
      if (!pct || !names.has(String(s.service_name || '').trim().toLowerCase())) continue;
      const amt = Number(s.amount) || 0;
      disc += pct < 100 ? amt / (1 - pct / 100) - amt : (Number(s.qty) || 0) * (Number(s.rate) || 0);
    }
    await conn.query('UPDATE offer_redemptions SET discount_amount = ? WHERE id = ?', [Math.round(disc * 100) / 100, r.id]);
  } catch (err) {
    if (err.code !== 'ER_NO_SUCH_TABLE') console.warn('Offer discount refresh failed:', err.message);
  }
}

module.exports = { refreshOfferDiscount };

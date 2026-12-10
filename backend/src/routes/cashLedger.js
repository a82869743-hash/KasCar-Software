const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');
const { addCashEntry, normMode, bookOf } = require('../utils/ledger');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_view_accounts'));

// ───── GET /api/cash-ledger ─────
// ?from&to&entry_type&book=cash|bank&mode=upi
router.get('/', async (req, res) => {
  try {
    const { from, to, entry_type, book, mode } = req.query;
    const conditions = ['(is_deleted IS NULL OR is_deleted = 0)'];
    const params = [];

    if (from) { conditions.push('DATE(entry_date) >= ?'); params.push(from); }
    if (to) { conditions.push('DATE(entry_date) <= ?'); params.push(to); }
    if (entry_type) { conditions.push('entry_type = ?'); params.push(entry_type); }
    if (book === 'cash') conditions.push("COALESCE(payment_mode, 'cash') = 'cash'");
    if (book === 'bank') conditions.push("COALESCE(payment_mode, 'cash') <> 'cash'");
    if (mode) { conditions.push('payment_mode = ?'); params.push(normMode(mode)); }

    const [rows] = await db.query(`SELECT * FROM cash_ledger WHERE ${conditions.join(' AND ')} ORDER BY entry_date DESC, id DESC`, params);
    res.json({ data: rows.map((r) => ({ ...r, payment_mode: r.payment_mode || 'cash', book: bookOf(r.payment_mode) })) });
  } catch (err) {
    console.error('GET /cash-ledger error:', err);
    res.status(500).json({ error: 'Failed to fetch ledger' });
  }
});

// ───── POST /api/cash-ledger ─────
router.post('/', async (req, res) => {
  try {
    const { entry_type, amount, category, description, entry_date, payment_mode } = req.body;

    if (!entry_type || !['in', 'out'].includes(entry_type)) {
      return res.status(400).json({ error: 'Entry type must be "in" or "out"' });
    }
    if (!amount || parseFloat(amount) <= 0) {
      return res.status(400).json({ error: 'Amount must be greater than 0' });
    }
    if (!description || !description.trim()) {
      return res.status(400).json({ error: 'Description is required' });
    }

    const id = await addCashEntry(db, {
      type: entry_type, amount, category: category || 'Other', description: description.trim(),
      date: entry_date, mode: payment_mode, source: 'manual',
    });
    res.status(201).json({ id, message: 'Ledger entry created' });
  } catch (err) {
    console.error('POST /cash-ledger error:', err);
    res.status(500).json({ error: 'Failed to create entry' });
  }
});

module.exports = router;

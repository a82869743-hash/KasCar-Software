const express = require('express');
const db = require('../config/db');
const auth = require('../middleware/auth');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').readOnlyForTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_customer', { writesOnly: true }));

// Helper to upsert company directory record
async function upsertCompanyRecord(data, conn = db) {
  const companyName = (data.company_name || '').trim();
  const gstin = (data.gstin || '').trim();
  const addressLine = (data.address_line || '').trim();
  const colonyStreet = (data.colony_street || '').trim();
  const city = (data.city || '').trim();
  const state = (data.state || '').trim();
  const stateCode = (data.state_code || '').trim();
  const pincode = (data.pincode || '').trim();

  // If no company name, but has gstin and address, try to use gstin as identifier or skip
  if (!companyName && !gstin) return null;

  try {
    let existing = null;
    if (companyName) {
      const [rows] = await conn.query('SELECT * FROM company_directory WHERE LOWER(company_name) = LOWER(?) LIMIT 1', [companyName]);
      if (rows.length > 0) existing = rows[0];
    }
    if (!existing && gstin) {
      const [rows] = await conn.query('SELECT * FROM company_directory WHERE LOWER(gstin) = LOWER(?) LIMIT 1', [gstin]);
      if (rows.length > 0) existing = rows[0];
    }

    if (existing) {
      const updatedGstin = gstin || existing.gstin || null;
      const updatedAddress = addressLine || existing.address_line || null;
      const updatedColony = colonyStreet || existing.colony_street || null;
      const updatedCity = city || existing.city || null;
      const updatedState = state || existing.state || null;
      const updatedStateCode = stateCode || existing.state_code || null;
      const updatedPincode = pincode || existing.pincode || null;
      const updatedName = companyName || existing.company_name;

      await conn.execute(
        `UPDATE company_directory 
         SET company_name = ?, gstin = ?, address_line = ?, colony_street = ?, city = ?, state = ?, state_code = ?, pincode = ?, usage_count = usage_count + 1, updated_at = NOW()
         WHERE id = ?`,
        [updatedName, updatedGstin, updatedAddress, updatedColony, updatedCity, updatedState, updatedStateCode, updatedPincode, existing.id]
      );
      return { id: existing.id, company_name: updatedName, gstin: updatedGstin, address_line: updatedAddress, colony_street: updatedColony, city: updatedCity, state: updatedState, state_code: updatedStateCode, pincode: updatedPincode };
    } else {
      const [result] = await conn.execute(
        `INSERT INTO company_directory (company_name, gstin, address_line, colony_street, city, state, state_code, pincode, usage_count)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        [companyName || gstin, gstin || null, addressLine || null, colonyStreet || null, city || null, state || null, stateCode || null, pincode || null]
      );
      return { id: result.insertId, company_name: companyName || gstin, gstin: gstin || null, address_line: addressLine || null, colony_street: colonyStreet || null, city: city || null, state: state || null, state_code: stateCode || null, pincode: pincode || null };
    }
  } catch (err) {
    console.error('upsertCompanyRecord error:', err);
    return null;
  }
}

// ─── GET /api/companies/search ───
// Search company directory by query matching company_name, gstin, or address
router.get('/search', async (req, res) => {
  try {
    const { q, field } = req.query;
    if (!q || q.trim().length < 1) {
      // Return top 15 most used companies if query is empty
      const [topRows] = await db.query(
        'SELECT * FROM company_directory ORDER BY usage_count DESC, updated_at DESC LIMIT 15'
      );
      return res.json({ data: topRows });
    }

    const trimmed = q.trim();
    const pattern = `%${trimmed}%`;

    let query = `
      SELECT *,
        CASE 
          WHEN LOWER(company_name) = LOWER(?) THEN 100
          WHEN LOWER(gstin) = LOWER(?) THEN 90
          WHEN LOWER(company_name) LIKE ? THEN 80
          WHEN LOWER(gstin) LIKE ? THEN 70
          WHEN LOWER(address_line) LIKE ? THEN 60
          ELSE 10
        END AS match_score
      FROM company_directory
      WHERE company_name LIKE ? OR gstin LIKE ? OR address_line LIKE ? OR colony_street LIKE ? OR city LIKE ?
      ORDER BY match_score DESC, usage_count DESC, updated_at DESC
      LIMIT 20
    `;

    const [rows] = await db.query(query, [
      trimmed, trimmed, `${trimmed}%`, `${trimmed}%`, `%${trimmed}%`,
      pattern, pattern, pattern, pattern, pattern
    ]);

    res.json({ data: rows });
  } catch (err) {
    console.error('GET /api/companies/search error:', err);
    res.status(500).json({ error: 'Failed to search company directory' });
  }
});

// ─── GET /api/companies/lookup ───
// Lookup exact company by company_name, gstin, or address
router.get('/lookup', async (req, res) => {
  try {
    const { company_name, gstin, address } = req.query;
    let row = null;

    if (company_name && company_name.trim()) {
      const [rows] = await db.query('SELECT * FROM company_directory WHERE LOWER(company_name) = LOWER(?) LIMIT 1', [company_name.trim()]);
      if (rows.length > 0) row = rows[0];
    }

    if (!row && gstin && gstin.trim()) {
      const [rows] = await db.query('SELECT * FROM company_directory WHERE LOWER(gstin) = LOWER(?) LIMIT 1', [gstin.trim()]);
      if (rows.length > 0) row = rows[0];
    }

    if (!row && address && address.trim()) {
      const [rows] = await db.query('SELECT * FROM company_directory WHERE LOWER(address_line) = LOWER(?) LIMIT 1', [address.trim()]);
      if (rows.length > 0) row = rows[0];
    }

    res.json({ data: row || null });
  } catch (err) {
    console.error('GET /api/companies/lookup error:', err);
    res.status(500).json({ error: 'Failed to lookup company' });
  }
});

// ─── POST /api/companies/record ───
// Explicitly record or update a company with all linked fields
router.post('/record', async (req, res) => {
  try {
    const { company_name, gstin, address_line, colony_street, city, state, state_code, pincode } = req.body;
    if (!company_name && !gstin) {
      return res.status(400).json({ error: 'Company name or GSTIN is required' });
    }

    const saved = await upsertCompanyRecord({
      company_name, gstin, address_line, colony_street, city, state, state_code, pincode
    });

    res.json({ success: true, data: saved });
  } catch (err) {
    console.error('POST /api/companies/record error:', err);
    res.status(500).json({ error: 'Failed to record company' });
  }
});

module.exports = router;
module.exports.upsertCompanyRecord = upsertCompanyRecord;

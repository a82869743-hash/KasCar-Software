/**
 * Data Import Routes
 * Feature 7: Database Import System
 */
const express = require('express');
const multer = require('multer');
const path = require('path');
const XLSX = require('xlsx');
const db = require('../config/db');
const auth = require('../middleware/auth');

const router = express.Router();
router.use(auth);
router.use(require('../middleware/roles').denyTechnician);
router.use(require('../middleware/permissions').requirePerm('perm_settings'));

const upload = multer({
  dest: path.join(__dirname, '../../uploads/imports/'),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (['.xlsx', '.xls', '.csv'].includes(ext)) cb(null, true);
    else cb(new Error('Only XLSX, XLS, and CSV files are supported'));
  }
});

router.post('/preview', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { type } = req.body;
    const validTypes = ['customers', 'vehicles', 'job_cards', 'service_catalog'];
    if (!type || !validTypes.includes(type)) {
      return res.status(400).json({ error: 'Valid import type required' });
    }
    const wb = XLSX.readFile(req.file.path);
    const data = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    if (!data.length) return res.status(400).json({ error: 'File is empty' });

    res.json({
      file_name: req.file.originalname,
      import_type: type,
      total_rows: data.length,
      file_columns: Object.keys(data[0]),
      preview: data.slice(0, 20),
      file_path: req.file.path
    });
  } catch (err) {
    console.error('Import preview error:', err);
    res.status(500).json({ error: 'Failed to preview import' });
  }
});

router.post('/execute', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const { type, skip_duplicates } = req.body;
    const validTypes = ['customers', 'vehicles', 'job_cards', 'service_catalog'];
    if (!type || !validTypes.includes(type)) return res.status(400).json({ error: 'Valid type required' });

    const wb = XLSX.readFile(req.file.path);
    const data = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]);
    let imported = 0, skipped = 0, errors = [];

    // Helper to resolve cell value by header aliases (case and whitespace insensitive)
    function getValueByAliases(row, aliases) {
      for (const alias of aliases) {
        if (row[alias] !== undefined) return row[alias];
        const cleanAlias = alias.toLowerCase().replace(/[^a-z0-9]/g, '');
        for (const key of Object.keys(row)) {
          const cleanKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (cleanKey === cleanAlias) {
            return row[key];
          }
        }
      }
      return undefined;
    }

    for (let i = 0; i < data.length; i++) {
      const row = data[i];
      try {
        if (type === 'customers') {
          const custName = getValueByAliases(row, ['customer_name', 'name', 'customer name', 'owner_name', 'owner name', 'contact_name', 'client_name', 'client']);
          const mobile = getValueByAliases(row, ['mobile_no', 'mobile', 'mobile_number', 'phone', 'phone_number', 'contact_no', 'contact']);
          
          if (!custName || !mobile) { 
            errors.push({ row: i+2, errors: ['customer name and mobile number are required'] }); 
            continue; 
          }
          
          const cleanMobile = mobile.toString().trim();
          if (skip_duplicates === 'true') {
            const [ex] = await db.query('SELECT id FROM customers WHERE mobile_no = ?', [cleanMobile]);
            if (ex.length) { skipped++; continue; }
          }
          
          let cType = (getValueByAliases(row, ['customer_type', 'type', 'customer type']) || 'individual').toString().toLowerCase().trim();
          if (!['individual', 'corporate', 'fleet'].includes(cType)) {
            cType = 'individual';
          }
          
          const companyName = getValueByAliases(row, ['company_name', 'company', 'company name', 'firm_name', 'firm']) || null;
          const gstin = getValueByAliases(row, ['gstin', 'gst', 'gst_no', 'gst_number', 'gst number']) || null;
          const email = getValueByAliases(row, ['email', 'email_address', 'mail']) || null;
          const city = getValueByAliases(row, ['city', 'town']) || null;
          const state = getValueByAliases(row, ['state', 'region']) || null;
          const pincode = getValueByAliases(row, ['pincode', 'pin', 'zip', 'zipcode']) || null;
          const addressLine = getValueByAliases(row, ['address', 'address_line', 'address line', 'street', 'location']) || null;

          await db.execute('INSERT INTO customers (customer_type,customer_name,company_name,gstin,mobile_no,email,city,state,pincode,address_line) VALUES (?,?,?,?,?,?,?,?,?,?)',
            [cType, custName, companyName, gstin, cleanMobile, email, city, state, pincode, addressLine]);
            
        } else if (type === 'vehicles') {
          const regNo = getValueByAliases(row, ['reg_no', 'registration_no', 'registration', 'reg number', 'vehicle_number', 'vehicle_no', 'plate_no', 'plate', 'car_number', 'car_no']);
          if (!regNo) { 
            errors.push({ row: i+2, errors: ['registration number (reg_no) is required'] }); 
            continue; 
          }
          
          const cleanReg = regNo.toString().toUpperCase().trim();
          if (skip_duplicates === 'true') {
            const [ex] = await db.query('SELECT id FROM vehicles WHERE reg_no = ?', [cleanReg]);
            if (ex.length) { skipped++; continue; }
          }
          
          const custMobile = getValueByAliases(row, ['customer_mobile', 'mobile', 'owner_mobile', 'customer_phone', 'mobile_no']);
          let custId = null;
          if (custMobile) { 
            const [c] = await db.query('SELECT id FROM customers WHERE mobile_no=? LIMIT 1', [custMobile.toString().trim()]); 
            if (c.length) custId = c[0].id; 
          }
          
          const make = getValueByAliases(row, ['make', 'brand', 'company', 'manufacturer']) || null;
          const model = getValueByAliases(row, ['model', 'vehicle_model', 'car_model']) || null;
          const year = getValueByAliases(row, ['year', 'mfg_year', 'manufacturing_year']) || null;
          
          let fuel = (getValueByAliases(row, ['fuel_type', 'fuel', 'engine_type']) || 'petrol').toString().toLowerCase().trim();
          if (!['petrol', 'diesel', 'cng', 'electric', 'hybrid'].includes(fuel)) {
            fuel = 'petrol';
          }
          
          const color = getValueByAliases(row, ['vehicle_color', 'color', 'colour']) || null;
          const variant = getValueByAliases(row, ['variant', 'version']) || null;
          const vin = getValueByAliases(row, ['vin', 'chassis_no', 'chassis_number', 'chassis']) || null;
          const engineNo = getValueByAliases(row, ['engine_no', 'engine_number', 'engine']) || null;

          await db.execute('INSERT INTO vehicles (customer_id,reg_no,make,model,year,fuel_type,vehicle_color,variant,vin,engine_no) VALUES (?,?,?,?,?,?,?,?,?,?)',
            [custId, cleanReg, make, model, year, fuel, color, variant, vin, engineNo]);
            
        } else if (type === 'service_catalog') {
          const itemName = getValueByAliases(row, ['name', 'item_name', 'service_name', 'description', 'title', 'part_name', 'labour_name']);
          if (!itemName) { 
            errors.push({ row: i+2, errors: ['item name (name) is required'] }); 
            continue; 
          }
          
          let cat = (getValueByAliases(row, ['category', 'group']) || 'general').toString().toLowerCase().trim().replace(/[^a-z0-9]/g, '_');
          const validCats = ['relevant_parts', 'all_services', 'wheel_alignment', 'wheel_balancing', 'wash_detailing', 'pms_checkup', 'tyres_services', 'general'];
          if (!validCats.includes(cat)) {
            cat = 'general';
          }
          
          let iType = (getValueByAliases(row, ['item_type', 'type', 'service_type']) || 'labour').toString().toLowerCase().trim();
          if (iType === 'service' || iType === 'labor') iType = 'labour';
          if (!['part', 'labour'].includes(iType)) {
            iType = 'labour';
          }
          
          const rate = parseFloat(getValueByAliases(row, ['rate', 'default_rate', 'price', 'amount', 'cost']) || 0);
          const partNo = getValueByAliases(row, ['part_no', 'part_number', 'part_code', 'code']) || null;
          const labourCode = getValueByAliases(row, ['labour_code', 'labour_number', 'labour_no']) || null;
          const taxPct = parseFloat(getValueByAliases(row, ['tax_pct', 'default_tax_pct', 'tax_percent', 'gst_percent', 'gst_pct', 'tax']) || 18);

          await db.execute('INSERT INTO service_catalog (item_name,category,item_type,part_no,labour_code,default_rate,default_tax_pct) VALUES (?,?,?,?,?,?,?)',
            [itemName, cat, iType, partNo, labourCode, rate, taxPct]);
        }
        imported++;
      } catch (e) { 
        errors.push({ row: i+2, errors: [e.message] }); 
      }
    }
    res.json({ message: `Import done: ${imported} imported`, imported, skipped, errors: errors.length, error_details: errors.slice(0,50) });
  } catch (err) {
    console.error('Import execute error:', err);
    res.status(500).json({ error: 'Failed to execute import' });
  }
});

module.exports = router;

const XLSX = require('xlsx');

/**
 * Creates and sends an Excel file response.
 * @param {object} res - Express response object
 * @param {string} filename - Download filename (e.g. "report.xlsx")
 * @param {Array<{sheetName: string, data: Array<object>}>} sheetsData
 */
function createExcelResponse(res, filename, sheetsData) {
  const wb = XLSX.utils.book_new();

  for (const sheet of sheetsData) {
    // MySQL sends DECIMAL columns as text ("1500.00"); make them numbers so Excel can add them up.
    // Only values with a decimal point are changed, so phone numbers and codes stay as text.
    const data = sheet.data.map((row) => {
      const out = {};
      for (const [k, v] of Object.entries(row)) out[k] = typeof v === 'string' && /^-?\d+\.\d+$/.test(v) ? Number(v) : v;
      return out;
    });
    const ws = XLSX.utils.json_to_sheet(data);

    // Auto-size columns
    const colWidths = [];
    if (data.length > 0) {
      const keys = Object.keys(data[0]);
      for (const key of keys) {
        let maxLen = key.length;
        for (const row of data) {
          const val = row[key] != null ? String(row[key]) : '';
          if (val.length > maxLen) maxLen = val.length;
        }
        colWidths.push({ wch: Math.min(maxLen + 2, 40) });
      }
      ws['!cols'] = colWidths;
    }

    XLSX.utils.book_append_sheet(wb, ws, sheet.sheetName.slice(0, 31));
  }

  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}

module.exports = { createExcelResponse };

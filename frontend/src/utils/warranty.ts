import { BRAND } from '../config/brand';

export interface Warranty {
  id: number;
  job_card_id: number;
  job_no?: string;
  reg_no: string;
  customer_name: string | null;
  customer_mobile: string | null;
  work_type: string | null;
  product_name: string | null;
  coverage: string | null;
  warranty_months: number;
  start_date: string;
  end_date: string | null;
  warranty_card_no: string | null;
  maintenance_interval_months: number;
  next_visit_date: string | null;
  km_at_next: number | null;
  visit_type: string | null;
  notes: string | null;
  wa_sent_at: string | null;
}

export const WARRANTY_PERIODS = [
  { months: 0, label: 'No warranty' },
  { months: 6, label: '6 months' },
  { months: 12, label: '1 year' },
  { months: 24, label: '2 years' },
  { months: 36, label: '3 years' },
  { months: 60, label: '5 years' },
  { months: 84, label: '7 years' },
  { months: 120, label: '10 years' },
];
export const todayYmd = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export const fmtDate = (ymd?: string | null) => {
  if (!ymd) return '—';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};
export const periodLabel = (months: number) =>
  WARRANTY_PERIODS.find(p => p.months === months)?.label || (months % 12 === 0 ? `${months / 12} years` : `${months} months`);

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** Opens a printable warranty card in a new window. */
export function printWarrantyCard(w: Warranty, carName?: string) {
  const win = window.open('', '_blank');
  if (!win) return;
  const row = (k: string, v: unknown) => (v ? `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>` : '');
  win.document.write(`<!DOCTYPE html><html><head><title>Warranty Card ${esc(w.warranty_card_no || w.job_no || '')}</title>
<style>
  body{font-family:Inter,Arial,sans-serif;color:#1c1917;margin:0;padding:32px;background:#f5f5f4}
  .card{max-width:640px;margin:auto;background:#fff;border-radius:14px;overflow:hidden;border:1px solid #e7e5e4}
  .head{background:#1c1917;color:#fff;padding:22px 26px}
  .head h1{margin:0;font-size:20px;letter-spacing:.5px}
  .head p{margin:4px 0 0;color:#d6d3d1;font-size:12px}
  .band{background:#b4532a;color:#fff;padding:10px 26px;font-weight:700;letter-spacing:2px;font-size:12px;text-transform:uppercase}
  table{width:100%;border-collapse:collapse;margin:8px 0}
  td{padding:9px 26px;border-bottom:1px solid #f5f5f4;font-size:13px}
  td:first-child{color:#78716c;width:42%}
  td:last-child{font-weight:600}
  .foot{padding:16px 26px;font-size:11px;color:#78716c}
  @media print{body{background:#fff;padding:0}.noprint{display:none}}
</style></head><body>
<div class="card">
  <div class="head"><h1>${esc(BRAND.name)}</h1><p>${esc(BRAND.address)} · ${esc(BRAND.phone)}</p></div>
  <div class="band">${w.warranty_months > 0 ? 'Warranty Certificate' : 'Maintenance Card'}</div>
  <table>
    ${row('Customer', w.customer_name)}
    ${row('Vehicle', [w.reg_no, carName].filter(Boolean).join(' · '))}
    ${row('Job card', w.job_no)}
    ${row('Work done', w.work_type)}
    ${row('Product / brand', w.product_name)}
    ${row('Coverage', w.coverage)}
    ${w.warranty_months > 0 ? row('Warranty period', `${periodLabel(w.warranty_months)}: ${fmtDate(w.start_date)} to ${fmtDate(w.end_date)}`) : ''}
    ${row('Warranty card no.', w.warranty_card_no)}
    ${w.maintenance_interval_months > 0 ? row('Maintenance', `Every ${periodLabel(w.maintenance_interval_months)}`) : ''}
    ${row('Notes', w.notes)}
  </table>
  <div class="foot">Keep this card for warranty claims. Regular maintenance visits keep the warranty valid.</div>
</div>
<p class="noprint" style="text-align:center"><button onclick="window.print()">Print / Save as PDF</button></p>
</body></html>`);
  win.document.close();
}


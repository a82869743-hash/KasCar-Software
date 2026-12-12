import { BRAND } from '../config/brand';
import { formatCurrency, getLocalDateString } from './format';

export interface StatementRow {
  job_card_id: number;
  job_no: string;
  reg_no: string;
  car_name: string | null;
  bill_no: string;
  bill_type: string;
  bill_date: string;
  work_done: string | null;
  billed: number;
  paid: number;
  balance: number;
}

export interface Statement {
  statement_no?: string;
  client: { client_key: string; customer_id: number | null; name: string; contact: string | null; mobile: string | null; gstin: string | null; billing_cycle: string };
  period: { from: string | null; to: string | null };
  rows: StatementRow[];
  previous_rows: StatementRow[];
  totals: { billed: number; paid: number; balance: number; previous_balance: number; total_due: number; all_time_due: number };
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export const fmtDay = (ymd?: string | null) => {
  if (!ymd) return '—';
  const [y, m, d] = ymd.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

/** Opens the combined statement in a new window, ready to print or save as PDF. */
export function printStatement(st: Statement, business?: { name?: string; address?: string; phone?: string; gstin?: string }) {
  const win = window.open('', '_blank');
  if (!win) return;
  const biz = { name: business?.name || BRAND.name, address: business?.address || BRAND.address, phone: business?.phone || BRAND.phone, gstin: business?.gstin || BRAND.gstin };
  const period = st.period.from || st.period.to ? `${fmtDay(st.period.from)} to ${fmtDay(st.period.to)}` : 'All bills';
  const rows = st.rows.map((r, i) => `
    <tr>
      <td>${i + 1}</td><td>${esc(fmtDay(r.bill_date))}</td>
      <td><b>${esc(r.reg_no)}</b><div class="sub">${esc(r.car_name || '')}</div></td>
      <td>${esc(r.bill_no)}<div class="sub">${esc(r.job_no)} · ${esc(r.bill_type)}</div></td>
      <td class="work">${esc(r.work_done || '—')}</td>
      <td class="n">${esc(formatCurrency(r.billed))}</td><td class="n">${esc(formatCurrency(r.paid))}</td>
      <td class="n"><b>${esc(formatCurrency(r.balance))}</b></td>
    </tr>`).join('');
  win.document.write(`<!DOCTYPE html><html><head><title>Statement ${esc(st.statement_no || '')} — ${esc(st.client.name)}</title>
<style>
  *{box-sizing:border-box} body{font-family:Inter,Arial,sans-serif;color:#1c1917;margin:0;padding:28px;font-size:12px}
  .top{display:flex;justify-content:space-between;gap:24px;border-bottom:3px solid #b4532a;padding-bottom:14px}
  h1{margin:0;font-size:20px} .muted{color:#78716c} .sub{color:#78716c;font-size:10px;margin-top:2px}
  .title{font-size:11px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:#b4532a}
  .meta{display:flex;justify-content:space-between;margin:16px 0;gap:24px}
  table{width:100%;border-collapse:collapse;margin-top:6px}
  th{background:#f5f5f4;text-align:left;font-size:10px;text-transform:uppercase;letter-spacing:1px;color:#57534e;padding:8px}
  td{padding:8px;border-bottom:1px solid #e7e5e4;vertical-align:top} td.n,th.n{text-align:right;white-space:nowrap}
  td.work{max-width:220px;color:#44403c}
  .totals{margin-left:auto;width:320px;margin-top:14px} .totals td{border:none;padding:5px 8px}
  .due td{font-size:15px;font-weight:800;border-top:2px solid #1c1917;padding-top:8px}
  .pay{margin-top:22px;padding:12px;background:#fbf5f0;border-radius:8px;font-size:11px}
  @media print{body{padding:0}.noprint{display:none}}
</style></head><body>
  <div class="top">
    <div><h1>${esc(biz.name)}</h1><div class="muted">${esc(biz.address)}</div><div class="muted">${esc(biz.phone)}${biz.gstin ? ' · GSTIN ' + esc(biz.gstin) : ''}</div></div>
    <div style="text-align:right"><div class="title">Statement of account</div>
      <div style="font-size:16px;font-weight:800;margin-top:4px">${esc(st.statement_no || 'Draft')}</div>
      <div class="muted">${esc(fmtDay(getLocalDateString()))}</div></div>
  </div>
  <div class="meta">
    <div><div class="title">Bill to</div><div style="font-size:14px;font-weight:700;margin-top:4px">${esc(st.client.name)}</div>
      ${st.client.contact && st.client.contact !== st.client.name ? `<div>${esc(st.client.contact)}</div>` : ''}
      <div class="muted">${esc(st.client.mobile || '')}${st.client.gstin ? ' · GSTIN ' + esc(st.client.gstin) : ''}</div></div>
    <div style="text-align:right"><div class="title">Period</div><div style="font-weight:700;margin-top:4px">${esc(period)}</div>
      <div class="muted">${st.rows.length} bill(s) · ${new Set(st.rows.map(r => r.reg_no)).size} vehicle(s)</div></div>
  </div>
  <table>
    <thead><tr><th>#</th><th>Date</th><th>Vehicle</th><th>Bill</th><th>Work done</th><th class="n">Amount</th><th class="n">Paid</th><th class="n">Balance</th></tr></thead>
    <tbody>${rows || '<tr><td colspan="8" class="muted">No bills in this period.</td></tr>'}</tbody>
  </table>
  <table class="totals">
    <tr><td>Billed this period</td><td class="n">${esc(formatCurrency(st.totals.billed))}</td></tr>
    <tr><td>Paid against these bills</td><td class="n">− ${esc(formatCurrency(st.totals.paid))}</td></tr>
    ${st.totals.previous_balance > 0 ? `<tr><td>Previous balance (${st.previous_rows.length} earlier bill(s))</td><td class="n">${esc(formatCurrency(st.totals.previous_balance))}</td></tr>` : ''}
    <tr class="due"><td>Total due</td><td class="n">${esc(formatCurrency(st.totals.total_due))}</td></tr>
  </table>
  <div class="pay"><b>Payment details</b> — ${[BRAND.bankName, BRAND.bankAccount && `A/c ${BRAND.bankAccount}`, BRAND.bankIfsc && `IFSC ${BRAND.bankIfsc}`, BRAND.upiId && `UPI ${BRAND.upiId}`].filter(Boolean).map((x) => esc(String(x))).join(' · ')}<br/>
    Please mention statement no. <b>${esc(st.statement_no || '')}</b> with your payment.</div>
  <p class="noprint" style="text-align:center;margin-top:20px"><button onclick="window.print()">Print / Save as PDF</button></p>
</body></html>`);
  win.document.close();
}

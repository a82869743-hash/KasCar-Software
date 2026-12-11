import { SERVER_URL } from './serverUrl';
import { numberToWordsRupees } from './numberToWords';

import { BRAND } from '../config/brand';
const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

export function fmtReceiptDate(d: string | null | undefined): string {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function printPaymentReceipt(payment: any, bizGstin?: string): void {
  const win = window.open('', '_blank');
  if (!win) return;

  const amountWords = numberToWordsRupees(payment.amount);
  const receiptNo = `GMS-PR${String(payment.id).padStart(6, '0')}`;
  // Absolute URL: the receipt is written into a blank window, where relative paths don't resolve.
  const primaryLogoUrl = new URL(`${SERVER_URL}/uploads/logo.png`, window.location.origin).href;
  const fallbackLogoUrl = primaryLogoUrl;

  win.document.write(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>Payment Receipt - ${receiptNo}</title>
        <style>
          @page { size: A5 landscape; margin: 8mm; }
          body { font-family: Arial, sans-serif; color: #0f172a; margin: 0; padding: 12px; box-sizing: border-box; background: #fff; }
          .receipt-box { border: 1.5px solid #0f172a; padding: 16px; border-radius: 4px; max-width: 820px; margin: 0 auto; }
          .top-header { display: flex; justify-content: space-between; border-bottom: 1.5px solid #0f172a; padding-bottom: 12px; }
          .logo-sec { width: 140px; display: flex; align-items: center; justify-content: flex-start; }
          .logo-sec img { max-height: 55px; width: auto; object-fit: contain; }
          .company-sec h2 { margin: 0; font-size: 20px; font-weight: 900; letter-spacing: 1px; color: #0f172a; }
          .company-sec p { margin: 3px 0 0; font-size: 10px; color: #334155; line-height: 1.3; }
          .company-sec .gstin { font-weight: 800; margin-top: 4px; font-size: 11.5px; color: #0f172a; letter-spacing: 0.5px; font-family: monospace; }
          .receipt-title-badge { font-weight: 900; font-size: 14px; margin-top: 8px; letter-spacing: 1.5px; text-decoration: underline; text-transform: uppercase; color: #0f172a; }
          .meta-sec { width: 340px; border-left: 1.5px solid #0f172a; padding-left: 12px; font-size: 11px; }
          .meta-row { display: flex; justify-content: space-between; margin-bottom: 3px; }
          .meta-label { font-weight: 700; color: #334155; }
          .meta-val { font-weight: 800; color: #0f172a; text-align: right; }
          .body-sec { padding: 16px 0; border-bottom: 1.5px solid #0f172a; font-size: 12px; }
          .line-field { display: flex; align-items: baseline; margin-bottom: 12px; }
          .line-label { font-weight: bold; color: #334155; width: 70px; shrink: 0; }
          .line-val { flex: 1; border-bottom: 1px solid #64748b; font-weight: 800; padding-left: 6px; color: #0f172a; }
          .body-row-flex { display: flex; justify-content: space-between; align-items: baseline; }
          .footer-sec { display: flex; justify-content: space-between; align-items: flex-end; padding-top: 16px; margin-top: 18px; }
          .amount-box { border-bottom: 2.5px solid #0f172a; padding-bottom: 4px; font-size: 22px; font-weight: 900; color: #0f172a; min-width: 160px; }
          .sig-box { text-align: center; font-size: 11px; font-weight: 800; color: #0f172a; min-width: 120px; }
        </style>
      </head>
      <body>
        <div class="receipt-box">
          <div class="top-header">
            <div class="logo-sec">
              <img src="${primaryLogoUrl}" alt="Logo" onError="if(this.src!=='${fallbackLogoUrl}'){this.src='${fallbackLogoUrl}';}else{this.style.display='none';this.nextElementSibling.style.display='flex';}" />
              <div style="display:none; flex-direction:column; align-items:flex-start;">
                <svg width="100" height="36" viewBox="0 0 200 60" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M10 30L40 10L30 30L60 10L45 50L10 30Z" fill="#BF6E43"/>
                  <text x="70" y="40" font-family="Arial" font-size="32" font-weight="900" fill="#0A0A0A">${esc(BRAND.name.split(' ')[0].toLowerCase())}</text>
                </svg>
              </div>
            </div>
            <div class="company-sec">
              <h2>${esc(BRAND.name.toUpperCase())}</h2>
              <p>${esc(BRAND.address)}</p>
              <div class="gstin">GSTIN: ${esc(bizGstin || BRAND.gstin)}</div>
              <div class="receipt-title-badge">PAYMENT RECEIPT</div>
            </div>
            <div class="meta-sec">
              <div class="meta-row"><span class="meta-label">Receipt No.:</span><span class="meta-val">${receiptNo}</span></div>
              <div class="meta-row"><span class="meta-label">Invoice No.:</span><span class="meta-val">${esc(payment.invoice_no || payment.estimate_no || '—')}</span></div>
              <div class="meta-row"><span class="meta-label">Date:</span><span class="meta-val">${fmtReceiptDate(payment.payment_date)}</span></div>
              <div class="meta-row"><span class="meta-label">Job Card No:</span><span class="meta-val">${esc(payment.job_no || '—')}</span></div>
              <div class="meta-row"><span class="meta-label">Vehicle No:</span><span class="meta-val">${esc(payment.reg_no || '—')}</span></div>
              <div class="meta-row"><span class="meta-label">Vehicle:</span><span class="meta-val">${esc(payment.car_name || '—')}</span></div>
            </div>
          </div>
          
          <div class="body-sec">
            <div class="line-field">
              <span class="line-label">Rupees:</span>
              <span class="line-val">${amountWords || '—'}</span>
            </div>
            <div class="body-row-flex">
              <div class="line-field" style="flex: 1; margin-right: 24px;">
                <span class="line-label">By:</span>
                <span class="line-val">${esc(payment.owner_name || 'Customer')}</span>
              </div>
              <div style="font-size: 11px; font-weight: bold; color: #334155;">
                Ref No. <span style="border-bottom: 1px solid #64748b; padding: 0 12px; font-weight: 800; color: #0f172a;">${esc(payment.transaction_id || payment.id)}</span>
                &nbsp;&nbsp;&nbsp;&nbsp;Date: <span style="border-bottom: 1px solid #64748b; padding: 0 12px; font-weight: 800; color: #0f172a;">${fmtReceiptDate(payment.payment_date)}</span>
              </div>
            </div>
          </div>

          <div class="footer-sec">
            <div class="amount-box">
              ₹ ${parseFloat(String(payment.amount)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div class="sig-box">Prepared by</div>
            <div class="sig-box">Checked by</div>
            <div class="sig-box">Receiver's signature</div>
          </div>
        </div>
        <script>window.onload = function() { window.print(); }</script>
      </body>
    </html>
  `);
  win.document.close();
}

import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import api from '../api/axios';


import { BRAND } from '../config/brand';
import { termLines } from '../utils/brand';
import IgstTaxTable from '../components/IgstTaxTable';
const TITLES: Record<string, string> = {
  estimate: 'ESTIMATE',
  proforma: 'PROFORMA INVOICE',
  tax_invoice: 'TAX INVOICE',
  work_order: 'WORK ORDER',
  gate_pass: 'GATE PASS',
};

function numberToWords(n: number): string {
  if (n === 0) return 'Zero';
  const ones = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  if (n < 20) return ones[n];
  if (n < 100) return tens[Math.floor(n / 10)] + (n % 10 ? ' ' + ones[n % 10] : '');
  if (n < 1000) return ones[Math.floor(n / 100)] + ' Hundred' + (n % 100 ? ' and ' + numberToWords(n % 100) : '');
  if (n < 100000) return numberToWords(Math.floor(n / 1000)) + ' Thousand' + (n % 1000 ? ' ' + numberToWords(n % 1000) : '');
  if (n < 10000000) return numberToWords(Math.floor(n / 100000)) + ' Lakh' + (n % 100000 ? ' ' + numberToWords(n % 100000) : '');
  return numberToWords(Math.floor(n / 10000000)) + ' Crore' + (n % 10000000 ? ' ' + numberToWords(n % 10000000) : '');
}

function fmt(val: number | string): string {
  return parseFloat(String(val)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function InvoiceTemplate() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const printType = searchParams.get('type') || 'proforma';

  const [job, setJob] = useState<any>(null);
  const [services, setServices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [businessInfo, setBusinessInfo] = useState<{name: string; gstin: string; phone: string; email: string; address: string}>({
    name: BRAND.name, gstin: BRAND.gstin, phone: BRAND.phone, email: BRAND.email, address: BRAND.address
  });

  useEffect(() => {
    const fetchData = async () => {
      try {
        const [jobRes, settingsRes] = await Promise.all([
          api.get(`/job-cards/${id}`),
          api.get('/settings').catch(() => ({ data: { data: [] } })),
        ]);
        const data = jobRes.data;
        setJob(data);
        let svcList = data.services || [];
        if (printType === 'tax_invoice' && data.job_category && parseFloat(data.job_category_amount || 0) > 0) {
          const currentIsNonGst = svcList.length > 0 && svcList.every((s: any) => parseFloat(s.tax_pct || 0) === 0 && parseFloat(s.tax_amount || 0) === 0);
          const categoryAmount = parseFloat(data.job_category_amount || 0);
          const taxPct = currentIsNonGst ? 0 : (data.job_category_gst_pct !== null && data.job_category_gst_pct !== undefined ? parseFloat(data.job_category_gst_pct) : 18);
          const taxAmount = currentIsNonGst ? 0 : categoryAmount * (taxPct / 100);

          svcList = [
            ...svcList,
            {
              id: -999,
              service_name: data.job_category,
              item_type: 'labour',
              qty: 1,
              rate: categoryAmount,
              amount: categoryAmount,
              hsn_sac: '998714',
              tax_pct: taxPct,
              tax_amount: taxAmount,
              is_selected: 1,
              description: data.job_category_desc || '',
            } as any
          ];
        }
        setServices(svcList);

        // Parse settings into business info (API returns { data: { key: value } })
        const settings = settingsRes.data?.data || {};
        setBusinessInfo({
          name: settings.business_name || BRAND.name,
          gstin: settings.business_gstin || BRAND.gstin,
          phone: settings.business_phone || BRAND.phone,
          email: settings.business_email || BRAND.email,
          address: settings.business_address || BRAND.address,
        });
      } catch (err) {
        console.error('Print data fetch failed:', err);
      } finally {
        setLoading(false);
      }
    };
    fetchData().then(() => {
      // Do not auto-print — user can click Print button in toolbar
    });
  }, [id]);

  if (loading || !job) {
    return (
      <div style={{ padding: 60, textAlign: 'center', fontFamily: 'Inter, Arial, sans-serif' }}>
        <p style={{ fontSize: 14, color: '#888' }}>Loading {printType === 'estimate' ? 'estimate' : 'invoice'} preview…</p>
      </div>
    );
  }

   const apiBase = import.meta.env.VITE_API_URL?.replace('/api', '') || 'http://localhost:5000';
  const logoUrl = `${apiBase}/uploads/logo.png`;

  const printServices = printType === 'work_order'
    ? services
    : services.filter((s: any) => s.is_selected === 1 || s.is_selected === undefined);

  // Compute totals from services
  const partsExclTax = printServices.filter((s: any) => s.item_type === 'part').reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0), 0);
  const labourExclTax = printServices.filter((s: any) => s.item_type === 'labour').reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0), 0);
  const taxTotal = printServices.reduce((sum: number, s: any) => sum + parseFloat(s.tax_amount || 0), 0);
  const grandTotal = partsExclTax + labourExclTax + taxTotal;
  const totalDiscount = printServices.reduce((sum: number, s: any) => {
    const amt = parseFloat(String(s.amount)) || 0;
    const discPct = parseFloat(String(s.discount_pct)) || 0;
    if (discPct <= 0 || discPct >= 100) return sum;
    return sum + (amt / (1 - discPct / 100) - amt);
  }, 0);

  // Determine if this is a non-GST bill (all services have zero tax)
  const isNonGst = printServices.length > 0 && printServices.every((s: any) => parseFloat(s.tax_pct || 0) === 0 && parseFloat(s.tax_amount || 0) === 0);

  // Group services dynamically by tax rate
  const taxGroups: { [key: number]: { taxable: number; tax: number } } = {};
  printServices.forEach((s: any) => {
    if (isNonGst) return;
    const rate = parseFloat(s.tax_pct !== undefined && s.tax_pct !== null && s.tax_pct !== '' ? s.tax_pct : 18);
    const taxableAmt = parseFloat(s.amount || 0);
    const taxAmt = parseFloat(s.tax_amount || 0);
    if (!taxGroups[rate]) {
      taxGroups[rate] = { taxable: 0, tax: 0 };
    }
    taxGroups[rate].taxable += taxableAmt;
    taxGroups[rate].tax += taxAmt;
  });


  // Advance payments
  const advancePayments = job.advance_payments || [];
  const totalAdvance = advancePayments.reduce((sum: number, ap: any) => sum + (parseFloat(ap.amount) || 0), 0);
  const balanceDue = grandTotal - totalAdvance;

  const wordsAmount = totalAdvance > 0 
    ? (balanceDue >= 0 ? balanceDue : Math.abs(balanceDue)) 
    : grandTotal;
  const amountSuffix = (totalAdvance > 0 && balanceDue < 0) ? ' Rupees Refund / Credit Only' : ' Rupees Only';
  const amountInWords = numberToWords(Math.round(wordsAmount)) + amountSuffix;
  const invoiceDate = new Date(job.job_date || job.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  // ── Styles ──
  const page: React.CSSProperties = {
    fontFamily: "'Inter', 'Segoe UI', Arial, sans-serif",
    maxWidth: 820,
    margin: '0 auto',
    padding: '20px 28px',
    color: '#111827',
    fontSize: 12,
    lineHeight: 1.5,
    background: '#fff',
  };

  const brandBar: React.CSSProperties = {
    background: 'linear-gradient(135deg, #A85631 0%, #BF6E43 100%)',
    color: '#fff',
    padding: '20px 28px',
    borderRadius: '12px 12px 0 0',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
  };

  const thStyle: React.CSSProperties = {
    padding: '8px 10px',
    fontWeight: 700,
    fontSize: 10,
    textTransform: 'uppercase' as const,
    letterSpacing: 0.5,
    color: '#A85631',
    background: '#FBF6F1',
    borderBottom: '2px solid #A85631',
  };

  const tdStyle: React.CSSProperties = {
    padding: '7px 10px',
    borderBottom: '1px solid #f0f0f0',
    fontSize: 11,
    verticalAlign: 'top' as const,
  };

  return (
    <div className="invoice-page-container" style={page}>
      {/* ── No-Print Toolbar ── */}
      <div className="no-print" style={{
        display: 'flex',
        justifyContent: 'flex-end',
        gap: 10,
        marginBottom: 16,
        padding: '8px 0',
      }}>
        <button
          onClick={() => window.history.length > 1 ? window.history.back() : window.close()}
          style={{
            padding: '8px 20px',
            border: '1px solid #d1d5db',
            borderRadius: 8,
            background: '#fff',
            color: '#374151',
            fontWeight: 600,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          ✕ Cancel
        </button>
        <button
          onClick={() => window.print()}
          style={{
            padding: '8px 24px',
            border: 'none',
            borderRadius: 8,
            background: '#A85631',
            color: '#fff',
            fontWeight: 700,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          🖨️ Print
        </button>
      </div>

      {/* ── Brand Header ── */}
      <div className="invoice-brand-bar" style={brandBar}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: 1 }}>
          <img src={logoUrl} alt="Logo" style={{ width: 70, height: 'auto', borderRadius: 8 }} onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
          <div>
            <h1 style={{ margin: 0, fontSize: 24, fontWeight: 900, letterSpacing: 2 }}>
              {businessInfo.name.toUpperCase()}
            </h1>
            <p style={{ margin: '4px 0 0', fontSize: 10, opacity: 0.9, lineHeight: 1.4 }}>
              {businessInfo.address}
            </p>
          </div>
        </div>
        <div style={{ textAlign: 'right', fontSize: 10, opacity: 0.9, marginLeft: 16 }}>
          <p style={{ margin: 0 }}><strong>Phone:</strong> {[businessInfo.phone, BRAND.phone2].filter(Boolean).join(' | ')}</p>
          <p style={{ margin: '2px 0 0' }}><strong>Email:</strong> {businessInfo.email}</p>
          <p style={{ margin: '2px 0 0' }}>
            <strong>GSTIN:</strong> {businessInfo.gstin}
          </p>
        </div>
      </div>

      {/* ── Document Title ── */}
      <div className="invoice-title-bar" style={{
        background: '#F8FAFC',
        borderLeft: '4px solid #A85631',
        padding: '12px 20px',
        marginBottom: 20,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
      }}>
        <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: '#A85631', letterSpacing: 2 }}>
          {isNonGst && printType === 'tax_invoice' ? 'ESTIMATE' : (TITLES[printType] || 'PROFORMA INVOICE')}
        </h2>
        <div style={{ textAlign: 'right', fontSize: 11 }}>
          {printType !== 'estimate' && (
            <p style={{ margin: 0 }}>
              <strong>{isNonGst && printType === 'tax_invoice' ? 'Estimate No:' : (printType === 'tax_invoice' ? 'Invoice No:' : 'No:')}</strong> {job.invoice?.invoice_no || job.estimate?.estimate_no || job.job_no}
            </p>
          )}
          {printType === 'estimate' && (job.estimate?.estimate_no || job.estimate_no) && (
            <p style={{ margin: 0 }}>
              <strong>Estimate No:</strong> {job.estimate?.estimate_no || job.estimate_no}
            </p>
          )}
          <p style={{ margin: '2px 0 0', color: '#666' }}>
            <strong>Date:</strong> {invoiceDate}
          </p>
          <p style={{ margin: '2px 0 0', color: '#666' }}>
            <strong>Job Card No:</strong> {job.job_no} ({job.job_date ? new Date(job.job_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : ''})
          </p>
        </div>
      </div>

      {/* ── Customer & Vehicle Details ── */}
      <div className="invoice-details-flex" style={{ display: 'flex', gap: 20, marginBottom: 20 }}>
        {/* Customer */}
        <div style={{
          flex: 1,
          background: '#FAFAFA',
          border: '1px solid #E5E7EB',
          borderRadius: 8,
          padding: '14px 16px',
        }}>
          <p style={{ fontSize: 9, fontWeight: 800, color: '#6B7280', letterSpacing: 1.5, textTransform: 'uppercase' as const, marginBottom: 8 }}>
            BILL TO
          </p>
          <p style={{ fontSize: 14, fontWeight: 700, color: '#111', margin: '0 0 4px' }}>{job.cust_name || job.customer_name || job.owner_name || '—'}</p>
          {job.company_name && (
            <p style={{ fontSize: 12, fontWeight: 700, color: '#4B5563', margin: '0 0 4px' }}>
              🏢 {job.company_name}
            </p>
          )}
          {job.gstin && (
            <p style={{ fontSize: 11, color: '#4B5563', margin: '0 0 4px', fontFamily: 'monospace' }}>
              GSTIN: {job.gstin}
            </p>
          )}
          <p style={{ fontSize: 11, color: '#666', margin: '0 0 2px' }}>📱 {job.cust_mobile || job.mobile_no || '—'}</p>
          {job.alt_mobile && (
            <p style={{ fontSize: 11, color: '#666', margin: '0 0 2px' }}>📞 {job.alt_mobile}</p>
          )}
          {(job.cust_email || job.email) && (
            <p style={{ fontSize: 11, color: '#666', margin: '0 0 2px' }}>✉️ {job.cust_email || job.email}</p>
          )}
          {(job.address || job.address_line || job.colony_street || job.city || job.state || job.pincode) && (
            <p style={{ fontSize: 11, color: '#666', margin: 0, whiteSpace: 'pre-wrap' }}>
              📍 {job.address || [job.address_line, job.colony_street, job.city, job.state, job.pincode].filter(Boolean).join(', ')}
            </p>
          )}
        </div>
        {/* Vehicle */}
        <div style={{
          flex: 1,
          background: '#FAFAFA',
          border: '1px solid #E5E7EB',
          borderRadius: 8,
          padding: '14px 16px',
        }}>
          <p style={{ fontSize: 9, fontWeight: 800, color: '#6B7280', letterSpacing: 1.5, textTransform: 'uppercase' as const, marginBottom: 8 }}>
            VEHICLE DETAILS
          </p>
          <p style={{ fontSize: 14, fontWeight: 700, color: '#111', margin: '0 0 2px' }}>{job.car_name}</p>
          {(job.vehicle_make || job.vehicle_model) && (
            <p style={{ fontSize: 11, color: '#666', margin: '0 0 2px' }}>
              {[job.vehicle_make, job.vehicle_model].filter(Boolean).join(' ')}
            </p>
          )}
          <p style={{ fontSize: 11, color: '#666', margin: 0 }}>
            Reg: <strong style={{ fontFamily: 'monospace', color: '#A85631' }}>{job.reg_no}</strong>
            {job.odometer && <> &nbsp;|&nbsp; KM: {job.odometer}</>}
          </p>
        </div>
      </div>

      {/* ── Job Details ── */}
      <table style={{ width: '100%', marginBottom: 16, fontSize: 11 }}>
        <tbody>
          <tr>
            <td style={{ padding: '3px 0', color: '#666' }}>
              {printType !== 'estimate' ? (
                <>
                  <strong style={{ color: '#333' }}>Job No:</strong> {job.job_no}
                </>
              ) : null}
            </td>
            <td style={{ padding: '3px 0', color: '#666' }}>
              <strong style={{ color: '#333' }}>Service Type:</strong> {job.service_type || 'General'}
            </td>
            <td style={{ padding: '3px 0', color: '#666' }}>
              <strong style={{ color: '#333' }}>Advisor:</strong> {job.service_advisor || '—'}
            </td>
          </tr>
        </tbody>
      </table>

      {/* ── Services Table ── */}
      <div style={{ marginBottom: 20, overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 600 }}>
          <thead>
            <tr>
              {(
                isNonGst
                  ? ['#', 'Description', 'Type', 'Qty', 'Rate ₹', 'Amount ₹']
                  : ['#', 'Description', 'Type', 'HSN/SAC', 'Qty', 'Rate ₹', 'Tax%', 'Tax ₹', 'Amount ₹']
              ).map((h, i) => (
                <th key={i} style={{
                  ...thStyle,
                  textAlign: (isNonGst ? i >= 3 : i >= 4) ? 'right' : (isNonGst ? i === 2 : i === 2 || i === 3) ? 'center' : 'left',
                  width: i === 0 ? '4%' : i === 1 ? (isNonGst ? '40%' : '28%') : undefined,
                }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(() => {
              const sorted = [...printServices].sort((a, b) => {
                const typeA = (a.item_type || '').toLowerCase();
                const typeB = (b.item_type || '').toLowerCase();
                if (typeA === 'part' && typeB !== 'part') return -1;
                if (typeA !== 'part' && typeB === 'part') return 1;
                return 0;
              });

              const parts = sorted.filter((s: any) => (s.item_type || '').toLowerCase() === 'part');
              const labours = sorted.filter((s: any) => (s.item_type || '').toLowerCase() !== 'part');
              const colCount = isNonGst ? 6 : 9;
              let globalIdx = 0;

              const renderRow = (s: any) => {
                globalIdx++;
                const rowIdx = globalIdx;
                const qtyVal = parseFloat(String(s.qty)) || 1;
                const taxableAmt = parseFloat(String(s.amount)) || 0;
                const rawTaxAmt = parseFloat(String(s.tax_amount)) || 0;

                const lineFull = taxableAmt + rawTaxAmt;
                const displayRate = isNonGst ? (qtyVal > 0 ? lineFull / qtyVal : (parseFloat(String(s.rate)) || 0)) : (qtyVal > 0 ? taxableAmt / qtyVal : (parseFloat(String(s.rate)) || 0));
                const displayTotal = isNonGst ? lineFull : (taxableAmt + rawTaxAmt);

                return (
                  <tr key={s.id || `svc-${rowIdx}`} style={{ background: rowIdx % 2 === 0 ? '#FAFAFA' : '#fff' }}>
                    <td style={{ ...tdStyle, textAlign: 'center', color: '#999' }}>{rowIdx}</td>
                    <td style={{ ...tdStyle, fontWeight: 600 }}>{s.service_name}</td>
                    <td style={{ ...tdStyle, textAlign: 'center' }}>
                      <span style={{
                        fontSize: 9, fontWeight: 700, padding: '2px 8px', borderRadius: 4,
                        background: s.item_type === 'part' ? '#FEF3C7' : '#F6EADF',
                        color: s.item_type === 'part' ? '#92400E' : '#8C4428',
                        textTransform: 'uppercase' as const,
                      }}>
                        {s.description || (s.item_type === 'part' ? 'Part' : 'Labour')}
                      </span>
                    </td>
                    {!isNonGst && <td style={{ ...tdStyle, textAlign: 'center', fontFamily: 'monospace', fontSize: 10 }}>{s.hsn_sac || '—'}</td>}
                    <td style={{ ...tdStyle, textAlign: 'right' }}>{s.qty}</td>
                    <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace' }}>{fmt(displayRate)}</td>
                    {!isNonGst && <td style={{ ...tdStyle, textAlign: 'right' }}>{s.tax_pct}%</td>}
                    {!isNonGst && <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace' }}>{fmt(s.tax_amount)}</td>}
                    <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 700, fontFamily: 'monospace' }}>
                      {fmt(displayTotal)}
                    </td>
                  </tr>
                );
              };

              const partsTaxableVal = isNonGst
                ? parts.reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0) + parseFloat(s.tax_amount || 0), 0)
                : parts.reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0), 0);
              const partsGstVal = isNonGst ? 0 : parts.reduce((sum: number, s: any) => sum + parseFloat(s.tax_amount || 0), 0);
              const partsDiscVal = parts.reduce((sum: number, s: any) => {
                const amt = parseFloat(String(s.amount)) || 0;
                const discPct = parseFloat(String(s.discount_pct)) || 0;
                if (discPct <= 0 || discPct >= 100) return sum;
                return sum + (amt / (1 - discPct / 100) - amt);
              }, 0);
              const partsLineTotal = isNonGst ? partsTaxableVal : partsTaxableVal + partsGstVal;

              const laboursTaxableVal = isNonGst
                ? labours.reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0) + parseFloat(s.tax_amount || 0), 0)
                : labours.reduce((sum: number, s: any) => sum + parseFloat(s.amount || 0), 0);
              const laboursGstVal = isNonGst ? 0 : labours.reduce((sum: number, s: any) => sum + parseFloat(s.tax_amount || 0), 0);
              const laboursDiscVal = labours.reduce((sum: number, s: any) => {
                const amt = parseFloat(String(s.amount)) || 0;
                const discPct = parseFloat(String(s.discount_pct)) || 0;
                if (discPct <= 0 || discPct >= 100) return sum;
                return sum + (amt / (1 - discPct / 100) - amt);
              }, 0);
              const labourLineTotal = isNonGst ? laboursTaxableVal : laboursTaxableVal + laboursGstVal;

              return (
                <>
                  {parts.length > 0 && (
                    <>
                      <tr key="parts-hdr" style={{ background: '#FEF9C3' }}>
                        <td colSpan={colCount} style={{ padding: '7px 10px', fontSize: 10, fontWeight: 800, color: '#92400E', letterSpacing: 1, textTransform: 'uppercase' as const, borderBottom: '2px solid #F59E0B' }}>
                          ⚙️ Spare Parts
                        </td>
                      </tr>
                      {parts.map((s: any) => renderRow(s))}
                      {!isNonGst && (
                        <tr key="parts-taxable" style={{ background: '#fff' }}>
                          <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#92400E' }}>Parts Taxable Value</td>
                          <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#92400E', fontSize: 9.5 }}>{fmt(partsTaxableVal)}</td>
                        </tr>
                      )}
                      {!isNonGst && (
                        <tr key="parts-gst" style={{ background: '#fff' }}>
                          <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#92400E' }}>Parts GST Total</td>
                          <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#92400E', fontSize: 9.5 }}>{fmt(partsGstVal)}</td>
                        </tr>
                      )}
                      <tr key="parts-disc" style={{ background: '#fff' }}>
                        <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#92400E' }}>Parts Discount Total</td>
                        <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#92400E', fontSize: 9.5 }}>{fmt(partsDiscVal)}</td>
                      </tr>
                      <tr key="parts-sub" style={{ background: '#fff' }}>
                        <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, fontSize: 10, color: '#92400E' }}>Parts Subtotal {isNonGst ? '' : '(Incl. GST)'}</td>
                        <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, fontFamily: 'monospace', color: '#92400E', borderBottom: '2px solid #F59E0B' }}>{fmt(partsLineTotal)}</td>
                      </tr>
                    </>
                  )}
                  {labours.length > 0 && (
                    <>
                      <tr key="labour-hdr" style={{ background: '#FBF6F1' }}>
                        <td colSpan={colCount} style={{ padding: '7px 10px', fontSize: 10, fontWeight: 800, color: '#8C4428', letterSpacing: 1, textTransform: 'uppercase' as const, borderBottom: '2px solid #CF8D63' }}>
                          🔧 Labour / Services
                        </td>
                      </tr>
                      {labours.map((s: any) => renderRow(s))}
                      {!isNonGst && (
                        <tr key="labour-taxable" style={{ background: '#fff' }}>
                          <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#8C4428' }}>Labour Taxable Value</td>
                          <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#8C4428', fontSize: 9.5 }}>{fmt(laboursTaxableVal)}</td>
                        </tr>
                      )}
                      {!isNonGst && (
                        <tr key="labour-gst" style={{ background: '#fff' }}>
                          <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#8C4428' }}>Labour GST Total</td>
                          <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#8C4428', fontSize: 9.5 }}>{fmt(laboursGstVal)}</td>
                        </tr>
                      )}
                      <tr key="labour-disc" style={{ background: '#fff' }}>
                        <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontSize: 9, color: '#8C4428' }}>Labour Discount Total</td>
                        <td style={{ ...tdStyle, textAlign: 'right', fontFamily: 'monospace', color: '#8C4428', fontSize: 9.5 }}>{fmt(laboursDiscVal)}</td>
                      </tr>
                      <tr key="labour-sub" style={{ background: '#fff' }}>
                        <td colSpan={colCount - 1} style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, fontSize: 10, color: '#8C4428' }}>Labour Subtotal {isNonGst ? '' : '(Incl. GST)'}</td>
                        <td style={{ ...tdStyle, textAlign: 'right', fontWeight: 800, fontFamily: 'monospace', color: '#8C4428', borderBottom: '2px solid #CF8D63' }}>{fmt(labourLineTotal)}</td>
                      </tr>
                    </>
                  )}
                  {printServices.length === 0 && (
                    <tr>
                      <td colSpan={colCount} style={{ textAlign: 'center', padding: 30, color: '#999', fontSize: 12 }}>
                        No services
                      </td>
                    </tr>
                  )}
                </>
              );
            })()}
          </tbody>
        </table>
      </div>

      {/* ── Totals ── */}
      <div className="invoice-totals-flex" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 20, marginBottom: 20 }}>
        {/* Left Side: Bank Account & UPI Details */}
        <div style={{ flex: 1, border: '1px solid #E5E7EB', borderRadius: 8, padding: '12px 14px', background: '#FAFAFA', minHeight: 120, display: 'flex', gap: 15, boxSizing: 'border-box' }}>
          <div style={{ flex: 1, fontSize: 10, lineHeight: 1.4, color: '#334155' }}>
            <p style={{ fontSize: 9, fontWeight: 800, color: '#A85631', letterSpacing: 1.2, textTransform: 'uppercase', marginBottom: 8, borderBottom: '1px solid #E5E7EB', paddingBottom: 4, marginTop: 0 }}>
              🏦 Bank Account Details
            </p>
            <strong>A/C Name:</strong> {BRAND.name}<br />
            {BRAND.bankAccount && <><strong>A/C No:</strong> {BRAND.bankAccount}<br /></>}
            {BRAND.bankIfsc && <><strong>IFSC Code:</strong> {BRAND.bankIfsc}<br /></>}
            {BRAND.bankName && <><strong>Bank:</strong> {BRAND.bankName}</>}
          </div>
          {BRAND.upiId && (
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', width: 90, borderLeft: '1px solid #E5E7EB', paddingLeft: 10 }}>
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=80x80&data=${encodeURIComponent(
                  `upi://pay?pa=${BRAND.upiId}&pn=${encodeURIComponent(BRAND.name)}&am=${balanceDue > 0 ? balanceDue : grandTotal}&cu=INR`
                )}`}
                alt="UPI QR Code"
                style={{ width: 70, height: 70, display: 'block' }}
              />
              <span style={{ fontSize: 7, fontWeight: 'bold', marginTop: 3, color: '#6B7280', whiteSpace: 'nowrap' }}>Scan to Pay via UPI</span>
            </div>
          )}
        </div>

        <table style={{ width: '46%', fontSize: 12 }}>
          <tbody>
            <tr>
              <td style={{ padding: '5px 10px', color: '#666' }}>{isNonGst ? 'Parts' : 'Parts (Excl. Tax)'}</td>
              <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace' }}>₹{fmt(partsExclTax)}</td>
            </tr>
            <tr>
              <td style={{ padding: '5px 10px', color: '#666' }}>{isNonGst ? 'Labour' : 'Labour (Excl. Tax)'}</td>
              <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace' }}>₹{fmt(labourExclTax)}</td>
            </tr>
            {(totalDiscount > 0) && (
              <tr>
                <td style={{ padding: '5px 10px', color: '#DC2626' }}>Total Discount</td>
                <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', color: '#DC2626' }}>- ₹{fmt(totalDiscount)}</td>
              </tr>
            )}
            {!isNonGst && (
              <tr style={{ borderTop: '1px solid #E5E7EB' }}>
                <td style={{ padding: '5px 10px', color: '#666' }}>Total Tax (GST)</td>
                <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace' }}>₹{fmt(taxTotal)}</td>
              </tr>
            )}
            <tr style={{ borderTop: '3px solid #A85631' }}>
              <td style={{ padding: '10px 10px 5px', fontWeight: 800, fontSize: 14, color: '#A85631' }}>Grand Total</td>
              <td style={{ padding: '10px 10px 5px', textAlign: 'right', fontWeight: 900, fontSize: 16, fontFamily: 'monospace', color: '#A85631' }}>
                ₹{fmt(grandTotal)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* ── Advance Payment & Balance Due ── */}
      {totalAdvance > 0 && (
        <div className="invoice-totals-flex" style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 20 }}>
          <table style={{ width: '46%', fontSize: 12, borderCollapse: 'collapse' }}>
            <tbody>
              {advancePayments.map((ap: any, idx: number) => (
                <tr key={ap.id || idx} style={{ borderBottom: '1px solid #f0f0f0' }}>
                  <td style={{ padding: '5px 10px', color: '#059669', fontSize: 11 }}>
                    Advance Paid
                    <span style={{ fontSize: 9, color: '#6B7280', marginLeft: 4 }}>
                      ({ap.payment_type || 'cash'}{ap.payment_date ? ` · ${new Date(ap.payment_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}` : ''})
                    </span>
                  </td>
                  <td style={{ padding: '5px 10px', textAlign: 'right', fontFamily: 'monospace', color: '#059669', fontWeight: 600 }}>
                    −₹{fmt(ap.amount)}
                  </td>
                </tr>
              ))}
              <tr style={{ borderTop: '3px double #059669' }}>
                <td style={{ padding: '10px 10px 5px', fontWeight: 800, fontSize: 14, color: '#059669' }}>
                  {balanceDue < 0 ? 'Refund / Credit Due' : 'Balance Due'}
                </td>
                <td style={{ padding: '10px 10px 5px', textAlign: 'right', fontWeight: 900, fontSize: 16, fontFamily: 'monospace', color: '#059669' }}>
                  ₹{fmt(balanceDue < 0 ? Math.abs(balanceDue) : balanceDue)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}


      {/* ── CGST / SGST Tax Breakdown Table ── */}
      {!isNonGst && taxTotal > 0 && Object.keys(taxGroups).length > 0  && job?.is_igst && <IgstTaxTable groups={taxGroups} border="#cbd5e1" />}
        {!isNonGst && taxTotal > 0 && Object.keys(taxGroups).length > 0  && !job?.is_igst && (
        <div style={{ marginTop: 16, pageBreakInside: 'avoid', marginBottom: 16 }}>
          <table className="tax-table" style={{ width: '46%', marginLeft: 'auto', borderCollapse: 'collapse', border: '1px solid #cbd5e1', fontSize: 10 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                <th rowSpan={2} style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'left' }}>Taxable Value</th>
                <th colSpan={2} style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>CGST</th>
                <th colSpan={2} style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>SGST</th>
              </tr>
              <tr style={{ background: '#f8fafc' }}>
                <th style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>%</th>
                <th style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right' }}>Amt</th>
                <th style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>%</th>
                <th style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right' }}>Amt</th>
              </tr>
            </thead>
            <tbody>
              {Object.keys(taxGroups).map((rateStr) => {
                const rate = parseFloat(rateStr);
                const group = taxGroups[rate];
                const cgstRate = rate / 2;
                const sgstRate = rate / 2;
                const cgstAmt = group.tax / 2;
                const sgstAmt = group.tax / 2;

                return (
                  <tr key={rateStr} style={{ borderBottom: '1px solid #cbd5e1' }}>
                    <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', fontFamily: 'monospace' }}>
                      ₹{fmt(group.taxable)}
                    </td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>{cgstRate}%</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right', fontFamily: 'monospace' }}>
                      ₹{fmt(cgstAmt)}
                    </td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'center' }}>{sgstRate}%</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right', fontFamily: 'monospace' }}>
                      ₹{fmt(sgstAmt)}
                    </td>
                  </tr>
                );
              })}
              <tr style={{ fontWeight: 'bold', background: '#f1f5f9' }}>
                <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', fontFamily: 'monospace' }}>
                  ₹{fmt(Object.values(taxGroups).reduce((sum, g) => sum + g.taxable, 0))}
                </td>
                <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px' }}></td>
                <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right', fontFamily: 'monospace' }}>
                  ₹{fmt(Object.values(taxGroups).reduce((sum, g) => sum + g.tax / 2, 0))}
                </td>
                <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px' }}></td>
                <td style={{ border: '1px solid #cbd5e1', padding: '4px 6px', textAlign: 'right', fontFamily: 'monospace' }}>
                  ₹{fmt(Object.values(taxGroups).reduce((sum, g) => sum + g.tax / 2, 0))}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* ── Amount in Words ── */}
      <div style={{
        background: '#FBF6F1',
        border: '1px solid #ECD3BE',
        borderRadius: 8,
        padding: '10px 16px',
        marginBottom: 24,
        fontSize: 11,
      }}>
        <strong style={{ color: '#A85631' }}>Amount in Words:</strong>{' '}
        <span style={{ color: '#333' }}>{amountInWords}</span>
      </div>

      {/* ── Terms & Conditions ── */}
      {(printType === 'proforma' || printType === 'tax_invoice') && termLines('invoice').length > 0 && (
        <div style={{ fontSize: 9, color: '#9CA3AF', marginBottom: 24, lineHeight: 1.8 }}>
          <p style={{ fontWeight: 700, color: '#6B7280', marginBottom: 4 }}>Terms & Conditions:</p>
          <ol style={{ margin: 0, paddingLeft: 16 }}>
            {termLines('invoice').map((t, i) => <li key={i}>{t}</li>)}
          </ol>
        </div>
      )}

      {/* ── Certification (Estimate/Proforma only) ── */}
      {(printType === 'estimate' || printType === 'proforma') && (
        <div style={{
          marginTop: '20px',
          fontSize: '11px',
          lineHeight: '1.6',
          color: '#111827',
          marginBottom: '20px'
        }}>
          I certify that the work has been done to my satisfaction and that I have taken delivery of the vehicle in good condition, with all items /valuables and parts intact
        </div>
      )}

      {/* ── Signatures ── */}
      <div className="invoice-signatures-flex" style={{
        marginTop: 40,
        display: 'flex',
        justifyContent: 'space-between',
        paddingTop: 24,
      }}>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            borderTop: '1px solid #333',
            width: 180,
            paddingTop: 6,
            fontSize: 10,
            color: '#666',
            fontWeight: 600,
          }}>
            Customer Signature
          </div>
        </div>
        <div style={{ textAlign: 'center' }}>
          <div style={{
            borderTop: '1px solid #333',
            width: 180,
            paddingTop: 6,
            fontSize: 10,
            color: '#666',
            fontWeight: 600,
          }}>
            For {BRAND.name}
          </div>
        </div>
      </div>

      {/* ── Footer ── */}
      <div style={{
        marginTop: 24,
        textAlign: 'center',
        paddingTop: 12,
        borderTop: '1px solid #E5E7EB',
        fontSize: 9,
        color: '#9CA3AF',
      }}>
        <p style={{ margin: 0 }}>
          This is a computer-generated document. Thank you for choosing {BRAND.name}.
        </p>
      </div>

      {/* ── Print CSS ── */}
      <style>{`
        @media print {
          @page { margin: 12mm; size: A4; }
          body { 
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
            display: block !important;
            background: #fff !important;
          }
          nav, aside, header, footer, button { display: none !important; }
        }
        @media screen {
          body { background: #f1f5f9; }
        }
        @media screen and (max-width: 820px) {
          .invoice-page-container {
            padding: 16px 12px !important;
            max-width: 100% !important;
          }
          .invoice-brand-bar {
            flex-direction: column !important;
            align-items: flex-start !important;
            gap: 12px !important;
            padding: 16px 20px !important;
          }
          .invoice-brand-bar > div {
            text-align: left !important;
          }
          .invoice-title-bar {
            flex-direction: column !important;
            align-items: flex-start !important;
            gap: 8px !important;
          }
          .invoice-title-bar > div {
            text-align: left !important;
          }
          .invoice-details-flex {
            flex-direction: column !important;
            gap: 12px !important;
          }
          .invoice-details-flex > div {
            flex: none !important;
            width: 100% !important;
          }
          .invoice-totals-flex {
            justify-content: flex-start !important;
          }
          .invoice-totals-flex > table {
            width: 100% !important;
          }
          .invoice-signatures-flex {
            flex-direction: column !important;
            gap: 24px !important;
            align-items: center !important;
          }
        }
      `}</style>
    </div>
  );
}

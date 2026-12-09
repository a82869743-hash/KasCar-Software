import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import api from '../api/axios';
import StatusBadge from './shared/StatusBadge';
import { printPaymentReceipt } from '../utils/printReceipt';

interface JobCardViewModalProps {
  jobCardId?: number | null;
  estimateId?: number | null;
  paymentContext?: any | null;
  bizGstin?: string;
  onClose: () => void;
  onNavigateToJobCard?: (id: number) => void;
}

export default function JobCardViewModal({
  jobCardId,
  estimateId,
  paymentContext,
  bizGstin,
  onClose,
  onNavigateToJobCard,
}: JobCardViewModalProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [job, setJob] = useState<any | null>(null);
  const [estimate, setEstimate] = useState<any | null>(null);
  const [allPayments, setAllPayments] = useState<any[]>([]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setError(null);

    const loadData = async () => {
      try {
        if (jobCardId) {
          const [jobRes, pmtRes] = await Promise.all([
            api.get(`/job-cards/${jobCardId}`).catch(() => null),
            api.get('/customer-payments', { params: { job_card_id: jobCardId } }).catch(() => ({ data: { data: [] } })),
          ]);

          if (!isMounted) return;

          if (jobRes?.data) {
            setJob(jobRes.data);
            setAllPayments(pmtRes?.data?.data || []);
          } else {
            setError('Job card details could not be found.');
          }
        } else if (estimateId) {
          const estRes = await api.get(`/estimate-jobs/${estimateId}`).catch(() => null);
          if (!isMounted) return;

          if (estRes?.data) {
            setEstimate(estRes.data);
            if (estRes.data.converted_job_card_id || estRes.data.job_card_id) {
              const convertedJcId = estRes.data.converted_job_card_id || estRes.data.job_card_id;
              const [linkedJobRes, linkedPmtRes] = await Promise.all([
                api.get(`/job-cards/${convertedJcId}`).catch(() => null),
                api.get('/customer-payments', { params: { job_card_id: convertedJcId } }).catch(() => ({ data: { data: [] } })),
              ]);
              if (linkedJobRes?.data) {
                setJob(linkedJobRes.data);
                setAllPayments(linkedPmtRes?.data?.data || []);
              }
            } else {
              // Fetch payments recorded against estimate
              const pmtRes = await api.get('/customer-payments', { params: { estimate_id: estimateId } }).catch(() => ({ data: { data: [] } }));
              setAllPayments(pmtRes?.data?.data || []);
            }
          } else {
            setError('Estimate details could not be found.');
          }
        } else {
          setError('No job card or estimate selected.');
        }
      } catch (err: any) {
        if (isMounted) setError(err?.response?.data?.error || 'Failed to load details.');
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    loadData();

    return () => {
      isMounted = false;
    };
  }, [jobCardId, estimateId]);

  const targetJobId = job?.id || jobCardId || estimate?.converted_job_card_id || estimate?.job_card_id;

  const handleOpenFullJobCard = () => {
    if (targetJobId) {
      if (onNavigateToJobCard) {
        onNavigateToJobCard(targetJobId);
      } else {
        window.open(`/job-cards/${targetJobId}/edit`, '_blank');
      }
    }
  };

  const handlePrintFullJobCard = () => {
    if (targetJobId) {
      window.open(`/print/${targetJobId}?type=full_job_card`, '_blank');
    }
  };

  const handlePrintInvoice = () => {
    if (targetJobId) {
      window.open(`/print/${targetJobId}?type=proforma`, '_blank');
    }
  };

  const customerName = job?.cust_name || job?.customer_name || job?.owner_name || estimate?.customer_name || paymentContext?.owner_name || '—';
  const customerMobile = job?.cust_mobile || job?.mobile_no || estimate?.mobile_no || '';
  const customerEmail = job?.cust_email || job?.email || '';
  const customerAddress = job?.address || [job?.address_line, job?.colony_street, job?.city, job?.state, job?.pincode].filter(Boolean).join(', ');

  const vehicleReg = job?.reg_no || estimate?.reg_no || paymentContext?.reg_no || '—';
  const vehicleName = [
    job?.vehicle_make || estimate?.vehicle_make,
    job?.vehicle_model || estimate?.vehicle_model,
    job?.variant,
    job?.vehicle_year ? `(${job.vehicle_year})` : ''
  ].filter(Boolean).join(' ') || job?.car_name || estimate?.car_name || paymentContext?.car_name || '—';

  const servicesList: any[] = job?.services || estimate?.services || [];
  const labourServices = servicesList.filter((s: any) => s.item_type === 'labour');
  const partServices = servicesList.filter((s: any) => s.item_type === 'part');

  const partsTotal = partServices.reduce((sum: number, s: any) => sum + (parseFloat(String(s.amount)) || 0), 0);
  const labourTotal = labourServices.reduce((sum: number, s: any) => sum + (parseFloat(String(s.amount)) || 0), 0);

  const grandBilledTotal = job?.invoice?.total_amount
    ? parseFloat(String(job.invoice.total_amount))
    : job?.final_amount
    ? parseFloat(String(job.final_amount))
    : estimate?.total_amount
    ? parseFloat(String(estimate.total_amount))
    : (partsTotal + labourTotal);

  const totalAdvance = (job?.advance_payments || []).reduce((sum: number, ap: any) => sum + (parseFloat(String(ap.amount)) || 0), 0);
  const totalCustomerPayments = allPayments.reduce((sum: number, cp: any) => sum + (parseFloat(String(cp.amount)) || 0), 0);
  const totalPaidOverall = totalAdvance + totalCustomerPayments;
  const balanceOutstanding = Math.max(0, grandBilledTotal - totalPaidOverall);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5">
      {/* Backdrop */}
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
      />

      {/* Modal Container */}
      <motion.div
        initial={{ opacity: 0, scale: 0.95, y: 15 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 15 }}
        transition={{ duration: 0.2 }}
        className="relative bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden z-10 border border-slate-200"
      >
        {/* Modal Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-500/40 flex items-center justify-center text-blue-400">
              <span className="material-symbols-outlined text-2xl">assignment</span>
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-lg font-black tracking-wide font-mono text-white">
                  {job?.job_no || estimate?.estimate_no || paymentContext?.job_no || paymentContext?.estimate_no || 'Job Card Details'}
                </h2>
                {job?.status && (
                  <StatusBadge status={job.status} size="sm" />
                )}
                {job?.is_quick_job === 1 && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                    Quick Job
                  </span>
                )}
                {job?.invoice?.invoice_no && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-cyan-500/20 text-cyan-300 border border-cyan-500/30">
                    GST: {job.invoice.invoice_no}
                  </span>
                )}
                {estimate?.estimate_no && !job?.invoice?.invoice_no && (
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-500/20 text-purple-300 border border-purple-500/30">
                    Estimate: {estimate.estimate_no}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                {job?.job_date ? `Created: ${new Date(job.job_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}` : 'Job Card & Billing Overview'}
                {job?.service_advisor && ` • Advisor: ${job.service_advisor}`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {targetJobId && (
              <button
                onClick={handleOpenFullJobCard}
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-bold transition-colors shadow-sm"
                title="Open full editable Job Card"
              >
                <span className="material-symbols-outlined text-sm">open_in_new</span>
                Open Full Job Card
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
              title="Close (Esc)"
            >
              <span className="material-symbols-outlined text-xl">close</span>
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5 bg-slate-50/50">
          {loading ? (
            <div className="py-20 text-center">
              <div className="w-10 h-10 border-4 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
              <p className="text-sm font-semibold text-slate-600">Loading Job Card & Billing Details…</p>
            </div>
          ) : error && !job && !estimate ? (
            <div className="py-16 text-center">
              <span className="material-symbols-outlined text-5xl text-rose-400 mb-2 block">error_outline</span>
              <p className="text-base font-bold text-slate-700">{error}</p>
              <p className="text-xs text-slate-500 mt-1">Please verify the payment record or try opening the job cards list.</p>
              {paymentContext && (
                <div className="mt-4 p-4 max-w-md mx-auto bg-white rounded-xl border border-slate-200 text-left text-xs space-y-1">
                  <p className="font-bold text-slate-800">Receipt Details Available:</p>
                  <p>Customer: {paymentContext.owner_name}</p>
                  <p>Vehicle: {paymentContext.reg_no} {paymentContext.car_name}</p>
                  <p>Amount: ₹{parseFloat(String(paymentContext.amount)).toLocaleString('en-IN')}</p>
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Payment Context Highlight Banner */}
              {paymentContext && (
                <div className="p-3.5 bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border border-emerald-200/80 rounded-xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-lg bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
                      <span className="material-symbols-outlined text-xl">receipt_long</span>
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-black uppercase tracking-wider text-emerald-800 font-mono">
                          Payment Receipt #GMS-PR{String(paymentContext.id).padStart(6, '0')}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-200/60 text-emerald-900 capitalize">
                          {paymentContext.payment_mode?.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Amount Paid: <strong className="text-emerald-700 font-bold font-mono">₹{parseFloat(String(paymentContext.amount)).toLocaleString('en-IN')}</strong>
                        &nbsp;• Date: <strong>{new Date(paymentContext.payment_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</strong>
                        {paymentContext.staff_name && <span> • Received by: <strong>{paymentContext.staff_name}</strong></span>}
                        {paymentContext.transaction_id && <span> • Ref: <span className="font-mono text-slate-700">{paymentContext.transaction_id}</span></span>}
                      </p>
                    </div>
                  </div>
                  <button
                    onClick={() => printPaymentReceipt(paymentContext, bizGstin)}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shrink-0 shadow-xs"
                    title="Print this payment receipt"
                  >
                    <span className="material-symbols-outlined text-sm">print</span>
                    Print Receipt
                  </button>
                </div>
              )}

              {/* 2-Column: Customer Info & Vehicle Info */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* Customer Information Card */}
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-blue-600 text-lg">person</span>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Customer Information</h3>
                    </div>
                    {job?.customer_type && (
                      <span className="px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-[10px] font-bold capitalize">
                        {job.customer_type}
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between items-baseline">
                      <span className="text-slate-500">Name:</span>
                      <span className="font-bold text-slate-800 text-sm">{customerName}</span>
                    </div>

                    {customerMobile && (
                      <div className="flex justify-between items-center">
                        <span className="text-slate-500">Mobile:</span>
                        <div className="flex items-center gap-2">
                          <a
                            href={`tel:${customerMobile}`}
                            className="font-bold font-mono text-blue-600 hover:underline flex items-center gap-1"
                          >
                            <span className="material-symbols-outlined text-[13px]">phone</span>
                            {customerMobile}
                          </a>
                          <a
                            href={`https://wa.me/91${customerMobile.replace(/\D/g, '')}`}
                            target="_blank"
                            rel="noreferrer"
                            className="p-1 rounded bg-emerald-50 text-emerald-600 hover:bg-emerald-100 transition-colors"
                            title="WhatsApp Chat"
                          >
                            <span className="material-symbols-outlined text-[14px]">chat</span>
                          </a>
                        </div>
                      </div>
                    )}

                    {customerEmail && (
                      <div className="flex justify-between items-baseline">
                        <span className="text-slate-500">Email:</span>
                        <span className="font-medium text-slate-700 truncate max-w-[200px]">{customerEmail}</span>
                      </div>
                    )}

                    {customerAddress && (
                      <div className="flex justify-between items-baseline">
                        <span className="text-slate-500 shrink-0">Address:</span>
                        <span className="font-medium text-slate-700 text-right truncate max-w-[220px]" title={customerAddress}>
                          {customerAddress}
                        </span>
                      </div>
                    )}

                    {(job?.company_name || job?.gstin) && (
                      <div className="pt-2 border-t border-slate-100 mt-2 space-y-1">
                        {job?.company_name && (
                          <div className="flex justify-between items-baseline">
                            <span className="text-slate-500">Company:</span>
                            <span className="font-bold text-slate-800">{job.company_name}</span>
                          </div>
                        )}
                        {job?.gstin && (
                          <div className="flex justify-between items-baseline">
                            <span className="text-slate-500">GSTIN:</span>
                            <span className="font-mono font-bold text-slate-800">{job.gstin}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Vehicle Information Card */}
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-3">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-blue-600 text-lg">directions_car</span>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">Vehicle Details</h3>
                    </div>
                    {vehicleReg && vehicleReg !== '—' && (
                      <span className="px-2.5 py-0.5 bg-slate-900 text-white rounded font-mono font-black text-xs tracking-wider border border-slate-700">
                        {vehicleReg}
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5 text-xs">
                    <div className="flex justify-between items-baseline">
                      <span className="text-slate-500">Vehicle Model:</span>
                      <span className="font-bold text-slate-800">{vehicleName}</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                        <span className="text-[10px] text-slate-400 uppercase font-bold block">Odometer</span>
                        <span className="text-xs font-bold text-slate-800 font-mono">
                          {job?.odometer ? `${parseFloat(job.odometer).toLocaleString('en-IN')} km` : '—'}
                        </span>
                      </div>
                      <div className="p-2 bg-slate-50 rounded-lg border border-slate-100">
                        <span className="text-[10px] text-slate-400 uppercase font-bold block">Fuel Level</span>
                        <span className="text-xs font-bold text-slate-800 capitalize">
                          {job?.fuel_level || '—'}
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-between items-baseline pt-1">
                      <span className="text-slate-500">Service Type:</span>
                      <span className="font-bold text-blue-600">{job?.service_type || 'General Service'}</span>
                    </div>

                    {job?.assigned_staff_name && (
                      <div className="flex justify-between items-baseline">
                        <span className="text-slate-500">Technician / Staff:</span>
                        <span className="font-medium text-slate-800">{job.assigned_staff_name}</span>
                      </div>
                    )}

                    {job?.insurance_company && (
                      <div className="flex justify-between items-baseline">
                        <span className="text-slate-500">Insurance:</span>
                        <span className="font-medium text-slate-800">{job.insurance_company}</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Customer Concerns Checklist (if any) */}
              {job?.concerns && job.concerns.length > 0 && (
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
                  <div className="flex items-center gap-2 mb-2 pb-1.5 border-b border-slate-100">
                    <span className="material-symbols-outlined text-amber-500 text-lg">priority_high</span>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Customer Concerns / Demanded Works ({job.concerns.length})
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
                    {job.concerns.map((c: any, idx: number) => (
                      <div key={c.id || idx} className="flex items-start gap-2 p-2 bg-amber-50/40 border border-amber-100 rounded-lg text-xs">
                        <span className="w-5 h-5 rounded-full bg-amber-200 text-amber-900 font-bold text-[10px] flex items-center justify-center shrink-0 mt-0.5">
                          {idx + 1}
                        </span>
                        <span className="text-slate-800 font-medium">{c.concern_text}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Services & Parts Table */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-slate-600 text-lg">build</span>
                    <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                      Line Items ({servicesList.length})
                    </h3>
                  </div>
                  <div className="text-xs text-slate-500">
                    Parts: <strong className="text-slate-800">₹{partsTotal.toLocaleString('en-IN')}</strong> • Labour: <strong className="text-slate-800">₹{labourTotal.toLocaleString('en-IN')}</strong>
                  </div>
                </div>

                {servicesList.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-400">
                    No specific service or part line items recorded on this job card.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-60 overflow-y-auto">
                    <table className="w-full text-left text-xs border-collapse">
                      <thead className="bg-slate-100/70 text-slate-600 sticky top-0 font-bold uppercase text-[10px] tracking-wider">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Description</th>
                          <th className="py-2.5 px-3">Type</th>
                          <th className="py-2.5 px-3 text-center">Qty</th>
                          <th className="py-2.5 px-3 text-right">Rate</th>
                          <th className="py-2.5 px-3 text-center">GST %</th>
                          <th className="py-2.5 px-3 text-right">Total</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {servicesList.map((s: any, idx: number) => {
                          const itemAmt = parseFloat(String(s.amount || (parseFloat(s.rate || 0) * parseFloat(s.qty || 1)))) || 0;
                          const isPart = s.item_type === 'part';
                          return (
                            <tr key={s.id || idx} className="hover:bg-slate-50/50 transition-colors">
                              <td className="py-2 px-3 text-slate-400 font-mono">{idx + 1}</td>
                              <td className="py-2 px-3 font-semibold text-slate-800">
                                {s.service_name}
                                {s.part_code && <span className="ml-1 text-[10px] font-mono text-slate-400">({s.part_code})</span>}
                              </td>
                              <td className="py-2 px-3">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  isPart ? 'bg-amber-100 text-amber-800' : 'bg-blue-100 text-blue-800'
                                }`}>
                                  {isPart ? 'Part' : 'Labour'}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-center font-mono">{s.qty || 1}</td>
                              <td className="py-2 px-3 text-right font-mono">₹{parseFloat(String(s.rate || 0)).toLocaleString('en-IN')}</td>
                              <td className="py-2 px-3 text-center text-slate-500">{s.tax_pct ? `${s.tax_pct}%` : '—'}</td>
                              <td className="py-2 px-3 text-right font-bold text-slate-800 font-mono">
                                ₹{itemAmt.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Financial & Billing Summary */}
              <div className="bg-gradient-to-br from-slate-900 to-slate-800 text-white rounded-xl p-4 sm:p-5 shadow-sm">
                <div className="flex items-center justify-between pb-3 border-b border-slate-700/60 mb-4">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-blue-400 text-lg">account_balance_wallet</span>
                    <h3 className="text-xs font-black uppercase tracking-wider text-slate-200">Financial Summary</h3>
                  </div>
                  {job?.invoice?.invoice_no ? (
                    <span className="text-xs text-blue-300 font-mono">Invoice: {job.invoice.invoice_no}</span>
                  ) : estimate?.estimate_no ? (
                    <span className="text-xs text-purple-300 font-mono">Estimate: {estimate.estimate_no}</span>
                  ) : null}
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
                  <div className="bg-slate-800/80 p-3 rounded-xl border border-slate-700/50">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block mb-0.5">Total Billed</span>
                    <span className="text-base sm:text-lg font-black font-mono text-white">
                      ₹{grandBilledTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>

                  <div className="bg-slate-800/80 p-3 rounded-xl border border-slate-700/50">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block mb-0.5">Advance Paid</span>
                    <span className="text-base sm:text-lg font-black font-mono text-cyan-400">
                      ₹{totalAdvance.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>

                  <div className="bg-slate-800/80 p-3 rounded-xl border border-slate-700/50">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block mb-0.5">Total Paid</span>
                    <span className="text-base sm:text-lg font-black font-mono text-emerald-400">
                      ₹{totalPaidOverall.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>

                  <div className={`p-3 rounded-xl border ${
                    balanceOutstanding > 0
                      ? 'bg-rose-950/40 border-rose-800/60 text-rose-300'
                      : 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
                  }`}>
                    <span className="text-[10px] font-bold uppercase block mb-0.5">
                      {balanceOutstanding > 0 ? 'Due Balance' : 'Fully Paid'}
                    </span>
                    <span className="text-base sm:text-lg font-black font-mono">
                      ₹{balanceOutstanding.toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                    </span>
                  </div>
                </div>
              </div>

              {/* Payment Records for this Job Card */}
              {allPayments.length > 0 && (
                <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs space-y-2">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <span className="material-symbols-outlined text-emerald-600 text-lg">payments</span>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                        Payment Receipts on this Job Card ({allPayments.length})
                      </h3>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {allPayments.map((pmt: any) => {
                      const isCurrent = paymentContext?.id === pmt.id;
                      return (
                        <div
                          key={pmt.id}
                          className={`py-2 px-3 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs transition-colors ${
                            isCurrent ? 'bg-emerald-50/70 border border-emerald-200' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <span className="font-mono font-bold text-slate-800">
                              #GMS-PR{String(pmt.id).padStart(6, '0')}
                            </span>
                            <span className="capitalize px-2 py-0.5 rounded bg-slate-100 font-semibold text-slate-700">
                              {pmt.payment_mode?.replace('_', ' ')}
                            </span>
                            <span className="text-slate-500">
                              {new Date(pmt.payment_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                            </span>
                            {pmt.staff_name && (
                              <span className="text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 text-[11px] font-bold">
                                {pmt.staff_name}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-3 self-end sm:self-auto">
                            <span className="font-mono font-extrabold text-emerald-600 text-sm">
                              ₹{parseFloat(String(pmt.amount)).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                            </span>
                            <button
                              onClick={() => printPaymentReceipt(pmt, bizGstin)}
                              className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-bold flex items-center gap-1 transition-colors"
                              title="Print this receipt"
                            >
                              <span className="material-symbols-outlined text-[13px]">print</span>
                              Receipt
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3.5 bg-white border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-500">
            {targetJobId ? (
              <span>Job Card ID: <strong className="text-slate-700 font-mono">#{targetJobId}</strong></span>
            ) : estimateId ? (
              <span>Estimate ID: <strong className="text-slate-700 font-mono">#{estimateId}</strong></span>
            ) : null}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {targetJobId && (
              <>
                <button
                  onClick={handlePrintFullJobCard}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                  title="Print full official Job Card"
                >
                  <span className="material-symbols-outlined text-sm">print</span>
                  Print Job Card
                </button>

                {job?.invoice?.invoice_no && (
                  <button
                    onClick={handlePrintInvoice}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors"
                    title="Print Invoice / Proforma"
                  >
                    <span className="material-symbols-outlined text-sm">description</span>
                    Print Invoice
                  </button>
                )}

                <button
                  onClick={handleOpenFullJobCard}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors shadow-sm"
                >
                  <span className="material-symbols-outlined text-sm">edit</span>
                  Open Full Job Card
                </button>
              </>
            )}

            <button
              onClick={onClose}
              className="px-3 py-1.5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded-lg text-xs font-bold transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}

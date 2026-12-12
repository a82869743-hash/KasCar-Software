import { useState, useEffect } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { useKillSwitchLock } from '../hooks/useKillSwitchLock';
import JobCardViewModal from '../components/JobCardViewModal';
import { printPaymentReceipt } from '../utils/printReceipt';
import { BRAND } from '../config/brand';
import { useAuth } from '../context/AuthContext';
import { can } from '../utils/permissions';
import { apiError } from '../utils/apiError';
import { getLocalDateString } from '../utils/format';
interface Payment {
  id: number;
  job_card_id?: number | null;
  estimate_id?: number | null;
  staff_id?: number | null;
  amount: number;
  payment_mode: string;
  transaction_id: string | null;
  payment_date: string;
  remarks: string | null;
  created_by_name: string | null;
  staff_name?: string | null;
  job_no: string;
  estimate_no?: string;
  invoice_no?: string;
  reg_no: string;
  car_name: string;
  owner_name: string;
}

const MODES = [
  { value: 'cash', label: 'Cash', icon: 'payments' },
  { value: 'upi', label: 'UPI', icon: 'qr_code_2' },
  { value: 'card', label: 'Card', icon: 'credit_card' },
  { value: 'bank_transfer', label: 'Bank', icon: 'account_balance' },
];

function fmtDate(d: string) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function PaymentFormModal({ prefill, onClose, onSaved }: { prefill?: any; onClose: () => void; onSaved: () => void }) {
  const [searchParams] = useSearchParams();
  const [form, setForm] = useState({
    job_card_id: prefill?.job_card_id || '',
    estimate_id: prefill?.estimate_id || '',
    staff_id: prefill?.staff_id || '',
    amount: prefill?.amount || '',
    payment_mode: 'cash',
    transaction_id: '',
    payment_date: getLocalDateString(),
    remarks: '',
  });
  const [targetType, setTargetType] = useState<'job_card' | 'estimate'>(prefill?.targetType || 'job_card');
  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState<any>(null);
  const [settleAsDiscount, setSettleAsDiscount] = useState(false);
  const [staffList, setStaffList] = useState<Array<{ id: number; name: string; role?: string }>>([]);

  useEffect(() => {
    api.get('/staff-ledger/tabs')
      .then(r => {
        const tabs = r.data?.data || [];
        const staffMembers = tabs.filter((t: any) => t.id !== null).map((t: any) => ({
          id: t.id,
          name: t.name,
          role: t.role
        }));
        setStaffList(staffMembers);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const estId = searchParams.get('estimate_id');
    const estNo = searchParams.get('estimate_no');
    if (estId && estNo) {
      setTargetType('estimate');
      setForm(f => ({ ...f, estimate_id: estId }));
      setSelectedJobLabel(`${estNo}`);
      setCarSearch(estNo);
    }
  }, [searchParams]);

  const [carSearch, setCarSearch] = useState(prefill?.carSearch || '');
  const [carSuggestions, setCarSuggestions] = useState<any[]>([]);
  const [showCarDropdown, setShowCarDropdown] = useState(false);
  const [selectedJobLabel, setSelectedJobLabel] = useState(prefill?.selectedJobLabel || '');

  const [allTargetList, setAllTargetList] = useState<any[]>([]);
  const [selectedCustomerName, setSelectedCustomerName] = useState<string>('');

  useEffect(() => {
    const endpoint = targetType === 'job_card' ? '/job-cards' : '/estimate-jobs';
    api.get(endpoint, { params: { limit: 200 } })
      .then(r => setAllTargetList(r.data.data || []))
      .catch(() => setAllTargetList([]));
  }, [targetType]);

  const customerOptions = Array.from(
    allTargetList.reduce((map: Map<string, any>, item: any) => {
      const name = (item.owner_name || item.customer_name || '').trim();
      if (name) {
        if (!map.has(name)) {
          map.set(name, { name, items: [] });
        }
        map.get(name).items.push(item);
      }
      return map;
    }, new Map<string, any>()).values()
  );

  const handleCarSearch = async (val: string, forceShowAll = false) => {
    setCarSearch(val);
    setForm(f => ({ ...f, job_card_id: '', estimate_id: '' }));
    setSelectedJobLabel('');
    setSummary(null);
    if (!forceShowAll && (!val || val.length < 2)) {
      setCarSuggestions([]);
      setShowCarDropdown(false);
      return;
    }
    try {
      if (targetType === 'job_card') {
        const res = await api.get('/job-cards', { params: { search: val || undefined, limit: 20 } });
        setCarSuggestions(res.data.data || []);
      } else {
        const res = await api.get('/estimate-jobs', { params: { search: val || undefined, limit: 20 } });
        setCarSuggestions(res.data.data || []);
      }
      setShowCarDropdown(true);
    } catch {
      setCarSuggestions([]);
      setShowCarDropdown(false);
    }
  };

  const selectCarJob = (item: any) => {
    if (targetType === 'job_card') {
      setForm(f => ({ ...f, job_card_id: String(item.id), estimate_id: '' }));
      setSelectedJobLabel(`${item.job_no} — ${item.reg_no} (${item.owner_name || ''})`);
      setCarSearch(item.reg_no || item.job_no);
    } else {
      if (item.job_card_id) {
        setForm(f => ({ ...f, job_card_id: String(item.job_card_id), estimate_id: '' }));
        setSelectedJobLabel(`${item.estimate_no || item.job_no} — ${item.reg_no} (${item.customer_name || item.owner_name || ''})`);
        setCarSearch(item.reg_no || item.estimate_no || item.job_no);
      } else {
        setForm(f => ({ ...f, estimate_id: String(item.id), job_card_id: '' }));
        setSelectedJobLabel(`${item.estimate_no} — ${item.reg_no} (${item.customer_name || ''})`);
        setCarSearch(item.reg_no || item.estimate_no);
      }
    }
    setShowCarDropdown(false);
    setCarSuggestions([]);
  };

  useEffect(() => {
    if (form.job_card_id && parseInt(form.job_card_id) > 0) {
      api.get(`/customer-payments/summary/${form.job_card_id}`).then(r => setSummary(r.data)).catch(() => setSummary(null));
    } else if (form.estimate_id && parseInt(form.estimate_id) > 0) {
      api.get(`/customer-payments/summary/estimate/${form.estimate_id}`).then(r => setSummary(r.data)).catch(() => setSummary(null));
    }
  }, [form.job_card_id, form.estimate_id]);

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (saving) return;
    const hasSelection = form.job_card_id || form.estimate_id;
    if (!hasSelection || !form.amount || !form.payment_mode) {
      showToast('Selection, amount and mode required', 'error'); return;
    }
    setSaving(true);
    try {
      const payload: any = {
        amount: parseFloat(form.amount),
        payment_mode: form.payment_mode,
        transaction_id: form.transaction_id,
        payment_date: form.payment_date,
        remarks: form.remarks
      };
      if (form.job_card_id) {
        payload.job_card_id = parseInt(form.job_card_id);
      }
      if (form.estimate_id) {
        payload.estimate_id = parseInt(form.estimate_id);
      }
      if (form.staff_id) {
        payload.staff_id = parseInt(form.staff_id);
      }
      await api.post('/customer-payments', payload);

      if (settleAsDiscount && summary) {
        const discountAmt = parseFloat((summary.outstanding - parseFloat(form.amount)).toFixed(2));
        if (discountAmt > 0) {
          const discountPayload = {
            ...payload,
            amount: discountAmt,
            payment_mode: 'discount',
            transaction_id: '',
            remarks: form.remarks ? `${form.remarks} - Settlement Discount` : 'Settlement Discount'
          };
          await api.post('/customer-payments', discountPayload);
        }
      }

      showToast('Payment recorded', 'success'); onSaved(); onClose();
    } catch (err) {
      showToast(apiError(err, 'Failed to record payment'), 'error');
    }
    finally { setSaving(false); }
  };

  const cls = 'w-full px-3 py-2.5 bg-surface border border-gray-200 rounded-xl text-sm text-on-surface focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';
  const lbl = 'block text-[10px] font-bold uppercase tracking-widest text-on-surface-muted mb-1.5';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
      <motion.div initial={{ opacity: 0, scale: 0.96, y: 12 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: 12 }} className="relative bg-surface-card rounded-2xl shadow-2xl w-[95vw] sm:w-full max-w-md z-10">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-emerald-100 rounded-xl flex items-center justify-center"><span className="material-symbols-outlined text-emerald-600 text-xl">payments</span></div>
            <div><h2 className="font-headline font-extrabold text-on-surface text-base">Record Payment</h2><p className="text-[11px] text-on-surface-muted">Against Job Card / Estimate</p></div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl transition-colors"><span className="material-symbols-outlined text-on-surface-muted">close</span></button>
        </div>
        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4 max-h-[70vh] overflow-y-auto">
          {/* Target Type Selector */}
          <div>
            <label className={lbl}>Record Payment Against</label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setTargetType('job_card');
                  setForm(f => ({ ...f, job_card_id: '', estimate_id: '' }));
                  setCarSearch('');
                  setSelectedJobLabel('');
                  setSummary(null);
                  setTimeout(() => {
                    const res = api.get('/job-cards', { params: { limit: 8 } });
                    res.then(r => {
                      setCarSuggestions(r.data.data || []);
                      setShowCarDropdown(true);
                    }).catch(() => {});
                  }, 50);
                }}
                className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold uppercase tracking-wider border-2 transition-all ${
                  targetType === 'job_card' ? 'border-primary bg-primary/5 text-primary' : 'border-gray-200 hover:border-gray-300'
                }`}
              >
                Job Card
              </button>
              <button
                type="button"
                onClick={() => {
                  setTargetType('estimate');
                  setForm(f => ({ ...f, job_card_id: '', estimate_id: '' }));
                  setCarSearch('');
                  setSelectedJobLabel('');
                  setSummary(null);
                  setTimeout(() => {
                    const res = api.get('/estimate-jobs', { params: { limit: 8 } });
                    res.then(r => {
                      setCarSuggestions(r.data.data || []);
                      setShowCarDropdown(true);
                    }).catch(() => {});
                  }, 50);
                }}
                className={`flex-1 py-2 px-3 rounded-lg text-xs font-bold uppercase tracking-wider border-2 transition-all ${
                  targetType === 'estimate' ? 'border-primary bg-primary/5 text-primary' : 'border-gray-200 hover:border-gray-300'
                }`}
              >
                Estimate
              </button>
            </div>
          </div>
          {/* Multi-Vehicle Customer Select Dropdown */}
          <div className="space-y-1">
            <label className={lbl}>Filter by Customer / Multi-Car Owner</label>
            <select
              className={cls}
              value={selectedCustomerName}
              onChange={e => {
                const name = e.target.value;
                setSelectedCustomerName(name);
                setForm(f => ({ ...f, job_card_id: '', estimate_id: '' }));
                setSelectedJobLabel('');
                setSummary(null);
                if (name) {
                  const filtered = allTargetList.filter(item => (item.owner_name || item.customer_name || '').trim() === name);
                  setCarSuggestions(filtered);
                  setShowCarDropdown(true);
                } else {
                  setCarSuggestions([]);
                  setShowCarDropdown(false);
                }
              }}
            >
              <option value="">-- All Customers / Fleet Owners --</option>
              {customerOptions.map((c: any) => (
                <option key={c.name} value={c.name}>
                  👤 {c.name} ({c.items.length} {c.items.length === 1 ? 'Vehicle' : 'Vehicles / Jobs'})
                </option>
              ))}
            </select>
          </div>

          {/* If a customer is selected from dropdown, show direct car pick dropdown */}
          {selectedCustomerName && (
            <div className="space-y-1 bg-blue-50/70 p-3 rounded-xl border border-blue-200">
              <label className="block text-[10px] font-bold uppercase tracking-widest text-blue-900 mb-1">
                Select Car Brought by {selectedCustomerName} ({allTargetList.filter(item => (item.owner_name || item.customer_name || '').trim() === selectedCustomerName).length} Vehicles)
              </label>
              <select
                className={cls}
                value={form.job_card_id || form.estimate_id}
                onChange={e => {
                  const selectedId = e.target.value;
                  const filtered = allTargetList.filter(item => (item.owner_name || item.customer_name || '').trim() === selectedCustomerName);
                  const item = filtered.find((c: any) => String(c.id) === selectedId);
                  if (item) selectCarJob(item);
                }}
              >
                <option value="">-- Pick one of {selectedCustomerName}'s vehicles --</option>
                {allTargetList
                  .filter(item => (item.owner_name || item.customer_name || '').trim() === selectedCustomerName)
                  .map((item: any) => (
                    <option key={item.id} value={item.id}>
                      🚗 {item.reg_no || 'No Reg'} ({item.car_name || 'Car'}) — {targetType === 'job_card' ? item.job_no : item.estimate_no}
                    </option>
                  ))}
              </select>
            </div>
          )}

          <div className="relative">
            <label className={lbl}>
              {targetType === 'job_card' ? 'Search Car Number / Job No / Customer Name *' : 'Search Car Number / Estimate No / Customer Name *'}
            </label>
            <input
              type="text"
              className={cls}
              value={carSearch}
              onChange={e => handleCarSearch(e.target.value)}
              onFocus={() => handleCarSearch(carSearch, true)}
              onBlur={() => setTimeout(() => setShowCarDropdown(false), 200)}
              placeholder={targetType === 'job_card' ? "Type car reg, job no, or customer name..." : "Type car reg, estimate no, or customer name..."}
              autoComplete="off"
            />
            {showCarDropdown && carSuggestions.length > 0 && (
              <div className="absolute z-20 mt-1 w-full bg-white rounded-xl shadow-lg border border-gray-200 max-h-64 overflow-y-auto">
                <div className="px-3 py-1.5 bg-slate-50 border-b border-gray-100 text-[10px] font-bold text-slate-500 uppercase tracking-wider flex items-center justify-between">
                  <span>Select Car / Customer Job ({carSuggestions.length} Found)</span>
                  <span className="text-blue-600 font-semibold">Multi-Vehicle Customer Ready</span>
                </div>
                {carSuggestions.map((item: any) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectCarJob(item)}
                    className="w-full text-left px-4 py-3 hover:bg-blue-50/80 flex items-center justify-between border-b border-gray-50 last:border-b-0 transition-colors"
                  >
                    <div>
                      <div className="font-extrabold text-sm text-on-surface flex items-center gap-2">
                        <span className="text-slate-900">{item.reg_no || 'N/A'}</span>
                        <span className="text-xs text-blue-700 font-bold bg-blue-50 px-2 py-0.5 rounded-full border border-blue-200">
                          👤 {item.owner_name || item.customer_name || 'Customer'}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-1 font-medium flex items-center gap-2">
                        <span>{targetType === 'job_card' ? item.job_no : item.estimate_no}</span>
                        <span>•</span>
                        <span>{item.car_name || 'Vehicle'}</span>
                        {item.mobile_no && (
                          <>
                            <span>•</span>
                            <span className="font-mono">{item.mobile_no}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <span className={`text-[10px] font-bold px-2.5 py-1 rounded-full uppercase tracking-wider ${
                      targetType === 'job_card'
                        ? (item.status === 'completed' ? 'bg-emerald-100 text-emerald-800 border border-emerald-200' : item.status === 'in_progress' ? 'bg-blue-100 text-blue-800 border border-blue-200' : 'bg-amber-100 text-amber-800 border border-amber-200')
                        : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                    }`}>
                      {targetType === 'job_card' ? item.status : 'Estimate'}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {selectedJobLabel && (
              <div className="mt-1.5 flex items-center gap-1.5 px-2.5 py-1 bg-emerald-50 border border-emerald-200 rounded-lg w-fit">
                <span className="material-symbols-outlined text-emerald-500 text-sm">check_circle</span>
                <span className="text-[11px] font-bold text-emerald-700">{selectedJobLabel}</span>
              </div>
            )}
          </div>
          
          {summary && (
            <div className="bg-blue-50/80 rounded-xl p-4 space-y-2 text-sm">
              <div className="flex justify-between"><span className="text-on-surface-muted">Total Bill</span><span className="font-bold">₹{summary.total_bill?.toLocaleString('en-IN')}</span></div>
              <div className="flex justify-between"><span className="text-on-surface-muted">Paid</span><span className="font-bold text-emerald-600">₹{summary.total_paid?.toLocaleString('en-IN')}</span></div>
              <div className="flex justify-between border-t border-blue-200/50 pt-2"><span className="font-bold text-on-surface">Outstanding</span><span className={`font-bold ${summary.outstanding > 0 ? 'text-red-500' : 'text-emerald-600'}`}>₹{summary.outstanding?.toLocaleString('en-IN')}</span></div>
              {summary.outstanding > 0 && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setForm(f => ({ ...f, amount: String(summary.outstanding) }))}
                    className="text-xs text-primary font-bold hover:underline flex items-center gap-1"
                  >
                    <span className="material-symbols-outlined text-xs">done_all</span>
                    Settle Full Amount (₹{summary.outstanding})
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div><label className={lbl}>Amount ₹ *</label><input type="number" step="0.01" className={cls} value={form.amount} onChange={e => setForm(f => ({ ...f, amount: e.target.value }))} required /></div>
            <div><label className={lbl}>Date</label><input type="date" className={cls} value={form.payment_date} onChange={e => setForm(f => ({ ...f, payment_date: e.target.value }))} /></div>
          </div>

          {summary && parseFloat(form.amount) > 0 && parseFloat(form.amount) < summary.outstanding && (
            <div className="flex items-center gap-2 mt-2 bg-amber-50 p-2.5 rounded-xl border border-amber-200">
              <input 
                type="checkbox" 
                id="settleAsDiscount" 
                checked={settleAsDiscount} 
                onChange={e => setSettleAsDiscount(e.target.checked)} 
                className="w-4 h-4 text-primary rounded focus:ring-0 cursor-pointer" 
              />
              <label htmlFor="settleAsDiscount" className="text-xs font-bold text-amber-800 cursor-pointer select-none">
                Settle remaining ₹{(summary.outstanding - parseFloat(form.amount)).toLocaleString('en-IN')} as discount
              </label>
            </div>
          )}

          <div>
            <label className={lbl}>Payment Mode *</label>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {MODES.map(m => (
                <button type="button" key={m.value} onClick={() => setForm(f => ({ ...f, payment_mode: m.value }))}
                  className={`p-3 rounded-xl text-center border-2 transition-all ${form.payment_mode === m.value ? 'border-primary bg-primary/5' : 'border-gray-200 hover:border-gray-300'}`}>
                  <span className="material-symbols-outlined text-xl block mb-1">{m.icon}</span>
                  <span className="text-[10px] font-bold">{m.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={lbl}>RECEIVED BY STAFF (REGISTERED STAFF ACCOUNT)</label>
            <select
              className={cls}
              value={form.staff_id}
              onChange={e => setForm(f => ({ ...f, staff_id: e.target.value }))}
            >
              <option value="">-- Select Registered Staff (Optional) --</option>
              {staffList.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.role ? `(${s.role})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div><label className={lbl}>Transaction ID</label><input className={cls} value={form.transaction_id} onChange={e => setForm(f => ({ ...f, transaction_id: e.target.value }))} placeholder="UPI ref / card last 4" /></div>
          <div><label className={lbl}>Remarks</label><textarea className={cls + ' resize-none'} rows={2} value={form.remarks} onChange={e => setForm(f => ({ ...f, remarks: e.target.value }))} /></div>
        </form>
        <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
          <button onClick={onClose} className="btn-secondary text-sm py-2.5 px-5">Cancel</button>
          <button onClick={() => handleSubmit()} disabled={saving} className="btn-primary text-sm py-2.5 px-6 disabled:opacity-60">{saving ? 'Saving…' : 'Record Payment'}</button>
        </div>
      </motion.div>
    </div>
  );
}



export default function CustomerPayments() {
  const { user } = useAuth();
  const canCancelPayment = can(user, 'perm_delete_invoice');
  const cancelPayment = async (p: Payment) => {
    const amt = parseFloat(String(p.amount)).toLocaleString('en-IN');
    const reason = window.prompt(`Cancel this payment of ₹${amt}?\n\nIt will be removed from the bill, the cash book and all totals. Type the reason:`);
    if (reason === null) return;
    if (reason.trim().length < 3) { showToast('Please type a reason', 'error'); return; }
    try {
      await api.post(`/customer-payments/${p.id}/cancel`, { reason: reason.trim() });
      showToast('Payment cancelled', 'success');
      fetchPayments();
    } catch (err) {
      showToast(apiError(err, 'Failed to cancel payment'), 'error');
    }
  };
  const { isLocked } = useKillSwitchLock('customer_payments');
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<'payments' | 'estimate_payments'>('payments');
  const [viewMode, setViewMode] = useState<'history' | 'outstanding'>('history');
  const [payments, setPayments] = useState<Payment[]>([]);
  const [outstandingList, setOutstandingList] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [prefill, setPrefill] = useState<any>(null);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [filterCustomer, setFilterCustomer] = useState('');
  const [filterVehicle, setFilterVehicle] = useState('');
  const [bizGstin, setBizGstin] = useState(BRAND.gstin);

  // Job Card Details Viewer Modal State
  const [showJobCardModal, setShowJobCardModal] = useState(false);
  const [selectedJobCardId, setSelectedJobCardId] = useState<number | null>(null);
  const [selectedEstimateId, setSelectedEstimateId] = useState<number | null>(null);
  const [selectedPaymentContext, setSelectedPaymentContext] = useState<any | null>(null);

  const handleOpenJobCardModal = (payment: any) => {
    setSelectedJobCardId(payment.job_card_id || null);
    setSelectedEstimateId(payment.estimate_id || null);
    setSelectedPaymentContext(payment);
    setShowJobCardModal(true);
  };

  useEffect(() => {
    api.get('/settings')
      .then(res => {
        const val = res.data?.data?.business_gstin || res.data?.business_gstin;
        if (val) setBizGstin(val);
      })
      .catch(() => {});
  }, []);


  const activeData = viewMode === 'history' ? payments : outstandingList;

  const customerMap = activeData.reduce((map: Map<string, { count: number; vehicles: Set<string> }>, item: any) => {
    const name = (item.owner_name || item.customer_name || item.staff_name || '').trim();
    const reg = (item.reg_no || '').trim();
    if (name) {
      if (!map.has(name)) {
        map.set(name, { count: 0, vehicles: new Set<string>() });
      }
      const entry = map.get(name)!;
      entry.count += 1;
      if (reg) entry.vehicles.add(reg);
    }
    return map;
  }, new Map<string, { count: number; vehicles: Set<string> }>());

  const customerOptions = Array.from(customerMap.entries()).map(([name, meta]) => ({
    name,
    count: meta.count,
    vehicles: Array.from(meta.vehicles)
  })).sort((a, b) => a.name.localeCompare(b.name));

  const vehicleMap = activeData.reduce((map: Map<string, { carName: string; ownerName: string; count: number }>, item: any) => {
    const reg = (item.reg_no || '').trim();
    const owner = (item.owner_name || item.customer_name || '').trim();
    const car = (item.car_name || '').trim();
    if (reg) {
      if (!map.has(reg)) {
        map.set(reg, { carName: car, ownerName: owner, count: 0 });
      }
      map.get(reg)!.count += 1;
    }
    return map;
  }, new Map<string, { carName: string; ownerName: string; count: number }>());

  const vehicleOptions = Array.from(vehicleMap.entries()).map(([reg, meta]) => ({
    reg_no: reg,
    car_name: meta.carName,
    owner_name: meta.ownerName,
    count: meta.count
  })).sort((a, b) => a.reg_no.localeCompare(b.reg_no));

  const filteredPayments = payments.filter(p => {
    const name = (p.owner_name || '').trim();
    const reg = (p.reg_no || '').trim();
    if (filterCustomer && name !== filterCustomer) return false;
    if (filterVehicle && reg !== filterVehicle) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase().trim();
      if (!name.toLowerCase().includes(q) && !reg.toLowerCase().includes(q) && !(p.car_name || '').toLowerCase().includes(q) && !(p.job_no || p.estimate_no || '').toLowerCase().includes(q) && !(p.transaction_id || '').toLowerCase().includes(q) && !(p.staff_name || '').toLowerCase().includes(q) && !(p.payment_mode || '').toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const filteredOutstanding = outstandingList.filter(o => {
    const name = (o.owner_name || o.customer_name || '').trim();
    const reg = (o.reg_no || '').trim();
    if (filterCustomer && name !== filterCustomer) return false;
    if (filterVehicle && reg !== filterVehicle) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase().trim();
      if (!name.toLowerCase().includes(q) && !reg.toLowerCase().includes(q) && !(o.car_name || '').toLowerCase().includes(q) && !(o.doc_no || '').toLowerCase().includes(q) && !(o.type || '').toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const clearAllFilters = () => {
    setSearchQuery('');
    setFilterCustomer('');
    setFilterVehicle('');
    setDateFrom('');
    setDateTo('');
  };

  useEffect(() => {
    const estId = searchParams.get('estimate_id');
    const estNo = searchParams.get('estimate_no');
    if (estId) {
      if (estNo) {
        setPrefill({
          estimate_id: estId,
          targetType: 'estimate',
          carSearch: estNo,
          selectedJobLabel: estNo,
          amount: ''
        });
      }
      setShowForm(true);
    }
  }, [searchParams]);

  const fetchPayments = async () => {
    try {
      setLoading(true);
      const params: Record<string, string> = {};
      if (dateFrom) params.from = dateFrom;
      if (dateTo) params.to = dateTo;
      if (activeTab === 'estimate_payments') {
        params.estimate_only = 'true';
      } else if (activeTab === 'payments') {
        params.invoice_only = 'true';
      }
      const res = await api.get('/customer-payments', { params });
      setPayments(res.data.data || []);
    } catch { showToast('Failed to load payments', 'error'); }
    finally { setLoading(false); }
  };

  const fetchOutstanding = async () => {
    try {
      setLoading(true);
      const params: Record<string, string> = {};
      if (activeTab === 'estimate_payments') {
        params.estimate_only = 'true';
      } else if (activeTab === 'payments') {
        params.invoice_only = 'true';
      }
      const res = await api.get('/customer-payments/outstanding', { params });
      setOutstandingList(res.data.data || []);
    } catch { showToast('Failed to load outstanding balances', 'error'); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    if (isLocked) return;
    if (viewMode === 'history') {
      fetchPayments();
    } else {
      fetchOutstanding();
    }
  }, [activeTab, viewMode, dateFrom, dateTo, isLocked]);

  const totalCollected = filteredPayments.reduce((s, p) => s + parseFloat(String(p.amount)), 0);
  const totalOutstandingAmount = filteredOutstanding.reduce((s, o) => s + (o.total_billed - o.total_paid), 0);

  if (isLocked) {
    return (
      <AnimatedPage className="pt-[88px] sm:pt-24 p-4 sm:p-8 max-w-7xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-on-surface font-headline">Customer Payments</h1>
            <p className="text-on-surface-muted text-sm mt-1">Invoice and estimate payment collection ledger</p>
          </div>
        </div>
        <div className="bg-white rounded-3xl border border-gray-100 p-12 text-center shadow-sm">
          <span className="material-symbols-outlined text-4xl text-gray-300 mb-2">payments</span>
          <h3 className="text-base font-bold text-gray-700 font-headline">No Payment Transactions Found</h3>
          <p className="text-xs text-gray-400 mt-1">There are no payment records available for the selected period.</p>
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 p-4 sm:p-8 max-w-7xl mx-auto space-y-6">
      
      {/* Tab Select Header */}
      <div className="flex border-b border-gray-100 overflow-x-auto gap-2 pb-1 scrollbar-thin">
        <button onClick={() => setActiveTab('payments')} className={`px-5 py-3 text-sm font-bold uppercase tracking-wider rounded-t-xl transition-all whitespace-nowrap ${activeTab === 'payments' ? 'bg-primary text-white shadow-md' : 'text-on-surface-muted hover:text-on-surface hover:bg-gray-50'}`}>
          Invoice Payments
        </button>
        <button onClick={() => setActiveTab('estimate_payments')} className={`px-5 py-3 text-sm font-bold uppercase tracking-wider rounded-t-xl transition-all whitespace-nowrap ${activeTab === 'estimate_payments' ? 'bg-primary text-white shadow-md' : 'text-on-surface-muted hover:text-on-surface hover:bg-gray-50'}`}>
          Estimate Payments
        </button>
      </div>

      <div className="flex flex-col sm:flex-row justify-between sm:items-center items-start gap-4">
            <div>
                <h1 className="font-headline text-2xl font-extrabold text-on-surface">
                  {activeTab === 'payments' ? 'Customer Invoice Payments' : 'Customer Estimate Payments'}
                </h1>
              <p className="text-sm text-on-surface-muted mt-0.5">
                {viewMode === 'history'
                  ? `${filteredPayments.length} payment${filteredPayments.length !== 1 ? 's' : ''} • Total Collected ₹${totalCollected.toLocaleString('en-IN')}`
                  : `${filteredOutstanding.length} outstanding balance${filteredOutstanding.length !== 1 ? 's' : ''} • Total Outstanding ₹${totalOutstandingAmount.toLocaleString('en-IN')}`
                }
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => setViewMode(v => v === 'history' ? 'outstanding' : 'history')} className="btn-secondary flex items-center gap-2">
                <span className="material-symbols-outlined text-xl">{viewMode === 'history' ? 'pending_actions' : 'history'}</span>
                {viewMode === 'history' ? 'View Outstanding' : 'View History'}
              </button>
              <button
                onClick={() => {
                  setPrefill({
                    targetType: activeTab === 'payments' ? 'job_card' : 'estimate'
                  });
                  setShowForm(true);
                }}
                className="btn-primary flex items-center gap-2"
              >
                <span className="material-symbols-outlined text-xl">add</span>Record Payment
              </button>
            </div>
          </div>

          {/* Unified Filter Toolbar for BOTH History and Outstanding View */}
          <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 space-y-3">
            <div className="flex flex-wrap gap-3 items-center">
              {/* Search Bar */}
              <div className="search-bar flex-1 min-w-[240px] max-w-md bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 flex items-center gap-2">
                <span className="material-symbols-outlined text-primary text-xl">search</span>
                <input
                  type="text"
                  placeholder="Search Customer, Vehicle Reg No, Model, Doc No..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="flex-1 bg-transparent border-none focus:outline-none text-sm text-on-surface placeholder:text-gray-400"
                />
                {searchQuery && (
                  <button onClick={() => setSearchQuery('')} className="text-gray-400 hover:text-red-500 transition-colors">
                    <span className="material-symbols-outlined text-lg">close</span>
                  </button>
                )}
              </div>

              {/* Customer Filter Dropdown */}
              {customerOptions.length > 0 && (
                <select
                  value={filterCustomer}
                  onChange={e => setFilterCustomer(e.target.value)}
                  className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm font-semibold cursor-pointer focus:ring-2 focus:ring-primary/20 focus:border-primary text-on-surface max-w-xs truncate"
                >
                  <option value="">👤 All Customers ({customerOptions.length})</option>
                  {customerOptions.map(c => (
                    <option key={c.name} value={c.name}>
                      👤 {c.name} ({c.count} {c.count === 1 ? 'entry' : 'entries'}{c.vehicles.length > 0 ? ` · ${c.vehicles.join(', ')}` : ''})
                    </option>
                  ))}
                </select>
              )}

              {/* Vehicle Filter Dropdown */}
              {vehicleOptions.length > 0 && (
                <select
                  value={filterVehicle}
                  onChange={e => setFilterVehicle(e.target.value)}
                  className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm font-semibold cursor-pointer focus:ring-2 focus:ring-primary/20 focus:border-primary text-on-surface max-w-xs truncate"
                >
                  <option value="">🚗 All Vehicles ({vehicleOptions.length})</option>
                  {vehicleOptions.map(v => (
                    <option key={v.reg_no} value={v.reg_no}>
                      🚗 {v.reg_no} {v.car_name ? `(${v.car_name})` : ''} — {v.owner_name || 'Unknown Owner'}
                    </option>
                  ))}
                </select>
              )}

              {/* Date Filters for History View */}
              {viewMode === 'history' && (
                <>
                  <div className="flex items-center gap-1.5">
                    <label className="text-xs font-bold text-on-surface-muted">From:</label>
                    <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm" />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label className="text-xs font-bold text-on-surface-muted">To:</label>
                    <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-sm" />
                  </div>
                </>
              )}

              {/* Reset Filters */}
              {(searchQuery || filterCustomer || filterVehicle || dateFrom || dateTo) && (
                <button
                  onClick={clearAllFilters}
                  className="px-3 py-2 text-xs font-bold text-rose-600 bg-rose-50 hover:bg-rose-100 rounded-xl transition-colors flex items-center gap-1 ml-auto"
                >
                  <span className="material-symbols-outlined text-[15px]">filter_alt_off</span>
                  Reset Filters
                </button>
              )}
            </div>
          </div>

          {viewMode === 'history' ? (
            <>
              {/* Stat Cards */}
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="grid grid-cols-1 min-[380px]:grid-cols-2 sm:grid-cols-4 gap-4">
                {MODES.map(m => {
                  const modeTotal = filteredPayments.filter(p => p.payment_mode === m.value).reduce((s, p) => s + parseFloat(String(p.amount)), 0);
                  const count = filteredPayments.filter(p => p.payment_mode === m.value).length;
                  return (
                    <div key={m.value} className="bg-white rounded-xl shadow-sm border-l-4 border-l-primary/30 p-5">
                      <div className="flex items-center justify-between">
                        <div>
                          <p className="text-[10px] font-bold text-on-surface-muted uppercase tracking-wider mb-1">{m.label} ({count})</p>
                          <h3 className="text-xl font-headline font-extrabold text-on-surface">₹{modeTotal.toLocaleString('en-IN')}</h3>
                        </div>
                        <span className="material-symbols-outlined text-2xl text-gray-300">{m.icon}</span>
                      </div>
                    </div>
                  );
                })}
              </motion.div>

              {/* Table */}
              <div className="bg-white rounded-xl shadow-sm overflow-hidden">
                {loading ? (
                  <div className="p-16 text-center"><div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" /><p className="text-sm text-on-surface-muted">Loading…</p></div>
                ) : filteredPayments.length === 0 ? (
                  <div className="p-20 text-center"><span className="material-symbols-outlined text-5xl text-gray-200 block mb-3">payments</span><p className="font-bold text-on-surface-muted">No payments found for selected filters</p></div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table min-w-[800px]">
                      <thead><tr><th>Job / Estimate</th><th>Customer</th><th>Vehicle</th><th>Amount</th><th>Mode</th><th>Date</th><th>Received By Staff</th><th>Ref ID</th><th>Actions</th></tr></thead>
                      <tbody>
                        {filteredPayments.map((p, i) => (
                          <motion.tr key={p.id} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.02 }} className="hover:bg-blue-50/30 transition-colors">
                            <td>
                              <button
                                type="button"
                                onClick={() => handleOpenJobCardModal(p)}
                                className="text-sm font-bold text-primary hover:text-blue-700 hover:underline font-mono text-left flex items-center gap-1 group cursor-pointer transition-colors"
                                title="Click to view Job Card details"
                              >
                                <span>{p.job_no || p.estimate_no || `#${p.id}`}</span>
                                <span className="material-symbols-outlined text-[13px] opacity-0 group-hover:opacity-100 transition-opacity text-blue-600">visibility</span>
                              </button>
                            </td>
                            <td><span className="text-sm font-bold text-on-surface">{p.owner_name || '—'}</span></td>
                            <td>
                              {p.reg_no && <span className="inline-block px-2 py-0.5 bg-blue-50 rounded text-[11px] font-bold font-mono text-blue-700">{p.reg_no}</span>}
                              {p.car_name && <span className="text-xs text-on-surface-muted ml-1">{p.car_name}</span>}
                            </td>
                            <td><span className="text-sm font-bold text-emerald-600">₹{parseFloat(String(p.amount)).toLocaleString('en-IN')}</span></td>
                            <td><span className="capitalize text-sm">{p.payment_mode?.replace('_', ' ')}</span></td>
                            <td><span className="text-sm text-on-surface">{fmtDate(p.payment_date)}</span></td>
                            <td>
                              {p.staff_name ? (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-800 rounded-full text-xs font-bold border border-amber-200">
                                  <span className="material-symbols-outlined text-[13px]">person</span>
                                  {p.staff_name}
                                </span>
                              ) : (
                                <span className="text-xs text-on-surface-muted">—</span>
                              )}
                            </td>
                            <td><span className="text-xs text-on-surface-muted font-mono">{p.transaction_id || '—'}</span></td>
                            <td>
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => handleOpenJobCardModal(p)}
                                  className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/70 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs cursor-pointer"
                                  title="View Job Card for this payment"
                                >
                                  <span className="material-symbols-outlined text-sm">assignment</span>
                                  Job Card
                                </button>
                                <button
                                  type="button"
                                  onClick={() => printPaymentReceipt(p, bizGstin)}
                                  className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200/70 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs cursor-pointer"
                                  title="Print Payment Receipt"
                                >
                                  <span className="material-symbols-outlined text-sm">print</span>
                                  Receipt
                                </button>
                                {canCancelPayment && (
                                  <button
                                    type="button"
                                    onClick={() => cancelPayment(p)}
                                    className="px-2.5 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200/70 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs cursor-pointer"
                                    title="Cancel a wrong payment"
                                  >
                                    <span className="material-symbols-outlined text-sm">undo</span>
                                    Cancel
                                  </button>
                                )}
                              </div>
                            </td>
                          </motion.tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : (
            /* Outstanding Balances View */
            <>
              {/* Stat Cards for Outstanding View */}
              <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white rounded-xl shadow-sm border-l-4 border-l-red-500 p-5">
                  <p className="text-[10px] font-bold text-on-surface-muted uppercase tracking-wider mb-1">
                    {filterCustomer || filterVehicle || searchQuery ? 'Filtered Outstanding' : 'Total Outstanding Balance'}
                  </p>
                  <h3 className="text-2xl font-headline font-extrabold text-red-500">
                    ₹{totalOutstandingAmount.toLocaleString('en-IN')}
                  </h3>
                </div>
                <div className="bg-white rounded-xl shadow-sm border-l-4 border-l-amber-500 p-5">
                  <p className="text-[10px] font-bold text-on-surface-muted uppercase tracking-wider mb-1">Pending Outstanding Entries</p>
                  <h3 className="text-2xl font-headline font-extrabold text-on-surface">
                    {filteredOutstanding.length} <span className="text-xs text-on-surface-muted font-normal">of {outstandingList.length} total</span>
                  </h3>
                </div>
                <div className="bg-white rounded-xl shadow-sm border-l-4 border-l-blue-500 p-5">
                  <p className="text-[10px] font-bold text-on-surface-muted uppercase tracking-wider mb-1">Active Filter Context</p>
                  <div className="text-sm font-bold text-on-surface truncate space-x-1">
                    {filterCustomer && <span className="inline-block px-2 py-0.5 bg-blue-50 text-blue-700 rounded text-xs">👤 {filterCustomer}</span>}
                    {filterVehicle && <span className="inline-block px-2 py-0.5 bg-purple-50 text-purple-700 rounded text-xs">🚗 {filterVehicle}</span>}
                    {searchQuery && <span className="inline-block px-2 py-0.5 bg-amber-50 text-amber-700 rounded text-xs">🔍 "{searchQuery}"</span>}
                    {!filterCustomer && !filterVehicle && !searchQuery && <span className="text-xs text-slate-400 font-normal">Showing all customer balances</span>}
                  </div>
                </div>
              </motion.div>

              {/* Outstanding Balances Table */}
              <div className="bg-white rounded-xl shadow-sm overflow-hidden">
                {loading ? (
                  <div className="p-16 text-center"><div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" /><p className="text-sm text-on-surface-muted">Loading…</p></div>
                ) : filteredOutstanding.length === 0 ? (
                  <div className="p-20 text-center"><span className="material-symbols-outlined text-5xl text-gray-200 block mb-3">pending_actions</span><p className="font-bold text-on-surface-muted">No pending outstanding payments found for selected filters</p></div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table min-w-[800px]">
                      <thead><tr><th>Document No</th><th>Type</th><th>Customer</th><th>Vehicle</th><th>Billed</th><th>Paid</th><th>Outstanding</th><th>Action</th></tr></thead>
                      <tbody>
                        {filteredOutstanding.map((item, i) => {
                          const bal = item.total_billed - item.total_paid;
                          return (
                            <motion.tr key={item.job_card_id ? `jc-${item.job_card_id}` : `est-${item.estimate_id}`} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.02 }} className="hover:bg-blue-50/30 transition-colors">
                              <td>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedJobCardId(item.job_card_id || null);
                                    setSelectedEstimateId(item.estimate_id || null);
                                    setSelectedPaymentContext(null);
                                    setShowJobCardModal(true);
                                  }}
                                  className="text-sm font-bold text-primary hover:text-blue-700 hover:underline font-mono text-left flex items-center gap-1 group cursor-pointer transition-colors"
                                  title="Click to view Job Card details"
                                >
                                  <span>{item.doc_no}</span>
                                  <span className="material-symbols-outlined text-[13px] opacity-0 group-hover:opacity-100 transition-opacity text-blue-600">visibility</span>
                                </button>
                              </td>
                              <td>
                                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                  item.type === 'GST Invoice' ? 'bg-cyan-100 text-cyan-700' : item.type === 'Estimate Invoice' ? 'bg-amber-100 text-amber-700' : 'bg-blue-100 text-blue-700'
                                }`}>
                                  {item.type}
                                </span>
                              </td>
                              <td><span className="text-sm font-bold text-on-surface">{item.owner_name || '—'}</span></td>
                              <td>
                                {item.reg_no && <span className="inline-block px-2 py-0.5 bg-blue-50 rounded text-[11px] font-bold font-mono text-blue-700">{item.reg_no}</span>}
                                {item.car_name && <span className="text-xs text-on-surface-muted ml-1">{item.car_name}</span>}
                              </td>
                              <td><span className="text-sm font-medium">₹{parseFloat(String(item.total_billed)).toLocaleString('en-IN')}</span></td>
                              <td><span className="text-sm font-medium text-emerald-600">₹{parseFloat(String(item.total_paid)).toLocaleString('en-IN')}</span></td>
                              <td><span className="text-sm font-bold text-red-500">₹{bal.toLocaleString('en-IN')}</span></td>
                              <td className="flex items-center gap-1.5 py-3 flex-wrap">
                                {(item.job_card_id || item.estimate_id) && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedJobCardId(item.job_card_id || null);
                                      setSelectedEstimateId(item.estimate_id || null);
                                      setSelectedPaymentContext(null);
                                      setShowJobCardModal(true);
                                    }}
                                    className="px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200/70 rounded-lg text-xs font-bold flex items-center gap-1 transition-all shadow-2xs hover:shadow-xs cursor-pointer"
                                    title="View Job Card details"
                                  >
                                    <span className="material-symbols-outlined text-sm">assignment</span>
                                    Job Card
                                  </button>
                                )}

                                <button
                                  onClick={() => {
                                    setPrefill({
                                      job_card_id: item.job_card_id ? String(item.job_card_id) : '',
                                      estimate_id: item.estimate_id ? String(item.estimate_id) : '',
                                      amount: String(bal),
                                      targetType: item.job_card_id ? 'job_card' : 'estimate',
                                      carSearch: item.reg_no || item.doc_no,
                                      selectedJobLabel: item.doc_no
                                    });
                                    setShowForm(true);
                                  }}
                                  className="px-3 py-1 bg-primary text-white rounded-lg text-xs font-bold uppercase tracking-wider hover:bg-primary-hover transition-colors shadow-2xs"
                                >
                                  Pay Now
                                </button>

                                {item.job_card_id && (
                                  <button
                                    onClick={async () => {
                                      try {
                                        await api.patch('/customer-payments/approve-invoice', {
                                          job_card_id: item.job_card_id,
                                          invoice_type: item.type === 'GST Invoice' ? 'gst' : 'non_gst'
                                        });
                                        showToast('Payment status approved successfully', 'success');
                                        fetchOutstanding();
                                      } catch {
                                        showToast('Failed to approve payment status', 'error');
                                      }
                                    }}
                                    className="px-2.5 py-1 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                                  >
                                    <span className="material-symbols-outlined text-xs">check_circle</span>
                                    Approve
                                  </button>
                                )}
                              </td>
                            </motion.tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

      <AnimatePresence>
        {showForm && <PaymentFormModal prefill={prefill} onClose={() => { setShowForm(false); setPrefill(null); }} onSaved={() => { fetchPayments(); fetchOutstanding(); }} />}
      </AnimatePresence>

      <AnimatePresence>
        {showJobCardModal && (
          <JobCardViewModal
            jobCardId={selectedJobCardId}
            estimateId={selectedEstimateId}
            paymentContext={selectedPaymentContext}
            bizGstin={bizGstin}
            onClose={() => {
              setShowJobCardModal(false);
              setSelectedJobCardId(null);
              setSelectedEstimateId(null);
              setSelectedPaymentContext(null);
            }}
            onNavigateToJobCard={(id) => {
              setShowJobCardModal(false);
              navigate(`/job-cards/${id}/edit`);
            }}
          />
        )}
      </AnimatePresence>
    </AnimatedPage>
  );
}

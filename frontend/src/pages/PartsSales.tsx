import { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { formatCurrency, getLocalDateString } from '../utils/format';

interface Part {
  id: number;
  part_name: string;
  part_code: string;
  stock_qty: number;
  selling_price: number;
}

interface Sale {
  id: number;
  part_id: number;
  part_name: string;
  part_code: string;
  quantity: number;
  unit_price: number;
  total_amount: number;
  customer_name: string;
  payment_mode: string;
  sale_date: string;
}

export default function PartsSales() {
  const [dateFilter, setDateFilter] = useState(getLocalDateString());
  const [sales, setSales] = useState<Sale[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Form state
  const [formPartId, setFormPartId] = useState<number | ''>('');
  const [formQty, setFormQty] = useState(1);
  const [formCustomer, setFormCustomer] = useState('');
  const [formPaymentMode, setFormPaymentMode] = useState('cash');
  const [submitting, setSubmitting] = useState(false);

  const fetchSales = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/parts-sales', { params: { date: dateFilter } });
      setSales(res.data.data || res.data);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [dateFilter]);

  const fetchParts = useCallback(async () => {
    try {
      const res = await api.get('/parts');
      setParts(res.data.data || res.data);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { fetchSales(); }, [fetchSales]);
  useEffect(() => { fetchParts(); }, [fetchParts]);

  const selectedPart = parts.find((p) => p.id === formPartId);
  const unitPrice = selectedPart?.selling_price || 0;
  const lineTotal = unitPrice * formQty;

  const handleRecordSale = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formPartId) return;

    setSubmitting(true);
    try {
      const res = await api.post('/parts-sales', {
        part_id: formPartId,
        quantity: formQty,
        unit_price: unitPrice,
        customer_name: formCustomer || 'Walk-in',
        payment_mode: formPaymentMode,
      });
      setToast({ type: 'success', msg: `Sale recorded — ${res.data.part_name}, ${formatCurrency(res.data.total_amount)} (${res.data.remaining_stock} left in stock)` });
      setFormPartId('');
      setFormQty(1);
      setFormCustomer('');
      setFormPaymentMode('cash');
      fetchSales();
      fetchParts();
    } catch (err: any) {
      setToast({ type: 'error', msg: err.response?.data?.error || 'Failed to record sale' });
    } finally {
      setSubmitting(false);
      setTimeout(() => setToast(null), 5000);
    }
  };

  const fmt = (n: number) => formatCurrency(n);
  const totalRevenue = sales.reduce((sum, s) => sum + s.total_amount, 0);
  const totalUnits = sales.reduce((sum, s) => sum + s.quantity, 0);

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 p-4 sm:p-8 space-y-8">
      {/* Toast */}
      {toast && (
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          className={`fixed top-6 right-6 z-50 px-6 py-4 rounded-2xl shadow-2xl text-sm font-bold flex items-center gap-3 border max-w-md ${
            toast.type === 'success'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-red-50 text-red-700 border-red-200'
          }`}
        >
          <span className="material-symbols-outlined text-lg">
            {toast.type === 'success' ? 'check_circle' : 'error'}
          </span>
          {toast.msg}
        </motion.div>
      )}

      {/* Page Header */}
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h2 className="text-3xl font-extrabold font-headline tracking-tight text-on-surface">Parts Sales</h2>
          <p className="text-on-surface-variant font-medium flex items-center gap-1.5 mt-1">
            <span className="material-symbols-outlined text-sm">point_of_sale</span>
            Record sales and track parts revenue
          </p>
        </div>
        <div className="flex items-center gap-2 bg-white p-2 px-3 rounded-xl shadow-sm border border-gray-100 w-full sm:w-auto">
          <span className="material-symbols-outlined text-primary text-sm">calendar_month</span>
          <input
            type="date"
            className="bg-transparent border-none p-0 text-sm font-semibold focus:ring-0 cursor-pointer w-full sm:w-32"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
          />
        </div>
      </header>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
        <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-100 flex flex-col gap-1 border-l-4 border-l-primary">
          <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Today's Sales</span>
          <span className="text-3xl font-extrabold font-headline text-primary">{sales.length}</span>
        </div>
        <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-100 flex flex-col gap-1 border-l-4 border-l-emerald-500">
          <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Revenue</span>
          <span className="text-3xl font-extrabold font-headline text-emerald-600">{fmt(totalRevenue)}</span>
        </div>
        <div className="bg-white rounded-xl p-5 shadow-sm border border-gray-100 flex flex-col gap-1 border-l-4 border-l-secondary">
          <span className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Units Sold</span>
          <span className="text-3xl font-extrabold font-headline text-slate-600">{totalUnits}</span>
        </div>
      </div>

      {/* Main Content — Record Sale Form + Sales Table */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Record Sale Form */}
        <motion.div
          initial={{ opacity: 0, x: -12 }}
          animate={{ opacity: 1, x: 0 }}
          className="bg-white rounded-xl overflow-hidden shadow-sm border border-gray-100 lg:col-span-1"
        >
          <div className="px-6 py-5 border-b border-gray-100 flex items-center gap-3">
            <div className="p-2 bg-emerald-500/10 rounded-lg text-emerald-600">
              <span className="material-symbols-outlined">add_shopping_cart</span>
            </div>
            <h3 className="text-lg font-bold font-headline">Record New Sale</h3>
          </div>
          <form onSubmit={handleRecordSale} className="p-6 space-y-5">
            {/* Part Selection */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Part / Product *</label>
              <select
                value={formPartId}
                onChange={(e) => setFormPartId(e.target.value ? Number(e.target.value) : '')}
                required
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-semibold appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              >
                <option value="">Select part...</option>
                {parts
                  .filter((p) => p.stock_qty > 0)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.part_name} ({p.part_code}) — Stock: {p.stock_qty}
                    </option>
                  ))}
              </select>
            </div>

            {/* Selected Part Details */}
            {selectedPart && (
              <div className="bg-primary/5 rounded-xl p-4 border border-primary/10 flex items-center justify-between">
                <div>
                  <p className="text-sm font-bold text-primary">{selectedPart.part_name}</p>
                  <p className="text-[10px] text-on-surface-variant font-bold uppercase tracking-wider mt-0.5">
                    {selectedPart.part_code} · {selectedPart.stock_qty} in stock
                  </p>
                </div>
                <p className="text-lg font-extrabold text-primary font-headline">{fmt(selectedPart.selling_price)}</p>
              </div>
            )}

            {/* Quantity */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Quantity *</label>
              <input
                type="number"
                min={1}
                max={selectedPart?.stock_qty || 1}
                value={formQty}
                onChange={(e) => setFormQty(Math.max(1, Number(e.target.value)))}
                required
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              />
            </div>

            {/* Customer Name */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Customer Name</label>
              <input
                type="text"
                placeholder="Walk-in customer"
                value={formCustomer}
                onChange={(e) => setFormCustomer(e.target.value)}
                className="w-full bg-gray-50 border border-gray-200 rounded-xl px-4 py-3 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
              />
            </div>

            {/* Payment Mode */}
            <div className="space-y-2">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Payment Mode *</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {['cash', 'upi', 'card', 'credit'].map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setFormPaymentMode(mode)}
                    className={`py-2.5 rounded-xl text-[10px] font-bold uppercase tracking-wider border-2 transition-all duration-150 ${
                      formPaymentMode === mode
                        ? 'bg-primary text-white border-primary shadow-lg shadow-primary/20'
                        : 'bg-gray-50 text-on-surface-variant border-gray-200 hover:border-primary/30'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {/* Line Total */}
            {selectedPart && (
              <div className="bg-[#0A0A0A] rounded-2xl p-5 text-white relative overflow-hidden">
                <div className="absolute -right-10 -top-10 w-40 h-40 bg-primary/30 rounded-full blur-[60px]"></div>
                <div className="relative z-10 flex justify-between items-center">
                  <div>
                    <p className="text-[10px] font-bold text-white/60 uppercase tracking-widest">Line Total</p>
                    <p className="text-xs text-white/80 mt-1">
                      {formQty} × {fmt(unitPrice)}
                    </p>
                  </div>
                  <p className="text-3xl font-extrabold font-headline">{fmt(lineTotal)}</p>
                </div>
              </div>
            )}

            <motion.button
              whileHover={{ scale: 1.01 }}
              whileTap={{ scale: 0.98 }}
              type="submit"
              disabled={submitting || !formPartId}
              className="w-full bg-primary hover:bg-primary/90 text-white py-3.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-all shadow-md shadow-primary/20 disabled:opacity-50 active:scale-[0.98]"
            >
              <span className="material-symbols-outlined text-lg">
                {submitting ? 'progress_activity' : 'receipt'}
              </span>
              {submitting ? 'Recording...' : 'Record Sale'}
            </motion.button>
          </form>
        </motion.div>

        {/* Sales Table */}
        <motion.div
          initial={{ opacity: 0, x: 12 }}
          animate={{ opacity: 1, x: 0 }}
          className="bg-white rounded-xl overflow-hidden shadow-sm border border-gray-100 lg:col-span-2"
        >
          <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-primary/10 rounded-lg text-primary">
                <span className="material-symbols-outlined">receipt_long</span>
              </div>
              <h3 className="text-lg font-bold font-headline">Sales Ledger</h3>
            </div>
            <span className="text-xs font-bold text-on-surface-variant uppercase tracking-widest bg-gray-100 px-3 py-1.5 rounded-full">
              {sales.length} records
            </span>
          </div>

          {loading ? (
            <div className="flex justify-center py-16">
              <span className="text-sm font-semibold text-on-surface-variant animate-pulse">Loading sales...</span>
            </div>
          ) : sales.length === 0 ? (
            <div className="p-12 text-center">
              <span className="material-symbols-outlined text-4xl text-on-surface-variant/30 mb-3 block">
                shopping_cart
              </span>
              <p className="text-sm font-bold text-on-surface-variant uppercase tracking-widest">No sales recorded for this date</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left min-w-[700px]">
                <thead className="text-xs font-bold text-on-surface-variant uppercase tracking-wider bg-gray-50/50">
                  <tr className="border-b border-gray-100">
                    <th className="py-3 px-6">Part</th>
                    <th className="py-3 px-6">Customer</th>
                    <th className="py-3 px-6 text-center">Qty</th>
                    <th className="py-3 px-6">Unit Price</th>
                    <th className="py-3 px-6">Mode</th>
                    <th className="py-3 px-6 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="text-sm">
                  {sales.map((sale, idx) => (
                    <motion.tr
                      key={sale.id}
                      initial={{ opacity: 0, x: -8 }}
                      animate={{ opacity: 1, x: 0 }}
                      transition={{ delay: idx * 0.02 }}
                      className="hover:bg-gray-50 transition-colors border-b border-gray-50"
                    >
                      <td className="py-4 px-6">
                        <div>
                          <p className="text-sm font-bold text-primary">{sale.part_name}</p>
                          <p className="text-[10px] text-on-surface-variant font-bold uppercase tracking-wider">{sale.part_code}</p>
                        </div>
                      </td>
                      <td className="py-4 px-6">
                        <span className="text-sm font-medium text-on-surface">{sale.customer_name || 'Walk-in'}</span>
                      </td>
                      <td className="py-4 px-6 text-center">
                        <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 text-primary text-xs font-bold">
                          {sale.quantity}
                        </span>
                      </td>
                      <td className="py-4 px-6">
                        <span className="text-sm font-medium text-on-surface">{fmt(sale.unit_price)}</span>
                      </td>
                      <td className="py-4 px-6">
                        <span className="text-[10px] font-bold uppercase tracking-wider text-on-surface-variant bg-gray-100 px-2 py-1 rounded-md">
                          {sale.payment_mode}
                        </span>
                      </td>
                      <td className="py-4 px-6 text-right">
                        <span className="text-sm font-extrabold text-primary">{fmt(sale.total_amount)}</span>
                      </td>
                    </motion.tr>
                  ))}
                  <tr className="bg-gray-50/80 border-t border-gray-200">
                    <td colSpan={5} className="py-4 px-6 text-right font-bold text-xs uppercase tracking-widest text-on-surface-variant">
                      Total Revenue:
                    </td>
                    <td className="py-4 px-6 text-right font-extrabold text-primary text-lg">{fmt(totalRevenue)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </motion.div>
      </div>
    </AnimatedPage>
  );
}

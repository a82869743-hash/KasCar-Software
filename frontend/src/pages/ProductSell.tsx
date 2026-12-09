import { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { formatCurrency, getLocalDateString } from '../utils/format';

interface ProductSale {
  id: number;
  product_name: string;
  price: number;
  customer_name: string | null;
  payment_mode: string;
  sale_date: string;
}

const emptyForm = { product_name: '', price: '', customer_name: '', payment_mode: 'cash' };

export default function ProductSell() {
  const [form, setForm] = useState(emptyForm);
  const [sales, setSales] = useState<ProductSale[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const today = getLocalDateString();

  const fetchSales = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/product-sales', { params: { date: today } });
      setSales(res.data.data);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [today]);

  useEffect(() => { fetchSales(); }, [fetchSales]);

  const handleSubmit = async () => {
    if (!form.product_name.trim()) {
      showToast('Enter product name', 'error'); return;
    }
    if (!form.price || parseFloat(form.price) <= 0) {
      showToast('Enter a valid price', 'error'); return;
    }

    setSaving(true);
    try {
      await api.post('/product-sales', {
        product_name: form.product_name.trim(),
        price: parseFloat(form.price),
        customer_name: form.customer_name.trim() || null,
        payment_mode: form.payment_mode,
      });
      showToast('Sale recorded successfully!', 'success');
      setForm(emptyForm);
      fetchSales();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to record sale', 'error');
    } finally { setSaving(false); }
  };

  const fmt = (n: number) => formatCurrency(n);
  const fmtTime = (d: string) => new Date(d).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
  const todayTotal = sales.reduce((acc, s) => acc + parseFloat(String(s.price)), 0);

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-12 max-w-[1200px] mx-auto space-y-8">
      {/* Page Header */}
      <div className="flex flex-col gap-1">
        <span className="text-[10px] font-label font-bold uppercase tracking-[0.15em] text-primary">Revenue</span>
        <h1 className="text-4xl font-headline font-extrabold text-on-surface tracking-tight">Product Sell</h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-10 gap-8">
        
        {/* Left: Sell Form (40%) */}
        <div className="lg:col-span-4">
          <div className="premium-card bg-gradient-to-br from-primary to-primary-light border-0 text-white p-8 relative overflow-hidden">
            {/* Background Effects */}
            <div className="absolute inset-0 opacity-10 pointer-events-none bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-white via-transparent to-transparent"></div>
            <div className="absolute -right-12 -top-12 w-48 h-48 bg-white/20 rounded-full opacity-50 blur-3xl"></div>

            <h4 className="relative font-headline text-lg font-extrabold uppercase tracking-widest mb-8 flex items-center gap-2 text-white">
              <span className="material-symbols-outlined text-secondary-light">storefront</span>
              Quick Sell
            </h4>

            <div className="relative space-y-5">
              {/* Product Name */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-white/80 mb-1.5 font-label">
                  Product Name <span className="text-secondary-light">*</span>
                </label>
                <input
                  type="text"
                  value={form.product_name}
                  onChange={e => setForm({ ...form, product_name: e.target.value })}
                  placeholder="e.g. Dashboard Polish, Air Freshener..."
                  className="w-full bg-white/10 border border-white/20 text-white rounded-xl py-3 px-4 text-sm focus:ring-1 focus:ring-white transition-all placeholder:text-white/50"
                />
              </div>

              {/* Price & Payment Mode */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-widest text-white/80 mb-1.5 font-label">
                    Price (₹) <span className="text-secondary-light">*</span>
                  </label>
                  <input
                    type="number"
                    value={form.price}
                    onChange={e => setForm({ ...form, price: e.target.value })}
                    min="1"
                    placeholder="Price"
                    className="w-full bg-white/10 border border-white/20 text-white rounded-xl py-3 px-4 text-sm focus:ring-1 focus:ring-white placeholder:text-white/50"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase tracking-widest text-white/80 mb-1.5 font-label">Payment Mode</label>
                  <select
                    value={form.payment_mode}
                    onChange={e => setForm({ ...form, payment_mode: e.target.value })}
                    className="w-full bg-white/10 border border-white/20 text-white rounded-xl py-3 px-4 text-sm focus:ring-1 focus:ring-white appearance-none cursor-pointer"
                  >
                    <option value="cash" className="text-gray-900">Cash</option>
                    <option value="upi" className="text-gray-900">UPI</option>
                    <option value="card" className="text-gray-900">Card</option>
                  </select>
                </div>
              </div>

              {/* Customer Name */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-widest text-white/80 mb-1.5 font-label">Customer Name</label>
                <input
                  type="text"
                  value={form.customer_name}
                  onChange={e => setForm({ ...form, customer_name: e.target.value })}
                  placeholder="Optional — for walk-in records"
                  className="w-full bg-white/10 border border-white/20 text-white rounded-xl py-3 px-4 text-sm focus:ring-1 focus:ring-white transition-all placeholder:text-white/50"
                />
              </div>

              {/* Price Preview + Submit */}
              <div className="pt-5 border-t border-white/20 mt-4">
                <div className="flex justify-between items-end mb-6">
                  <span className="text-xs font-medium text-white/80 font-label uppercase tracking-widest">Amount</span>
                  <span className="text-3xl font-black text-white font-headline">
                    {form.price ? fmt(parseFloat(form.price)) : '₹0'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleSubmit}
                  disabled={saving}
                  className="w-full py-4 bg-white text-primary font-black uppercase tracking-widest text-sm rounded-xl shadow-[0_10px_20px_-5px_rgba(255,255,255,0.3)] hover:brightness-110 active:scale-[0.98] transition-all disabled:opacity-50 disabled:active:scale-100 flex items-center justify-center gap-2"
                >
                  <span className="material-symbols-outlined text-lg">sell</span>
                  {saving ? 'Recording...' : 'Record Sale'}
                </button>
              </div>
            </div>
          </div>

          {/* Today's Summary Card */}
          <div className="mt-6 glass-card-solid p-6">
            <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2 font-label">Today's Product Sales</p>
            <div className="flex items-baseline justify-between">
              <h3 className="text-3xl font-black text-primary font-headline">{fmt(todayTotal)}</h3>
              <span className="text-sm font-bold text-on-surface-muted">{sales.length} sales</span>
            </div>
          </div>
        </div>

        {/* Right: Today's Sales History (60%) */}
        <div className="lg:col-span-6 glass-card-solid overflow-hidden flex flex-col border-t-4 border-t-primary">
          <div className="px-6 py-5 border-b border-gray-100 flex flex-col sm:flex-row justify-between sm:items-center items-start gap-4 bg-surface/50 backdrop-blur-md">
            <h4 className="font-bold font-headline text-on-surface flex items-center gap-2">
              <span className="material-symbols-outlined text-primary">receipt_long</span>
              Today's Sales Log
            </h4>
            <span className="text-[10px] font-bold uppercase tracking-widest text-primary bg-primary-50 px-3 py-1.5 rounded-full font-label border border-primary/20">
              {new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
            </span>
          </div>

          <div className="overflow-x-auto flex-1">
            <table className="data-table min-w-[700px]">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Product</th>
                  <th>Customer</th>
                  <th>Payment</th>
                  <th className="text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  <tr><td colSpan={5} className="px-6 py-12 text-center text-sm font-medium text-on-surface-muted animate-pulse">Loading sales data...</td></tr>
                ) : sales.length === 0 ? (
                  <tr><td colSpan={5} className="px-6 py-12 text-center text-sm font-medium text-on-surface-muted">No sales recorded today. Use the form to record your first sale.</td></tr>
                ) : (
                  sales.map(s => (
                    <tr key={s.id} className="hover:bg-primary-50/20 transition-colors">
                      <td className="px-6 py-4">
                        <span className="text-xs font-bold text-on-surface">{fmtTime(s.sale_date)}</span>
                      </td>
                      <td className="px-6 py-4">
                        <span className="font-bold text-primary">{s.product_name}</span>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-xs font-semibold text-on-surface">{s.customer_name || 'Walk-in'}</span>
                      </td>
                      <td className="px-6 py-4">
                        <span className={`px-3 py-1 text-[10px] font-bold uppercase tracking-wider rounded-lg inline-flex items-center gap-1 border ${
                          s.payment_mode === 'upi' ? 'bg-success-light/20 text-success-dark border-success/20' :
                          s.payment_mode === 'card' ? 'bg-secondary-light/20 text-secondary-dark border-secondary/20' :
                          'bg-surface text-primary border-gray-200'
                        }`}>
                          {s.payment_mode}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right">
                        <span className="font-bold text-primary text-sm">{fmt(s.price)}</span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {!loading && sales.length > 0 && (
            <div className="px-6 py-4 bg-gray-50/50 border-t border-gray-100 flex justify-between items-center">
              <span className="text-xs text-on-surface-muted font-medium">{sales.length} transactions today</span>
              <span className="font-bold text-primary font-headline">{fmt(todayTotal)}</span>
            </div>
          )}
        </div>
      </div>
    </AnimatedPage>
  );
}

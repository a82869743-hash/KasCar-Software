import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';

import { BRAND } from '../config/brand';
import { getLocalDateString } from '../utils/format';
// ─── Types ────────────────────────────────────────────────────
interface Booking {
  id: number;
  booking_no: string;
  customer_name: string;
  mobile_no: string;
  reg_no: string | null;
  car_name: string | null;
  service_type: string | null;
  booking_date: string;
  booking_time: string | null;
  notes: string | null;
  status: 'pending' | 'confirmed' | 'arrived' | 'cancelled';
  job_no: string | null;
}

const STATUS_OPTIONS = [
  { value: 'pending',   label: 'Pending',   color: 'bg-amber-100 text-amber-700 border-amber-200' },
  { value: 'confirmed', label: 'Confirmed', color: 'bg-blue-100 text-blue-700 border-blue-200' },
  { value: 'arrived',   label: 'Arrived',   color: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  { value: 'cancelled', label: 'Cancelled', color: 'bg-red-100 text-red-700 border-red-200' },
];

function statusStyle(status: string) {
  return STATUS_OPTIONS.find(s => s.value === status)?.color ?? 'bg-gray-100 text-gray-500';
}

function fmtDate(d: string) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtTime(t: string | null) {
  if (!t) return '—';
  const [h, m] = t.split(':');
  const hour = parseInt(h);
  const ampm = hour >= 12 ? 'PM' : 'AM';
  return `${String(hour % 12 || 12).padStart(2, '0')}:${m} ${ampm}`;
}

// ─── Booking Form Modal ────────────────────────────────────────
interface BookingFormProps {
  initial?: Booking | null;
  onClose: () => void;
  onSaved: () => void;
}

function BookingFormModal({ initial, onClose, onSaved }: BookingFormProps) {
  const [form, setForm] = useState({
    customer_name: initial?.customer_name ?? '',
    mobile_no:     initial?.mobile_no ?? '',
    reg_no:        initial?.reg_no ?? '',
    car_name:      initial?.car_name ?? '',
    service_type:  initial?.service_type ?? '',
    booking_date:  initial?.booking_date?.slice(0, 10) ?? getLocalDateString(),
    booking_time:  initial?.booking_time?.slice(0, 5) ?? '',
    notes:         initial?.notes ?? '',
  });
  const [saving, setSaving] = useState(false);

  // Auto-fill suggestions state
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeField, setActiveField] = useState<'regNo' | 'ownerName' | 'mobile' | null>(null);

  const handleAutocompleteSearch = async (val: string, field: 'regNo' | 'ownerName' | 'mobile') => {
    setActiveField(field);
    if (!val || val.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    try {
      const res = await api.get(`/customers/search-connected`, { params: { q: val } });
      setSuggestions(res.data.data || []);
      setShowSuggestions(true);
    } catch (err) {
      console.error('Connected search error:', err);
      setSuggestions([]);
    }
  };

  const handleSelectAutocomplete = (sug: any) => {
    setForm(prev => {
      const updated = { ...prev };
      if (sug.reg_no) updated.reg_no = sug.reg_no;
      updated.customer_name = sug.customer_name || '';
      updated.mobile_no = sug.customer_mobile || sug.mobile_no || '';
      if (sug.make || sug.model) {
        updated.car_name = [sug.make, sug.model, sug.variant].filter(Boolean).join(' ');
      } else if (sug.car_name) {
        updated.car_name = sug.car_name;
      }
      return updated;
    });
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveField(null);
  };

  const renderAutocompleteDropdown = (field: 'regNo' | 'ownerName' | 'mobile') => {
    if (!showSuggestions || activeField !== field || suggestions.length === 0) return null;
    return (
      <div className="absolute left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto z-50">
        {suggestions.map((sug, idx) => (
          <div
            key={idx}
            onMouseDown={() => handleSelectAutocomplete(sug)}
            className="p-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-50 last:border-0 text-xs font-medium text-on-surface"
          >
            <div className="font-bold text-on-surface flex justify-between">
              <span>{sug.customer_name}</span>
              <span className="font-mono text-[10px] text-slate-400">{sug.customer_mobile || sug.mobile_no}</span>
            </div>
            {sug.reg_no && (
              <div className="text-[10px] text-slate-500 mt-0.5">
                🚗 {sug.reg_no} · {[sug.make, sug.model].filter(Boolean).join(' ')}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!form.customer_name || !form.mobile_no || !form.booking_date) {
      showToast('Name, mobile and date are required', 'error');
      return;
    }
    setSaving(true);
    try {
      if (initial) {
        await api.put(`/advance-bookings/${initial.id}`, form);
        showToast('Booking updated', 'success');
      } else {
        await api.post('/advance-bookings', form);
        showToast('Booking created', 'success');
      }
      onSaved();
      onClose();
    } catch {
      showToast('Failed to save booking', 'error');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'w-full px-3 py-2.5 bg-surface border border-gray-200 rounded-xl text-sm text-on-surface focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all';
  const labelCls = 'block text-[10px] font-bold uppercase tracking-widest text-on-surface-muted mb-1.5';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="absolute inset-0 bg-black/40 backdrop-blur-sm"
        onClick={onClose}
      />
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.96, y: 12 }}
        className="relative bg-surface-card rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden z-10"
      >
        <div className="px-6 py-5 border-b border-gray-100 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 bg-primary/10 rounded-xl flex items-center justify-center">
              <span className="material-symbols-outlined text-primary text-xl">calendar_month</span>
            </div>
            <div>
              <h2 className="font-headline font-extrabold text-on-surface text-base">
                {initial ? 'Edit Booking' : 'New Advance Booking'}
              </h2>
              <p className="text-[11px] text-on-surface-muted">SAC Booking System</p>
            </div>
          </div>
          <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-xl transition-colors">
            <span className="material-symbols-outlined text-on-surface-muted">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="px-6 py-5 space-y-4 max-h-[70vh] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="col-span-2 relative">
              <label className={labelCls}>Customer Name *</label>
              <input
                className={inputCls}
                value={form.customer_name}
                onChange={e => {
                  const val = e.target.value;
                  setForm(f => ({ ...f, customer_name: val }));
                  handleAutocompleteSearch(val, 'ownerName');
                }}
                onFocus={() => { if (form.customer_name) setShowSuggestions(true); setActiveField('ownerName'); }}
                onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
                placeholder="Full name"
                required
              />
              {renderAutocompleteDropdown('ownerName')}
            </div>
            <div className="relative">
              <label className={labelCls}>Mobile *</label>
              <input
                className={inputCls}
                value={form.mobile_no}
                onChange={e => {
                  const val = e.target.value;
                  setForm(f => ({ ...f, mobile_no: val }));
                  handleAutocompleteSearch(val, 'mobile');
                }}
                onFocus={() => { if (form.mobile_no) setShowSuggestions(true); setActiveField('mobile'); }}
                onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
                placeholder="10-digit mobile"
                maxLength={15}
                required
              />
              {renderAutocompleteDropdown('mobile')}
            </div>
            <div className="relative">
              <label className={labelCls}>Vehicle Reg No</label>
              <input
                className={inputCls + ' uppercase font-mono'}
                value={form.reg_no}
                onChange={e => {
                  const val = e.target.value.toUpperCase();
                  setForm(f => ({ ...f, reg_no: val }));
                  handleAutocompleteSearch(val, 'regNo');
                }}
                onFocus={() => { if (form.reg_no) setShowSuggestions(true); setActiveField('regNo'); }}
                onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
                placeholder="GJ06XX0000"
              />
              {renderAutocompleteDropdown('regNo')}
            </div>
            <div>
              <label className={labelCls}>Car Name</label>
              <input
                className={inputCls}
                value={form.car_name}
                onChange={e => setForm(f => ({ ...f, car_name: e.target.value }))}
                placeholder="Maruti Swift"
              />
            </div>
            <div>
              <label className={labelCls}>Service Type</label>
              <input
                className={inputCls}
                value={form.service_type}
                onChange={e => setForm(f => ({ ...f, service_type: e.target.value }))}
                placeholder="Oil change, detailing…"
              />
            </div>
            <div>
              <label className={labelCls}>Booking Date *</label>
              <input
                type="date"
                className={inputCls}
                value={form.booking_date}
                onChange={e => setForm(f => ({ ...f, booking_date: e.target.value }))}
                required
              />
            </div>
            <div>
              <label className={labelCls}>Booking Time</label>
              <input
                type="time"
                className={inputCls}
                value={form.booking_time}
                onChange={e => setForm(f => ({ ...f, booking_time: e.target.value }))}
              />
            </div>
            <div className="col-span-2">
              <label className={labelCls}>Notes</label>
              <textarea
                className={inputCls + ' resize-none'}
                rows={3}
                value={form.notes}
                onChange={e => setForm(f => ({ ...f, notes: e.target.value }))}
                placeholder="Any special instructions…"
              />
            </div>
          </div>
        </form>

        <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
          <button onClick={onClose} className="btn-secondary text-sm py-2.5 px-5">Cancel</button>
          <button
            onClick={() => handleSubmit()}
            disabled={saving}
            className="btn-primary text-sm py-2.5 px-6 disabled:opacity-60"
          >
            {saving ? 'Saving…' : initial ? 'Update Booking' : 'Create Booking'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────
export default function AdvanceBookings() {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editBooking, setEditBooking] = useState<Booking | null>(null);
  const [todayStats, setTodayStats] = useState<any>(null);

  const fetchBookings = async () => {
    try {
      setLoading(true);
      const params: Record<string, string> = {};
      if (statusFilter !== 'all') params.status = statusFilter;
      if (dateFilter) params.date = dateFilter;
      if (search) params.search = search;

      const [listRes, todayRes] = await Promise.all([
        api.get('/advance-bookings', { params }),
        api.get('/advance-bookings/today'),
      ]);
      setBookings(listRes.data.data || []);
      setTotal(listRes.data.total || 0);
      setTodayStats(todayRes.data);
    } catch {
      showToast('Failed to load bookings', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchBookings(); }, [statusFilter, dateFilter, search]);

  const updateStatus = async (id: number, status: string) => {
    try {
      await api.patch(`/advance-bookings/${id}/status`, { status });
      showToast(`Status updated to ${status}`, 'success');
      fetchBookings();
    } catch {
      showToast('Failed to update status', 'error');
    }
  };

  const deleteBooking = async (id: number) => {
    if (!confirm('Delete this booking?')) return;
    try {
      await api.delete(`/advance-bookings/${id}`);
      showToast('Booking deleted', 'info');
      fetchBookings();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Cannot delete this booking', 'error');
    }
  };

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-12 space-y-6">

      {/* ── Page Header ── */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 w-full">
        <div>
          <h1 className="font-headline text-2xl font-extrabold text-on-surface">Advance Bookings</h1>
          <p className="text-sm text-on-surface-muted mt-0.5">
            {total} booking{total !== 1 ? 's' : ''} found
          </p>
        </div>
        <button
          onClick={() => { setEditBooking(null); setShowForm(true); }}
          className="btn-primary flex items-center gap-2"
        >
          <span className="material-symbols-outlined text-xl">add</span>
          New Booking
        </button>
      </div>

      {/* ── Today Stats ── */}
      {todayStats && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          className="grid grid-cols-2 sm:grid-cols-4 gap-4"
        >
          {[
            { label: "Today's Bookings", value: todayStats.total ?? 0, icon: 'today', color: 'border-l-blue-600' },
            { label: 'Pending',   value: todayStats.pending ?? 0,   icon: 'schedule',     color: 'border-l-amber-500' },
            { label: 'Confirmed', value: todayStats.confirmed ?? 0, icon: 'event_available', color: 'border-l-blue-500' },
            { label: 'Arrived',   value: todayStats.arrived ?? 0,   icon: 'directions_car',  color: 'border-l-emerald-500' },
          ].map(card => (
            <div key={card.label} className={`bg-white rounded-xl shadow-sm border-l-4 ${card.color} p-5`}>
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-[10px] font-bold text-on-surface-muted uppercase tracking-wider mb-1">{card.label}</p>
                  <h3 className="text-2xl font-headline font-extrabold text-on-surface">{String(card.value).padStart(2, '0')}</h3>
                </div>
                <span className="material-symbols-outlined text-2xl text-gray-300">{card.icon}</span>
              </div>
            </div>
          ))}
        </motion.div>
      )}

      {/* ── Filters ── */}
      <div className="flex flex-wrap gap-3 items-center">
        <div className="search-bar flex-1 min-w-[220px] max-w-xs bg-white shadow-sm border border-gray-100">
          <span className="material-symbols-outlined text-primary text-xl">search</span>
          <input
            type="text"
            placeholder="Name / Mobile / Reg No…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="flex-1 bg-transparent border-none focus:ring-0 text-sm text-on-surface placeholder-on-surface-muted/50"
          />
          {search && (
            <button onClick={() => setSearch('')} className="text-gray-400 hover:text-red-500">
              <span className="material-symbols-outlined text-lg">close</span>
            </button>
          )}
        </div>

        <input
          type="date"
          value={dateFilter}
          onChange={e => setDateFilter(e.target.value)}
          className="px-3 py-2.5 bg-white border border-gray-200 rounded-xl text-sm text-on-surface focus:ring-2 focus:ring-primary/20 focus:border-primary transition-all"
        />

        <div className="flex flex-wrap gap-2">
          {['all', 'pending', 'confirmed', 'arrived', 'cancelled'].map(s => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize transition-all ${
                statusFilter === s
                  ? 'bg-primary text-white shadow-sm'
                  : 'bg-white border border-gray-200 text-on-surface-variant hover:bg-gray-50'
              }`}
            >
              {s === 'all' ? 'All' : s}
            </button>
          ))}
        </div>

        {(dateFilter || search || statusFilter !== 'all') && (
          <button
            onClick={() => { setDateFilter(''); setSearch(''); setStatusFilter('all'); }}
            className="px-3 py-1.5 text-xs font-bold text-on-surface-muted hover:text-primary transition-colors flex items-center gap-1"
          >
            <span className="material-symbols-outlined text-[14px]">filter_alt_off</span>
            Clear
          </button>
        )}
      </div>

      {/* ── Bookings Table ── */}
      <div className="bg-white rounded-xl shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-16 text-center">
            <div className="w-8 h-8 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            <p className="text-sm text-on-surface-muted">Loading bookings…</p>
          </div>
        ) : bookings.length === 0 ? (
          <div className="p-20 text-center">
            <span className="material-symbols-outlined text-5xl text-gray-200 block mb-3">calendar_month</span>
            <p className="font-bold text-on-surface-muted">No bookings found</p>
            <p className="text-xs text-on-surface-muted/60 mt-1">Create your first advance booking</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-[800px]">
              <thead>
                <tr>
                  <th>Booking No</th>
                  <th>Customer</th>
                  <th>Vehicle</th>
                  <th>Date & Time</th>
                  <th>Service</th>
                  <th>Status</th>
                  <th>Job Card</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {bookings.map((b, idx) => (
                  <motion.tr
                    key={b.id}
                    initial={{ opacity: 0, x: -6 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ delay: idx * 0.02 }}
                    className="group hover:bg-blue-50/30 transition-colors"
                  >
                    <td>
                      <span className="text-sm font-bold text-primary font-mono">{b.booking_no}</span>
                    </td>
                    <td>
                      <p className="text-sm font-bold text-on-surface">{b.customer_name}</p>
                      <p className="text-[11px] text-on-surface-muted font-mono">{b.mobile_no}</p>
                    </td>
                    <td>
                      {b.reg_no && (
                        <span className="inline-block px-2.5 py-1 bg-blue-50 rounded-lg text-[11px] font-bold font-mono text-blue-700 border border-blue-200/50">
                          {b.reg_no}
                        </span>
                      )}
                      {b.car_name && (
                        <p className="text-xs text-on-surface-muted mt-0.5">{b.car_name}</p>
                      )}
                      {!b.reg_no && !b.car_name && <span className="text-on-surface-muted text-sm">—</span>}
                    </td>
                    <td>
                      <p className="text-sm font-semibold text-on-surface">{fmtDate(b.booking_date)}</p>
                      <p className="text-[11px] text-on-surface-muted font-mono">{fmtTime(b.booking_time)}</p>
                    </td>
                    <td>
                      <span className="text-sm text-on-surface-variant">{b.service_type || '—'}</span>
                    </td>
                    <td>
                      <select
                        value={b.status}
                        onChange={e => updateStatus(b.id, e.target.value)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold border cursor-pointer outline-none transition-all ${statusStyle(b.status)}`}
                      >
                        {STATUS_OPTIONS.map(opt => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {b.job_no ? (
                        <span className="text-xs font-bold text-primary font-mono">{b.job_no}</span>
                      ) : (
                        <span className="text-xs text-on-surface-muted">—</span>
                      )}
                    </td>
                    <td>
                      <div className="flex items-center justify-end gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => {
                            const formattedDate = new Date(b.booking_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
                            const formattedTime = b.booking_time ? fmtTime(b.booking_time) : '—';
                            const vehicleDetails = [b.car_name, b.reg_no].filter(Boolean).join(' - ') || 'Vehicle';
                            const msg = `Hello *${b.customer_name}*,\n\nThis is a reminder for your upcoming car service booking at *${BRAND.name}*.\n\n📅 *Date:* ${formattedDate}\n🕒 *Time:* ${formattedTime}\n🚗 *Vehicle:* ${vehicleDetails}\n📋 *Booking No:* ${b.booking_no}\n\nLooking forward to serving you! For any queries, call us at ${BRAND.phone}.\n\nThank you,\n*${BRAND.name}*`;
                            const cleanPhone = b.mobile_no.replace(/\D/g, '').slice(-10);
                            window.open(`https://wa.me/91${cleanPhone}?text=${encodeURIComponent(msg)}`, '_blank');
                          }}
                          className="p-1.5 hover:bg-emerald-50 rounded-lg transition-colors"
                          title="WhatsApp Reminder"
                        >
                          <svg viewBox="0 0 24 24" className="w-4 h-4 fill-emerald-600">
                            <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
                            <path d="M12 0C5.373 0 0 5.373 0 12c0 2.625.846 5.059 2.284 7.034L.789 23.492a.5.5 0 00.611.611l4.458-1.495A11.952 11.952 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 22c-2.387 0-4.592-.822-6.328-2.2l-.44-.352-3.276 1.098 1.098-3.276-.352-.44A9.953 9.953 0 012 12C2 6.486 6.486 2 12 2s10 4.486 10 10-4.486 10-10 10z"/>
                          </svg>
                        </button>
                        <button
                          onClick={() => { setEditBooking(b); setShowForm(true); }}
                          className="p-1.5 hover:bg-gray-100 rounded-lg transition-colors"
                          title="Edit"
                        >
                          <span className="material-symbols-outlined text-base text-on-surface-variant">edit</span>
                        </button>
                        <button
                          onClick={() => deleteBooking(b.id)}
                          className="p-1.5 hover:bg-red-50 rounded-lg transition-colors"
                          title="Delete"
                        >
                          <span className="material-symbols-outlined text-base text-red-400">delete</span>
                        </button>
                      </div>
                    </td>
                  </motion.tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Today's Upcoming (right sidebar-style card) ── */}
      {todayStats?.upcoming?.length > 0 && (
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-white rounded-xl shadow-sm p-6"
        >
          <div className="flex items-center gap-2 mb-4">
            <span className="material-symbols-outlined text-primary">schedule</span>
            <h3 className="font-headline font-bold text-on-surface">Today's Upcoming Appointments</h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {todayStats.upcoming.map((appt: any) => (
              <div key={appt.id} className="flex items-start gap-3 p-3 bg-gray-50 rounded-xl">
                <div className="w-10 h-10 bg-primary/10 rounded-lg flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-primary text-lg">person</span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-on-surface truncate">{appt.customer_name}</p>
                  <p className="text-[11px] text-on-surface-muted">{fmtTime(appt.booking_time)}</p>
                  {appt.service_type && (
                    <p className="text-[11px] text-on-surface-muted truncate">{appt.service_type}</p>
                  )}
                </div>
                <span className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${statusStyle(appt.status)}`}>
                  {appt.status}
                </span>
              </div>
            ))}
          </div>
        </motion.div>
      )}

      {/* ── Booking Form Modal ── */}
      <AnimatePresence>
        {showForm && (
          <BookingFormModal
            initial={editBooking}
            onClose={() => { setShowForm(false); setEditBooking(null); }}
            onSaved={fetchBookings}
          />
        )}
      </AnimatePresence>
    </AnimatedPage>
  );
}

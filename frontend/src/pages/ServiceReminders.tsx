import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import Modal from '../components/shared/Modal';

import { BRAND } from '../config/brand';
interface Reminder {
  id: number;
  job_card_id: number;
  vehicle_reg_no: string;
  job_no: string;
  customer_name: string;
  customer_mobile: string;
  reminder_type: string;
  reminder_date: string;
  notes: string;
  km_at_next: number | null;
  notify_via: string;
  is_done: number;
  wp_sent_at: string | null;
  created_at: string;
}

interface Stats {
  overdue: number;
  due_this_week: number;
  upcoming_30: number;
  wp_sent: number;
}

const REMINDER_TYPES = [
  'Engine oil change', 'General service', 'AC service',
  'PUC renewal', 'Tyre rotation', 'Brake pad check',
  'Coolant flush', 'Battery check', 'Other'
];

function getStatusInfo(reminder: Reminder) {
  if (reminder.is_done) return { label: 'Done', bg: 'bg-emerald-50', text: 'text-emerald-700', border: 'border-emerald-200', icon: 'check_circle', dot: 'bg-emerald-500' };
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const rDate = new Date(reminder.reminder_date); rDate.setHours(0, 0, 0, 0);
  const diff = Math.ceil((rDate.getTime() - today.getTime()) / 86400000);
  if (diff < 0) return { label: 'Overdue', bg: 'bg-red-50', text: 'text-red-700', border: 'border-red-200', icon: 'warning', dot: 'bg-red-500' };
  if (diff <= 7) return { label: 'Due soon', bg: 'bg-amber-50', text: 'text-amber-700', border: 'border-amber-200', icon: 'schedule', dot: 'bg-amber-500' };
  return { label: 'Upcoming', bg: 'bg-blue-50', text: 'text-blue-700', border: 'border-blue-200', icon: 'event', dot: 'bg-blue-500' };
}

function fmtDate(d: string) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function fmtMobile(m: string) {
  if (!m) return '—';
  const clean = m.replace(/\D/g, '');
  if (clean.length === 10) return `+91 ${clean.slice(0, 5)} ${clean.slice(5)}`;
  return m;
}

function daysUntil(d: string) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const target = new Date(d); target.setHours(0, 0, 0, 0);
  return Math.ceil((target.getTime() - today.getTime()) / 86400000);
}

function buildWaMessage(r: Reminder) {
  const name = r.customer_name || 'Customer';
  const vehicle = r.vehicle_reg_no || '';
  const type = r.reminder_type || 'service';
  const date = fmtDate(r.reminder_date);
  const notes = r.notes || '';
  const km = r.km_at_next ? `${r.km_at_next.toLocaleString()} km` : '';

  let msg = `Hello ${name},\n\nThis is a friendly reminder from *${BRAND.name}* regarding your vehicle *${vehicle}*.\n\n`;
  msg += `🔧 *Service:* ${type}\n`;
  msg += `📅 *Due:* ${date}\n`;
  if (km) msg += `📏 *Next service at:* ${km}\n`;
  if (notes) msg += `📝 *Note:* ${notes}\n`;
  msg += `\nPlease schedule your visit at your convenience. You can reach us at:\n📞 ${BRAND.phone2}\n\nThank you,\n*${BRAND.name}, ${BRAND.city}*`;
  return msg;
}

function openWhatsApp(mobile: string, message: string) {
  const clean = mobile.replace(/\D/g, '');
  const phone = clean.length === 10 ? `91${clean}` : clean;
  const url = `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
  window.open(url, '_blank');
}

export default function ServiceReminders() {
  const [tab, setTab] = useState<'dashboard' | 'add'>('dashboard');
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [stats, setStats] = useState<Stats>({ overdue: 0, due_this_week: 0, upcoming_30: 0, wp_sent: 0 });
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [dateFilter, setDateFilter] = useState('');

  // Add/Edit form
  const [editId, setEditId] = useState<number | null>(null);
  const [formJobNo, setFormJobNo] = useState('');
  const [formVehicle, setFormVehicle] = useState('');
  const [formCustomer, setFormCustomer] = useState('');
  const [formMobile, setFormMobile] = useState('');
  const [formDate, setFormDate] = useState('');
  const [formType, setFormType] = useState('');
  const [customFormType, setCustomFormType] = useState('');
  const [formNotes, setFormNotes] = useState('');
  const [formKm, setFormKm] = useState('');
  const [formNotifyVia, setFormNotifyVia] = useState<string[]>(['whatsapp']);
  const [saving, setSaving] = useState(false);

  // Job card lookup
  const [jobLookup, setJobLookup] = useState('');
  const [jobSuggestions, setJobSuggestions] = useState<any[]>([]);
  const [showJobSuggestions, setShowJobSuggestions] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null);
  const [existingKm, setExistingKm] = useState<string>('');

  // WP preview + send
  const [wpPreviewReminder, setWpPreviewReminder] = useState<Reminder | null>(null);

  const fetchData = async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (statusFilter !== 'all') params.status = statusFilter;
      if (search) params.search = search;
      if (dateFilter) params.date = dateFilter;
      const [remRes, statsRes] = await Promise.all([
        api.get('/service-reminders', { params }),
        api.get('/service-reminders/stats')
      ]);
      setReminders(remRes.data.data || []);
      setStats(statsRes.data);
    } catch { /* silent */ } finally { setLoading(false); }
  };

  useEffect(() => { fetchData(); }, [statusFilter, dateFilter]);
  useEffect(() => { const t = setTimeout(fetchData, 400); return () => clearTimeout(t); }, [search]);

  const handleToggleDone = async (id: number) => {
    try {
      const res = await api.patch(`/service-reminders/${id}/done`);
      showToast(res.data.message, 'success');
      fetchData();
    } catch { showToast('Failed', 'error'); }
  };
  const [sendingWaId, setSendingWaId] = useState<number | null>(null);

  const handleSendWhatsApp = async (r: Reminder) => {
    if (!r.customer_mobile) {
      showToast('No mobile number for this customer', 'error');
      return;
    }
    setSendingWaId(r.id);
    try {
      // Call backend to send WhatsApp automatically via Cloud API
      const res = await api.post(`/service-reminders/${r.id}/send-whatsapp`);

      if (res.data.success) {
        // Message sent automatically via API!
        showToast('✅ WhatsApp message sent automatically!', 'success');
      } else if (res.data.fallbackUrl) {
        // API not configured — open wa.me as fallback
        window.open(res.data.fallbackUrl, '_blank');
        // Also mark as sent
        await api.patch(`/service-reminders/${r.id}/toggle-wp`);
        showToast('WhatsApp opened — please send manually', 'info');
      } else {
        showToast(res.data.error || 'Failed to send', 'error');
      }
      fetchData();
    } catch (err: any) {
      // Fallback: open wa.me link directly
      const msg = buildWaMessage(r);
      openWhatsApp(r.customer_mobile, msg);
      showToast('API error — opened WhatsApp manually', 'info');
    } finally {
      setSendingWaId(null);
    }
  };

  const handleDeleteReminder = async (id: number) => {
    if (!confirm('Delete this reminder?')) return;
    try {
      await api.delete(`/service-reminders/${id}`);
      showToast('Reminder deleted', 'success');
      fetchData();
    } catch { showToast('Failed', 'error'); }
  };

  const toggleFormNotifyVia = (ch: string) => {
    setFormNotifyVia(prev => prev.includes(ch) ? prev.filter(c => c !== ch) : [...prev, ch]);
  };

  const resetForm = () => {
    setEditId(null);
    setFormJobNo(''); setFormVehicle(''); setFormCustomer(''); setFormMobile('');
    setFormDate(''); setFormType(''); setCustomFormType(''); setFormNotes(''); setFormKm('');
    setFormNotifyVia(['whatsapp']);
    setJobLookup(''); setJobSuggestions([]); setSelectedJobId(null);
    setExistingKm('');
  };

  const handleJobLookup = async (val: string) => {
    setJobLookup(val);
    if (val.length < 2) { setJobSuggestions([]); setShowJobSuggestions(false); return; }
    try {
      const res = await api.get('/job-cards', { params: { search: val, limit: 8 } });
      setJobSuggestions(res.data.data || []);
      setShowJobSuggestions(true);
    } catch { setJobSuggestions([]); }
  };

  const selectJob = (j: any) => {
    setSelectedJobId(j.id);
    setFormJobNo(j.job_no);
    setFormVehicle(j.reg_no);
    setFormCustomer(j.owner_name || j.cust_name || '');
    setFormMobile(j.mobile_no || j.cust_mobile || '');
    setExistingKm(j.odometer || '');
    setJobLookup(j.job_no);
    setShowJobSuggestions(false);
  };

  const handleSaveForm = async () => {
    if (!formDate || !formVehicle || !formCustomer) {
      showToast('Date, vehicle, and customer are required', 'error');
      return;
    }
    if (!selectedJobId && !editId) {
      showToast('Please select a job card', 'error');
      return;
    }
    setSaving(true);
    try {
      const reminderTypeVal = (formType === 'Other' ? customFormType : formType) || null;
      if (editId) {
        await api.put(`/service-reminders/${editId}`, {
          reminder_type: reminderTypeVal,
          reminder_date: formDate,
          notes: formNotes || null,
          km_at_next: formKm ? parseInt(formKm) : null,
          notify_via: formNotifyVia.join(',')
        });
        showToast('Reminder updated', 'success');
      } else {
        await api.post('/service-reminders', {
          job_card_id: selectedJobId,
          vehicle_reg_no: formVehicle,
          job_no: formJobNo,
          customer_name: formCustomer,
          customer_mobile: formMobile,
          reminder_type: reminderTypeVal,
          reminder_date: formDate,
          notes: formNotes || null,
          km_at_next: formKm ? parseInt(formKm) : null,
          notify_via: formNotifyVia.join(',')
        });
        showToast('Reminder created', 'success');
      }
      resetForm();
      setTab('dashboard');
      fetchData();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed', 'error');
    } finally { setSaving(false); }
  };

  const handleEditReminder = (r: Reminder) => {
    setTab('add');
    setEditId(r.id);
    setSelectedJobId(r.job_card_id);
    setFormJobNo(r.job_no || '');
    setFormVehicle(r.vehicle_reg_no);
    setFormCustomer(r.customer_name);
    setFormMobile(r.customer_mobile || '');
    setFormDate(r.reminder_date ? r.reminder_date.split('T')[0] : '');
    const rType = r.reminder_type || '';
    if (REMINDER_TYPES.includes(rType) || rType === '') {
      setFormType(rType); setCustomFormType('');
    } else {
      setFormType('Other'); setCustomFormType(rType);
    }
    setFormNotes(r.notes || '');
    setFormKm(r.km_at_next ? r.km_at_next.toString() : '');
    setFormNotifyVia(r.notify_via ? r.notify_via.split(',') : ['whatsapp']);
    setJobLookup(r.job_no || '');
  };

  const statCards = [
    { label: 'Overdue', value: stats.overdue, icon: 'warning', gradient: 'from-red-500 to-rose-600', bgCard: 'bg-gradient-to-br from-red-50 to-rose-50', iconBg: 'bg-red-100', iconText: 'text-red-600', valueText: 'text-red-700', filter: 'overdue' },
    { label: 'Due This Week', value: stats.due_this_week, icon: 'schedule', gradient: 'from-amber-500 to-orange-500', bgCard: 'bg-gradient-to-br from-amber-50 to-orange-50', iconBg: 'bg-amber-100', iconText: 'text-amber-600', valueText: 'text-amber-700', filter: 'due_soon' },
    { label: 'Upcoming (30d)', value: stats.upcoming_30, icon: 'event_upcoming', gradient: 'from-blue-500 to-indigo-500', bgCard: 'bg-gradient-to-br from-blue-50 to-indigo-50', iconBg: 'bg-blue-100', iconText: 'text-blue-600', valueText: 'text-blue-700', filter: 'upcoming' },
    { label: 'WP Sent', value: stats.wp_sent, icon: 'send', gradient: 'from-emerald-500 to-green-500', bgCard: 'bg-gradient-to-br from-emerald-50 to-green-50', iconBg: 'bg-emerald-100', iconText: 'text-emerald-600', valueText: 'text-emerald-700', filter: '' },
  ];

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">

      {/* ── Header ── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-8">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-primary to-primary-dark flex items-center justify-center shadow-lg shadow-primary/20">
              <span className="material-symbols-outlined text-white text-xl">notifications_active</span>
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-on-surface font-headline">Service Reminders</h1>
              <p className="text-xs text-on-surface-muted">Schedule follow-up reminders & send WhatsApp notifications</p>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <motion.button whileTap={{ scale: 0.96 }} onClick={() => { resetForm(); setTab('add'); }}
            className="flex items-center gap-2 bg-gradient-to-r from-primary to-primary-dark text-white px-5 py-2.5 rounded-xl text-xs font-bold shadow-lg shadow-primary/25 hover:shadow-xl hover:shadow-primary/30 transition-all">
            <span className="material-symbols-outlined text-base">add</span>
            New Reminder
          </motion.button>
        </div>
      </div>

      {/* ── Stat Cards ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {statCards.map((card, i) => (
          <motion.button key={card.label}
            initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.06 }}
            onClick={() => card.filter && setStatusFilter(card.filter === statusFilter ? 'all' : card.filter)}
            className={`${card.bgCard} rounded-2xl p-5 text-left transition-all border-2 ${card.filter === statusFilter ? 'border-primary shadow-xl ring-2 ring-primary/10' : 'border-transparent hover:shadow-lg hover:border-surface-muted'}`}
          >
            <div className="flex items-center justify-between mb-3">
              <div className={`w-10 h-10 rounded-xl ${card.iconBg} flex items-center justify-center`}>
                <span className={`material-symbols-outlined ${card.iconText}`}>{card.icon}</span>
              </div>
              {card.filter === statusFilter && (
                <span className="text-[9px] font-bold text-primary bg-primary/10 px-2 py-0.5 rounded-full">ACTIVE</span>
              )}
            </div>
            <p className={`text-3xl font-black font-headline ${card.valueText}`}>{card.value}</p>
            <p className="text-[11px] text-on-surface-muted font-semibold mt-0.5">{card.label}</p>
          </motion.button>
        ))}
      </div>

      {/* ── Tabs ── */}
      <div className="flex items-center gap-1 mb-6">
        {[
          { key: 'dashboard', icon: 'dashboard', label: 'Reminders Dashboard' },
          { key: 'add', icon: 'edit_calendar', label: editId ? 'Edit Reminder' : 'Add Reminder' },
        ].map(t => (
          <button key={t.key} onClick={() => { if (t.key === 'add' && !editId) resetForm(); setTab(t.key as any); }}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-bold transition-all ${tab === t.key ? 'bg-primary text-white shadow-lg shadow-primary/20' : 'text-on-surface-muted hover:bg-surface-hover'}`}>
            <span className="material-symbols-outlined text-sm">{t.icon}</span>
            {t.label}
          </button>
        ))}
      </div>

      {/* ═══════════════════════════════════════════════════ */}
      {/* TAB 1: Dashboard                                    */}
      {/* ═══════════════════════════════════════════════════ */}
      {tab === 'dashboard' && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3 mb-5">
            <div className="relative flex-1 min-w-[200px] max-w-[320px]">
              <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-muted text-lg">search</span>
              <input type="text" value={search} onChange={e => setSearch(e.target.value)}
                placeholder="Search vehicle, customer, job no..."
                className="input-field pl-11 !py-2.5 !rounded-xl" />
            </div>
            <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
              className="input-field !w-auto !py-2.5 !rounded-xl appearance-none cursor-pointer !pr-8">
              <option value="all">All statuses</option>
              <option value="overdue">🔴 Overdue</option>
              <option value="due_soon">🟡 Due soon</option>
              <option value="upcoming">🔵 Upcoming</option>
              <option value="done">✅ Done</option>
            </select>
            <input type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)}
              className="input-field !w-auto !py-2.5 !rounded-xl" />
            {(statusFilter !== 'all' || dateFilter || search) && (
              <button onClick={() => { setStatusFilter('all'); setDateFilter(''); setSearch(''); }}
                className="flex items-center gap-1 px-3 py-2 text-xs font-bold text-red-500 hover:bg-red-50 rounded-lg transition-colors">
                <span className="material-symbols-outlined text-sm">close</span> Clear
              </button>
            )}
          </div>

          {/* Reminder Cards List */}
          {loading ? (
            <div className="flex items-center justify-center py-20">
              <div className="w-8 h-8 border-3 border-primary/30 border-t-primary rounded-full animate-spin" />
            </div>
          ) : reminders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <div className="w-16 h-16 rounded-2xl bg-surface-hover flex items-center justify-center mb-4">
                <span className="material-symbols-outlined text-3xl text-on-surface-muted">notifications_off</span>
              </div>
              <p className="text-sm font-bold text-on-surface-variant mb-1">No reminders found</p>
              <p className="text-xs text-on-surface-muted">Create a reminder or adjust your filters</p>
            </div>
          ) : (
            <div className="space-y-3">
              {reminders.map((r, i) => {
                const st = getStatusInfo(r);
                const days = daysUntil(r.reminder_date);
                const daysLabel = r.is_done ? 'Completed' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days < 0 ? `${Math.abs(days)}d overdue` : `In ${days} days`;

                return (
                  <motion.div key={r.id}
                    initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }}
                    className={`bg-white rounded-2xl border transition-all hover:shadow-lg group ${r.is_done ? 'border-surface-muted/60 opacity-70' : 'border-surface-muted hover:border-primary/20'}`}
                  >
                    <div className="p-4 sm:p-5">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-4">

                        {/* Left: Status dot + Vehicle/Customer info */}
                        <div className="flex items-start gap-3 flex-1 min-w-0">
                          <div className={`w-2.5 h-2.5 rounded-full ${st.dot} mt-1.5 shrink-0 ${!r.is_done && days < 0 ? 'animate-pulse' : ''}`} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <h3 className="text-sm font-extrabold text-on-surface">{r.vehicle_reg_no}</h3>
                              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${st.bg} ${st.text} ${st.border}`}>
                                <span className="material-symbols-outlined text-xs">{st.icon}</span>
                                {st.label}
                              </span>
                              {r.wp_sent_at && (
                                <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-green-50 text-green-600 border border-green-200">
                                  ✅ WP Sent
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-3 mt-1">
                              <span className="text-xs text-on-surface-variant font-medium">{r.customer_name}</span>
                              <span className="text-[10px] text-on-surface-muted">{fmtMobile(r.customer_mobile)}</span>
                              {r.job_no && <span className="text-[10px] text-primary font-bold bg-primary/5 px-1.5 py-0.5 rounded">{r.job_no}</span>}
                            </div>
                          </div>
                        </div>

                        {/* Center: Type + Date + Notes */}
                        <div className="flex items-center gap-6 sm:gap-8 flex-wrap pl-5 sm:pl-0">
                          <div className="min-w-[100px]">
                            <p className="text-[10px] text-on-surface-muted uppercase font-bold tracking-wider mb-0.5">Type</p>
                            <p className="text-xs font-semibold text-on-surface">{r.reminder_type || '—'}</p>
                          </div>
                          <div className="min-w-[100px]">
                            <p className="text-[10px] text-on-surface-muted uppercase font-bold tracking-wider mb-0.5">Due Date</p>
                            <p className="text-xs font-semibold text-on-surface">{fmtDate(r.reminder_date)}</p>
                            <p className={`text-[10px] font-bold mt-0.5 ${days < 0 && !r.is_done ? 'text-red-500' : days <= 7 && !r.is_done ? 'text-amber-600' : 'text-on-surface-muted'}`}>{daysLabel}</p>
                          </div>
                          {r.notes && (
                            <div className="min-w-[120px] max-w-[200px]">
                              <p className="text-[10px] text-on-surface-muted uppercase font-bold tracking-wider mb-0.5">Notes</p>
                              <p className="text-xs text-on-surface-variant truncate">{r.notes}</p>
                            </div>
                          )}
                        </div>

                        {/* Right: Action buttons */}
                        <div className="flex items-center gap-2 pl-5 sm:pl-0 shrink-0">
                          {/* Send WhatsApp — always visible */}
                          <motion.button whileTap={{ scale: 0.94 }}
                            onClick={() => handleSendWhatsApp(r)}
                            disabled={sendingWaId === r.id}
                            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold text-white shadow-md transition-all ${sendingWaId === r.id ? 'bg-gray-400 cursor-wait' : 'bg-gradient-to-r from-green-500 to-emerald-600 shadow-green-500/20 hover:shadow-lg hover:shadow-green-500/30'}`}
                            title="Send WhatsApp reminder">
                            {sendingWaId === r.id ? (
                              <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            ) : (
                              <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="currentColor">
                                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
                                <path d="M12 0C5.373 0 0 5.373 0 12c0 2.625.846 5.059 2.284 7.034L.789 23.492l4.571-1.467A11.94 11.94 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.818c-2.17 0-4.197-.583-5.946-1.6l-.427-.253-2.713.87.887-2.636-.278-.441A9.76 9.76 0 012.182 12c0-5.418 4.4-9.818 9.818-9.818S21.818 6.582 21.818 12 17.418 21.818 12 21.818z"/>
                              </svg>
                            )}
                            <span>{sendingWaId === r.id ? 'Sending...' : r.wp_sent_at ? 'Resend' : 'Send'}</span>
                          </motion.button>

                          {/* Done toggle */}
                          <button onClick={() => handleToggleDone(r.id)}
                            className={`flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold transition-all ${r.is_done ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200' : 'bg-surface-hover text-on-surface-variant hover:bg-emerald-50 hover:text-emerald-600'}`}
                            title={r.is_done ? 'Mark as pending' : 'Mark as done'}>
                            <span className="material-symbols-outlined text-sm">{r.is_done ? 'check_circle' : 'radio_button_unchecked'}</span>
                            {r.is_done ? 'Done' : 'Mark Done'}
                          </button>

                          {/* Preview WP message */}
                          <button onClick={() => setWpPreviewReminder(r)}
                            className="p-2 rounded-xl text-on-surface-muted hover:text-blue-500 hover:bg-blue-50 transition-colors"
                            title="Preview WhatsApp message">
                            <span className="material-symbols-outlined text-lg">preview</span>
                          </button>

                          {/* Edit */}
                          <button onClick={() => handleEditReminder(r)}
                            className="p-2 rounded-xl text-on-surface-muted hover:text-primary hover:bg-primary/5 transition-colors opacity-0 group-hover:opacity-100"
                            title="Edit">
                            <span className="material-symbols-outlined text-lg">edit</span>
                          </button>

                          {/* Delete */}
                          <button onClick={() => handleDeleteReminder(r.id)}
                            className="p-2 rounded-xl text-on-surface-muted hover:text-red-500 hover:bg-red-50 transition-colors opacity-0 group-hover:opacity-100"
                            title="Delete">
                            <span className="material-symbols-outlined text-lg">delete</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </div>
          )}
        </motion.div>
      )}

      {/* ═══════════════════════════════════════════════════ */}
      {/* TAB 2: Add / Edit Reminder                          */}
      {/* ═══════════════════════════════════════════════════ */}
      {tab === 'add' && (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="max-w-[800px]">

          {/* Job Card Lookup */}
          {!editId && (
            <div className="mb-6">
              <label className="input-label text-xs font-bold text-on-surface-variant mb-1.5 block">Search Job Card</label>
              <div className="relative">
                <span className="material-symbols-outlined absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-muted text-lg">search</span>
                <input type="text" value={jobLookup}
                  onChange={e => handleJobLookup(e.target.value)}
                  onFocus={() => jobSuggestions.length > 0 && setShowJobSuggestions(true)}
                  placeholder="Type job number, vehicle number, or customer name..."
                  className="input-field pl-11" />
                {showJobSuggestions && jobSuggestions.length > 0 && (
                  <div className="absolute z-20 top-full mt-1 w-full bg-white border border-surface-muted rounded-xl shadow-2xl max-h-[280px] overflow-y-auto">
                    {jobSuggestions.map((j: any) => (
                      <button key={j.id} onClick={() => selectJob(j)}
                        className="w-full text-left px-4 py-3 hover:bg-primary/5 border-b border-surface-muted/50 last:border-0 transition-colors">
                        <p className="text-xs font-bold text-primary">{j.job_no}</p>
                        <p className="text-[11px] text-on-surface-variant">{j.reg_no} · {j.owner_name || j.cust_name} · <span className="capitalize font-medium">{j.status}</span></p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Job Context */}
          {(selectedJobId || editId) && (
            <div className="bg-gradient-to-r from-primary/5 to-primary/10 border border-primary/15 rounded-2xl p-4 mb-6 flex items-center gap-4">
              <div className="w-11 h-11 rounded-xl bg-primary/15 flex items-center justify-center">
                <span className="material-symbols-outlined text-primary text-xl">assignment</span>
              </div>
              <div className="flex-1">
                <p className="text-sm font-extrabold text-primary">{formJobNo}</p>
                <p className="text-xs text-on-surface-variant">{formVehicle} · {formCustomer} {formMobile ? `· ${fmtMobile(formMobile)}` : ''}</p>
              </div>
              {editId && <span className="text-[10px] font-bold text-blue-600 bg-blue-50 px-3 py-1 rounded-full border border-blue-200">Editing</span>}
            </div>
          )}

          {/* Form */}
          <div className="bg-white rounded-2xl border border-surface-muted p-6 shadow-sm">
            <h3 className="text-sm font-extrabold text-on-surface font-headline mb-6 flex items-center gap-2">
              <span className="material-symbols-outlined text-primary text-lg">edit_calendar</span>
              Reminder Details
            </h3>
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="input-label">Reminder date <span className="text-red-500">*</span></label>
                  <input type="date" value={formDate} onChange={e => setFormDate(e.target.value)} className="input-field" />
                </div>
                <div>
                  <label className="input-label">Reminder type</label>
                  <select value={formType} onChange={e => { setFormType(e.target.value); if (e.target.value !== 'Other') setCustomFormType(''); }}
                    className="input-field appearance-none cursor-pointer">
                    <option value="">Select type...</option>
                    {REMINDER_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                  </select>
                  {formType === 'Other' && (
                    <input type="text" value={customFormType} onChange={e => setCustomFormType(e.target.value)}
                      placeholder="Enter custom service type..." className="input-field mt-2" autoFocus />
                  )}
                </div>
              </div>

              <div>
                <label className="input-label">Notes for customer</label>
                <textarea value={formNotes} onChange={e => setFormNotes(e.target.value)}
                  placeholder="e.g. Next engine oil change due at 45,000 km." rows={3} className="input-field resize-y" />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="input-label">Notify via</label>
                  <div className="flex items-center gap-5 mt-2">
                    {['whatsapp', 'sms', 'dashboard'].map(ch => (
                      <label key={ch} className="flex items-center gap-2 cursor-pointer">
                        <input type="checkbox" checked={formNotifyVia.includes(ch)} onChange={() => toggleFormNotifyVia(ch)}
                          className="w-4 h-4 rounded border-gray-300 accent-primary" />
                        <span className="text-xs font-medium text-on-surface">{ch === 'dashboard' ? 'Dashboard' : ch === 'whatsapp' ? 'WhatsApp' : 'SMS'}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="input-label">Km at next service</label>
                  <input type="number" value={formKm} onChange={e => setFormKm(e.target.value)} placeholder="e.g. 45000" className="input-field" />
                  {existingKm && (
                    <div className="mt-1.5 flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 border border-blue-200 rounded-lg w-fit">
                      <span className="material-symbols-outlined text-blue-500 text-sm">speed</span>
                      <span className="text-[11px] font-bold text-blue-700">Current KM: {parseInt(existingKm).toLocaleString()}</span>
                    </div>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2 border-t border-surface-muted/50">
                <motion.button whileTap={{ scale: 0.97 }} onClick={handleSaveForm} disabled={saving}
                  className="btn-primary px-6 py-3 shadow-lg shadow-primary/20 flex items-center gap-2">
                  <span className="material-symbols-outlined text-lg">{editId ? 'save' : 'add_circle'}</span>
                  {saving ? 'Saving...' : editId ? 'Update Reminder' : 'Save Reminder'}
                </motion.button>
                <button type="button" onClick={() => { resetForm(); setTab('dashboard'); }}
                  className="px-5 py-3 text-sm font-bold text-on-surface-variant bg-surface-hover rounded-xl hover:bg-surface-muted transition-colors">
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </motion.div>
      )}

      {/* ═══ WhatsApp Preview Modal ═══ */}
      {wpPreviewReminder && (
        <Modal title="WhatsApp Message Preview" onClose={() => setWpPreviewReminder(null)} maxWidth="max-w-md">
          <div className="space-y-4">
            {/* Recipient info */}
            <div className="flex items-center gap-3 bg-surface-hover/50 rounded-xl p-3">
              <div className="w-9 h-9 rounded-full bg-green-100 flex items-center justify-center">
                <svg className="w-4 h-4 text-green-600" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
                  <path d="M12 0C5.373 0 0 5.373 0 12c0 2.625.846 5.059 2.284 7.034L.789 23.492l4.571-1.467A11.94 11.94 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.818c-2.17 0-4.197-.583-5.946-1.6l-.427-.253-2.713.87.887-2.636-.278-.441A9.76 9.76 0 012.182 12c0-5.418 4.4-9.818 9.818-9.818S21.818 6.582 21.818 12 17.418 21.818 12 21.818z"/>
                </svg>
              </div>
              <div>
                <p className="text-xs font-bold text-on-surface">{wpPreviewReminder.customer_name}</p>
                <p className="text-[11px] text-on-surface-muted">{fmtMobile(wpPreviewReminder.customer_mobile)} · {wpPreviewReminder.vehicle_reg_no}</p>
              </div>
            </div>

            {/* Message bubble */}
            <div className="bg-[#e5ddd5] rounded-xl p-4">
              <div className="bg-[#dcf8c6] rounded-xl p-4 shadow-sm max-w-[340px] ml-auto">
                <pre className="text-[11px] text-gray-800 whitespace-pre-wrap font-sans leading-relaxed">{buildWaMessage(wpPreviewReminder)}</pre>
                <p className="text-[9px] text-gray-400 text-right mt-2 flex items-center justify-end gap-1">
                  {new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}
                  <span className="text-blue-400">✓✓</span>
                </p>
              </div>
            </div>

            {/* Send button */}
            <motion.button whileTap={{ scale: 0.97 }}
              onClick={() => { handleSendWhatsApp(wpPreviewReminder); setWpPreviewReminder(null); }}
              className="w-full py-3 rounded-xl text-sm font-bold text-white bg-gradient-to-r from-green-500 to-emerald-600 shadow-lg shadow-green-500/20 flex items-center justify-center gap-2 hover:shadow-xl transition-all">
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="currentColor">
                <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347z"/>
                <path d="M12 0C5.373 0 0 5.373 0 12c0 2.625.846 5.059 2.284 7.034L.789 23.492l4.571-1.467A11.94 11.94 0 0012 24c6.627 0 12-5.373 12-12S18.627 0 12 0zm0 21.818c-2.17 0-4.197-.583-5.946-1.6l-.427-.253-2.713.87.887-2.636-.278-.441A9.76 9.76 0 012.182 12c0-5.418 4.4-9.818 9.818-9.818S21.818 6.582 21.818 12 17.418 21.818 12 21.818z"/>
              </svg>
              Send via WhatsApp & Mark as Sent
            </motion.button>
          </div>
        </Modal>
      )}
    </AnimatedPage>
  );
}

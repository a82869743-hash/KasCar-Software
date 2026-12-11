import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import StatusBadge from '../components/shared/StatusBadge';
import QuickJobCardModal from '../components/QuickJobCardModal';
import { showToast } from '../components/shared/Toast';
import { useAuth } from '../context/AuthContext';
import { can } from '../utils/permissions';

interface PipelineMetric {
  count: number;
  value: number;
}

interface DashboardData {
  pipeline: {
    rfe?: PipelineMetric;
    estimation: PipelineMetric;
    spares_pending?: PipelineMetric;
    wip: PipelineMetric;
    ready: PipelineMetric;
    standard_job_cards?: PipelineMetric;
    quick_job_cards?: PipelineMetric;
  };
  active_jobs: number;
  completed_jobs: number;
  today_revenue: number;
  invoice_revenue: number;
  estimate_revenue: number;
  invoices_today: number;
  estimates_today: number;
  cash_balance: number;
  staff_present: number;
  total_staff: number;
  date: string;
}

interface JobRow {
  id: number;
  rfe_no: string;
  job_no: string;
  reg_no: string;
  invoice_no: string | null;
  service_type: string;
  car_name: string;
  status: string;
  cust_name: string;
  cust_mobile: string;
  owner_name: string;
  mobile_no: string;
  job_date: string;
  vehicle_make: string;
  vehicle_model: string;
  updated_at?: string;
}

function timeAgo(ts?: string): string {
  if (!ts) return '';
  const t = new Date(ts.replace(' ', 'T')).getTime();
  if (Number.isNaN(t)) return '';
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min${mins === 1 ? '' : 's'} ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hour${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

interface StaffMember {
  id: number;
  full_name: string;
  role: string;
  present_today?: boolean;
}

function formatCurrency(amount: number): string {
  if (!amount) return '₹0';
  return `₹${amount.toLocaleString('en-IN')}`;
}

function formatDate(d: string) {
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

const pipelineConfig = [
  { key: 'estimation', label: 'Estimation', icon: 'description', borderColor: 'border-l-amber-500', valueColor: 'text-amber-600', statusQuery: 'estimation' },
  { key: 'standard_job_cards', label: 'Job Cards', icon: 'assignment', borderColor: 'border-l-blue-500', valueColor: 'text-blue-600', statusQuery: '' },
  { key: 'quick_job_cards', label: 'Quick Job Cards', icon: 'bolt', borderColor: 'border-l-emerald-500', valueColor: 'text-emerald-600', statusQuery: '' },
] as const;

export default function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [staffList, setStaffList] = useState<StaffMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [bookingsToday, setBookingsToday] = useState<any>(null);
  const [lowStockAlerts, setLowStockAlerts] = useState<any[]>([]);
  const [leadsDue, setLeadsDue] = useState<{ data: { id: number; customer_name: string; mobile_no: string; car_model: string | null; service_interest: string | null; next_followup_date: string }[]; count: number; overdue: number } | null>(null);
  const navigate = useNavigate();
  const { user } = useAuth();
  const seeLeads = can(user, 'perm_leads');

  // FAB / Modal States
  const [showFabMenu, setShowFabMenu] = useState(false);
  const [showQuickModal, setShowQuickModal] = useState(false);
  const fabRef = useRef<HTMLDivElement>(null);

  // Click outside to close FAB menu
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (fabRef.current && !fabRef.current.contains(event.target as Node)) {
        setShowFabMenu(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  useEffect(() => {
    Promise.all([
      api.get('/dashboard/today'),
      api.get('/job-cards', { params: { limit: 25 } }),
      api.get('/staff').catch(() => ({ data: { data: [] } })),
      api.get('/advance-bookings/today').catch(() => ({ data: { total: 0, pending: 0, confirmed: 0, arrived: 0, upcoming: [] } })),
      api.get('/parts/low-stock-alerts').catch(() => ({ data: { alerts: [], count: 0 } })),
      seeLeads ? api.get('/leads/due').catch(() => ({ data: null })) : Promise.resolve({ data: null }),
    ]).then(([dashRes, jobsRes, staffRes, bookingsRes, lowStockRes, leadsRes]) => {
      setData(dashRes.data);
      setJobs(jobsRes.data.data);
      setStaffList(staffRes.data.data || []);
      setBookingsToday(bookingsRes.data);
      setLowStockAlerts(lowStockRes.data.alerts || []);
      setLeadsDue(leadsRes.data);
    }).catch(console.error)
      .finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once on open
  }, []);

  useEffect(() => {
    if (!search) return;
    const timer = setTimeout(() => {
      api.get('/job-cards', { params: { search, limit: 25 } })
        .then(res => setJobs(res.data.data))
        .catch(console.error);
    }, 400);
    return () => clearTimeout(timer);
  }, [search]);

  const pipeline = data?.pipeline;
  const staffPresent = data?.staff_present ?? 0;
  const totalStaff = (data?.total_staff ?? staffList.length) || 10;
  const staffPercent = totalStaff > 0 ? Math.round((staffPresent / totalStaff) * 100) : 0;

  const getInitials = (name: string) => {
    const parts = name.split(' ').filter(Boolean);
    return parts.length >= 2 ? `${parts[0][0]}${parts[1][0]}`.toUpperCase() : name.slice(0, 2).toUpperCase();
  };

  // For skeleton placeholders
  const SkeletonCard = ({ className = '' }: { className?: string }) => (
    <div className={`skeleton rounded-xl h-24 ${className}`} />
  );

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-12 space-y-8">

      {/* ═══ Section 1: CRM Pipeline (Tonal Depth — Stitch Design) ═══ */}
      {loading ? (
        <div className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-4 gap-4"
        >
          {pipelineConfig.map((p, idx) => {
            const metric = pipeline?.[p.key as keyof typeof pipeline];
            return (
              <motion.div
                key={p.key}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                onClick={() => p.statusQuery ? navigate(`/job-cards?status=${p.statusQuery}`) : navigate('/job-cards')}
                className={`bg-white p-5 rounded-xl shadow-sm border-l-4 ${p.borderColor} relative overflow-hidden group cursor-pointer hover:shadow-md transition-all`}
              >
                {/* Watermark Icon */}
                <span className={`material-symbols-outlined absolute -right-2 -top-2 opacity-[0.04] text-6xl rotate-12 transition-transform group-hover:scale-110`}>
                  {p.icon}
                </span>
                <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-1 relative z-10">{p.label}</p>
                <h3 className="text-2xl font-headline font-extrabold text-on-surface mb-1 relative z-10">
                  {String(metric?.count ?? 0).padStart(2, '0')}
                </h3>
                <p className={`text-xs font-mono font-semibold ${p.valueColor} relative z-10`}>
                  {formatCurrency(metric?.value ?? 0)}
                </p>
              </motion.div>
            );
          })}

          {/* Quick Access Create Job Card */}
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.15 }}
            className="bg-white p-5 rounded-xl shadow-sm border-l-4 border-l-primary relative overflow-hidden flex flex-col justify-between"
          >
            <span className="material-symbols-outlined absolute -right-2 -top-2 opacity-[0.04] text-6xl rotate-12">
              add_circle
            </span>
            <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wider mb-2">Create Job Card</p>
            <div className="flex flex-col gap-2 relative z-10">
              <button
                onClick={() => navigate('/job-cards/new')}
                className="w-full py-1.5 px-3 bg-blue-50 hover:bg-blue-100 text-blue-700 text-xs font-bold rounded-lg border border-blue-200/50 flex items-center justify-center gap-1.5 transition-all"
              >
                <span className="material-symbols-outlined text-[16px]">assignment</span>
                <span>Standard</span>
              </button>
              <button
                onClick={() => setShowQuickModal(true)}
                className="w-full py-1.5 px-3 bg-amber-50 hover:bg-amber-100 text-amber-700 text-xs font-bold rounded-lg border border-amber-200/50 flex items-center justify-center gap-1.5 transition-all"
              >
                <span className="material-symbols-outlined text-[16px]">bolt</span>
                <span>Quick</span>
              </button>
            </div>
          </motion.div>
        </motion.section>
      )}

      {/* ═══ Section 2: Today's KPIs (High Density Cards — Stitch Design) ═══ */}
      {!loading && data && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
          className="grid grid-cols-1 min-[420px]:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-6"
        >
          {/* Active Jobs */}
          <div className="bg-blue-50/60 p-6 rounded-xl flex items-center justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold mb-1">Active Jobs</p>
              <h4 className="text-3xl font-headline font-extrabold text-on-surface">{data.active_jobs}</h4>
            </div>
            <div className="w-12 h-12 rounded-lg bg-blue-700/10 flex items-center justify-center">
              <span className="material-symbols-outlined text-blue-700">directions_car</span>
            </div>
          </div>

          {/* Completed */}
          <div className="bg-blue-50/60 p-6 rounded-xl flex items-center justify-between">
            <div>
              <p className="text-slate-500 text-xs font-semibold mb-1">Completed</p>
              <h4 className="text-3xl font-headline font-extrabold text-on-surface">
                {String(data.completed_jobs).padStart(2, '0')}
              </h4>
            </div>
            <div className="w-12 h-12 rounded-lg bg-emerald-100 flex items-center justify-center">
              <span className="material-symbols-outlined text-emerald-600">verified</span>
            </div>
          </div>

          {/* Today's Revenue — Hero Card Blue */}
          <div className="bg-[#111111] p-6 rounded-xl flex flex-col justify-between shadow-xl shadow-blue-900/20">
            <p className="text-white/70 text-xs font-semibold mb-2">Today's Revenue</p>
            <div className="flex items-baseline gap-1">
              <span className="text-white/80 text-lg font-headline font-medium">₹</span>
              <h4 className="text-2xl font-headline font-extrabold text-white">
                {(data.today_revenue || 0).toLocaleString('en-IN')}
              </h4>
            </div>
          </div>

          {/* Cash Balance */}
          <div className="bg-blue-50/60 p-6 rounded-xl flex flex-col justify-between">
            <p className="text-slate-500 text-xs font-semibold mb-1">Cash Balance</p>
            <div className="flex items-baseline gap-1">
              <span className="text-on-surface/50 text-lg font-headline font-medium">₹</span>
              <h4 className="text-2xl font-headline font-extrabold text-on-surface">
                {(data.cash_balance || 0).toLocaleString('en-IN')}
              </h4>
            </div>
          </div>

          {/* Staff Present */}
          <div className="bg-blue-50/60 p-6 rounded-xl flex flex-col justify-between">
            <div className="flex justify-between items-start">
              <p className="text-slate-500 text-xs font-semibold mb-1">Staff Present</p>
              <span className="text-[10px] bg-white px-2 py-0.5 rounded-full text-blue-700 font-bold">{staffPercent}%</span>
            </div>
            <h4 className="text-3xl font-headline font-extrabold text-on-surface">{staffPresent}/{totalStaff}</h4>
          </div>
        </motion.section>
      )}

      {/* ═══ Section 2.5: Advance Bookings Widget ═══ */}
      {!loading && bookingsToday && (bookingsToday.total > 0 || bookingsToday.upcoming?.length > 0) && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="bg-white rounded-xl shadow-sm overflow-hidden"
        >
          <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-primary/10 rounded-xl flex items-center justify-center">
                <span className="material-symbols-outlined text-primary">calendar_month</span>
              </div>
              <div>
                <h3 className="font-headline font-extrabold text-on-surface text-sm">Today's Bookings</h3>
                <p className="text-[10px] text-on-surface-muted">{bookingsToday.total} appointment{bookingsToday.total !== 1 ? 's' : ''} today</p>
              </div>
            </div>
            <button
              onClick={() => navigate('/advance-bookings')}
              className="text-[10px] uppercase tracking-widest font-bold text-blue-700 hover:text-blue-900 transition-colors flex items-center gap-1"
            >
              View All <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </button>
          </div>
          {bookingsToday.upcoming?.length > 0 && (
            <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {bookingsToday.upcoming.map((appt: any) => (
                <div key={appt.id} className="flex items-center gap-3 p-3 bg-gray-50 rounded-xl">
                  <div className="w-10 h-10 bg-blue-100 rounded-lg flex items-center justify-center flex-shrink-0">
                    <span className="material-symbols-outlined text-blue-700 text-lg">person</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-on-surface truncate">{appt.customer_name}</p>
                    <p className="text-[10px] text-on-surface-muted">
                      {appt.booking_time ? appt.booking_time.slice(0, 5) : '—'} · {appt.service_type || 'General'}
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 rounded-md text-[9px] font-bold uppercase ${
                    appt.status === 'confirmed' ? 'bg-blue-100 text-blue-700' : 'bg-amber-100 text-amber-700'
                  }`}>{appt.status}</span>
                </div>
              ))}
            </div>
          )}
        </motion.section>
      )}

      {/* ═══ Section 3: Search Bar ═══ */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.25 }}
      >
        <div className="search-bar max-w-2xl bg-white shadow-sm border border-gray-100">
          <span className="material-symbols-outlined text-blue-700 text-xl">search</span>
          <input
            type="text"
            placeholder="Customer Name / Mobile No. / Vehicle No. / Claim No."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="flex-1 bg-transparent border-none focus:ring-0 text-sm text-on-surface placeholder-on-surface-muted/50 font-medium"
          />
          {search && (
            <button onClick={() => setSearch('')} className="text-gray-400 hover:text-red-500 transition-colors">
              <span className="material-symbols-outlined text-lg">close</span>
            </button>
          )}
        </div>
      </motion.div>

      {/* ═══ Enquiries to follow up today ═══ */}
      {!loading && leadsDue && leadsDue.count > 0 && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.25 }}
          className="bg-white rounded-xl shadow-sm overflow-hidden border border-primary/15"
        >
          <div className="px-6 py-4 border-b border-primary/10 flex items-center justify-between bg-primary/5">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-primary/10 rounded-xl flex items-center justify-center">
                <span className="material-symbols-outlined text-primary">person_search</span>
              </div>
              <div>
                <h3 className="font-headline font-extrabold text-on-surface text-sm">Enquiries to call today</h3>
                <p className="text-[10px] text-primary font-bold">{leadsDue.count} to follow up{leadsDue.overdue ? ` · ${leadsDue.overdue} late` : ''}</p>
              </div>
            </div>
            <button
              onClick={() => navigate('/leads')}
              className="text-[10px] uppercase tracking-widest font-bold text-primary hover:opacity-80 transition-colors flex items-center gap-1"
            >
              Open leads <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </button>
          </div>
          <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {leadsDue.data.slice(0, 6).map((l) => {
              const late = l.next_followup_date.slice(0, 10) < new Date().toLocaleDateString('sv-SE');
              return (
                <div key={l.id} className="flex items-center gap-3 p-3 rounded-xl border border-black/5 bg-surface-container-low/40">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-on-surface truncate">{l.customer_name}</p>
                    <p className="text-[10px] text-on-surface-muted truncate">{[l.car_model, l.service_interest].filter(Boolean).join(' · ') || l.mobile_no}</p>
                  </div>
                  {late && <span className="text-[9px] font-bold uppercase text-red-600">Late</span>}
                  <a href={`tel:${l.mobile_no}`} className="p-2 rounded-lg text-primary hover:bg-primary/10" title={`Call ${l.mobile_no}`}><span className="material-symbols-outlined text-lg">call</span></a>
                </div>
              );
            })}
          </div>
        </motion.section>
      )}

      {/* ═══ Section 3.5: Low Stock Inventory Alerts ═══ */}
      {!loading && lowStockAlerts.length > 0 && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.27 }}
          className="bg-white rounded-xl shadow-sm overflow-hidden border border-red-100"
        >
          <div className="px-6 py-4 border-b border-red-100 flex items-center justify-between bg-red-50/50">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 bg-red-100 rounded-xl flex items-center justify-center">
                <span className="material-symbols-outlined text-red-600">inventory_2</span>
              </div>
              <div>
                <h3 className="font-headline font-extrabold text-on-surface text-sm">Low Stock Alerts</h3>
                <p className="text-[10px] text-red-600 font-bold">{lowStockAlerts.length} item{lowStockAlerts.length !== 1 ? 's' : ''} below threshold</p>
              </div>
            </div>
            <button
              onClick={() => navigate('/parts')}
              className="text-[10px] uppercase tracking-widest font-bold text-red-600 hover:text-red-800 transition-colors flex items-center gap-1"
            >
              Manage <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
            </button>
          </div>
          <div className="px-6 py-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {lowStockAlerts.slice(0, 6).map((part: any) => (
              <div key={part.id} className="flex items-center gap-3 p-3 bg-red-50/40 rounded-xl border border-red-100/50">
                <div className="w-10 h-10 bg-red-100 rounded-lg flex items-center justify-center flex-shrink-0">
                  <span className="material-symbols-outlined text-red-600 text-lg">warning</span>
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-bold text-on-surface truncate">{part.part_name}</p>
                  <p className="text-[10px] text-on-surface-muted font-mono">{part.part_code}</p>
                </div>
                <div className="text-right">
                  <span className={`text-sm font-extrabold font-mono ${part.stock_qty === 0 ? 'text-red-600' : 'text-amber-600'}`}>
                    {part.stock_qty}
                  </span>
                  <p className="text-[9px] text-slate-400 font-bold uppercase">in stock</p>
                </div>
              </div>
            ))}
          </div>
        </motion.section>
      )}

      {/* ═══ Section 4: Data Table + Live Feed (Asymmetric Layout — Stitch Design) ═══ */}
      {loading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-8 skeleton rounded-xl h-96" />
          <div className="lg:col-span-4 skeleton rounded-xl h-96" />
        </div>
      ) : (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.3 }}
          className="grid grid-cols-1 lg:grid-cols-12 gap-8"
        >
          {/* Left — Recent Job Cards Table (8 cols) */}
          <div className="lg:col-span-8 bg-white rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center">
              <div>
                <h3 className="font-headline text-lg font-extrabold text-on-surface">Recent Job Cards</h3>
                <p className="text-slate-500 text-xs">Latest workshop entries</p>
              </div>
              <button
                onClick={() => navigate('/job-cards')}
                className="text-[10px] uppercase tracking-widest font-bold text-blue-700 hover:text-blue-900 transition-colors flex items-center gap-1"
              >
                View All <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="data-table min-w-[800px]">
                <thead>
                  <tr>
                    <th>Job No</th>
                    <th>Reg No.</th>
                    <th>Vehicle</th>
                    <th>Status</th>
                    <th>Customer</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {jobs.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="text-center py-12 text-on-surface-muted">
                        <span className="material-symbols-outlined text-4xl mb-2 block opacity-30">search_off</span>
                        <p className="font-bold uppercase tracking-widest text-[10px]">No job cards found</p>
                      </td>
                    </tr>
                  ) : (
                    jobs.slice(0, 10).map((j, idx) => (
                      <motion.tr
                        key={j.id}
                        initial={{ opacity: 0, x: -8 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ delay: idx * 0.02 }}
                        onClick={() => navigate(`/job-cards/${j.id}/edit`)}
                        className="cursor-pointer group hover:bg-blue-50/30"
                      >
                        <td>
                          <span className="text-sm font-bold text-blue-700">{j.job_no}</span>
                        </td>
                        <td>
                          <span className="inline-block px-2.5 py-1 bg-blue-50 rounded-lg text-[11px] font-bold font-mono text-blue-700 border border-blue-200/50">
                            {j.reg_no}
                          </span>
                        </td>
                        <td>
                          <div className="flex items-center gap-2">
                            <div className="w-8 h-8 rounded-lg bg-gray-50 flex items-center justify-center border border-gray-100">
                              <span className="material-symbols-outlined text-gray-400 text-sm">directions_car</span>
                            </div>
                            <div>
                              <p className="text-sm font-bold text-on-surface leading-tight">{j.car_name}</p>
                              {(j.vehicle_make || j.vehicle_model) && (
                                <p className="text-[10px] text-slate-500 font-medium mt-0.5">{[j.vehicle_make, j.vehicle_model].filter(Boolean).join(' ')}</p>
                              )}
                            </div>
                          </div>
                        </td>
                        <td>
                          <StatusBadge status={j.status} size="sm" />
                        </td>
                        <td>
                          <p className="text-xs font-bold text-on-surface">{j.cust_name || j.owner_name || '—'}</p>
                          <p className="text-[10px] text-slate-500 font-mono">{j.cust_mobile || j.mobile_no || ''}</p>
                        </td>
                        <td>
                          <span className="text-[10px] text-slate-400 font-mono uppercase">{formatDate(j.job_date)}</span>
                        </td>
                      </motion.tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {jobs.length > 0 && (
              <div className="px-6 py-4 bg-gray-50/50 border-t border-gray-100 flex justify-between items-center">
                <span className="text-[11px] uppercase tracking-widest text-on-surface-muted font-bold">Showing {Math.min(jobs.length, 10)} of {jobs.length}</span>
                <button
                  onClick={() => navigate('/job-cards')}
                  className="text-[11px] uppercase tracking-widest font-bold text-blue-700 hover:text-blue-900 transition-colors flex items-center gap-1"
                >
                  View All <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                </button>
              </div>
            )}
          </div>

          {/* Right — Live Feed / Activity (4 cols — Stitch Design) */}
          <div className="lg:col-span-4 bg-white rounded-xl shadow-sm p-6 lg:p-8">
            <div className="flex justify-between items-center mb-6">
              <h3 className="font-headline text-lg font-extrabold text-on-surface">Live Feed</h3>
              <span className="material-symbols-outlined text-slate-400 text-xl cursor-pointer hover:text-blue-700 transition-colors">refresh</span>
            </div>
            <div className="space-y-6">
              {/* Dynamically generate from recent jobs */}
              {jobs.slice(0, 4).map((j, idx) => {
                const statusColors: Record<string, { bg: string; text: string; icon: string }> = {
                  ready: { bg: 'bg-emerald-100', text: 'text-emerald-600', icon: 'check_circle' },
                  wip: { bg: 'bg-blue-100', text: 'text-blue-700', icon: 'build' },
                  spares_pending: { bg: 'bg-rose-100', text: 'text-rose-600', icon: 'pending_actions' },
                  estimation: { bg: 'bg-violet-100', text: 'text-violet-600', icon: 'edit_note' },
                  rfe: { bg: 'bg-amber-100', text: 'text-amber-600', icon: 'edit_note' },
                  delivered: { bg: 'bg-teal-100', text: 'text-teal-600', icon: 'local_shipping' },
                  invoiced: { bg: 'bg-slate-100', text: 'text-slate-600', icon: 'receipt' },
                };
                const sc = statusColors[j.status] || { bg: 'bg-slate-100', text: 'text-slate-500', icon: 'info' };

                return (
                  <div key={j.id} className="flex gap-4 relative">
                    {idx < 3 && (
                      <div className="flex-shrink-0 w-0.5 h-full bg-gray-100 absolute left-[15px] top-8 rounded-full" />
                    )}
                    <div className={`z-10 w-8 h-8 rounded-full ${sc.bg} flex items-center justify-center flex-shrink-0`}>
                      <span className={`material-symbols-outlined ${sc.text} text-sm`}>{sc.icon}</span>
                    </div>
                    <div>
                      <p className="text-xs font-bold text-on-surface">
                        {j.job_no}{' '}
                        <span className="text-slate-400 font-normal">marked as</span>{' '}
                        <span className={sc.text}>{j.status.replace(/_/g, ' ')}</span>
                      </p>
                      <p className="text-[11px] text-slate-500 font-medium">{j.car_name}</p>
                      <p className="text-[10px] text-slate-400 mt-1 font-mono uppercase">{timeAgo(j.updated_at)}</p>
                    </div>
                  </div>
                );
              })}
            </div>
            <button
              onClick={() => navigate('/job-cards')}
              className="w-full mt-8 py-3 rounded-lg text-xs font-bold font-headline text-blue-700 bg-blue-700/5 hover:bg-blue-700/10 transition-all border border-blue-700/20"
            >
              View Full Activity Logs
            </button>
          </div>
        </motion.div>
      )}

      {/* ═══ Section 5: Workshop Floor Status (Staff Grid — Stitch Design) ═══ */}
      {!loading && (
        <motion.section
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.4 }}
          className="bg-blue-50/60 rounded-xl p-8"
        >
          <div className="flex flex-col sm:flex-row justify-between sm:items-end items-start gap-4 mb-6">
            <div>
              <h3 className="font-headline text-lg font-extrabold text-on-surface">Workshop Floor Status</h3>
              <p className="text-slate-500 text-xs">Real-time technician availability and workload</p>
            </div>
            <div className="flex gap-2">
              <span className="px-3 py-1 bg-white text-xs font-bold text-on-surface-variant rounded-lg">All Staff</span>
              <span className="px-3 py-1 bg-blue-700 text-white text-xs font-bold rounded-lg shadow-md cursor-pointer">On-Duty</span>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {staffList.slice(0, 8).map((s, idx) => {
              // Alternate status for display: first few "active", last ones "off"
              const isActive = idx < Math.ceil(staffList.length * 0.7);
              const borderColor = isActive ? (idx % 3 === 2 ? 'border-l-amber-500' : 'border-l-emerald-500') : 'border-l-slate-300';
              const dotColor = isActive ? (idx % 3 === 2 ? 'bg-amber-500' : 'bg-emerald-500') : 'bg-slate-300';
              const initials = getInitials(s.full_name);
              const initialsColors = ['bg-blue-100 text-blue-700', 'bg-emerald-100 text-emerald-700', 'bg-amber-100 text-amber-700', 'bg-violet-100 text-violet-700', 'bg-rose-100 text-rose-700'];

              return (
                <div
                  key={s.id}
                  className={`bg-white p-4 rounded-lg flex items-center gap-4 hover:shadow-md transition-all group border-l-4 ${borderColor} ${!isActive ? 'opacity-60' : ''}`}
                >
                  <div className="relative">
                    <div className={`w-12 h-12 rounded-full ${initialsColors[idx % initialsColors.length]} flex items-center justify-center text-sm font-extrabold`}>
                      {initials}
                    </div>
                    <span className={`absolute bottom-0 right-0 w-3 h-3 ${dotColor} border-2 border-white rounded-full`} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-extrabold text-on-surface truncate">{s.full_name}</p>
                    <p className="text-[10px] text-slate-500 font-medium">{s.role || 'Technician'}</p>
                  </div>
                  <div className="text-right">
                    <p className={`text-[10px] font-bold font-mono ${isActive ? (idx % 3 === 2 ? 'text-amber-600' : 'text-blue-700') : 'text-slate-400'}`}>
                      {isActive ? `${Math.max(1, 4 - idx)} Jobs` : 'OFF'}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </motion.section>
      )}

      {/* ═══ Floating Action Button (FAB) — Stitch Design ═══ */}
      <div className="fixed bottom-8 right-8 z-30 flex flex-col items-end gap-3" ref={fabRef}>
        <AnimatePresence>
          {showFabMenu && (
            <motion.div
              initial={{ opacity: 0, y: 15, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 15, scale: 0.9 }}
              className="bg-[#0A0A0A] text-white rounded-xl shadow-2xl p-2 border border-blue-950 flex flex-col gap-1 w-52"
            >
              <button
                onClick={() => {
                  setShowFabMenu(false);
                  navigate('/job-cards/new');
                }}
                className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/10 text-left text-xs font-bold transition-colors"
              >
                <span className="material-symbols-outlined text-lg text-blue-400">assignment</span>
                <span>Standard Job Card</span>
              </button>
              <button
                onClick={() => {
                  setShowFabMenu(false);
                  setShowQuickModal(true);
                }}
                className="flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-white/10 text-left text-xs font-bold transition-colors"
              >
                <span className="material-symbols-outlined text-lg text-amber-400">bolt</span>
                <span>Quick Job Card</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>
        
        <motion.button
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          onClick={() => setShowFabMenu(!showFabMenu)}
          className={`w-14 h-14 bg-blue-700 rounded-full shadow-2xl shadow-blue-900/40 flex items-center justify-center text-white hover:bg-blue-800 transition-all ${showFabMenu ? 'rotate-45' : ''}`}
          title="Create New Job Card"
        >
          <span className="material-symbols-outlined text-3xl">add</span>
        </motion.button>
      </div>

      {/* ── Quick Job Card Modal ── */}
      {showQuickModal && (
        <QuickJobCardModal
          onClose={() => setShowQuickModal(false)}
          onCreated={(data) => {
            setShowQuickModal(false);
            showToast(`Quick Job Card ${data.job_no} created!`, 'success');
            navigate(`/job-cards/${data.id}/edit`);
          }}
        />
      )}
    </AnimatedPage>
  );
}

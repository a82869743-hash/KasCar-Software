import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import StatusBadge from '../components/shared/StatusBadge';
import { SkeletonTable } from '../components/shared/Skeleton';
import QuickJobCardModal from '../components/QuickJobCardModal';
import TrackingLinkModal from '../components/TrackingLinkModal';
import JobCardViewModal from '../components/JobCardViewModal';
import { formatNumber, getLocalDateString } from '../utils/format';
import { showToast } from '../components/shared/Toast';
import { downloadFile } from '../utils/download';
import { useAuth } from '../context/AuthContext';
import { can } from '../utils/permissions';



interface JobCard {
  id: number;
  job_no: string;
  rfe_no: string;
  reg_no: string;
  car_name: string;
  owner_name: string;
  mobile_no: string;
  cust_name: string;
  cust_mobile: string;
  service_type: string;
  status: string;
  job_date: string;
  final_amount: number | null;
  assigned_staff_name: string;
  invoice_no: string | null;
  is_quick_job: number;
  vehicle_make: string;
  vehicle_model: string;
  subtotal: number;
  // Expanded fields
  insurance_company?: string;
  claim_no?: string;
  estimated_delivery?: string;
  delivery_date?: string;
  accident_date?: string;
  service_advisor?: string;
  approval_status?: string;
  approval_date?: string;
  parts_excl_tax?: number;
  labour_excl_tax?: number;
  parts_order_count?: number;
  parts_inward_count?: number;
  parts_issue_count?: number;
  parts_pending?: number;
  parts_approved?: number;
  parts_rejected?: number;
}

const statusTabs = [
  { key: 'all', label: 'All', icon: 'apps' },
  { key: 'estimation', label: 'Estimation', icon: 'calculate' },
  { key: 'wip', label: 'WIP', icon: 'engineering' },
  { key: 'ready', label: 'Ready', icon: 'local_shipping' },
  { key: 'delivered', label: 'Delivered', icon: 'check_circle' },
  { key: 'invoiced', label: 'Invoiced', icon: 'receipt' },
  { key: 'cancelled', label: 'Cancelled', icon: 'cancel' },
];

function formatDate(d: string) {
  return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
}

function formatDateUpper(d: string | null | undefined) {
  if (!d) return '—';
  return new Date(d)
    .toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    .toUpperCase();
}

function maskMobile(m: string | null | undefined) {
  if (!m) return '—';
  return `******${m.slice(-4)}`;
}

// ─── Accordion Row ──────────────────────────────────────────────────────────

function JobCardAccordionRow({ job, navigate, onDelete }: { job: JobCard; navigate: ReturnType<typeof useNavigate>; onDelete?: (id: number, jobNo: string) => void }) {
  const [expanded, setExpanded] = useState(false);

  const arrivalTime = job.job_date
    ? new Date(job.job_date).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : '—';

  return (
    <>
      {/* COLLAPSED ROW */}
      <motion.tr
        layout
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="cursor-pointer group border-b border-gray-50 transition-colors hover:bg-primary-50/20"
        onClick={() => setExpanded(!expanded)}
      >
        <td className="px-3 py-3.5">
          <button
            className={`w-6 h-6 rounded-lg border border-gray-200 flex items-center justify-center transition-all ${
              expanded ? 'bg-primary text-white border-primary' : 'text-on-surface-muted hover:border-gray-400'
            }`}
          >
            <span className="material-symbols-outlined text-sm">
              {expanded ? 'expand_less' : 'expand_more'}
            </span>
          </button>
        </td>
        <td>
          <Link
            to={`/job-cards/${job.id}/edit`}
            onClick={(e) => e.stopPropagation()}
            className="text-sm font-bold text-primary hover:underline"
          >
            {job.job_no}
          </Link>
          {job.is_quick_job === 1 ? (
            <span className="ml-1.5 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-700 text-[9px] font-bold uppercase tracking-wider border border-amber-200">
              <span className="material-symbols-outlined" style={{ fontSize: 10 }}>bolt</span>
              Quick
            </span>
          ) : (
            <span className="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded-md bg-blue-50 text-blue-600 text-[9px] font-bold uppercase tracking-wider border border-blue-200">
              Standard
            </span>
          )}
        </td>
        <td><span className="text-xs font-mono text-on-surface-muted">{job.rfe_no || '—'}</span></td>
        <td>
          <span className="inline-block px-2.5 py-1 bg-primary-50 rounded-lg text-xs font-bold font-mono text-primary border border-primary/20">
            {job.reg_no}
          </span>
        </td>
        <td><span className="text-xs font-mono text-on-surface-muted">{job.invoice_no || '—'}</span></td>
        <td><span className="text-xs text-on-surface">{job.service_type || 'General'}</span></td>
        <td>
          <p className="text-sm font-semibold text-on-surface">{job.car_name}</p>
          {(job.vehicle_make || job.vehicle_model) && (
            <p className="text-[10px] text-on-surface-muted">{[job.vehicle_make, job.vehicle_model].filter(Boolean).join(' ')}</p>
          )}
        </td>
        <td><StatusBadge status={job.status} size="sm" /></td>
        <td><span className="text-sm font-medium text-on-surface">{job.cust_name || job.owner_name || '—'}</span></td>
        <td><span className="text-xs font-mono text-on-surface-muted">{maskMobile(job.cust_mobile || job.mobile_no)}</span></td>
        <td><span className="text-xs text-on-surface-muted">{formatDate(job.job_date)}</span></td>
        <td className="px-3 py-3.5 text-center" onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-center gap-2">
            <Link
              to={`/job-cards/${job.id}/edit`}
              className="p-1 hover:bg-gray-100 rounded-lg text-primary transition-colors flex items-center justify-center"
              title="Edit Job Card"
            >
              <span className="material-symbols-outlined text-lg">edit</span>
            </Link>
            {onDelete && <button
              onClick={() => onDelete(job.id, job.job_no)}
              className="p-1 hover:bg-red-50 rounded-lg text-red-600 transition-colors flex items-center justify-center"
              title="Delete Job Card"
            >
              <span className="material-symbols-outlined text-lg">delete</span>
            </button>}
          </div>
        </td>
      </motion.tr>

      {/* EXPANDED DETAIL ROW */}
      <AnimatePresence>
        {expanded && (
          <motion.tr
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
          >
            <td colSpan={12} className="p-0">
              <div className="bg-primary-50/20 border-t border-primary/10 px-4 sm:px-8 py-4 space-y-4">
                {/* Row 1 */}
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-5">
                  <DetailField label="Arrival Time" value={arrivalTime} />
                  <DetailField label="Insurance / Corporate" value={job.insurance_company} />
                  <DetailField label="Claim No." value={job.claim_no} />
                  <DetailField label="Est. Delivery Date" value={formatDateUpper(job.estimated_delivery)} />
                  <DetailField label="Delivery Date" value={formatDateUpper(job.delivery_date)} />
                  <DetailField label="Accident Date" value={formatDateUpper(job.accident_date)} />
                </div>
                {/* Row 2 */}
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-5">
                  <DetailField label="Advisor" value={job.service_advisor || job.assigned_staff_name} />
                  <DetailField label="Approval Status" value={job.approval_status} />
                  <DetailField label="Approval Date" value={formatDateUpper(job.approval_date)} />
                  <DetailField
                    label="Parts (Excl. Tax) ₹"
                    value={formatNumber(job.parts_excl_tax, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  />
                  <DetailField
                    label="Labour (Excl. Tax) ₹"
                    value={formatNumber(job.labour_excl_tax, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  />
                  <div>
                    <span className="block text-[10px] font-bold tracking-wider text-primary uppercase mb-0.5">
                      Parts Status
                    </span>
                    <span className="text-xs text-on-surface-variant">
                      Order | Inward | Issue :&nbsp;
                      <strong className="text-on-surface">
                        {job.parts_order_count ?? '—'} | {job.parts_inward_count ?? '—'} | {job.parts_issue_count ?? '—'}
                      </strong>
                    </span>
                  </div>
                </div>
                {/* Row 3 */}
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-5">
                  <div className="col-span-2">
                    <span className="block text-[10px] font-bold tracking-wider text-primary uppercase mb-0.5">
                      Part / Labour
                    </span>
                    <span className="text-xs text-on-surface-variant">
                      Pending | Approved | Reject :&nbsp;
                      <strong className="text-on-surface">
                        {job.parts_pending ?? '—'} | {job.parts_approved ?? '—'} | {job.parts_rejected ?? '—'}
                      </strong>
                    </span>
                  </div>
                  <DetailField label="Due Amount" value="—" />
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/job-cards/${job.id}/edit`);
                      }}
                      className="btn-primary text-xs py-2 px-4"
                    >
                      <span className="material-symbols-outlined text-sm">edit</span>
                      Edit Job Card
                    </button>
                </div>
              </div>
            </td>
          </motion.tr>
        )}
      </AnimatePresence>
    </>
  );
}

function DetailField({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <span className="block text-[10px] font-bold tracking-wider text-primary uppercase mb-0.5">
        {label}
      </span>
      <span className="text-xs font-medium text-on-surface">{value || '—'}</span>
    </div>
  );
}

// ─── Main Component ─────────────────────────────────────────────────────────

export default function JobCards() {
  const { user } = useAuth();
  const canEditJob = can(user, 'perm_edit_job_card');
  const [jobs, setJobs] = useState<JobCard[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();
  const activeStatus = searchParams.get('status') || 'all';
  const navigate = useNavigate();
  const [showQuickModal, setShowQuickModal] = useState(false);
  const [quickLeadId, setQuickLeadId] = useState<number | null>(null);
  const [trackingData, setTrackingData] = useState<{ id: number; job_no: string; tracking_url: string; public_token: string } | null>(null);

  // Job Card Viewer Modal State
  const [showViewModal, setShowViewModal] = useState(false);
  const [viewModalJobId, setViewModalJobId] = useState<number | null>(null);

  // Non-GST State
  const [nonGstList, setNonGstList] = useState<any[]>([]);
  const [nonGstTotal, setNonGstTotal] = useState(0);
  const [overallNonGstTotal, setOverallNonGstTotal] = useState(0);
  const [nonGstLoading, setNonGstLoading] = useState(false);
  const [activePanel, setActivePanel] = useState<'all' | 'non_gst'>('all');
  const [killSwitchConfirm, setKillSwitchConfirm] = useState(false);
  const [isKillSwitching, setIsKillSwitching] = useState(false);
  const [killSwitchPreview, setKillSwitchPreview] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    if (!killSwitchConfirm) { setKillSwitchPreview(null); return; }
    api.get('/job-cards/non-gst/kill-switch/preview')
      .then(res => setKillSwitchPreview(res.data))
      .catch(() => setKillSwitchPreview(null));
  }, [killSwitchConfirm]);

  // Job Card Deletion State
  const [deleteId, setDeleteId] = useState<number | null>(null);
  const [deleteJobNo, setDeleteJobNo] = useState<string>('');
  const [deleteConfirm, setDeleteConfirm] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDeleteClick = (id: number, jobNo: string) => {
    setDeleteId(id);
    setDeleteJobNo(jobNo);
    setDeleteConfirm(true);
  };

  const handleDeleteConfirm = async () => {
    if (!deleteId) return;
    setIsDeleting(true);
    try {
      await api.delete(`/job-cards/${deleteId}`);
      showToast(`Job Card ${deleteJobNo} moved to Recycle Bin`, 'success');
      fetchJobs(activeStatus, search);
      setDeleteConfirm(false);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to delete job card', 'error');
    } finally {
      setIsDeleting(false);
      setDeleteId(null);
      setDeleteJobNo('');
    }
  };

  const handleDeleteSingleNonGst = async (id: number, invNo: string) => {
    if (!confirm(`Are you sure you want to delete estimate entry "${invNo}"?`)) return;
    try {
      await api.delete(`/job-cards/non-gst/${id}`);
      showToast(`Estimate ${invNo} deleted successfully`, 'success');
      fetchNonGstList();
      checkOverallNonGst();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to delete estimate entry', 'error');
    }
  };

  const checkOverallNonGst = async () => {
    try {
      const res = await api.get('/job-cards/non-gst-list', { params: { limit: 1 } });
      const totalCount = res.data.total || 0;
      setOverallNonGstTotal(totalCount);
      // If we are currently on non_gst panel but there are no non-gst records, fall back to 'all'
      if (totalCount === 0 && activePanel === 'non_gst') {
        setActivePanel('all');
      }
    } catch { /* ignore */ }
  };

  const fetchNonGstList = async () => {
    setNonGstLoading(true);
    try {
      const res = await api.get('/job-cards/non-gst-list', { params: { search } });
      setNonGstList(res.data.data || []);
      const totalCount = res.data.total || 0;
      setNonGstTotal(totalCount);
      // Keep overall total synchronized if user fetches without active search
      if (!search) {
        setOverallNonGstTotal(totalCount);
      }
    } catch {
      showToast('Failed to load Estimate records', 'error');
    } finally {
      setNonGstLoading(false);
    }
  };

  useEffect(() => {
    checkOverallNonGst();
  }, []);

  const handleExportNonGst = async () => {
    try {
      const res = await api.get('/job-cards/non-gst/export-excel', { responseType: 'blob' });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', `non_gst_invoices_${getLocalDateString()}.csv`);
      document.body.appendChild(link);
      link.click();
      link.parentNode?.removeChild(link);
    } catch {
      showToast('Failed to export Estimate records', 'error');
    }
  };

  const handleDownloadSqlBackup = async () => {
    try {
      showToast('Preparing SQL database backup...', 'info');
      const todayStr = getLocalDateString();
      await downloadFile(api, '/exports/sql-backup', `GMS_Backup_${todayStr}.sql`);
      showToast('Database SQL backup downloaded successfully', 'success');
    } catch {
      showToast('Failed to download database backup', 'error');
    }
  };


  useEffect(() => {
    if (activePanel === 'non_gst') fetchNonGstList();
  }, [activePanel]);

  useEffect(() => {
    if (activePanel === 'non_gst') {
      const timer = setTimeout(() => fetchNonGstList(), 400);
      return () => clearTimeout(timer);
    }
  }, [search, activePanel]);

  const fetchJobs = async (statusFilter?: string, searchQuery?: string) => {
    setLoading(true);
    try {
      const params: Record<string, string> = { limit: '100' };
      if (statusFilter && statusFilter !== 'all') params.status = statusFilter;
      if (searchQuery) params.search = searchQuery;
      const res = await api.get('/job-cards', { params });
      setJobs(res.data.data);
      setTotal(res.data.total);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchJobs(activeStatus, search);
  }, [activeStatus]);

  useEffect(() => {
    if (searchParams.get('quick') === 'true') {
      setQuickLeadId(Number(searchParams.get('lead')) || null);
      setShowQuickModal(true);
      const newParams = new URLSearchParams(searchParams);
      newParams.delete('quick');
      newParams.delete('lead');
      setSearchParams(newParams, { replace: true });
    }
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    const timer = setTimeout(() => fetchJobs(activeStatus, search), 400);
    return () => clearTimeout(timer);
  }, [search]);

  const handleTab = (key: string) => {
    if (key === 'all') {
      setSearchParams({});
    } else {
      setSearchParams({ status: key });
    }
  };

  return (
    <>
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-12 max-w-[1800px] mx-auto">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <p className="text-[11px] font-bold tracking-[0.2em] text-primary uppercase font-label">Operations</p>
          <h1 className="text-3xl font-extrabold text-on-surface tracking-tight font-headline mt-1">Job Cards</h1>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={handleDownloadSqlBackup}
            className="px-3.5 py-2 bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 rounded-xl text-sm font-semibold flex items-center gap-2 transition-all shadow-sm active:scale-[0.97]"
            title="Download full MySQL database backup (.sql file)"
          >
            <span className="material-symbols-outlined text-lg">database</span>
            <span>SQL Backup</span>
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={() => setShowQuickModal(true)}
            className="btn-secondary text-sm flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-lg">bolt</span>
            Quick Job Card
          </motion.button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={() => navigate('/job-cards/new')}
            className="btn-primary text-sm"
          >
            <span className="material-symbols-outlined text-lg">add</span>
            New Job Card
          </motion.button>
        </div>
      </div>

      {/* ─── PANEL TABS ─────────────────────────────────────────────── */}
      <div className="flex flex-wrap sm:flex-nowrap gap-2 mb-4 border-b border-border pb-2">
        <button
          onClick={() => setActivePanel('all')}
          className={`px-4 py-2 text-sm font-semibold rounded-t-lg transition-all flex items-center gap-1.5 ${
            activePanel === 'all'
              ? 'bg-primary text-white'
              : 'text-on-surface-muted hover:text-on-surface'
          }`}
        >
          <span className="material-symbols-outlined text-sm">receipt_long</span>
          All Job Cards
        </button>
        {overallNonGstTotal > 0 && (
          <button
            onClick={() => setActivePanel('non_gst')}
            className={`px-4 py-2 text-sm font-semibold rounded-t-lg transition-all flex items-center gap-1.5 ${
              activePanel === 'non_gst'
                ? 'bg-orange-500 text-white'
                : 'text-on-surface-muted hover:text-on-surface'
            }`}
          >
            <span className="material-symbols-outlined text-sm">receipt</span>
            Estimate
            {nonGstTotal > 0 && (
              <span className="ml-2 bg-red-500 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full">
                {nonGstTotal}
              </span>
            )}
          </button>
        )}
      </div>

      {/* Status Tabs */}
      {activePanel === 'all' && (
        <div className="flex gap-2 mb-5 overflow-x-auto pb-1">
          {statusTabs.map((tab) => (
            <button
              key={tab.key}
              onClick={() => handleTab(tab.key)}
              className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                activeStatus === tab.key
                  ? 'bg-primary text-white shadow-md'
                  : 'bg-surface text-on-surface-muted border border-gray-200 hover:bg-gray-50'
              }`}
            >
              <span className="material-symbols-outlined text-sm">{tab.icon}</span>
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {/* Search */}
      <div className="search-bar max-w-lg mb-5">
        <span className="material-symbols-outlined text-on-surface-muted text-xl">search</span>
        <input
          type="text"
          placeholder="Search by name, mobile, vehicle, job no..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="flex-1 bg-transparent border-none focus:ring-0 text-sm text-on-surface placeholder:text-on-surface-muted"
        />
        {search && (
          <button onClick={() => setSearch('')} className="text-on-surface-muted hover:text-on-surface">
            <span className="material-symbols-outlined text-lg">close</span>
          </button>
        )}
      </div>

      {/* Table */}
      {activePanel === 'all' ? (
        loading ? (
          <SkeletonTable rows={12} />
        ) : (
          <div className="glass-card-solid overflow-hidden border-t-4 border-t-primary">
            <div className="overflow-x-auto">
              <table className="data-table min-w-[900px]">
                <thead>
                  <tr>
                    <th className="w-10"></th>
                    <th>Job No</th>
                    <th>RFE No</th>
                    <th>Registration</th>
                    <th>Invoice No</th>
                    <th>Service Type</th>
                    <th>Vehicle</th>
                    <th>Status</th>
                    <th>Customer</th>
                    <th>Mobile</th>
                    <th>Date</th>
                    <th className="w-24 text-center">Action</th>
                  </tr>
                </thead>
                <tbody>
                  <AnimatePresence mode="popLayout">
                    {jobs.length === 0 ? (
                      <tr>
                        <td colSpan={12} className="text-center py-16">
                          <span className="material-symbols-outlined text-5xl text-gray-300 mb-3 block">inventory_2</span>
                          <p className="font-semibold text-on-surface-muted mb-1">No job cards found</p>
                          <p className="text-xs text-on-surface-muted/60">Try adjusting your filters or search query</p>
                        </td>
                      </tr>
                    ) : (
                      jobs.map((j) => (
                        <JobCardAccordionRow key={j.id} job={j} navigate={navigate} onDelete={canEditJob ? handleDeleteClick : undefined} />
                      ))
                    )}
                  </AnimatePresence>
                </tbody>
              </table>
            </div>

            <div className="px-6 py-3 bg-gray-50/50 border-t border-gray-100 flex justify-between items-center">
              <span className="text-xs text-on-surface-muted font-medium">
                Showing {jobs.length} of {total} job cards
              </span>
            </div>
          </div>
        )
      ) : (
        <div className="space-y-4 animate-in fade-in duration-200">
          {/* Header row with actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-bold text-on-surface font-headline">Estimates</h3>
              <p className="text-xs text-on-surface-muted">{nonGstTotal} record(s)</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {/* EXCEL DOWNLOAD BUTTON */}
              <button
                onClick={handleExportNonGst}
                className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 text-white text-sm font-semibold rounded-xl hover:bg-emerald-700 transition-all shadow-button active:scale-[0.97]"
              >
                <span className="material-symbols-outlined text-base">download</span>
                Export Excel
              </button>

              {/* DELETE BUTTON */}
              <button
                onClick={() => setKillSwitchConfirm(true)}
                className="flex items-center gap-1.5 px-4 py-2 bg-error text-white text-sm font-semibold rounded-xl hover:bg-error/90 transition-all shadow-button active:scale-[0.97]"
              >
                <span className="material-symbols-outlined text-base">delete</span>
                Delete
              </button>
            </div>
          </div>

          {/* Non-GST Table */}
          {nonGstLoading ? (
            <SkeletonTable rows={8} />
          ) : nonGstList.length === 0 ? (
            <div className="glass-card-solid text-center py-16 text-on-surface-muted">
              <span className="material-symbols-outlined text-4xl mb-2 block">receipt_long</span>
              No Estimates found
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-border bg-surface-card shadow-sm">
              <table className="w-full text-sm min-w-[800px]">
                <thead>
                  <tr className="bg-surface border-b border-border text-on-surface-muted text-xs uppercase tracking-wider">
                    <th className="px-4 py-3 text-left">Estimate No</th>
                    <th className="px-4 py-3 text-left">Job Card No</th>
                    <th className="px-4 py-3 text-left">Reg No</th>
                    <th className="px-4 py-3 text-left">Car Name</th>
                    <th className="px-4 py-3 text-left">Customer</th>
                    <th className="px-4 py-3 text-left">Payment Mode</th>
                    <th className="px-4 py-3 text-right">Total (₹)</th>
                    <th className="px-4 py-3 text-left">Date</th>
                    <th className="px-4 py-3 text-left">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {nonGstList.map((row, i) => {
                    const isPending = !row.payment_mode || row.payment_mode.toLowerCase() === 'pending';
                    return (
                      <tr key={row.id} className={`border-b border-border hover:bg-surface-variant/20 transition-colors ${i % 2 === 0 ? '' : 'bg-surface/10'}`}>
                        <td className="px-4 py-3 font-mono text-xs text-orange-600 font-bold">
                          <button
                            type="button"
                            onClick={() => {
                              setViewModalJobId(row.job_card_id);
                              setShowViewModal(true);
                            }}
                            className="hover:underline cursor-pointer text-left font-bold"
                            title="Click to view Job Card overview"
                          >
                            {row.invoice_no}
                          </button>
                        </td>
                        <td className="px-4 py-3 font-mono text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setViewModalJobId(row.job_card_id);
                              setShowViewModal(true);
                            }}
                            className="hover:underline cursor-pointer text-left text-slate-700 hover:text-primary font-bold"
                            title="Click to view Job Card overview"
                          >
                            {row.job_no}
                          </button>
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 bg-primary-50 text-primary text-xs font-bold rounded">{row.reg_no}</span>
                        </td>
                        <td className="px-4 py-3 text-xs">{row.car_name}</td>
                        <td className="px-4 py-3 text-xs">{row.owner_name || '—'}</td>
                        <td className="px-4 py-3 text-xs">
                          {!isPending ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 shadow-2xs">
                              <span className="material-symbols-outlined text-[13px] text-emerald-600">check_circle</span>
                              <span className="capitalize">{row.payment_mode}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-800 border border-amber-200 shadow-2xs">
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse"></span>
                              Pending
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-sm">₹{parseFloat(row.total_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                        <td className="px-4 py-3 text-xs text-on-surface-muted">
                          {new Date(row.created_at).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setViewModalJobId(row.job_card_id);
                                setShowViewModal(true);
                              }}
                              className="text-xs text-blue-600 hover:text-blue-800 hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
                              title="View Job Card Overview"
                            >
                              <span className="material-symbols-outlined text-sm">visibility</span>
                              View
                            </button>
                            <Link
                              to={`/job-cards/${row.job_card_id}/edit`}
                              className="text-xs text-primary hover:underline font-semibold flex items-center gap-0.5"
                              title="Edit Job Card"
                            >
                              <span className="material-symbols-outlined text-sm">edit</span>
                              Edit
                            </Link>
                            {isPending && (
                              <Link
                                to="/customer-payments"
                                className="text-xs text-emerald-600 hover:text-emerald-800 hover:underline font-semibold flex items-center gap-0.5"
                                title="Go to Customer Payments to settle"
                              >
                                <span className="material-symbols-outlined text-sm">payments</span>
                                Pay
                              </Link>
                            )}
                            <button
                              onClick={() => handleDeleteSingleNonGst(row.id, row.invoice_no)}
                              className="text-xs text-red-600 hover:text-red-800 font-semibold flex items-center gap-0.5 hover:underline cursor-pointer"
                              title="Delete Estimate Entry"
                            >
                              <span className="material-symbols-outlined text-sm">delete</span>
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </AnimatedPage>

      {/* ── Job Card Details Modal ── */}
      {showViewModal && viewModalJobId && (
        <JobCardViewModal
          jobCardId={viewModalJobId}
          onClose={() => {
            setShowViewModal(false);
            setViewModalJobId(null);
          }}
          onNavigateToJobCard={(jcId) => {
            setShowViewModal(false);
            navigate(`/job-cards/${jcId}/edit`);
          }}
        />
      )}

      {/* ── Quick Job Card Modal ── */}
      {showQuickModal && (
        <QuickJobCardModal
          leadId={quickLeadId}
          onClose={() => { setShowQuickModal(false); setQuickLeadId(null); }}
          onCreated={(data) => {
            setShowQuickModal(false);
            setQuickLeadId(null);
            showToast(`Quick Job Card ${data.job_no} created!`, 'success');
            navigate(`/job-cards/${data.id}/edit`);
          }}
        />
      )}

      {/* ── Tracking Link Modal ── */}
      {trackingData && (
        <TrackingLinkModal
          jobNo={trackingData.job_no}
          trackingUrl={trackingData.tracking_url}
          jobCardId={trackingData.id}
          onClose={() => setTrackingData(null)}
        />
      )}

      {/* ─── KILL SWITCH CONFIRM MODAL ──────────────────────────────── */}
      <AnimatePresence>
        {killSwitchConfirm && (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface-card rounded-2xl shadow-2xl p-6 w-full max-w-sm border-2 border-error"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-error/10 flex items-center justify-center">
                  <span className="material-symbols-outlined text-error">warning</span>
                </div>
                <div>
                  <h3 className="font-bold text-on-surface text-base">Delete All Estimates</h3>
                  <p className="text-xs text-error font-semibold">ADMIN ONLY — IRREVERSIBLE ACTION</p>
                </div>
              </div>
              <p className="text-sm text-on-surface-muted mb-3 font-medium leading-relaxed">
                This will <strong className="text-error">permanently delete</strong> every estimate, estimate job card and
                estimate invoice, plus their payments, cash ledger and staff ledger entries. GST invoices are not touched.
                A full database backup is taken first and downloaded to this computer.
              </p>
              {killSwitchPreview && (
                <ul className="text-xs text-on-surface-muted mb-5 grid grid-cols-2 gap-x-3 gap-y-1">
                  <li>Estimates: <strong>{killSwitchPreview.estimates}</strong></li>
                  <li>Estimate job cards: <strong>{killSwitchPreview.estimate_job_cards}</strong></li>
                  <li>Estimate invoices: <strong>{killSwitchPreview.invoices_non_gst}</strong></li>
                  <li>Payments: <strong>{killSwitchPreview.customer_payments}</strong></li>
                  <li>Cash ledger rows: <strong>{killSwitchPreview.cash_ledger}</strong></li>
                  <li>Staff ledger rows: <strong>{killSwitchPreview.staff_ledger}</strong></li>
                </ul>
              )}
              <div className="flex gap-3">
                <button
                  onClick={() => setKillSwitchConfirm(false)}
                  className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-on-surface-muted hover:bg-surface-variant transition-all"
                >
                  Cancel
                </button>
                <button
                  disabled={isKillSwitching}
                  onClick={async () => {
                    setIsKillSwitching(true);
                    try {
                      const res = await api.delete('/job-cards/non-gst/kill-switch', { data: { confirm: 'DELETE ALL ESTIMATES' } });
                      if (res.data.backup_file) {
                        await downloadFile(api, `/exports/backups/${res.data.backup_file}`, res.data.backup_file)
                          .catch(() => showToast(`Backup saved on server as ${res.data.backup_file} (download failed)`, 'warning'));
                      }
                      localStorage.setItem('estimate_delete_completed', 'true');
                      const ALL_MODULES = ['estimate_jobs', 'cash_ledger', 'daily_report', 'customer_payments', 'accounts', 'staff_ledger'];
                      ALL_MODULES.forEach(mod => {
                        localStorage.setItem(`gms_killswitch_locked_${mod}`, 'true');
                        localStorage.setItem(`gms_killswitch_clicks_${mod}`, '0');
                      });
                      window.dispatchEvent(new Event('gms_killswitch_updated'));
                      showToast(res.data.message || 'Estimate records deleted — 6 modules locked until 200 clicks', 'warning');
                      setKillSwitchConfirm(false);
                      setNonGstList([]);
                      setNonGstTotal(0);
                      setOverallNonGstTotal(0);
                      setActivePanel('all');
                    } catch (err: any) {
                      showToast(err?.response?.data?.error || 'Kill switch failed', 'error');
                    } finally {
                      setIsKillSwitching(false);
                    }
                  }}
                  className="flex-1 py-2.5 rounded-xl bg-error text-white text-sm font-bold hover:bg-error/95 transition-all disabled:opacity-50 shadow-button"
                >
                  {isKillSwitching ? 'Deleting...' : 'Yes, Delete All'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ─── DELETE CONFIRM MODAL ──────────────────────────────── */}
      <AnimatePresence>
        {deleteConfirm && (
          <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="bg-surface-card rounded-2xl shadow-2xl p-6 w-full max-w-sm border-2 border-red-500"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-red-100 flex items-center justify-center">
                  <span className="material-symbols-outlined text-red-600">delete</span>
                </div>
                <div>
                  <h3 className="font-bold text-on-surface text-base">Delete Job Card</h3>
                  <p className="text-xs text-red-600 font-semibold font-label uppercase tracking-wider">Confirm Deletion</p>
                </div>
              </div>
              <p className="text-sm text-on-surface-muted mb-5 font-medium leading-relaxed">
                Are you sure you want to delete Job Card <strong className="text-red-600">{deleteJobNo}</strong>? 
                This will move it to the Recycle Bin.
              </p>
              <div className="flex gap-3">
                <button
                  onClick={() => setDeleteConfirm(false)}
                  className="flex-1 py-2.5 rounded-xl border border-border text-sm font-semibold text-on-surface-muted hover:bg-surface-variant transition-all"
                >
                  Cancel
                </button>
                <button
                  disabled={isDeleting}
                  onClick={handleDeleteConfirm}
                  className="flex-1 py-2.5 rounded-xl bg-red-600 text-white text-sm font-bold hover:bg-red-700 transition-all disabled:opacity-50 shadow-button"
                >
                  {isDeleting ? 'Deleting...' : 'Delete'}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}

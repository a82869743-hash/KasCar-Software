import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { WarrantyFormModal } from '../components/WarrantyPanel';
import { printWarrantyCard, fmtDate, periodLabel, todayYmd, type Warranty } from '../utils/warranty';

interface Row extends Warranty { job_no: string; car_name: string | null; next_visit: string | null }
interface PendingJob {
  job_card_id: number; job_no: string; reg_no: string; car_name: string; owner_name: string;
  mobile_no: string; service_type: string | null; status: string; ended_at: string;
}

const FILTERS = [
  { key: 'pending', label: 'Not recorded' },
  { key: 'all', label: 'All' },
  { key: 'active', label: 'Active' },
  { key: 'expiring', label: 'Expiring in 30 days' },
  { key: 'expired', label: 'Expired' },
  { key: 'none', label: 'Maintenance only' },
];


export default function Warranties() {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('pending');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [pending, setPending] = useState<PendingJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [filling, setFilling] = useState<PendingJob | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [p, w] = await Promise.all([
        api.get('/warranties/pending'),
        filter === 'pending' ? Promise.resolve({ data: { data: [] } }) : api.get('/warranties', { params: { filter, search: search || undefined } }),
      ]);
      setPending(p.data.data || []);
      setRows(w.data.data || []);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to load warranties', 'error');
    } finally {
      setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const sendWa = async (w: Row) => {
    try {
      const res = await api.post(`/warranties/${w.id}/send-whatsapp`);
      if (res.data.success) { showToast('Sent on WhatsApp', 'success'); load(); }
      else if (res.data.fallbackUrl) window.open(res.data.fallbackUrl, '_blank');
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to send', 'error');
    }
  };

  const q = search.trim().toLowerCase();
  const pendingShown = q
    ? pending.filter(p => [p.reg_no, p.job_no, p.owner_name, p.mobile_no].some(v => (v || '').toLowerCase().includes(q)))
    : pending;

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-on-surface flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">verified_user</span>
            Warranties & Maintenance
          </h1>
          <p className="text-sm text-on-surface-variant mt-1">Warranty records and maintenance plans for every finished job.</p>
        </div>
        <input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search car no., customer, job no., card no."
          className="input-field w-full sm:w-80"
        />
      </div>

      <div className="flex flex-wrap gap-2 mb-5">
        {FILTERS.map(f => (
          <button
            key={f.key}
            onClick={() => setFilter(f.key)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold border transition-colors ${
              filter === f.key ? 'bg-primary text-white border-primary' : 'bg-surface-card text-on-surface-variant border-black/10 dark:border-white/10 hover:bg-surface-hover'
            }`}
          >
            {f.label}
            {f.key === 'pending' && pending.length > 0 && (
              <span className={`ml-1.5 px-1.5 rounded-full text-[10px] ${filter === f.key ? 'bg-white/25' : 'bg-amber-100 text-amber-800'}`}>{pending.length}</span>
            )}
          </button>
        ))}
      </div>

      <div className="glass-card-solid overflow-x-auto">
        {loading ? (
          <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p>
        ) : filter === 'pending' ? (
          pendingShown.length === 0 ? (
            <p className="p-8 text-center text-sm text-on-surface-muted">Every finished job has its warranty & maintenance recorded.</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-widest text-on-surface-muted border-b border-black/5 dark:border-white/10">
                  <th className="p-3">Job</th><th className="p-3">Vehicle</th><th className="p-3">Customer</th>
                  <th className="p-3">Work</th><th className="p-3">Ended</th><th className="p-3"></th>
                </tr>
              </thead>
              <tbody>
                {pendingShown.map(p => (
                  <tr key={p.job_card_id} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover">
                    <td className="p-3 font-semibold">
                      <button className="text-primary hover:underline" onClick={() => navigate(`/job-cards/${p.job_card_id}`)}>{p.job_no}</button>
                    </td>
                    <td className="p-3">{p.reg_no}<div className="text-[11px] text-on-surface-muted">{p.car_name}</div></td>
                    <td className="p-3">{p.owner_name}<div className="text-[11px] text-on-surface-muted">{p.mobile_no}</div></td>
                    <td className="p-3">{p.service_type || '—'}</td>
                    <td className="p-3">{fmtDate(p.ended_at)}</td>
                    <td className="p-3 text-right">
                      <button onClick={() => setFilling(p)} className="btn-primary px-3 py-1.5 text-xs">Fill now</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : rows.length === 0 ? (
          <p className="p-8 text-center text-sm text-on-surface-muted">No records found.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-widest text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Job</th><th className="p-3">Vehicle</th><th className="p-3">Customer</th>
                <th className="p-3">Work / product</th><th className="p-3">Warranty</th><th className="p-3">Next visit</th>
                <th className="p-3">WhatsApp</th><th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(w => {
                const expired = w.warranty_months > 0 && !!w.end_date && w.end_date.slice(0, 10) < todayYmd();
                return (
                  <tr key={w.id} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover">
                    <td className="p-3 font-semibold">
                      <button className="text-primary hover:underline" onClick={() => navigate(`/job-cards/${w.job_card_id}`)}>{w.job_no}</button>
                    </td>
                    <td className="p-3">{w.reg_no}<div className="text-[11px] text-on-surface-muted">{w.car_name}</div></td>
                    <td className="p-3">{w.customer_name}<div className="text-[11px] text-on-surface-muted">{w.customer_mobile}</div></td>
                    <td className="p-3">{w.work_type || '—'}<div className="text-[11px] text-on-surface-muted">{[w.product_name, w.coverage].filter(Boolean).join(' · ')}</div></td>
                    <td className="p-3">
                      {w.warranty_months > 0 ? (
                        <>
                          <span className={expired ? 'text-red-600 font-semibold' : ''}>{periodLabel(w.warranty_months)}</span>
                          <div className="text-[11px] text-on-surface-muted">{expired ? 'Ended' : 'Till'} {fmtDate(w.end_date)}</div>
                        </>
                      ) : <span className="text-on-surface-muted">None</span>}
                    </td>
                    <td className="p-3">{fmtDate(w.next_visit)}</td>
                    <td className="p-3">
                      {w.wa_sent_at
                        ? <span className="text-[11px] font-bold text-emerald-700">Sent {fmtDate(w.wa_sent_at)}</span>
                        : <span className="text-[11px] text-on-surface-muted">Not sent</span>}
                    </td>
                    <td className="p-3">
                      <div className="flex justify-end gap-1">
                        <button title="Send on WhatsApp" disabled={!w.customer_mobile} onClick={() => sendWa(w)}
                          className="p-1.5 rounded-lg hover:bg-emerald-50 text-emerald-700 disabled:opacity-40">
                          <span className="material-symbols-outlined text-lg">chat</span>
                        </button>
                        <button title="Print card" onClick={() => printWarrantyCard(w, w.car_name || undefined)}
                          className="p-1.5 rounded-lg hover:bg-surface-muted text-on-surface-variant">
                          <span className="material-symbols-outlined text-lg">print</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {filling && (
        <WarrantyFormModal
          jobId={filling.job_card_id}
          job={{ job_no: filling.job_no, reg_no: filling.reg_no, status: filling.status, service_type: filling.service_type, owner_name: filling.owner_name, mobile_no: filling.mobile_no }}
          existing={null}
          onClose={() => setFilling(null)}
          onSaved={load}
        />
      )}
    </AnimatedPage>
  );
}

// Leads (enquiries): who asked, where they came from, when to call them next, and whether they
// became a booking or a job card. WhatsApp enquiries from the agent land here too.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { useAuth } from '../context/AuthContext';
import { apiError } from '../utils/apiError';

const rs = (v: number | string | null | undefined) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => ymd(new Date());
const plusDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
const shortDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

const SOURCE_LABEL: Record<string, string> = {
  walk_in: 'Walk-in', call: 'Phone call', whatsapp: 'WhatsApp', instagram: 'Instagram', facebook: 'Facebook',
  google: 'Google', website: 'Website', referral: 'Referral', other: 'Other', manual: 'Other',
};
const STAGES: { key: string; label: string; cls: string }[] = [
  { key: 'new', label: 'New', cls: 'bg-sky-100 text-sky-700 border-sky-200' },
  { key: 'contacted', label: 'Contacted', cls: 'bg-amber-100 text-amber-800 border-amber-200' },
  { key: 'quoted', label: 'Quoted', cls: 'bg-violet-100 text-violet-700 border-violet-200' },
  { key: 'scheduled', label: 'Visit booked', cls: 'bg-teal-100 text-teal-700 border-teal-200' },
  { key: 'converted', label: 'Converted', cls: 'bg-emerald-100 text-emerald-700 border-emerald-200' },
  { key: 'lost', label: 'Lost', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
];
const stage = (k: string) => STAGES.find((s) => s.key === k) || STAGES[0];
const OPEN = ['new', 'contacted', 'quoted', 'scheduled'];
const ACT_LABEL: Record<string, string> = { call: 'Call', whatsapp: 'WhatsApp', sms: 'SMS', visit: 'Visit', note: 'Note', status: 'Stage', visit_booked: 'Visit booked', converted: 'Converted' };
const ACT_ICON: Record<string, string> = { call: 'call', whatsapp: 'chat', sms: 'sms', visit: 'storefront', note: 'edit_note', status: 'swap_horiz', visit_booked: 'event', converted: 'task_alt' };

interface Lead {
  id: number; customer_name: string; mobile_no: string; reg_no: string | null; car_model: string | null; source: string | null;
  lead_status: string; notes: string | null; service_interest: string | null; quoted_amount: string | null; next_followup_date: string | null;
  assigned_staff_id: number | null; assigned_name: string | null; lost_reason: string | null; job_card_id: number | null; job_no: string | null;
  booking_id: number | null; booking_no: string | null; booking_date: string | null; booking_time: string | null; offer_id: number | null;
  created_at: string; last_activity_at: string | null; activity_count: number;
}
interface Activity { id: number; followup_type: string; notes: string | null; created_at: string; by_user: string | null }
interface Visit { id: number; job_no: string; job_date: string; reg_no: string; status: string; final_amount: string | null }
interface Options { sources: string[]; lost_reasons: string[]; staff: { id: number; full_name: string }[]; offers: { id: number; title: string; code: string | null }[] }
interface ListData { data: Lead[]; counts: Record<string, number>; due: { overdue: number; today: number; no_date: number; new_today: number } }

function FollowUp({ date, status }: { date: string | null; status: string }) {
  if (!OPEN.includes(status)) return <span className="text-on-surface-muted">—</span>;
  if (!date) return <span className="text-amber-700 text-xs font-semibold">No date set</span>;
  const d = date.slice(0, 10);
  const t = today();
  if (d < t) return <span className="text-red-600 font-semibold">Late · {shortDate(d)}</span>;
  if (d === t) return <span className="text-primary font-bold">Today</span>;
  if (d === plusDays(1)) return <span className="text-on-surface">Tomorrow</span>;
  return <span className="text-on-surface-variant">{shortDate(d)}</span>;
}

function StagePill({ status }: { status: string }) {
  const s = stage(status);
  return <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-semibold ${s.cls}`}>{s.label}</span>;
}

export default function Leads() {
  const { user } = useAuth();
  const isAdmin = (user?.role || 'admin') === 'admin';
  const [tab, setTab] = useState<'followup' | 'all' | 'report'>('followup');
  const [d, setD] = useState<ListData | null>(null);
  const [opts, setOpts] = useState<Options | null>(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [staff, setStaff] = useState('');
  const [due, setDue] = useState('');
  const [adding, setAdding] = useState<Partial<Lead> | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [alerts, setAlerts] = useState(false);

  const load = useCallback(() => {
    const p = new URLSearchParams();
    p.set('status', tab === 'followup' ? 'open' : (status || 'all'));
    if (q.trim()) p.set('q', q.trim());
    if (source) p.set('source', source);
    if (staff) p.set('staff', staff);
    if (due && tab === 'followup') p.set('due', due);
    api.get(`/leads?${p}`).then((r) => setD(r.data)).catch((e) => showToast(apiError(e, 'Failed to load leads'), 'error'));
  }, [tab, status, q, source, staff, due]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);
  useEffect(() => { api.get('/leads/options').then((r) => setOpts(r.data)).catch(() => {}); }, []);

  const c = d?.counts || {};
  const openTotal = OPEN.reduce((a, k) => a + (c[k] || 0), 0);
  const won = c.converted || 0;
  const closed = won + (c.lost || 0);

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Leads</h1>
          <p className="text-sm text-on-surface-variant">Enquiries from walk-ins, calls, WhatsApp and social media. Call them back on time and turn them into jobs.</p>
        </div>
        <div className="flex gap-2">
          {isAdmin && <button className="btn-secondary" onClick={() => setAlerts(true)}><span className="material-symbols-outlined text-base align-middle mr-1">notifications</span>Daily reminder</button>}
          <button className="btn-primary" onClick={() => setAdding({})}><span className="material-symbols-outlined text-base align-middle mr-1">person_add</span>Add enquiry</button>
        </div>
      </div>

      {d && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
          <button onClick={() => { setTab('followup'); setDue(due === 'overdue' ? '' : 'overdue'); }} className={`glass-card-solid p-4 text-left ${due === 'overdue' && tab === 'followup' ? 'ring-2 ring-red-400' : ''}`}>
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">Late follow-ups</p>
            <p className={`text-2xl font-extrabold tabular-nums ${d.due.overdue ? 'text-red-600' : 'text-on-surface'}`}>{d.due.overdue}</p>
          </button>
          <button onClick={() => { setTab('followup'); setDue(due === 'today' ? '' : 'today'); }} className={`glass-card-solid p-4 text-left ${due === 'today' && tab === 'followup' ? 'ring-2 ring-primary' : ''}`}>
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">Call today</p>
            <p className="text-2xl font-extrabold tabular-nums text-on-surface">{d.due.today}</p>
          </button>
          <div className="glass-card-solid p-4">
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">Open enquiries</p>
            <p className="text-2xl font-extrabold tabular-nums text-on-surface">{openTotal}<span className="text-sm font-semibold text-on-surface-muted ml-2">{d.due.new_today} new today</span></p>
          </div>
          <div className="glass-card-solid p-4">
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">Converted (all time)</p>
            <p className="text-2xl font-extrabold tabular-nums text-on-surface">{won}<span className="text-sm font-semibold text-on-surface-muted ml-2">{closed ? `${Math.round((won / closed) * 100)}% of closed` : ''}</span></p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-4">
        {([['followup', 'To follow up'], ['all', 'All enquiries'], ['report', 'Report']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-4 py-2 rounded-full text-sm font-semibold border ${tab === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>{l}</button>
        ))}
      </div>

      {tab === 'report' ? <Report /> : (
        <>
          <div className="flex flex-wrap gap-2 mb-4">
            <input className="input-field max-w-xs" placeholder="Search name, number, car, reg no." value={q} onChange={(e) => setQ(e.target.value)} />
            {tab === 'all' && (
              <select className="input-field max-w-[170px]" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Every stage</option>{STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            )}
            {tab === 'followup' && (
              <select className="input-field max-w-[170px]" value={due} onChange={(e) => setDue(e.target.value)}>
                <option value="">Any follow-up date</option><option value="overdue">Late</option><option value="today">Today</option><option value="upcoming">Later</option><option value="none">No date set</option>
              </select>
            )}
            <select className="input-field max-w-[170px]" value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">Every source</option>{(opts?.sources || []).map((s) => <option key={s} value={s}>{SOURCE_LABEL[s] || s}</option>)}
            </select>
            {(opts?.staff.length || 0) > 0 && (
              <select className="input-field max-w-[170px]" value={staff} onChange={(e) => setStaff(e.target.value)}>
                <option value="">Everyone</option>{opts?.staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
              </select>
            )}
          </div>

          <div className="glass-card-solid overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Customer</th><th className="p-3">Car / wants</th><th className="p-3">From</th><th className="p-3">Stage</th><th className="p-3">Next follow-up</th><th className="p-3">With</th><th className="p-3 text-right">Call</th>
              </tr></thead>
              <tbody>
                {(d?.data || []).map((l) => (
                  <tr key={l.id} onClick={() => setOpen(l.id)} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover cursor-pointer">
                    <td className="p-3"><p className="font-semibold text-on-surface">{l.customer_name}</p><p className="text-xs font-mono text-on-surface-muted">{l.mobile_no}</p></td>
                    <td className="p-3"><p className="text-on-surface">{[l.car_model, l.reg_no].filter(Boolean).join(' · ') || '—'}</p><p className="text-xs text-on-surface-muted">{l.service_interest}{l.quoted_amount ? ` · quoted ${rs(l.quoted_amount)}` : ''}</p></td>
                    <td className="p-3 text-xs text-on-surface-variant">{SOURCE_LABEL[l.source || 'other'] || l.source}<p className="text-on-surface-muted">{shortDate(l.created_at)}</p></td>
                    <td className="p-3"><StagePill status={l.lead_status} />{l.lead_status === 'lost' && l.lost_reason && <p className="text-[11px] text-on-surface-muted mt-0.5">{l.lost_reason}</p>}{l.job_no && <p className="text-[11px] text-emerald-700 mt-0.5">{l.job_no}</p>}</td>
                    <td className="p-3"><FollowUp date={l.next_followup_date} status={l.lead_status} /></td>
                    <td className="p-3 text-xs text-on-surface-variant">{l.assigned_name || '—'}</td>
                    <td className="p-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <a className="inline-flex p-2 rounded-lg hover:bg-surface-hover text-primary" href={`tel:${l.mobile_no}`} title="Call"><span className="material-symbols-outlined text-lg">call</span></a>
                      <a className="inline-flex p-2 rounded-lg hover:bg-surface-hover text-emerald-600" href={`https://wa.me/91${l.mobile_no.slice(-10)}`} target="_blank" rel="noreferrer" title="WhatsApp"><span className="material-symbols-outlined text-lg">chat</span></a>
                    </td>
                  </tr>
                ))}
                {d && d.data.length === 0 && (
                  <tr><td colSpan={7} className="p-8 text-center text-on-surface-muted">{tab === 'followup' ? 'Nothing to follow up. Add an enquiry when someone asks about a service.' : 'No enquiries match.'}</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {adding && opts && (
        <LeadForm lead={adding} opts={opts} onClose={() => setAdding(null)}
          onOpenExisting={(id) => { setAdding(null); setOpen(id); }}
          onSaved={(id) => { setAdding(null); load(); if (!adding.id) setOpen(id); }} />
      )}
      {open && opts && <LeadView id={open} opts={opts} onClose={() => { setOpen(null); load(); }} onEdit={(l) => setAdding(l)} isAdmin={isAdmin} />}
      {alerts && <AlertSettings onClose={() => setAlerts(false)} />}
    </AnimatedPage>
  );
}

function LeadForm({ lead, opts, onClose, onSaved, onOpenExisting }: { lead: Partial<Lead>; opts: Options; onClose: () => void; onSaved: (id: number) => void; onOpenExisting: (id: number) => void }) {
  const [f, setF] = useState({
    customer_name: lead.customer_name || '', mobile_no: lead.mobile_no || '', source: lead.source || 'walk_in',
    car_model: lead.car_model || '', reg_no: lead.reg_no || '', service_interest: lead.service_interest || '',
    quoted_amount: lead.quoted_amount ? String(Number(lead.quoted_amount)) : '', notes: lead.notes || '',
    assigned_staff_id: lead.assigned_staff_id ? String(lead.assigned_staff_id) : '', offer_id: lead.offer_id ? String(lead.offer_id) : '',
    next_followup_date: lead.id ? (lead.next_followup_date || '').slice(0, 10) : today(),
  });
  const [dup, setDup] = useState<{ id: number; msg: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async (allowDuplicate = false) => {
    setSaving(true);
    try {
      const body = { ...f, assigned_staff_id: f.assigned_staff_id || null, offer_id: f.offer_id || null, quoted_amount: f.quoted_amount === '' ? null : f.quoted_amount, allow_duplicate: allowDuplicate };
      const r = lead.id ? await api.put(`/leads/${lead.id}`, body) : await api.post('/leads', body);
      showToast(lead.id ? 'Saved' : 'Enquiry added');
      onSaved(r.data.id);
    } catch (e) {
      const data = (e as { response?: { status?: number; data?: { existing_id?: number } } })?.response;
      if (data?.status === 409 && data.data?.existing_id) setDup({ id: data.data.existing_id, msg: apiError(e, '') });
      else showToast(apiError(e, 'Could not save'), 'error');
    } finally { setSaving(false); }
  };
  const inp = (k: keyof typeof f, l: string, props: Record<string, unknown> = {}) => (
    <div><label className="input-label">{l}</label><input className="input-field" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} /></div>
  );
  return (
    <Modal title={lead.id ? 'Edit enquiry' : 'New enquiry'} onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {inp('customer_name', 'Name', { autoFocus: true })}
          {inp('mobile_no', 'Mobile number', { inputMode: 'tel', placeholder: '10 digits' })}
        </div>
        <div>
          <label className="input-label">Came from</label>
          <div className="flex flex-wrap gap-2">
            {opts.sources.map((s) => (
              <button key={s} type="button" onClick={() => setF({ ...f, source: s })}
                className={`px-3 py-1.5 rounded-full border text-xs font-semibold ${f.source === s ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>{SOURCE_LABEL[s] || s}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {inp('car_model', 'Car', { placeholder: 'e.g. Creta' })}
          {inp('reg_no', 'Reg. no. (if known)')}
          {inp('quoted_amount', 'Price told (₹)', { type: 'number', min: 0 })}
        </div>
        {inp('service_interest', 'What they want', { placeholder: 'e.g. Ceramic coating, PPF, full service' })}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label className="input-label">Next follow-up</label><input type="date" className="input-field" value={f.next_followup_date} onChange={(e) => setF({ ...f, next_followup_date: e.target.value })} /></div>
          <div><label className="input-label">Who follows up</label><select className="input-field" value={f.assigned_staff_id} onChange={(e) => setF({ ...f, assigned_staff_id: e.target.value })}><option value="">Not assigned</option>{opts.staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select></div>
          <div><label className="input-label">Came for an offer</label><select className="input-field" value={f.offer_id} onChange={(e) => setF({ ...f, offer_id: e.target.value })}><option value="">No</option>{opts.offers.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</select></div>
        </div>
        <div><label className="input-label">Notes</label><textarea className="input-field min-h-[70px]" value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></div>
        {dup && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-900 flex flex-wrap items-center gap-2">
            <span className="flex-1">{dup.msg}.</span>
            <button className="btn-secondary text-xs" onClick={() => onOpenExisting(dup.id)}>Open it</button>
            <button className="btn-secondary text-xs" onClick={() => save(true)}>Add as a new enquiry anyway</button>
          </div>
        )}
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={saving} onClick={() => save(false)}>{lead.id ? 'Save' : 'Add enquiry'}</button></div>
      </div>
    </Modal>
  );
}

function LeadView({ id, opts, onClose, onEdit, isAdmin }: { id: number; opts: Options; onClose: () => void; onEdit: (l: Lead) => void; isAdmin: boolean }) {
  const navigate = useNavigate();
  const [l, setL] = useState<(Lead & { activity: Activity[]; visits: Visit[] }) | null>(null);
  const [panel, setPanel] = useState<'log' | 'book' | 'lost' | null>('log');
  const [act, setAct] = useState({ type: 'call', notes: '', next: plusDays(2), quoted_amount: '' });
  const [book, setBook] = useState({ booking_date: plusDays(1), booking_time: '10:00', service_type: '', notes: '' });
  const [lost, setLost] = useState({ reason: '', other: '' });
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { api.get(`/leads/${id}`).then((r) => setL(r.data)).catch((e) => showToast(apiError(e, 'Failed to load'), 'error')); }, [id]);
  useEffect(() => { load(); }, [load]);

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); showToast(ok); load(); return true; } catch (e) { showToast(apiError(e, 'Could not save'), 'error'); return false; } finally { setBusy(false); }
  };
  if (!l) return null;
  const isOpen = OPEN.includes(l.lead_status);
  const logIt = async () => {
    const ok = await run(() => api.post(`/leads/${id}/activity`, { type: act.type, notes: act.notes, next_followup_date: act.next || null, quoted_amount: act.quoted_amount || undefined }), 'Saved');
    if (ok) setAct({ ...act, notes: '', quoted_amount: '' });
  };
  const setStage = (status: string, extra: Record<string, unknown> = {}) => run(() => api.post(`/leads/${id}/status`, { status, ...extra }), 'Stage changed');
  const del = async () => {
    if (!window.confirm('Delete this enquiry and its history?')) return;
    try { await api.delete(`/leads/${id}`); showToast('Deleted'); onClose(); } catch (e) { showToast(apiError(e, 'Could not delete'), 'error'); }
  };

  return (
    <Modal title={l.customer_name} onClose={onClose} maxWidth="max-w-3xl">
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <StagePill status={l.lead_status} />
        <span className="text-xs text-on-surface-muted">{SOURCE_LABEL[l.source || 'other'] || l.source} · added {shortDate(l.created_at)}</span>
        {l.offer_id && <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary font-semibold">{opts.offers.find((o) => o.id === l.offer_id)?.title || 'Offer'}</span>}
        <div className="flex-1" />
        <a className="btn-secondary text-sm" href={`tel:${l.mobile_no}`}><span className="material-symbols-outlined text-base align-middle mr-1">call</span>{l.mobile_no}</a>
        <a className="btn-secondary text-sm" href={`https://wa.me/91${l.mobile_no.slice(-10)}?text=${encodeURIComponent(`Hi ${l.customer_name.split(' ')[0]}, `)}`} target="_blank" rel="noreferrer"><span className="material-symbols-outlined text-base align-middle">chat</span></a>
        <button className="btn-secondary text-sm" onClick={() => onEdit(l)}>Edit</button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4 text-sm">
        <div><p className="input-label">Car</p><p className="text-on-surface">{[l.car_model, l.reg_no].filter(Boolean).join(' · ') || '—'}</p></div>
        <div><p className="input-label">Wants</p><p className="text-on-surface">{l.service_interest || '—'}</p></div>
        <div><p className="input-label">Price told</p><p className="text-on-surface">{l.quoted_amount ? rs(l.quoted_amount) : '—'}</p></div>
        <div><p className="input-label">Next follow-up</p><FollowUp date={l.next_followup_date} status={l.lead_status} /></div>
      </div>
      {l.notes && <p className="text-sm text-on-surface-variant mb-4 whitespace-pre-wrap">{l.notes}</p>}

      {l.booking_no && <p className="text-sm mb-3 p-2.5 rounded-lg bg-teal-50 text-teal-800 border border-teal-200">Visit booked: {l.booking_date ? shortDate(l.booking_date) : ''} {l.booking_time ? l.booking_time.slice(0, 5) : ''} ({l.booking_no})</p>}
      {l.job_no && <p className="text-sm mb-3 p-2.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 flex items-center gap-2">Converted: job card {l.job_no}<button className="ml-auto underline font-semibold" onClick={() => navigate(`/job-cards/${l.job_card_id}/edit`)}>Open</button></p>}
      {l.lead_status === 'lost' && <p className="text-sm mb-3 p-2.5 rounded-lg bg-slate-50 text-slate-700 border border-slate-200">Lost: {l.lost_reason || 'no reason given'}</p>}

      {isOpen ? (
        <>
          <div className="flex flex-wrap gap-2 mb-3">
            <button className={panel === 'log' ? 'btn-primary text-sm' : 'btn-secondary text-sm'} onClick={() => setPanel('log')}>Note a call / message</button>
            <button className={panel === 'book' ? 'btn-primary text-sm' : 'btn-secondary text-sm'} onClick={() => setPanel('book')}>Book a visit</button>
            <button className="btn-secondary text-sm" onClick={() => navigate(`/job-cards/new?lead=${l.id}`)}><span className="material-symbols-outlined text-base align-middle mr-1">add_task</span>Make job card</button>
            <button className="btn-secondary text-sm" onClick={() => navigate(`/job-cards?quick=true&lead=${l.id}`)}>Quick job card</button>
            <button className={panel === 'lost' ? 'btn-primary text-sm' : 'btn-secondary text-sm'} onClick={() => setPanel('lost')}>Mark lost</button>
          </div>
          {panel === 'log' && (
            <div className="p-4 rounded-xl border border-black/10 dark:border-white/10 mb-4 space-y-3">
              <div className="flex flex-wrap gap-2">
                {['call', 'whatsapp', 'visit', 'sms', 'note'].map((t) => (
                  <button key={t} onClick={() => setAct({ ...act, type: t })} className={`px-3 py-1.5 rounded-full border text-xs font-semibold inline-flex items-center gap-1 ${act.type === t ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/15 text-on-surface-variant'}`}>
                    <span className="material-symbols-outlined text-sm">{ACT_ICON[t]}</span>{ACT_LABEL[t]}
                  </button>
                ))}
              </div>
              <textarea className="input-field min-h-[60px]" placeholder="What did they say?" value={act.notes} onChange={(e) => setAct({ ...act, notes: e.target.value })} />
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div><label className="input-label">Call again on</label><input type="date" min={today()} className="input-field" value={act.next} onChange={(e) => setAct({ ...act, next: e.target.value })} /></div>
                <div className="flex gap-1 flex-wrap">
                  {[[1, 'Tomorrow'], [3, '3 days'], [7, '1 week']].map(([n, lbl]) => <button key={n} type="button" className="px-2 py-1 rounded-lg border border-black/10 dark:border-white/15 text-xs" onClick={() => setAct({ ...act, next: plusDays(Number(n)) })}>{lbl}</button>)}
                  <button type="button" className="px-2 py-1 rounded-lg border border-black/10 dark:border-white/15 text-xs" onClick={() => setAct({ ...act, next: '' })}>No date</button>
                </div>
                <div><label className="input-label">Price told (₹, optional)</label><input type="number" min={0} className="input-field" value={act.quoted_amount} onChange={(e) => setAct({ ...act, quoted_amount: e.target.value })} /></div>
              </div>
              <div className="flex justify-end"><button className="btn-primary" disabled={busy || !act.notes.trim()} onClick={logIt}>Save</button></div>
            </div>
          )}
          {panel === 'book' && (
            <div className="p-4 rounded-xl border border-black/10 dark:border-white/10 mb-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div><label className="input-label">Visit date</label><input type="date" min={today()} className="input-field" value={book.booking_date} onChange={(e) => setBook({ ...book, booking_date: e.target.value })} /></div>
              <div><label className="input-label">Time</label><input type="time" className="input-field" value={book.booking_time} onChange={(e) => setBook({ ...book, booking_time: e.target.value })} /></div>
              <div><label className="input-label">For</label><input className="input-field" placeholder={l.service_interest || 'Service'} value={book.service_type} onChange={(e) => setBook({ ...book, service_type: e.target.value })} /></div>
              <div className="sm:col-span-3"><label className="input-label">Note</label><input className="input-field" value={book.notes} onChange={(e) => setBook({ ...book, notes: e.target.value })} /></div>
              <p className="sm:col-span-2 text-xs text-on-surface-muted self-center">It goes into Advance Bookings, and the enquiry moves to “Visit booked”.</p>
              <div className="flex justify-end"><button className="btn-primary" disabled={busy} onClick={() => run(() => api.post(`/leads/${id}/book`, book), 'Visit booked')}>Book visit</button></div>
            </div>
          )}
          {panel === 'lost' && (
            <div className="p-4 rounded-xl border border-black/10 dark:border-white/10 mb-4 space-y-3">
              <label className="input-label">Why was it lost?</label>
              <div className="flex flex-wrap gap-2">
                {opts.lost_reasons.map((r) => <button key={r} onClick={() => setLost({ ...lost, reason: r })} className={`px-3 py-1.5 rounded-full border text-xs font-semibold ${lost.reason === r ? 'bg-slate-700 text-white border-slate-700' : 'border-black/10 dark:border-white/15 text-on-surface-variant'}`}>{r}</button>)}
              </div>
              {lost.reason === 'Other' && <input className="input-field" placeholder="Reason" value={lost.other} onChange={(e) => setLost({ ...lost, other: e.target.value })} />}
              <div className="flex justify-end"><button className="btn-primary" disabled={busy || !lost.reason || (lost.reason === 'Other' && !lost.other.trim())}
                onClick={() => setStage('lost', { lost_reason: lost.reason === 'Other' ? lost.other.trim() : lost.reason })}>Mark lost</button></div>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 mb-4 text-xs">
            <span className="text-on-surface-muted">Stage:</span>
            {STAGES.filter((s) => OPEN.includes(s.key)).map((s) => (
              <button key={s.key} disabled={busy || s.key === l.lead_status} onClick={() => setStage(s.key)} className={`px-2.5 py-1 rounded-full border font-semibold ${s.key === l.lead_status ? s.cls : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>{s.label}</button>
            ))}
            <button disabled={busy} onClick={() => { if (window.confirm('Mark as converted without a job card?')) setStage('converted'); }} className="px-2.5 py-1 rounded-full border border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover font-semibold">Converted</button>
          </div>
        </>
      ) : (
        <div className="mb-4"><button className="btn-secondary text-sm" disabled={busy} onClick={() => setStage('contacted')}>Open the enquiry again</button></div>
      )}

      {l.visits.length > 0 && (
        <div className="mb-4">
          <p className="input-label">Job cards with this number</p>
          <div className="flex flex-wrap gap-2">
            {l.visits.map((v) => <button key={v.id} onClick={() => navigate(`/job-cards/${v.id}/edit`)} className="text-xs px-2.5 py-1.5 rounded-lg border border-black/10 dark:border-white/15 hover:bg-surface-hover">{v.job_no} · {v.reg_no} · {shortDate(v.job_date)}</button>)}
          </div>
        </div>
      )}

      <p className="input-label">History</p>
      <ol className="space-y-2 max-h-72 overflow-y-auto pr-1">
        {l.activity.map((a) => (
          <li key={a.id} className="flex gap-3 text-sm">
            <span className="material-symbols-outlined text-base text-on-surface-muted mt-0.5">{ACT_ICON[a.followup_type] || 'chat'}</span>
            <div className="flex-1">
              <p className="text-on-surface whitespace-pre-wrap">{a.notes || ACT_LABEL[a.followup_type] || a.followup_type}</p>
              <p className="text-[11px] text-on-surface-muted">{ACT_LABEL[a.followup_type] || a.followup_type} · {new Date(a.created_at.replace(' ', 'T')).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}{a.by_user ? ` · ${a.by_user}` : a.followup_type === 'whatsapp' ? ' · WhatsApp assistant' : ''}</p>
            </div>
          </li>
        ))}
        {l.activity.length === 0 && <li className="text-sm text-on-surface-muted">Nothing yet.</li>}
      </ol>
      {isAdmin && <div className="mt-4 text-right"><button className="text-xs text-red-600 hover:underline" onClick={del}>Delete enquiry</button></div>}
    </Modal>
  );
}

interface ReportRow { total: number; converted: number; lost: number; open_count: number }
interface ReportData {
  from: string; to: string; totals: ReportRow & { avg_days: number | null; revenue: number };
  by_source: (ReportRow & { source: string })[]; by_staff: (ReportRow & { staff: string })[];
  lost_reasons: { reason: string; n: number }[]; by_month: (ReportRow & { month: string })[];
}

function Report() {
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [d, setD] = useState<ReportData | null>(null);
  const load = useCallback(() => { api.get(`/leads/report?from=${from}&to=${to}`).then((r) => setD(r.data)).catch((e) => showToast(apiError(e, 'Failed to load'), 'error')); }, [from, to]);
  useEffect(() => { load(); }, [load]);
  const pct = (r: ReportRow) => (r.total ? `${Math.round((r.converted / r.total) * 100)}%` : '—');
  const table = <T extends ReportRow>(title: string, first: string, rows: T[], name: (r: T) => string) => (
    <div className="glass-card-solid overflow-x-auto">
      <p className="px-4 pt-4 font-bold text-on-surface">{title}</p>
      <table className="w-full text-sm">
        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
          <th className="p-3">{first}</th><th className="p-3 text-right">Enquiries</th><th className="p-3 text-right">Converted</th><th className="p-3 text-right">Lost</th><th className="p-3 text-right">Still open</th><th className="p-3 text-right">Conversion</th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={name(r)} className="border-b border-black/5 dark:border-white/5">
              <td className="p-3 font-semibold text-on-surface">{name(r)}</td>
              <td className="p-3 text-right tabular-nums">{r.total}</td><td className="p-3 text-right tabular-nums text-emerald-700">{r.converted}</td>
              <td className="p-3 text-right tabular-nums">{r.lost}</td><td className="p-3 text-right tabular-nums">{r.open_count}</td>
              <td className="p-3 text-right tabular-nums font-bold">{pct(r)}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={6} className="p-4 text-center text-on-surface-muted">No enquiries in these dates.</td></tr>}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div><label className="input-label">From</label><input type="date" className="input-field" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="input-label">To</label><input type="date" className="input-field" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        <p className="text-xs text-on-surface-muted pb-2">Counts enquiries added between these dates.</p>
      </div>
      {d && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {[
              ['Enquiries', String(d.totals.total)],
              ['Converted', `${d.totals.converted} (${pct(d.totals)})`],
              ['Lost', String(d.totals.lost)],
              ['Days to convert (avg)', d.totals.avg_days === null ? '—' : String(d.totals.avg_days)],
              ['Billed from converted', rs(d.totals.revenue)],
            ].map(([lbl, v]) => <div key={lbl} className="glass-card-solid p-4"><p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{lbl}</p><p className="text-xl font-extrabold tabular-nums text-on-surface">{v}</p></div>)}
          </div>
          {table('Where enquiries come from', 'Source', d.by_source, (r) => SOURCE_LABEL[r.source] || r.source)}
          {d.by_staff.length > 1 && table('Who followed up', 'Staff', d.by_staff, (r) => r.staff)}
          {d.by_month.length > 1 && table('By month', 'Month', d.by_month, (r) => new Date(`${r.month}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' }))}
          <div className="glass-card-solid p-4">
            <p className="font-bold text-on-surface mb-2">Why enquiries were lost</p>
            {d.lost_reasons.length === 0 ? <p className="text-sm text-on-surface-muted">None lost in these dates.</p> : (
              <ul className="text-sm space-y-1">{d.lost_reasons.map((r) => <li key={r.reason} className="flex justify-between max-w-md"><span>{r.reason}</span><b className="tabular-nums">{r.n}</b></li>)}</ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function AlertSettings({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<{ lead_alert_enabled: string; lead_alert_mobile: string } | null>(null);
  useEffect(() => { api.get('/leads/alert-settings').then((r) => setS(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  if (!s) return null;
  const save = async () => {
    try { const r = await api.put('/leads/alert-settings', { lead_alert_enabled: s.lead_alert_enabled === 'true', lead_alert_mobile: s.lead_alert_mobile }); setS(r.data); showToast('Saved'); onClose(); } catch (e) { showToast(apiError(e, 'Could not save'), 'error'); }
  };
  const test = async () => {
    try {
      const r = await api.post('/leads/alert-settings/test');
      if (r.data.skipped) showToast(r.data.skipped === 'nothing due' ? 'Nothing is due today, so nothing was sent' : r.data.skipped, 'info');
      else if (r.data.sent) showToast('Sent on WhatsApp');
      else if (r.data.fallbackUrl) window.open(r.data.fallbackUrl, '_blank');
    } catch (e) { showToast(apiError(e, 'Could not send'), 'error'); }
  };
  return (
    <Modal title="Daily follow-up reminder" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-sm text-on-surface-variant">Every morning after 9:30, WhatsApp this number the list of enquiries to call that day (and any that are late).</p>
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={s.lead_alert_enabled === 'true'} onChange={(e) => setS({ ...s, lead_alert_enabled: e.target.checked ? 'true' : 'false' })} />Send the daily list</label>
        <div><label className="input-label">WhatsApp number</label><input className="input-field" inputMode="tel" value={s.lead_alert_mobile} onChange={(e) => setS({ ...s, lead_alert_mobile: e.target.value })} placeholder="10 digits" /></div>
        <div className="flex justify-between gap-2"><button className="btn-secondary" onClick={test}>Send today’s list now</button><div className="flex gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div></div>
      </div>
    </Modal>
  );
}

import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import Modal from './shared/Modal';
import { showToast } from './shared/Toast';
import { WARRANTY_PERIODS, todayYmd, fmtDate, periodLabel, printWarrantyCard, type Warranty } from '../utils/warranty';

/**
 * Warranty & Maintenance for one job card.
 * - Shows the saved record (or a "not recorded yet" banner once the job has ended).
 * - Holds the form, which the job card page also opens right after a job is invoiced.
 */


interface Visit { id: number; reminder_date: string; reminder_type: string; is_done: number; wp_sent_at: string | null }

interface JobInfo {
  job_no?: string;
  reg_no?: string;
  status?: string;
  service_type?: string | null;
  owner_name?: string;
  cust_name?: string;
  mobile_no?: string;
  odometer?: number | string | null;
}

const INTERVALS = [
  { months: 0, label: 'One visit only (pick date)' },
  { months: 1, label: 'Every month' },
  { months: 2, label: 'Every 2 months' },
  { months: 3, label: 'Every 3 months' },
  { months: 4, label: 'Every 4 months' },
  { months: 6, label: 'Every 6 months' },
  { months: 12, label: 'Every year' },
];
const VISIT_TYPES = [
  'Maintenance visit', 'PPF maintenance', 'Coating maintenance', 'General service', 'Engine oil change',
  'AC service', 'PUC renewal', 'Tyre rotation', 'Brake pad check', 'Battery check',
];
const COVERAGE_SUGGESTIONS = ['Full body', 'Front kit (bumper, bonnet, fenders, mirrors)', 'Bonnet only', 'Door edges & cups', 'Headlamps', 'Interior'];

interface FormState {
  work_type: string;
  product_name: string;
  coverage: string;
  warranty_months: number;
  start_date: string;
  warranty_card_no: string;
  maintenance_interval_months: number;
  visit_type: string;
  next_visit_date: string;
  km_at_next: string;
  notes: string;
  send_whatsapp: boolean;
}

function initialForm(job: JobInfo, w: Warranty | null): FormState {
  if (w) {
    return {
      work_type: w.work_type || '',
      product_name: w.product_name || '',
      coverage: w.coverage || '',
      warranty_months: w.warranty_months,
      start_date: w.start_date?.slice(0, 10) || todayYmd(),
      warranty_card_no: w.warranty_card_no || '',
      maintenance_interval_months: w.maintenance_interval_months,
      visit_type: w.visit_type || 'Maintenance visit',
      next_visit_date: w.next_visit_date?.slice(0, 10) || '',
      km_at_next: w.km_at_next ? String(w.km_at_next) : '',
      notes: w.notes || '',
      send_whatsapp: false,
    };
  }
  const isCoating = /ppf|ceramic|coating|graphene/i.test(job.service_type || '');
  return {
    work_type: job.service_type || 'General service',
    product_name: '',
    coverage: '',
    warranty_months: isCoating ? 12 : 0,
    start_date: todayYmd(),
    warranty_card_no: '',
    maintenance_interval_months: isCoating ? 6 : 0,
    visit_type: /ppf/i.test(job.service_type || '') ? 'PPF maintenance' : isCoating ? 'Coating maintenance' : 'General service',
    next_visit_date: '',
    km_at_next: '',
    notes: '',
    send_whatsapp: !!job.mobile_no,
  };
}

export function WarrantyFormModal({ jobId, job, existing, onClose, onSaved }: {
  jobId: number;
  job: JobInfo;
  existing: Warranty | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => initialForm(job, existing));
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm(f => ({ ...f, [k]: v }));
  const customType = !VISIT_TYPES.includes(form.visit_type);

  const save = async () => {
    if (form.maintenance_interval_months === 0 && !form.next_visit_date && form.warranty_months === 0 && !form.notes && !form.product_name) {
      // Nothing to schedule: still allowed (records "no warranty"), but make the choice explicit
      if (!window.confirm('No warranty and no maintenance visit. Save as "no warranty / no maintenance"?')) return;
    }
    setSaving(true);
    try {
      const res = await api.post('/warranties', {
        job_card_id: jobId,
        ...form,
        next_visit_date: form.next_visit_date || null,
        km_at_next: form.km_at_next || null,
      });
      const visits = res.data.visits_scheduled || 0;
      showToast(`Saved. ${visits} maintenance visit${visits === 1 ? '' : 's'} scheduled.`, 'success');
      const wa = res.data.whatsapp;
      if (wa?.success) showToast('Warranty details sent on WhatsApp', 'success');
      else if (wa?.fallbackUrl) window.open(wa.fallbackUrl, '_blank');
      else if (wa?.error) showToast(wa.error, 'warning');
      onSaved();
      onClose();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to save warranty', 'error');
    } finally {
      setSaving(false);
    }
  };

  const customerName = job.owner_name || job.cust_name;
  return (
    <Modal title="Warranty & Maintenance" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="bg-primary-50 border border-primary/15 rounded-xl p-3 flex items-center gap-3">
          <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center">
            <span className="material-symbols-outlined text-primary text-lg">verified_user</span>
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-xs font-bold text-primary truncate">{job.job_no}</p>
            <p className="text-[11px] text-on-surface-variant truncate">{job.reg_no} · {customerName}</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="input-label">Work done</label>
            <input className="input-field" value={form.work_type} onChange={e => set('work_type', e.target.value)} placeholder="e.g. PPF Coating" />
          </div>
          <div>
            <label className="input-label">Product / brand</label>
            <input className="input-field" value={form.product_name} onChange={e => set('product_name', e.target.value)} placeholder="e.g. XPEL Ultimate Plus" />
          </div>
          <div className="sm:col-span-2">
            <label className="input-label">Coverage / parts covered</label>
            <input className="input-field" list="warranty-coverage" value={form.coverage} onChange={e => set('coverage', e.target.value)} placeholder="e.g. Full body" />
            <datalist id="warranty-coverage">{COVERAGE_SUGGESTIONS.map(c => <option key={c} value={c} />)}</datalist>
          </div>
        </div>

        <div className="rounded-xl border border-black/10 dark:border-white/10 p-3 space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-widest text-on-surface-variant">Warranty</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="input-label">Period</label>
              <select className="input-field" value={form.warranty_months} onChange={e => set('warranty_months', Number(e.target.value))}>
                {WARRANTY_PERIODS.map(p => <option key={p.months} value={p.months}>{p.label}</option>)}
              </select>
            </div>
            <div>
              <label className="input-label">Starts on</label>
              <input type="date" className="input-field" value={form.start_date} onChange={e => set('start_date', e.target.value)} />
            </div>
            <div>
              <label className="input-label">Warranty card no.</label>
              <input className="input-field" value={form.warranty_card_no} disabled={form.warranty_months === 0}
                onChange={e => set('warranty_card_no', e.target.value)} placeholder={form.warranty_months ? 'Optional' : '—'} />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-black/10 dark:border-white/10 p-3 space-y-3">
          <p className="text-[11px] font-bold uppercase tracking-widest text-on-surface-variant">Maintenance visits</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="input-label">How often</label>
              <select className="input-field" value={form.maintenance_interval_months} onChange={e => set('maintenance_interval_months', Number(e.target.value))}>
                {INTERVALS.map(p => <option key={p.months} value={p.months}>{p.label}</option>)}
              </select>
            </div>
            <div>
              <label className="input-label">Visit type</label>
              <select className="input-field" value={customType ? '__other' : form.visit_type}
                onChange={e => set('visit_type', e.target.value === '__other' ? '' : e.target.value)}>
                {VISIT_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
                <option value="__other">Other…</option>
              </select>
              {customType && (
                <input className="input-field mt-2" value={form.visit_type} onChange={e => set('visit_type', e.target.value)} placeholder="Type of visit" autoFocus />
              )}
            </div>
            <div>
              <label className="input-label">
                {form.maintenance_interval_months ? 'First visit (optional)' : 'Visit date'}
              </label>
              <input type="date" className="input-field" value={form.next_visit_date} min={form.start_date}
                onChange={e => set('next_visit_date', e.target.value)} />
              {form.maintenance_interval_months > 0 && !form.next_visit_date && (
                <p className="text-[10px] text-on-surface-muted mt-1">
                  Leave empty to start {INTERVALS.find(i => i.months === form.maintenance_interval_months)?.label.toLowerCase().replace('every ', '')} after the start date.
                </p>
              )}
            </div>
            <div>
              <label className="input-label">Km at next visit (optional)</label>
              <input type="number" className="input-field" value={form.km_at_next} onChange={e => set('km_at_next', e.target.value)} placeholder="e.g. 45000" />
              {job.odometer ? <p className="text-[10px] text-on-surface-muted mt-1">Current: {Number(job.odometer).toLocaleString('en-IN')} km</p> : null}
            </div>
          </div>
          <p className="text-[10px] text-on-surface-muted">
            Visits are added to Service Reminders
            {form.warranty_months ? ' until the warranty ends' : form.maintenance_interval_months ? ' for the next 12 months' : ''}.
          </p>
        </div>

        <div>
          <label className="input-label">Notes for customer</label>
          <textarea className="input-field resize-y" rows={2} value={form.notes} onChange={e => set('notes', e.target.value)}
            placeholder="e.g. Avoid pressure wash for 7 days. Use pH-neutral shampoo." />
        </div>

        <label className={`flex items-center gap-2 text-xs font-medium ${job.mobile_no ? 'cursor-pointer text-on-surface' : 'text-on-surface-muted'}`}>
          <input type="checkbox" className="w-4 h-4 accent-primary" checked={form.send_whatsapp} disabled={!job.mobile_no}
            onChange={e => set('send_whatsapp', e.target.checked)} />
          {job.mobile_no ? `Send these details to the customer on WhatsApp (${job.mobile_no})` : 'No mobile number on this job card, so WhatsApp can’t be sent'}
        </label>

        <div className="flex items-center gap-3 pt-1">
          <button onClick={save} disabled={saving} className="btn-primary flex-1 py-3 flex items-center justify-center gap-2">
            <span className="material-symbols-outlined text-lg">verified_user</span>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button type="button" onClick={onClose}
            className="px-5 py-3 text-sm font-bold text-on-surface-variant hover:text-on-surface bg-surface-hover rounded-xl transition-colors">
            {existing ? 'Cancel' : 'Fill later'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Panel on the job card page. `promptKey` > 0 opens the form (used right after invoicing). */
export default function WarrantyPanel({ jobId, job, carName, promptKey = 0 }: {
  jobId: number;
  job: JobInfo;
  carName?: string;
  promptKey?: number;
}) {
  const [warranty, setWarranty] = useState<Warranty | null>(null);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.get(`/warranties/job/${jobId}`);
      setWarranty(res.data.data);
      setVisits(res.data.visits || []);
    } catch { /* panel is optional */ }
    setLoaded(true);
  }, [jobId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (promptKey > 0) setOpen(true); }, [promptKey]);

  const ended = job.status === 'delivered' || job.status === 'invoiced';
  const sendWa = async () => {
    if (!warranty) return;
    setSending(true);
    try {
      const res = await api.post(`/warranties/${warranty.id}/send-whatsapp`);
      if (res.data.success) { showToast('Sent on WhatsApp', 'success'); load(); }
      else if (res.data.fallbackUrl) window.open(res.data.fallbackUrl, '_blank');
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to send', 'error');
    } finally {
      setSending(false);
    }
  };

  if (!loaded) return null;
  const upcoming = visits.filter(v => !v.is_done && v.reminder_date.slice(0, 10) >= todayYmd());

  return (
    <>
      {!warranty && ended && (
        <div className="glass-card-solid p-4 mb-6 border-l-4 border-l-amber-500 flex flex-wrap items-center gap-3">
          <span className="material-symbols-outlined text-amber-600">pending_actions</span>
          <div className="flex-1 min-w-[200px]">
            <p className="text-sm font-bold text-on-surface">Warranty & maintenance not recorded</p>
            <p className="text-xs text-on-surface-variant">This job has ended. Record the warranty and the next maintenance visits for the customer.</p>
          </div>
          <button onClick={() => setOpen(true)} className="btn-primary px-4 py-2 text-sm">Fill now</button>
        </div>
      )}

      {warranty && (
        <div className="glass-card-solid p-6 mb-6 border-l-4 border-l-primary">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <span className="material-symbols-outlined text-xl text-primary">verified_user</span>
              <h3 className="text-sm font-bold text-on-surface uppercase tracking-widest">Warranty & Maintenance</h3>
              {warranty.warranty_months > 0 && warranty.end_date && warranty.end_date.slice(0, 10) < todayYmd() && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700">Expired</span>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={() => setOpen(true)} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-surface-hover hover:bg-surface-muted flex items-center gap-1">
                <span className="material-symbols-outlined text-sm">edit</span>Edit
              </button>
              <button onClick={sendWa} disabled={sending || !warranty.customer_mobile} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1">
                <span className="material-symbols-outlined text-sm">chat</span>{warranty.wa_sent_at ? 'Resend WhatsApp' : 'Send WhatsApp'}
              </button>
              <button onClick={() => printWarrantyCard(warranty, carName)} className="px-3 py-1.5 text-xs font-bold rounded-lg bg-surface-hover hover:bg-surface-muted flex items-center gap-1">
                <span className="material-symbols-outlined text-sm">print</span>Card
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
            <Info label="Work done" value={[warranty.work_type, warranty.product_name].filter(Boolean).join(' — ') || '—'} />
            <Info label="Warranty" value={warranty.warranty_months > 0 ? `${periodLabel(warranty.warranty_months)} · till ${fmtDate(warranty.end_date)}` : 'No warranty'} />
            <Info label="Maintenance" value={warranty.maintenance_interval_months > 0 ? `Every ${periodLabel(warranty.maintenance_interval_months)}` : upcoming.length ? 'One visit' : 'None'} />
            <Info label="Next visit" value={upcoming[0] ? fmtDate(upcoming[0].reminder_date) : '—'} />
            {warranty.coverage && <Info label="Coverage" value={warranty.coverage} />}
            {warranty.warranty_card_no && <Info label="Card no." value={warranty.warranty_card_no} />}
            <Info label="WhatsApp" value={warranty.wa_sent_at ? `Sent ${fmtDate(warranty.wa_sent_at)}` : 'Not sent'} />
            {upcoming.length > 1 && <Info label="Visits left" value={String(upcoming.length)} />}
          </div>
        </div>
      )}

      {open && (
        <WarrantyFormModal jobId={jobId} job={job} existing={warranty} onClose={() => setOpen(false)} onSaved={load} />
      )}
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="text-on-surface-muted font-bold uppercase tracking-widest text-[10px] block mb-1">{label}</span>
      <span className="font-semibold text-on-surface">{value}</span>
    </div>
  );
}

// Offers and discounts: make an offer once, then use it on job cards and in WhatsApp campaigns.
// The usage report shows how often each offer was used and how much discount it gave.
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { useAuth } from '../context/AuthContext';
import { can } from '../utils/permissions';
import { apiError } from '../utils/apiError';
import { OFFER_STATE, offerMessage, type Offer } from '../utils/offers';

const rs = (v: number | string | null | undefined) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => ymd(new Date());
const shortDate = (s: string | null) => (s ? new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

export default function Offers() {
  const { user } = useAuth();
  const canManage = can(user, 'perm_settings');
  const canReport = can(user, 'perm_reports');
  const [tab, setTab] = useState<'offers' | 'report'>('offers');
  const [list, setList] = useState<Offer[] | null>(null);
  const [edit, setEdit] = useState<Partial<Offer> | null>(null);
  const [share, setShare] = useState<Offer | null>(null);
  const load = useCallback(() => { api.get('/offers').then((r) => setList(r.data)).catch((e) => showToast(apiError(e, 'Failed to load offers'), 'error')); }, []);
  useEffect(() => { load(); }, [load]);

  const remove = async (o: Offer) => {
    if (!window.confirm(o.used ? `“${o.title}” has been used, so it will be switched off (kept for the report). Continue?` : `Delete “${o.title}”?`)) return;
    try { const r = await api.delete(`/offers/${o.id}`); showToast(r.data.switched_off ? 'Switched off' : 'Deleted'); load(); } catch (e) { showToast(apiError(e, 'Failed'), 'error'); }
  };
  const running = (list || []).filter((o) => o.state === 'running');

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Offers</h1>
          <p className="text-sm text-on-surface-variant">Discounts you can put on a job card and send in WhatsApp campaigns. {running.length} running now.</p>
        </div>
        {canManage && <button className="btn-primary" onClick={() => setEdit({ discount_type: 'percent', applies_to: 'all', is_active: true, services: [] })}><span className="material-symbols-outlined text-base align-middle mr-1">add</span>New offer</button>}
      </div>

      {canReport && (
        <div className="flex gap-2 mb-4">
          {([['offers', 'Offers'], ['report', 'Usage report']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`px-4 py-2 rounded-full text-sm font-semibold border ${tab === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>{l}</button>
          ))}
        </div>
      )}

      {tab === 'report' && canReport ? <Report /> : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {(list || []).map((o) => {
            const st = OFFER_STATE[o.state];
            return (
              <div key={o.id} className={`glass-card-solid p-5 flex flex-col gap-3 ${o.state === 'running' ? '' : 'opacity-75'}`}>
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center font-extrabold text-sm shrink-0">
                    {o.discount_type === 'percent' ? `${o.value}%` : `₹${o.value}`}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-on-surface">{o.title}</p>
                    <p className="text-sm text-on-surface-variant">{o.label}</p>
                  </div>
                  <span className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold whitespace-nowrap ${st.cls}`}>{st.label}</span>
                </div>
                {o.description && <p className="text-sm text-on-surface-variant">{o.description}</p>}
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-on-surface-muted">
                  {o.code && <span>Code <b className="font-mono text-on-surface">{o.code}</b></span>}
                  <span>{o.valid_from || o.valid_to ? `${o.valid_from ? shortDate(o.valid_from) : 'Now'} – ${o.valid_to ? shortDate(o.valid_to) : 'no end'}` : 'No end date'}</span>
                  {o.usage_limit && <span>Max {o.usage_limit} uses</span>}
                  {o.per_customer_limit && <span>{o.per_customer_limit === 1 ? 'Once per customer' : `${o.per_customer_limit}× per customer`}</span>}
                </div>
                <div className="flex items-center gap-3 text-sm pt-2 border-t border-black/5 dark:border-white/10">
                  <span className="text-on-surface-variant">Used <b className="text-on-surface">{o.used}</b>×</span>
                  <span className="text-on-surface-variant">Given <b className="text-on-surface">{rs(o.discount_given)}</b></span>
                  <div className="flex-1" />
                  <button className="p-1.5 rounded-lg hover:bg-surface-hover text-emerald-600" title="WhatsApp text" onClick={() => setShare(o)}><span className="material-symbols-outlined text-lg">share</span></button>
                  {canManage && <button className="p-1.5 rounded-lg hover:bg-surface-hover text-on-surface-variant" title="Edit" onClick={() => setEdit(o)}><span className="material-symbols-outlined text-lg">edit</span></button>}
                  {canManage && <button className="p-1.5 rounded-lg hover:bg-surface-hover text-red-600" title={o.used ? 'Switch off' : 'Delete'} onClick={() => remove(o)}><span className="material-symbols-outlined text-lg">{o.used ? 'block' : 'delete'}</span></button>}
                </div>
              </div>
            );
          })}
          {list && list.length === 0 && (
            <div className="glass-card-solid p-10 text-center text-on-surface-muted md:col-span-2 xl:col-span-3">
              No offers yet. {canManage ? 'Make one, e.g. “10% off labour this month” or “₹500 off ceramic coating”.' : 'Ask an admin to add one.'}
            </div>
          )}
        </div>
      )}

      {edit && <OfferForm o={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {share && <ShareOffer o={share} onClose={() => setShare(null)} />}
    </AnimatedPage>
  );
}

function OfferForm({ o, onClose, onSaved }: { o: Partial<Offer>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    title: o.title || '', code: o.code || '', description: o.description || '',
    discount_type: o.discount_type || 'percent', value: o.value ? String(o.value) : '',
    max_discount: o.max_discount ? String(o.max_discount) : '', min_bill: o.min_bill ? String(o.min_bill) : '',
    applies_to: o.applies_to || 'all', services: o.services || [],
    valid_from: o.valid_from ? o.valid_from.slice(0, 10) : '', valid_to: o.valid_to ? o.valid_to.slice(0, 10) : '',
    usage_limit: o.usage_limit ? String(o.usage_limit) : '', per_customer_limit: o.per_customer_limit ? String(o.per_customer_limit) : '',
    is_active: o.is_active ?? true,
  });
  const [svc, setSvc] = useState('');
  const [saving, setSaving] = useState(false);
  const addSvc = () => {
    const v = svc.trim();
    if (v && !f.services.some((s) => s.toLowerCase() === v.toLowerCase())) setF({ ...f, services: [...f.services, v] });
    setSvc('');
  };
  const save = async () => {
    setSaving(true);
    try {
      const body = { ...f, services: svc.trim() ? [...f.services, svc.trim()] : f.services };
      if (o.id) await api.put(`/offers/${o.id}`, body); else await api.post('/offers', body);
      showToast('Offer saved');
      onSaved();
    } catch (e) { showToast(apiError(e, 'Could not save'), 'error'); } finally { setSaving(false); }
  };
  const pick = (k: 'discount_type' | 'applies_to', v: string, label: string) => (
    <button key={v} type="button" onClick={() => setF({ ...f, [k]: v })} className={`px-3 py-1.5 rounded-full border text-xs font-semibold ${f[k] === v ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>{label}</button>
  );
  return (
    <Modal title={o.id ? 'Edit offer' : 'New offer'} onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2"><label className="input-label">Name</label><input className="input-field" autoFocus placeholder="e.g. Monsoon service offer" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div><label className="input-label">Code (optional)</label><input className="input-field font-mono uppercase" placeholder="MONSOON10" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} /></div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div><label className="input-label">Discount</label><div className="flex gap-2">{pick('discount_type', 'percent', '% off')}{pick('discount_type', 'flat', '₹ off')}</div></div>
          <div><label className="input-label">{f.discount_type === 'percent' ? 'Percent off' : 'Rupees off'}</label><input type="number" min={0} className="input-field" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></div>
          {f.discount_type === 'percent' && <div><label className="input-label">But at most ₹ (optional)</label><input type="number" min={0} className="input-field" value={f.max_discount} onChange={(e) => setF({ ...f, max_discount: e.target.value })} /></div>}
        </div>
        <div>
          <label className="input-label">On</label>
          <div className="flex flex-wrap gap-2">{pick('applies_to', 'all', 'The whole bill')}{pick('applies_to', 'labour', 'Labour only')}{pick('applies_to', 'parts', 'Parts only')}{pick('applies_to', 'selected', 'Chosen services')}</div>
          {f.applies_to === 'selected' && (
            <div className="mt-3">
              <div className="flex gap-2">
                <input className="input-field" placeholder="Word in the service name, e.g. ceramic" value={svc} onChange={(e) => setSvc(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addSvc(); } }} />
                <button type="button" className="btn-secondary" onClick={addSvc}>Add</button>
              </div>
              <div className="flex flex-wrap gap-2 mt-2">
                {f.services.map((s) => <span key={s} className="px-2.5 py-1 rounded-full bg-primary/10 text-primary text-xs font-semibold inline-flex items-center gap-1">{s}<button onClick={() => setF({ ...f, services: f.services.filter((x) => x !== s) })}><span className="material-symbols-outlined text-sm">close</span></button></span>)}
              </div>
              <p className="text-xs text-on-surface-muted mt-1">The offer goes on every job card line whose name contains one of these words.</p>
            </div>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div><label className="input-label">Starts</label><input type="date" className="input-field" value={f.valid_from} onChange={(e) => setF({ ...f, valid_from: e.target.value })} /></div>
          <div><label className="input-label">Ends</label><input type="date" className="input-field" min={f.valid_from || undefined} value={f.valid_to} onChange={(e) => setF({ ...f, valid_to: e.target.value })} /></div>
          <div><label className="input-label">Bill at least ₹</label><input type="number" min={0} className="input-field" value={f.min_bill} onChange={(e) => setF({ ...f, min_bill: e.target.value })} /></div>
          <div><label className="input-label">Max uses (all)</label><input type="number" min={1} className="input-field" placeholder="No limit" value={f.usage_limit} onChange={(e) => setF({ ...f, usage_limit: e.target.value })} /></div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div><label className="input-label">Uses per customer</label><input type="number" min={1} className="input-field" placeholder="No limit" value={f.per_customer_limit} onChange={(e) => setF({ ...f, per_customer_limit: e.target.value })} /></div>
          <div className="sm:col-span-3"><label className="input-label">Details for customers (optional)</label><input className="input-field" placeholder="e.g. Includes free car wash" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked })} />Offer is on</label>
        <p className="text-xs text-on-surface-muted">The bill amount is before GST. On a job card the offer replaces any discount already typed on those lines.</p>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={saving} onClick={save}>Save offer</button></div>
      </div>
    </Modal>
  );
}

function ShareOffer({ o, onClose }: { o: Offer; onClose: () => void }) {
  const navigate = useNavigate();
  const [text, setText] = useState(() => offerMessage(o));
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); showToast('Copied'); } catch { showToast('Could not copy, select the text and copy it', 'error'); }
  };
  return (
    <Modal title="Send this offer" onClose={onClose}>
      <div className="space-y-3">
        <textarea className="input-field min-h-[140px] font-sans" value={text} onChange={(e) => setText(e.target.value)} />
        <div className="flex flex-wrap justify-end gap-2">
          <button className="btn-secondary" onClick={copy}>Copy</button>
          <a className="btn-secondary" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
          <button className="btn-primary" onClick={() => { sessionStorage.setItem('campaign_draft', JSON.stringify({ name: o.title, message: text })); navigate('/whatsapp?tab=campaigns&new=1'); }}>Make a campaign</button>
        </div>
      </div>
    </Modal>
  );
}

interface ReportData {
  from: string; to: string; totals: { uses: number; discount: number; billed: number };
  by_offer: { id: number; title: string; code: string | null; uses: number; discount: number; billed: number; customers: number }[];
  recent: { id: number; applied_at: string; discount_amount: string; title: string; job_card_id: number; job_no: string; owner_name: string; reg_no: string; status: string; final_amount: string | null; applied_by: string | null }[];
}

function Report() {
  const navigate = useNavigate();
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [d, setD] = useState<ReportData | null>(null);
  const load = useCallback(() => { api.get(`/offers/report?from=${from}&to=${to}`).then((r) => setD(r.data)).catch((e) => showToast(apiError(e, 'Failed to load'), 'error')); }, [from, to]);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div><label className="input-label">From</label><input type="date" className="input-field" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <div><label className="input-label">To</label><input type="date" className="input-field" value={to} onChange={(e) => setTo(e.target.value)} /></div>
      </div>
      {d && (
        <>
          <div className="grid grid-cols-3 gap-3">
            {[['Times used', String(d.totals.uses)], ['Discount given', rs(d.totals.discount)], ['Billed on those jobs', rs(d.totals.billed)]].map(([l, v]) => (
              <div key={l} className="glass-card-solid p-4"><p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p><p className="text-xl font-extrabold tabular-nums text-on-surface">{v}</p></div>
            ))}
          </div>
          <div className="glass-card-solid overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Offer</th><th className="p-3 text-right">Used</th><th className="p-3 text-right">Customers</th><th className="p-3 text-right">Discount given</th><th className="p-3 text-right">Billed</th>
              </tr></thead>
              <tbody>
                {d.by_offer.map((r) => (
                  <tr key={r.id} className="border-b border-black/5 dark:border-white/5">
                    <td className="p-3 font-semibold text-on-surface">{r.title}{r.code && <span className="ml-2 font-mono text-xs text-on-surface-muted">{r.code}</span>}</td>
                    <td className="p-3 text-right tabular-nums">{r.uses}</td><td className="p-3 text-right tabular-nums">{r.customers}</td>
                    <td className="p-3 text-right tabular-nums font-bold">{rs(r.discount)}</td><td className="p-3 text-right tabular-nums">{rs(r.billed)}</td>
                  </tr>
                ))}
                {d.by_offer.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-on-surface-muted">No offers used in these dates.</td></tr>}
              </tbody>
            </table>
          </div>
          {d.recent.length > 0 && (
            <div className="glass-card-solid overflow-x-auto">
              <p className="px-4 pt-4 font-bold text-on-surface">Job cards with an offer</p>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
                  <th className="p-3">Date</th><th className="p-3">Job card</th><th className="p-3">Customer</th><th className="p-3">Offer</th><th className="p-3 text-right">Discount</th><th className="p-3">Added by</th>
                </tr></thead>
                <tbody>
                  {d.recent.map((r) => (
                    <tr key={r.id} onClick={() => navigate(`/job-cards/${r.job_card_id}/edit`)} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover cursor-pointer">
                      <td className="p-3 text-xs">{shortDate(r.applied_at)}</td><td className="p-3 font-mono text-xs">{r.job_no}</td>
                      <td className="p-3">{r.owner_name}<span className="text-xs text-on-surface-muted ml-1">{r.reg_no}</span></td>
                      <td className="p-3">{r.title}</td><td className="p-3 text-right tabular-nums font-semibold">{rs(r.discount_amount)}</td>
                      <td className="p-3 text-xs text-on-surface-variant">{r.applied_by || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

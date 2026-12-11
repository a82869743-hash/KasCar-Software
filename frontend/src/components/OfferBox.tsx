// Offer box on the job card: pick a running offer (or type its code), see the discount, apply it.
// The discount goes on the matching lines as their discount %, so GST is on the discounted price.
import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import { showToast } from './shared/Toast';
import { apiError } from '../utils/apiError';
import type { Offer } from '../utils/offers';

export interface OfferLine { idx: number; service_name: string; item_type: string; base: number; pct: number }
interface Applied { id: number; offer_id: number; title: string; code: string | null; label: string; discount_amount: number; lines: { idx: number; service_name: string; prev_pct: number; pct: number }[] }
interface Quote { offer_id: number; title: string; label: string; pct: number; discount: number; base: number; replaced: number; lines: { idx: number; pct: number }[] }

const rs = (v: number) => `₹${(Math.round(v * 100) / 100).toLocaleString('en-IN')}`;

interface Props {
  jobId: number;
  locked: boolean; // bill already made
  lines: () => OfferLine[];
  /** Set these discount % on these lines (by position) and save. */
  setDiscounts: (changes: { idx: number; pct: number; name: string }[]) => void;
}

export default function OfferBox({ jobId, locked, lines, setDiscounts }: Props) {
  const [applied, setApplied] = useState<Applied | null>(null);
  const [offers, setOffers] = useState<Offer[]>([]);
  const [pick, setPick] = useState('');
  const [code, setCode] = useState('');
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const loadApplied = useCallback(() => { api.get(`/offers/job/${jobId}`).then((r) => setApplied(r.data.applied)).catch(() => {}); }, [jobId]);
  useEffect(() => { loadApplied(); }, [loadApplied]);
  useEffect(() => { if (!locked) api.get('/offers?status=active').then((r) => setOffers(r.data || [])).catch(() => {}); }, [locked]);

  const body = (o: { offer_id?: number; code?: string }) => ({ ...o, job_card_id: jobId, lines: lines() });
  const check = async (o: { offer_id?: number; code?: string }) => {
    setBusy(true);
    try { setQuote((await api.post('/offers/quote', body(o))).data); } catch (e) { setQuote(null); showToast(apiError(e, 'Offer cannot be used'), 'error'); } finally { setBusy(false); }
  };
  const apply = async () => {
    if (!quote) return;
    setBusy(true);
    try {
      const r = await api.post('/offers/apply', body({ offer_id: quote.offer_id }));
      // lines this offer no longer covers go back to what they had before the earlier offer
      const covered = new Set<number>(r.data.lines.map((l: { idx: number }) => l.idx));
      const back = (applied?.lines || []).filter((l) => !covered.has(l.idx)).map((l) => ({ idx: l.idx, pct: l.prev_pct, name: l.service_name }));
      setDiscounts([...back, ...r.data.lines.map((l: { idx: number; pct: number; service_name: string }) => ({ idx: l.idx, pct: l.pct, name: l.service_name }))]);
      showToast(`${r.data.title}: ${rs(r.data.discount)} off`);
      setQuote(null); setPick(''); setCode('');
      loadApplied();
    } catch (e) { showToast(apiError(e, 'Could not apply the offer'), 'error'); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!window.confirm('Take the offer off? The lines go back to the discount they had before.')) return;
    setBusy(true);
    try {
      const r = await api.post('/offers/remove', { job_card_id: jobId });
      setDiscounts((r.data.lines || []).map((l: { idx: number; prev_pct: number; service_name: string }) => ({ idx: l.idx, pct: l.prev_pct, name: l.service_name })));
      showToast('Offer removed');
      setApplied(null);
    } catch (e) { showToast(apiError(e, 'Could not remove'), 'error'); } finally { setBusy(false); }
  };

  if (locked && !applied) return null;
  return (
    <div className="flex-1 min-w-[260px] max-w-xl">
      <p className="text-on-surface-muted font-bold uppercase tracking-widest text-xs mb-2 flex items-center gap-1"><span className="material-symbols-outlined text-base">sell</span>Offer</p>
      {applied ? (
        <div className="p-3 rounded-xl border border-primary/20 bg-primary/5 flex items-start gap-3">
          <div className="flex-1">
            <p className="font-bold text-on-surface">{applied.title}{applied.code && <span className="ml-2 font-mono text-xs text-on-surface-muted">{applied.code}</span>}</p>
            <p className="text-xs text-on-surface-variant">{applied.label} · {rs(applied.discount_amount)} off before GST</p>
          </div>
          {!locked && <button className="text-xs font-semibold text-red-600 hover:underline" disabled={busy} onClick={remove}>Remove</button>}
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {offers.length > 0 && (
              <select className="input-field max-w-[240px]" value={pick} onChange={(e) => { setPick(e.target.value); setCode(''); setQuote(null); if (e.target.value) check({ offer_id: Number(e.target.value) }); }}>
                <option value="">Pick a running offer</option>
                {offers.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
              </select>
            )}
            <div className="flex gap-1">
              <input className="input-field max-w-[140px] font-mono uppercase" placeholder="or code" value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); setPick(''); setQuote(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter' && code.trim()) check({ code: code.trim() }); }} />
              <button className="btn-secondary text-sm" disabled={busy || !code.trim()} onClick={() => check({ code: code.trim() })}>Check</button>
            </div>
          </div>
          {quote && (
            <div className="p-3 rounded-xl border border-emerald-200 bg-emerald-50 text-sm flex flex-wrap items-center gap-3">
              <div className="flex-1">
                <p className="font-semibold text-emerald-900">{quote.title}: {rs(quote.discount)} off <span className="font-normal">({quote.pct}% on {quote.lines.length} line{quote.lines.length === 1 ? '' : 's'})</span></p>
                <p className="text-xs text-emerald-800">{quote.label}{quote.replaced ? `. Replaces the discount already typed on ${quote.replaced} line${quote.replaced === 1 ? '' : 's'}` : ''}</p>
              </div>
              <button className="btn-primary text-sm" disabled={busy} onClick={apply}>Apply offer</button>
            </div>
          )}
          {offers.length === 0 && !quote && <p className="text-xs text-on-surface-muted">No offers are running. Add them on the Offers page.</p>}
        </div>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { BRAND } from '../config/brand';
import { uploadUrl } from '../utils/serverUrl';

/**
 * Pre- / post-inspection report the customer opens from WhatsApp (no login).
 * URL: /inspection/:token/pre  or  /inspection/:token/post
 * Shows the ticked items with their photos and videos, the 360° photos, belongings,
 * and lets the customer approve the report. Prints cleanly (A4).
 */

const API = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

interface MediaFile { url: string; type: 'image' | 'video' }
interface Item { group: string; label: string; answer: string | null; note: string | null; media: MediaFile[] }
interface Report {
  which: 'pre' | 'post';
  title: string;
  stage_label: string;
  ready: boolean;
  job: {
    job_no: string; reg_no: string; car_name: string | null; make: string | null; model: string | null; owner_name: string | null;
    job_date: string | null; odometer: number | string | null; fuel_level: string | null; service_type: string | null; closed: boolean;
  };
  completed_at: string | null;
  inspector: string | null;
  note: string | null;
  items: Item[];
  counts: { ok: number; issue: number; na: number };
  shots: Record<string, MediaFile | null>;
  before_shots: Record<string, MediaFile | null> | null;
  new_damage: { label: string; note: string | null }[];
  belongings: { item: string; qty: number; note: string | null; returned: boolean }[];
  belongings_saved: boolean;
  approved_at: string | null;
  approved_via: string | null;
}

const SLOTS = [
  { key: 'front', label: 'Front' },
  { key: 'back', label: 'Back' },
  { key: 'left', label: 'Left side' },
  { key: 'right', label: 'Right side' },
];

const fmtDate = (s: string | null) =>
  s ? new Date(s.replace(' ', 'T')).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

function Result({ answer }: { answer: string | null }) {
  if (answer === 'ok' || answer === 'done') {
    return (
      <span className="inline-flex items-center gap-1 text-emerald-700 font-bold text-xs">
        <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>check_circle</span>OK
      </span>
    );
  }
  if (answer === 'damaged' || answer === 'missing') {
    return (
      <span className="inline-flex items-center gap-1 text-amber-700 font-bold text-xs">
        <span className="material-symbols-outlined text-[18px]" style={{ fontVariationSettings: "'FILL' 1" }}>error</span>
        {answer === 'missing' ? 'Missing' : 'Issue noted'}
      </span>
    );
  }
  if (answer === 'na') return <span className="text-stone-400 font-bold text-xs">N/A</span>;
  return <span className="text-stone-400 text-xs">—</span>;
}

function Thumb({ file, label, onOpen, big }: { file: MediaFile | null; label?: string; onOpen: (f: MediaFile) => void; big?: boolean }) {
  return (
    <figure className="space-y-1 break-inside-avoid">
      <div className={`relative overflow-hidden rounded-lg border border-stone-200 bg-stone-100 ${big ? 'aspect-[4/3]' : 'w-20 h-20'}`}>
        {file ? (
          <button type="button" onClick={() => onOpen(file)} className="block w-full h-full" aria-label={`Open ${label || 'photo'}`}>
            {file.type === 'video'
              ? <video src={uploadUrl(file.url)} muted playsInline preload="metadata" className="w-full h-full object-cover" />
              : <img src={uploadUrl(file.url)} alt={label || ''} loading="lazy" className="w-full h-full object-cover" />}
            {file.type === 'video' && (
              <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                <span className="material-symbols-outlined text-white text-4xl drop-shadow">play_circle</span>
              </span>
            )}
          </button>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-[10px] text-stone-400">No photo</span>
        )}
      </div>
      {label && <figcaption className="text-[11px] font-semibold text-stone-600">{label}</figcaption>}
    </figure>
  );
}

export default function PublicInspectionReport() {
  const { token, which } = useParams<{ token: string; which: string }>();
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<MediaFile | null>(null);
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API}/public/inspection/${token}/${which}`);
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Report not found');
      setReport(body.data);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [token, which]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (report) document.title = `${report.title} · ${report.job.reg_no} · ${BRAND.name}`;
  }, [report]);

  const approve = async () => {
    setBusy(true);
    try {
      const res = await fetch(`${API}/public/inspection/${token}/${which}/approve`, { method: 'POST' });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not approve');
      await load();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center p-6 text-center">
        <div>
          <span className="material-symbols-outlined text-4xl text-stone-400">description</span>
          <h1 className="font-display text-2xl text-stone-900 mt-2">Report not found</h1>
          <p className="text-sm text-stone-500 mt-1">{error}. Please check the link, or call {BRAND.phone}.</p>
        </div>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="min-h-screen bg-[#FAF7F2] flex items-center justify-center">
        <div className="w-10 h-10 border-4 border-orange-200 border-t-orange-600 rounded-full animate-spin" />
      </div>
    );
  }

  const j = report.job;
  const isPost = report.which === 'post';
  const groups: { name: string; items: Item[] }[] = [];
  for (const it of report.items) {
    const last = groups[groups.length - 1];
    if (last && last.name === it.group) last.items.push(it);
    else groups.push({ name: it.group, items: [it] });
  }
  const makeModel = [j.make, j.model].filter(Boolean).join(' ') || j.car_name || '';
  const facts = [
    { k: 'Vehicle number', v: j.reg_no },
    { k: 'Make & model', v: makeModel },
    { k: 'Odometer', v: j.odometer ? `${Number(j.odometer).toLocaleString('en-IN')} km` : '—' },
    { k: 'Fuel level', v: j.fuel_level || '—' },
    { k: 'Customer', v: j.owner_name || '—' },
    { k: 'Job card', v: j.job_no },
    { k: 'Inspected on', v: fmtDate(report.completed_at) || '—' },
    { k: 'Inspected by', v: report.inspector || '—' },
  ];

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-stone-800 print:bg-white">
      <style>{'@media print { @page { size: A4; margin: 12mm } .no-print { display: none !important } }'}</style>
      <div className="max-w-3xl mx-auto px-4 py-6 md:py-10 space-y-5 print:p-0 print:space-y-3">
        {/* Header */}
        <header className="bg-stone-900 text-white rounded-2xl p-5 md:p-6 print:rounded-none print:bg-white print:text-stone-900 print:border-b-2 print:border-orange-600 print:p-0 print:pb-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-display text-2xl md:text-3xl leading-none">{BRAND.name}</p>
              <p className="text-[11px] text-stone-300 print:text-stone-500 mt-1.5 max-w-sm">{BRAND.address}{BRAND.phone ? ` · ${BRAND.phone}` : ''}</p>
            </div>
            <div className="text-right">
              <p className="text-[10px] uppercase tracking-[0.2em] text-orange-400 print:text-orange-700 font-bold">{isPost ? 'Before delivery' : 'Vehicle receiving'}</p>
              <h1 className="font-display text-xl md:text-2xl">{report.title}</h1>
            </div>
          </div>
        </header>

        {!report.ready && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            The garage is still completing this inspection. This page shows what is done so far.
          </div>
        )}

        {/* Vehicle details */}
        <section className="bg-white rounded-2xl border border-stone-200 p-5 print:border-0 print:p-0">
          <dl className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-3">
            {facts.map((f) => (
              <div key={f.k}>
                <dt className="text-[10px] uppercase tracking-wider text-stone-400 font-bold">{f.k}</dt>
                <dd className="text-sm font-semibold text-stone-900 break-words">{f.v}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2 mt-4">
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold px-3 py-1">
              <span className="material-symbols-outlined text-[15px]">check</span>{report.counts.ok} OK
            </span>
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 text-amber-800 text-xs font-bold px-3 py-1">
              <span className="material-symbols-outlined text-[15px]">error</span>{report.counts.issue} noted
            </span>
            {report.counts.na > 0 && <span className="rounded-full bg-stone-100 text-stone-500 text-xs font-bold px-3 py-1">{report.counts.na} not applicable</span>}
          </div>
        </section>

        {/* 360° photos */}
        <section className="bg-white rounded-2xl border border-stone-200 p-5 space-y-3 print:border-0 print:p-0 break-inside-avoid">
          <h2 className="font-display text-lg text-stone-900">{isPost ? '360° after-service photos' : '360° exterior photos'}</h2>
          {isPost && report.before_shots ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {SLOTS.map((s) => (
                <div key={s.key} className="space-y-1">
                  <p className="text-[11px] font-bold text-stone-600">{s.label}</p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <Thumb big file={report.before_shots?.[s.key] || null} label="When received" onOpen={setOpen} />
                    <Thumb big file={report.shots[s.key]} label="At delivery" onOpen={setOpen} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {SLOTS.map((s) => <Thumb key={s.key} big file={report.shots[s.key]} label={s.label} onOpen={setOpen} />)}
            </div>
          )}
          {report.shots.walkaround && (
            <div className="max-w-sm">
              <Thumb big file={report.shots.walkaround} label="Walk-around video" onOpen={setOpen} />
            </div>
          )}
        </section>

        {/* Ticked items */}
        <section className="bg-white rounded-2xl border border-stone-200 p-5 space-y-4 print:border-0 print:p-0">
          <h2 className="font-display text-lg text-stone-900">{isPost ? 'Final checks' : 'Condition when received'}</h2>
          {report.items.length === 0 && <p className="text-sm text-stone-500">Not inspected yet.</p>}
          {groups.map((g) => (
            <div key={g.name || '_'} className="break-inside-avoid">
              {g.name && <p className="text-[10px] uppercase tracking-[0.18em] text-orange-700 font-bold mb-1">{g.name}</p>}
              <ul className="divide-y divide-stone-100">
                {g.items.map((it, k) => (
                  <li key={k} className="py-2">
                    <div className="flex items-start gap-3">
                      <span className="flex-1 text-sm text-stone-800">{it.label}</span>
                      <Result answer={it.answer} />
                    </div>
                    {it.note && <p className="text-xs text-stone-600 mt-0.5">{it.note}</p>}
                    {it.media.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-1.5">
                        {it.media.map((m, n) => <Thumb key={n} file={m} onOpen={setOpen} />)}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {report.note && (
            <div className="rounded-lg bg-stone-50 px-3 py-2">
              <p className="text-[10px] uppercase tracking-wider text-stone-400 font-bold">Note from the garage</p>
              <p className="text-sm text-stone-700">{report.note}</p>
            </div>
          )}
        </section>

        {/* Belongings */}
        <section className="bg-white rounded-2xl border border-stone-200 p-5 space-y-2 print:border-0 print:p-0 break-inside-avoid">
          <h2 className="font-display text-lg text-stone-900">{isPost ? 'Your belongings' : 'Belongings left in the car'}</h2>
          {!report.belongings_saved ? (
            <p className="text-sm text-stone-500">Not listed yet.</p>
          ) : report.belongings.length === 0 ? (
            <p className="text-sm text-stone-500">Nothing was left in the car.</p>
          ) : (
            <ul className="space-y-1">
              {report.belongings.map((b, k) => (
                <li key={k} className="flex items-center gap-2 text-sm">
                  {isPost && (
                    <span className={`material-symbols-outlined text-[18px] ${b.returned ? 'text-emerald-600' : 'text-stone-300'}`}>
                      {b.returned ? 'check_circle' : 'radio_button_unchecked'}
                    </span>
                  )}
                  <span>{b.item}{b.qty > 1 ? ` ×${b.qty}` : ''}</span>
                  {b.note && <span className="text-xs text-stone-500">· {b.note}</span>}
                  {isPost && <span className="text-[11px] text-stone-400 ml-auto">{b.returned ? 'Returned' : 'Not returned yet'}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Approval */}
        <section className={`rounded-2xl p-5 space-y-3 break-inside-avoid ${report.approved_at ? 'bg-emerald-50 border border-emerald-200' : 'bg-white border-2 border-orange-500'}`}>
          <h2 className="font-display text-lg text-stone-900">{isPost ? 'Final customer approval' : 'Customer approval'}</h2>
          {report.approved_at ? (
            <p className="flex items-center gap-2 text-sm font-semibold text-emerald-800">
              <span className="material-symbols-outlined" style={{ fontVariationSettings: "'FILL' 1" }}>verified</span>
              Approved {report.approved_via === 'link' ? 'by you on this page' : 'at the counter'} on {fmtDate(report.approved_at)}.
            </p>
          ) : !report.ready ? (
            <p className="text-sm text-stone-500">You can approve once the garage finishes the inspection.</p>
          ) : (
            <div className="space-y-3 no-print">
              <label className="flex items-start gap-2 text-sm text-stone-700">
                <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 w-4 h-4 accent-orange-600" />
                <span>
                  {isPost
                    ? 'I have checked my vehicle and this report. The work and the condition at delivery are as shown.'
                    : 'I have seen this report. The condition of my vehicle when received is recorded correctly.'}
                </span>
              </label>
              <button type="button" onClick={approve} disabled={!agree || busy}
                className="w-full sm:w-auto px-6 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-bold disabled:opacity-50">
                {busy ? 'Saving…' : isPost ? 'Give final approval' : 'Approve report'}
              </button>
              <p className="text-[11px] text-stone-500">Something not right? Call us on {BRAND.phone} before approving.</p>
            </div>
          )}
        </section>

        <div className="flex justify-center gap-3 no-print">
          <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-stone-300 text-sm font-semibold text-stone-700 hover:bg-white">
            <span className="material-symbols-outlined text-[18px]">print</span>Print or save as PDF
          </button>
        </div>
        <p className="text-center text-[11px] text-stone-400">{BRAND.name} · {BRAND.phone}{BRAND.email ? ` · ${BRAND.email}` : ''}</p>
      </div>

      {open && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4 no-print" onClick={() => setOpen(null)}>
          <button type="button" className="absolute top-4 right-4 text-white" aria-label="Close">
            <span className="material-symbols-outlined text-3xl">close</span>
          </button>
          {open.type === 'video'
            ? <video src={uploadUrl(open.url)} controls autoPlay playsInline className="max-w-full max-h-full" onClick={(e) => e.stopPropagation()} />
            : <img src={uploadUrl(open.url)} alt="" className="max-w-full max-h-full object-contain" />}
        </div>
      )}
    </div>
  );
}

// Admin attendance: who is in today, the month grid, manual marking (every change is logged),
// approval of out-of-rule punches and face registrations, staff shifts / PINs, and the rules.
import { useCallback, useEffect, useMemo, useState } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { BRAND } from '../config/brand';

type Tab = 'today' | 'month' | 'requests' | 'staff' | 'settings';
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Face distance (0 = same face) shown as a match %: 0.4 → 60% */
const facePct = (d: number | string | null) => `${Math.max(0, Math.round((1 - Number(d)) * 100))}% face match`;
const REASONS: Record<string, string> = {
  no_location_set: 'Studio location not set', no_gps: 'No location', gps_weak: 'Weak GPS', too_far: 'Too far from the studio',
  no_face_enrolled: 'Face not registered', face_missing: 'No face seen', no_blink: 'No blink', face_mismatch: 'Face did not match',
};
const STATE: Record<string, [string, string]> = {
  in: ['At work', 'bg-green-500/15 text-green-700 dark:text-green-400'],
  done: ['Done', 'bg-blue-500/15 text-blue-700 dark:text-blue-400'],
  present: ['Present', 'bg-green-500/15 text-green-700 dark:text-green-400'],
  half: ['Half day', 'bg-amber-500/15 text-amber-700 dark:text-amber-400'],
  absent: ['Absent', 'bg-red-500/15 text-red-700 dark:text-red-400'],
  missing: ['Not in', 'bg-red-500/15 text-red-700 dark:text-red-400'],
  leave: ['Leave', 'bg-purple-500/15 text-purple-700 dark:text-purple-400'],
  off: ['Weekly off', 'bg-slate-500/15 text-on-surface-variant'],
  holiday: ['Holiday', 'bg-slate-500/15 text-on-surface-variant'],
  not_yet: ['Not yet', 'bg-slate-500/10 text-on-surface-muted'],
};
const CELL: Record<string, [string, string]> = {
  present: ['P', 'bg-green-500/20 text-green-800 dark:text-green-300'],
  half: ['H', 'bg-amber-500/25 text-amber-800 dark:text-amber-300'],
  absent: ['A', 'bg-red-500/20 text-red-800 dark:text-red-300'],
  leave: ['L', 'bg-purple-500/20 text-purple-800 dark:text-purple-300'],
};

/** Selfies are private: fetched with the admin login, never by a public link. */
function PrivatePhoto({ path, className = '' }: { path: string | null; className?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    let u: string | null = null;
    api.get('/attendance-admin/photo', { params: { p: path }, responseType: 'blob' })
      .then((r) => { u = URL.createObjectURL(r.data); setUrl(u); })
      .catch(() => setUrl(null));
    return () => { if (u) URL.revokeObjectURL(u); };
  }, [path]);
  if (!path) return <div className={`bg-surface-muted rounded-lg ${className}`} />;
  return url ? <img src={url} alt="" className={`object-cover rounded-lg ${className}`} /> : <div className={`bg-surface-muted rounded-lg animate-pulse ${className}`} />;
}

export default function Attendance() {
  const [tab, setTab] = useState<Tab>('today');
  const [pending, setPending] = useState(0);
  const refreshPending = useCallback(() => {
    api.get('/attendance-admin/requests').then((r) => setPending(r.data.punches.length + r.data.faces.length)).catch(() => {});
  }, []);
  useEffect(() => { refreshPending(); }, [refreshPending, tab]);

  const tabs: [Tab, string, string][] = [
    ['today', 'Today', 'today'], ['month', 'Month', 'calendar_month'], ['requests', 'Requests', 'pending_actions'],
    ['staff', 'Staff & shifts', 'badge'], ['settings', 'Location & rules', 'tune'],
  ];

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Attendance</h1>
          <p className="text-sm text-on-surface-variant">Staff check in on their phone at the studio with a live selfie, location and face check. The same link shows them their job cards. You can also mark attendance here.</p>
        </div>
        <StaffLinkButton />
      </div>
      <div className="flex gap-1 overflow-x-auto mb-5 border-b border-black/5 dark:border-white/10">
        {tabs.map(([k, label, icon]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px ${tab === k ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}>
            <span className="material-symbols-outlined text-[18px]">{icon}</span>{label}
            {k === 'requests' && pending > 0 && <span className="ml-1 bg-red-500 text-white text-[10px] font-bold rounded-full px-1.5">{pending}</span>}
          </button>
        ))}
      </div>
      {tab === 'today' && <TodayTab />}
      {tab === 'month' && <MonthTab />}
      {tab === 'requests' && <RequestsTab onChange={refreshPending} />}
      {tab === 'staff' && <StaffTab />}
      {tab === 'settings' && <SettingsTab />}
    </AnimatedPage>
  );
}

function StaffLinkButton() {
  const link = `${window.location.origin}/attend`;
  return (
    <div className="flex items-center gap-2 glass-card-solid px-3 py-2">
      <span className="material-symbols-outlined text-primary">smartphone</span>
      <div className="text-xs">
        <p className="text-on-surface-muted">Staff link: attendance + job cards</p>
        <p className="font-mono font-semibold text-on-surface">{link}</p>
      </div>
      <button className="btn-secondary text-xs px-3 py-1.5" onClick={() => { navigator.clipboard?.writeText(link); showToast('Link copied'); }}>Copy</button>
      <a className="btn-secondary text-xs px-3 py-1.5" target="_blank" rel="noreferrer"
        href={`https://wa.me/?text=${encodeURIComponent(`${BRAND.name} staff link (attendance and job cards): ${link}\nLog in with your mobile number and the PIN the admin gives you.`)}`}>WhatsApp</a>
    </div>
  );
}

// ───────── Today ─────────
interface BoardRow {
  staff_id: number; name: string; code: string; role: string; shift_start: string; shift_end: string; state: string; status: string | null;
  check_in: string | null; check_out: string | null; late_minutes: number; early_minutes: number; overtime_minutes: number;
  in_distance: number | null; in_face: number | null; in_photo: string | null; out_photo: string | null; method: string | null; note: string | null; pending: number;
}

function TodayTab() {
  const [date, setDate] = useState(localToday());
  const [data, setData] = useState<{ holiday: string | null; location_set: boolean; summary: Record<string, number>; staff: BoardRow[] } | null>(null);
  const [mark, setMark] = useState<{ ids: number[]; date: string; row?: BoardRow } | null>(null);
  const [detail, setDetail] = useState<{ id: number; name: string } | null>(null);
  const [selected, setSelected] = useState<number[]>([]);

  const load = useCallback(() => {
    api.get('/attendance-admin/board', { params: { date } }).then((r) => setData(r.data)).catch((e) => showToast(errMsg(e, 'Failed to load'), 'error'));
  }, [date]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (date !== localToday()) return;
    const t = setInterval(load, 60000);
    return () => clearInterval(t);
  }, [date, load]);

  if (!data) return <p className="text-on-surface-muted">Loading…</p>;
  const s = data.summary;
  const cards: [string, number, string][] = [
    ['Staff', s.total, 'text-on-surface'], ['At work now', s.in, 'text-green-600'], ['Came in', s.present, 'text-green-600'],
    ['Late', s.late, 'text-amber-600'], ['Not in / absent', s.absent, 'text-red-600'], ['Leave', s.leave, 'text-purple-600'], ['Off', s.off, 'text-on-surface-variant'],
  ];
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <input type="date" className="input-field w-auto" value={date} max={localToday()} onChange={(e) => { setDate(e.target.value); setSelected([]); }} />
        {data.holiday && <span className="text-sm font-semibold text-primary">Holiday: {data.holiday}</span>}
        {!data.location_set && <span className="text-sm font-semibold text-red-600">Set the garage location in “Location & rules” so staff can check in.</span>}
        <div className="flex-1" />
        {selected.length > 0 && (
          <button className="btn-primary text-sm" onClick={() => setMark({ ids: selected, date })}>Mark {selected.length} selected</button>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 mb-5">
        {cards.map(([l, v, c]) => (
          <div key={l} className="glass-card-solid p-3">
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p>
            <p className={`text-2xl font-extrabold ${c}`}>{v}</p>
          </div>
        ))}
      </div>
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
              <th className="p-3 w-8"><input type="checkbox" checked={selected.length === data.staff.length && data.staff.length > 0} onChange={(e) => setSelected(e.target.checked ? data.staff.map((x) => x.staff_id) : [])} /></th>
              <th className="p-3">Staff</th><th className="p-3">Shift</th><th className="p-3">Status</th><th className="p-3">In</th><th className="p-3">Out</th>
              <th className="p-3">Check</th><th className="p-3">Selfie</th><th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {data.staff.map((r) => {
              const [label, cls] = STATE[r.state] || [r.state, ''];
              return (
                <tr key={r.staff_id} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover">
                  <td className="p-3"><input type="checkbox" checked={selected.includes(r.staff_id)} onChange={(e) => setSelected(e.target.checked ? [...selected, r.staff_id] : selected.filter((x) => x !== r.staff_id))} /></td>
                  <td className="p-3">
                    <p className="font-semibold text-on-surface">{r.name}</p>
                    <p className="text-xs text-on-surface-muted">{r.role || r.code}{r.pending ? <span className="ml-2 text-amber-600 font-semibold">{r.pending} request</span> : null}</p>
                  </td>
                  <td className="p-3 text-on-surface-variant tabular-nums">{r.shift_start}–{r.shift_end}</td>
                  <td className="p-3"><span className={`text-xs font-semibold px-2 py-1 rounded-full ${cls}`}>{label}</span>
                    {r.method && r.method !== 'app' && <span className="ml-1 text-[10px] text-on-surface-muted">({r.method})</span>}
                  </td>
                  <td className="p-3 tabular-nums">{r.check_in || '—'}{r.late_minutes > 0 && <span className="block text-[11px] text-amber-600">{r.late_minutes} min late</span>}</td>
                  <td className="p-3 tabular-nums">{r.check_out || '—'}
                    {r.overtime_minutes > 0 && <span className="block text-[11px] text-green-600">+{r.overtime_minutes} min</span>}
                    {r.check_out && r.early_minutes > 0 && <span className="block text-[11px] text-amber-600">{r.early_minutes} min early</span>}
                  </td>
                  <td className="p-3 text-xs text-on-surface-variant">
                    {r.in_distance !== null ? <>{r.in_distance} m away<br /></> : null}
                    {r.in_face !== null ? <>{facePct(r.in_face)}</> : null}
                  </td>
                  <td className="p-3"><div className="flex gap-1">{r.in_photo && <PrivatePhoto path={r.in_photo} className="w-10 h-10" />}{r.out_photo && <PrivatePhoto path={r.out_photo} className="w-10 h-10" />}</div></td>
                  <td className="p-3 text-right whitespace-nowrap">
                    <button className="text-xs font-semibold text-primary px-2 py-1" onClick={() => setMark({ ids: [r.staff_id], date, row: r })}>Mark / edit</button>
                    <button className="text-xs font-semibold text-on-surface-variant px-2 py-1" onClick={() => setDetail({ id: r.staff_id, name: r.name })}>History</button>
                  </td>
                </tr>
              );
            })}
            {data.staff.length === 0 && <tr><td colSpan={9} className="p-6 text-center text-on-surface-muted">No active staff. Add staff on the Staff page.</td></tr>}
          </tbody>
        </table>
      </div>
      {mark && <MarkModal ids={mark.ids} date={mark.date} row={mark.row} onClose={() => setMark(null)} onSaved={() => { setMark(null); setSelected([]); load(); }} />}
      {detail && <DayDetail staffId={detail.id} name={detail.name} date={date} onClose={() => setDetail(null)} />}
    </div>
  );
}

function MarkModal({ ids, date: d0, row, onClose, onSaved }: { ids: number[]; date: string; row?: { status: string | null; check_in: string | null; check_out: string | null; note: string | null }; onClose: () => void; onSaved: () => void }) {
  const [date, setDate] = useState(d0);
  const [status, setStatus] = useState(row?.status || 'present');
  const [inT, setInT] = useState(row?.check_in || '');
  const [outT, setOutT] = useState(row?.check_out || '');
  const [note, setNote] = useState(row?.note || '');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (st = status) => {
    if (row?.status && !reason.trim()) { showToast('Write why you are changing it', 'warning'); return; }
    setBusy(true);
    try {
      await api.post('/attendance-admin/mark', { staff_ids: ids, date, status: st, check_in: inT || null, check_out: outT || null, note, reason });
      showToast('Saved');
      onSaved();
    } catch (e) { showToast(errMsg(e, 'Failed to save'), 'error'); } finally { setBusy(false); }
  };
  const works = status === 'present' || status === 'half';
  return (
    <Modal title={ids.length > 1 ? `Mark ${ids.length} staff` : 'Mark attendance'} onClose={onClose}>
      <div className="space-y-4">
        <div><label className="input-label">Date</label><input type="date" className="input-field" value={date} max={localToday()} onChange={(e) => setDate(e.target.value)} /></div>
        <div className="grid grid-cols-4 gap-2">
          {[['present', 'Present'], ['half', 'Half day'], ['absent', 'Absent'], ['leave', 'Leave']].map(([k, l]) => (
            <button key={k} onClick={() => setStatus(k)} className={`py-2 rounded-xl text-sm font-semibold border ${status === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10 text-on-surface'}`}>{l}</button>
          ))}
        </div>
        {works && (
          <div className="grid grid-cols-2 gap-3">
            <div><label className="input-label">In time (optional)</label><input type="time" className="input-field" value={inT} onChange={(e) => setInT(e.target.value)} /></div>
            <div><label className="input-label">Out time (optional)</label><input type="time" className="input-field" value={outT} onChange={(e) => setOutT(e.target.value)} /></div>
          </div>
        )}
        <div><label className="input-label">Note (shown on the day)</label><input className="input-field" value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <div><label className="input-label">Reason for this change {row?.status ? <span className="text-red-500">*</span> : '(saved in history)'}</label><input className="input-field" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. phone not working" /></div>
        <div className="flex justify-between gap-2">
          {row?.status ? <button className="text-sm font-semibold text-red-600" disabled={busy} onClick={() => save('clear')}>Clear the day</button> : <span />}
          <div className="flex gap-2">
            <button className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={busy} onClick={() => save()}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

interface EventRow { id: number; event: string; result: string; reason: string | null; distance: number | null; accuracy: number | null; face_distance: number | null; photo: string | null; note: string | null; event_at: string }
function DayDetail({ staffId, name, date, onClose }: { staffId: number; name: string; date: string; onClose: () => void }) {
  const [d, setD] = useState<{ record: Record<string, unknown> | null; events: EventRow[]; history: { id: number; action: string; before_value: string | null; after_value: string | null; reason: string | null; user_name: string | null; created_at: string }[] } | null>(null);
  useEffect(() => { api.get(`/attendance-admin/day/${staffId}/${date}`).then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error')); }, [staffId, date]);
  const short = (v: string | null) => {
    if (!v) return '—';
    try { const o = JSON.parse(v); return [o.status, o.check_in_at && String(o.check_in_at).slice(11, 16), o.check_out_at && String(o.check_out_at).slice(11, 16)].filter(Boolean).join(' '); } catch { return v; }
  };
  return (
    <Modal title={`${name} · ${date}`} onClose={onClose} maxWidth="max-w-2xl">
      {!d ? <p className="text-on-surface-muted">Loading…</p> : (
        <div className="space-y-5 text-sm">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2">Phone check-ins and attempts</p>
            {d.events.length === 0 ? <p className="text-on-surface-muted">None</p> : d.events.map((e) => (
              <div key={e.id} className="flex items-center gap-3 py-2 border-b border-black/5 dark:border-white/5">
                <PrivatePhoto path={e.photo} className="w-12 h-12 shrink-0" />
                <div className="flex-1">
                  <p className="font-semibold text-on-surface">{e.event === 'check_in' ? 'Check in' : 'Check out'} · {String(e.event_at).slice(11, 16)}
                    <span className={`ml-2 text-xs ${e.result === 'ok' || e.result === 'approved' ? 'text-green-600' : e.result === 'pending' ? 'text-amber-600' : 'text-red-600'}`}>{e.result}</span></p>
                  <p className="text-xs text-on-surface-variant">{e.reason ? REASONS[e.reason] || e.reason : 'All checks passed'}{e.distance !== null ? ` · ${e.distance} m away` : ''}{e.accuracy !== null ? ` · GPS ±${e.accuracy} m` : ''}{e.face_distance !== null ? ` · ${facePct(e.face_distance)}` : ''}{e.note ? ` · “${e.note}”` : ''}</p>
                </div>
              </div>
            ))}
          </div>
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2">Changes made by admin</p>
            {d.history.length === 0 ? <p className="text-on-surface-muted">None</p> : d.history.map((h) => (
              <p key={h.id} className="py-1.5 border-b border-black/5 dark:border-white/5 text-on-surface-variant">
                <span className="text-on-surface font-semibold">{h.user_name || 'Admin'}</span> · {String(h.created_at).slice(0, 16).replace('T', ' ')} · {h.action}: {short(h.before_value)} → {short(h.after_value)}{h.reason ? ` · “${h.reason}”` : ''}
              </p>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────── Month ─────────
interface MonthRow { staff_id: number; name: string; code: string; weekly_off: number[]; joined: string | null; cells: Record<string, { s: string; in: string | null; out: string | null; late: number; ot: number; m: string | null; note: string | null }>; totals: Record<string, number> }
function MonthTab() {
  const [month, setMonth] = useState(localToday().slice(0, 7));
  const [data, setData] = useState<{ days: number; holidays: { holiday_date: string; name: string }[]; staff: MonthRow[] } | null>(null);
  const [mark, setMark] = useState<{ id: number; date: string; row?: { status: string | null; check_in: string | null; check_out: string | null; note: string | null } } | null>(null);
  const load = useCallback(() => { api.get('/attendance-admin/month', { params: { month } }).then((r) => setData(r.data)).catch(() => showToast('Failed to load', 'error')); }, [month]);
  useEffect(() => { load(); }, [load]);
  const today = localToday();
  const dates = useMemo(() => (data ? Array.from({ length: data.days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`) : []), [data, month]);
  const exportCsv = () => {
    if (!data) return;
    const head = ['Staff', ...dates.map((d) => d.slice(8)), 'Present', 'Half', 'Absent', 'Leave', 'Late', 'Unmarked'];
    const rows = data.staff.map((s) => [s.name, ...dates.map((d) => (s.cells[d] ? (CELL[s.cells[d].s]?.[0] || s.cells[d].s) : '')), s.totals.present, s.totals.half, s.totals.absent, s.totals.leave, s.totals.late, s.totals.unmarked]);
    const csv = [head, ...rows].map((r) => r.map((c) => `"${String(c ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `attendance-${month}.csv`;
    a.click();
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <input type="month" className="input-field w-auto" value={month} max={today.slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />
        <div className="flex gap-3 text-xs text-on-surface-variant">
          {Object.entries(CELL).map(([k, [l, c]]) => <span key={k} className="flex items-center gap-1"><span className={`w-5 h-5 rounded flex items-center justify-center font-bold ${c}`}>{l}</span>{k === 'half' ? 'Half day' : k[0].toUpperCase() + k.slice(1)}</span>)}
          <span className="flex items-center gap-1"><span className="w-5 h-5 rounded bg-slate-500/10" />Off / holiday</span>
          <span className="flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-500" />Late</span>
        </div>
        <div className="flex-1" />
        <button className="btn-secondary text-sm" onClick={exportCsv}>Download CSV</button>
      </div>
      {!data ? <p className="text-on-surface-muted">Loading…</p> : (
        <div className="glass-card-solid overflow-x-auto">
          <table className="text-xs border-collapse">
            <thead>
              <tr>
                <th className="sticky left-0 bg-surface-card z-10 p-2 text-left min-w-[140px] text-on-surface-muted">Staff</th>
                {dates.map((d) => {
                  const dw = new Date(`${d}T00:00:00`).getDay();
                  return <th key={d} className={`p-1 w-8 text-center font-semibold ${data.holidays.some((h) => h.holiday_date === d) ? 'text-primary' : 'text-on-surface-muted'}`}>{d.slice(8)}<br /><span className="font-normal">{DAYS[dw][0]}</span></th>;
                })}
                {['P', 'H', 'A', 'L', 'Late', '?'].map((h) => <th key={h} className="p-2 text-center text-on-surface-muted">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {data.staff.map((s) => (
                <tr key={s.staff_id} className="border-t border-black/5 dark:border-white/5">
                  <td className="sticky left-0 bg-surface-card z-10 p-2 font-semibold text-on-surface">{s.name}</td>
                  {dates.map((d) => {
                    const c = s.cells[d];
                    const off = s.weekly_off.includes(new Date(`${d}T00:00:00`).getDay()) || data.holidays.some((h) => h.holiday_date === d);
                    const future = d > today;
                    const [l, cls] = c ? CELL[c.s] || [c.s, ''] : ['', off ? 'bg-slate-500/10' : ''];
                    return (
                      <td key={d} className="p-0.5">
                        <button disabled={future}
                          title={c ? `${c.s}${c.in ? ` ${c.in}` : ''}${c.out ? `–${c.out}` : ''}${c.late ? ` (${c.late} min late)` : ''}${c.note ? ` · ${c.note}` : ''}` : off ? 'Off' : future ? '' : 'Not marked – click to mark'}
                          onClick={() => setMark({ id: s.staff_id, date: d, row: c ? { status: c.s, check_in: c.in, check_out: c.out, note: c.note } : undefined })}
                          className={`relative w-7 h-7 rounded font-bold ${cls} ${!c && !off && !future ? 'border border-dashed border-black/15 dark:border-white/15' : ''} ${future ? 'opacity-30' : 'hover:ring-2 hover:ring-primary/40'}`}>
                          {l}
                          {c && c.late > 0 && <span className="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-amber-500" />}
                        </button>
                      </td>
                    );
                  })}
                  <td className="p-2 text-center font-semibold">{s.totals.present}</td>
                  <td className="p-2 text-center">{s.totals.half}</td>
                  <td className="p-2 text-center text-red-600">{s.totals.absent}</td>
                  <td className="p-2 text-center">{s.totals.leave}</td>
                  <td className="p-2 text-center text-amber-600">{s.totals.late}</td>
                  <td className="p-2 text-center text-on-surface-muted" title="Working days not marked">{s.totals.unmarked}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-on-surface-muted mt-2">Click any day to mark or change it. Days not marked count as absent in payroll.</p>
      {mark && <MarkModal ids={[mark.id]} date={mark.date} row={mark.row} onClose={() => setMark(null)} onSaved={() => { setMark(null); load(); }} />}
    </div>
  );
}

// ───────── Requests ─────────
function RequestsTab({ onChange }: { onChange: () => void }) {
  const [d, setD] = useState<{ punches: (EventRow & { name: string; staff_id: number })[]; faces: { staff_id: number; name: string; photo: string; samples: number; created_at: string }[]; recent: (EventRow & { name: string })[] } | null>(null);
  const load = useCallback(() => { api.get('/attendance-admin/requests').then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  useEffect(() => { load(); }, [load]);
  const act = async (url: string, msg?: string) => {
    try { const r = await api.post(url, {}); showToast(msg || r.data.message); load(); onChange(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  if (!d) return <p className="text-on-surface-muted">Loading…</p>;
  return (
    <div className="grid lg:grid-cols-2 gap-5">
      <div className="glass-card-solid p-4">
        <h3 className="font-bold text-on-surface mb-1">Check-ins waiting for approval</h3>
        <p className="text-xs text-on-surface-muted mb-3">The phone check failed (location or face) and the staff member asked you to approve it.</p>
        {d.punches.length === 0 ? <p className="text-sm text-on-surface-muted">Nothing waiting.</p> : d.punches.map((e) => (
          <div key={e.id} className="flex gap-3 py-3 border-b border-black/5 dark:border-white/5">
            <PrivatePhoto path={e.photo} className="w-16 h-16 shrink-0" />
            <div className="flex-1 text-sm">
              <p className="font-semibold text-on-surface">{e.name} · {e.event === 'check_in' ? 'Check in' : 'Check out'} at {String(e.event_at).slice(0, 16)}</p>
              <p className="text-xs text-red-600">{REASONS[e.reason || ''] || e.reason}{e.distance !== null ? ` · ${e.distance} m away` : ''}{e.accuracy !== null ? ` · GPS ±${e.accuracy} m` : ''}{e.face_distance !== null ? ` · ${facePct(e.face_distance)}` : ''}</p>
              {e.note && <p className="text-xs text-on-surface-variant">“{e.note}”</p>}
              <div className="flex gap-2 mt-2">
                <button className="btn-primary text-xs px-3 py-1.5" onClick={() => act(`/attendance-admin/requests/${e.id}/approve`)}>Approve</button>
                <button className="btn-secondary text-xs px-3 py-1.5" onClick={() => act(`/attendance-admin/requests/${e.id}/decline`)}>Decline</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="glass-card-solid p-4">
        <h3 className="font-bold text-on-surface mb-1">New face registrations</h3>
        <p className="text-xs text-on-surface-muted mb-3">Check the photo is really this person before approving.</p>
        {d.faces.length === 0 ? <p className="text-sm text-on-surface-muted">Nothing waiting.</p> : d.faces.map((f) => (
          <div key={f.staff_id} className="flex gap-3 py-3 border-b border-black/5 dark:border-white/5">
            <PrivatePhoto path={f.photo} className="w-20 h-20 shrink-0" />
            <div className="flex-1 text-sm">
              <p className="font-semibold text-on-surface">{f.name}</p>
              <p className="text-xs text-on-surface-muted">{String(f.created_at).slice(0, 16)}</p>
              <div className="flex gap-2 mt-2">
                <button className="btn-primary text-xs px-3 py-1.5" onClick={() => act(`/attendance-admin/faces/${f.staff_id}/approve`)}>Approve</button>
                <button className="btn-secondary text-xs px-3 py-1.5" onClick={() => act(`/attendance-admin/faces/${f.staff_id}/reject`)}>Reject</button>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="glass-card-solid p-4 lg:col-span-2">
        <h3 className="font-bold text-on-surface mb-3">Recent failed and reviewed attempts</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              {d.recent.map((e) => (
                <tr key={e.id} className="border-b border-black/5 dark:border-white/5">
                  <td className="p-2"><PrivatePhoto path={e.photo} className="w-9 h-9" /></td>
                  <td className="p-2 font-semibold text-on-surface">{e.name}</td>
                  <td className="p-2 text-on-surface-variant">{String(e.event_at).slice(0, 16)}</td>
                  <td className="p-2">{e.event === 'check_in' ? 'In' : 'Out'}</td>
                  <td className={`p-2 text-xs font-semibold ${e.result === 'approved' ? 'text-green-600' : 'text-red-600'}`}>{e.result}</td>
                  <td className="p-2 text-xs text-on-surface-variant">{REASONS[e.reason || ''] || e.reason}{e.distance !== null ? ` · ${e.distance} m` : ''}{e.face_distance !== null ? ` · ${facePct(e.face_distance)}` : ''}</td>
                </tr>
              ))}
              {d.recent.length === 0 && <tr><td className="p-3 text-on-surface-muted">None yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ───────── Staff & shifts ─────────
interface StaffApp { id: number; name: string; code: string; role: string; mobile: string | null; pin_set: boolean; app_enabled: boolean; app_jobs: boolean; shift_start: string | null; shift_end: string | null; weekly_off: string | null; face: string; face_photo: string | null; last_punch: string | null }
function StaffTab() {
  const [d, setD] = useState<{ defaults: { shift_start: string; shift_end: string; weekly_off: string }; staff: StaffApp[] } | null>(null);
  const [edit, setEdit] = useState<StaffApp | null>(null);
  const [pin, setPin] = useState<{ name: string; pin: string; mobile: string | null } | null>(null);
  const load = useCallback(() => { api.get('/attendance-admin/staff').then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  useEffect(() => { load(); }, [load]);
  const makePin = async (s: StaffApp) => {
    if (s.pin_set && !window.confirm(`Make a new PIN for ${s.name}? The old PIN will stop working.`)) return;
    try { const r = await api.post(`/attendance-admin/staff/${s.id}/pin`, {}); setPin({ name: s.name, pin: r.data.pin, mobile: s.mobile }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const toggle = async (s: StaffApp) => {
    try { await api.put(`/attendance-admin/staff/${s.id}`, { app_enabled: !s.app_enabled }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const toggleJobs = async (s: StaffApp) => {
    try { await api.put(`/attendance-admin/staff/${s.id}`, { app_jobs: !s.app_jobs }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const resetFace = async (s: StaffApp) => {
    if (!window.confirm(`Remove ${s.name}'s face? They must register again on their phone.`)) return;
    try { await api.post(`/attendance-admin/faces/${s.id}/reset`, {}); showToast('Face removed'); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  if (!d) return <p className="text-on-surface-muted">Loading…</p>;
  const offText = (w: string | null) => (w === 'none' ? 'No weekly off' : w === null || w === '' ? `Default (${String(d.defaults.weekly_off).split(',').map((x) => DAYS[Number(x)]).join(', ')})` : w.split(',').map((x) => DAYS[Number(x)]).join(', '));
  const FACE: Record<string, string> = { approved: 'text-green-600', pending: 'text-amber-600', rejected: 'text-red-600', none: 'text-on-surface-muted' };
  return (
    <div className="space-y-3">
    <div className="glass-card-solid p-4 text-sm text-on-surface-variant">
      <p className="font-bold text-on-surface mb-1">Give a staff member the staff link</p>
      <ol className="list-decimal pl-5 space-y-0.5 text-xs">
        <li>Add them on the Staff page with their mobile number (once).</li>
        <li>Here, press <b>Make PIN</b> and send the link + PIN on WhatsApp.</li>
        <li>They log in on their phone, register their face once, and you approve it in Requests.</li>
        <li><b>Job cards</b> On / Off chooses if they also see the job cards (rules in Location &amp; rules).</li>
      </ol>
    </div>
    <div className="glass-card-solid overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-3">Staff</th><th className="p-3">Mobile</th><th className="p-3">Shift</th><th className="p-3">Weekly off</th><th className="p-3">Face</th><th className="p-3">App</th><th className="p-3">Job cards</th><th className="p-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {d.staff.map((s) => (
            <tr key={s.id} className="border-b border-black/5 dark:border-white/5">
              <td className="p-3"><p className="font-semibold text-on-surface">{s.name}</p><p className="text-xs text-on-surface-muted">{s.role || s.code}</p></td>
              <td className="p-3 font-mono text-xs">{s.mobile || <span className="text-red-600">add on Staff page</span>}</td>
              <td className="p-3 tabular-nums">{s.shift_start || d.defaults.shift_start}–{s.shift_end || d.defaults.shift_end}{!s.shift_start && <span className="text-[10px] text-on-surface-muted"> (default)</span>}</td>
              <td className="p-3 text-xs">{offText(s.weekly_off)}</td>
              <td className="p-3"><div className="flex items-center gap-2">{s.face_photo && <PrivatePhoto path={s.face_photo} className="w-8 h-8" />}<span className={`text-xs font-semibold ${FACE[s.face]}`}>{s.face}</span></div></td>
              <td className="p-3">
                <button onClick={() => toggle(s)} className={`text-xs font-semibold px-2 py-1 rounded-full ${s.app_enabled && s.pin_set ? 'bg-green-500/15 text-green-700' : 'bg-slate-500/15 text-on-surface-variant'}`}>
                  {!s.pin_set ? 'No PIN' : s.app_enabled ? 'On' : 'Off'}
                </button>
              </td>
              <td className="p-3">
                <button onClick={() => toggleJobs(s)} title="Show job cards in this person's staff link"
                  className={`text-xs font-semibold px-2 py-1 rounded-full ${s.app_jobs ? 'bg-green-500/15 text-green-700' : 'bg-slate-500/15 text-on-surface-variant'}`}>
                  {s.app_jobs ? 'On' : 'Off'}
                </button>
              </td>
              <td className="p-3 text-right whitespace-nowrap">
                <button className="text-xs font-semibold text-primary px-2" onClick={() => makePin(s)}>{s.pin_set ? 'New PIN' : 'Make PIN'}</button>
                <button className="text-xs font-semibold text-on-surface-variant px-2" onClick={() => setEdit(s)}>Shift</button>
                {s.face !== 'none' && <button className="text-xs font-semibold text-red-600 px-2" onClick={() => resetFace(s)}>Reset face</button>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && <ShiftModal s={edit} defaults={d.defaults} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {pin && (
        <Modal title={`PIN for ${pin.name}`} onClose={() => setPin(null)}>
          <div className="text-center space-y-4">
            <p className="text-5xl font-extrabold tracking-[0.3em] text-on-surface">{pin.pin}</p>
            <p className="text-sm text-on-surface-variant">Give this PIN to {pin.name}. It is shown only now.</p>
            {pin.mobile && (
              <a className="btn-primary inline-flex" target="_blank" rel="noreferrer"
                href={`https://wa.me/91${pin.mobile.replace(/\D/g, '').slice(-10)}?text=${encodeURIComponent(`${BRAND.name} staff link (attendance and job cards): ${window.location.origin}/attend\nLog in with your mobile number and PIN: ${pin.pin}`)}`}>
                Send link + PIN on WhatsApp
              </a>
            )}
          </div>
        </Modal>
      )}
    </div>
    </div>
  );
}

function ShiftModal({ s, defaults, onClose, onSaved }: { s: StaffApp; defaults: { shift_start: string; shift_end: string }; onClose: () => void; onSaved: () => void }) {
  const [start, setStart] = useState(s.shift_start || '');
  const [end, setEnd] = useState(s.shift_end || '');
  const [mode, setMode] = useState<'default' | 'none' | 'custom'>(s.weekly_off === 'none' ? 'none' : s.weekly_off ? 'custom' : 'default');
  const [days, setDays] = useState<number[]>(s.weekly_off && s.weekly_off !== 'none' ? s.weekly_off.split(',').map(Number) : []);
  const save = async () => {
    try {
      await api.put(`/attendance-admin/staff/${s.id}`, {
        shift_start: start || null, shift_end: end || null,
        weekly_off: mode === 'default' ? null : mode === 'none' ? 'none' : days.join(','),
      });
      showToast('Saved');
      onSaved();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  return (
    <Modal title={`Shift for ${s.name}`} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-on-surface-muted">Leave empty to use the garage default ({defaults.shift_start}–{defaults.shift_end}).</p>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="input-label">Start</label><input type="time" className="input-field" value={start} onChange={(e) => setStart(e.target.value)} /></div>
          <div><label className="input-label">End</label><input type="time" className="input-field" value={end} onChange={(e) => setEnd(e.target.value)} /></div>
        </div>
        <div>
          <label className="input-label">Weekly off</label>
          <select className="input-field" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="default">Garage default</option><option value="custom">Choose days</option><option value="none">No weekly off</option>
          </select>
          {mode === 'custom' && (
            <div className="flex gap-1 mt-2">
              {DAYS.map((l, i) => (
                <button key={l} onClick={() => setDays(days.includes(i) ? days.filter((x) => x !== i) : [...days, i])}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold border ${days.includes(i) ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10'}`}>{l}</button>
              ))}
            </div>
          )}
        </div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

// ───────── Location & rules ─────────
function SettingsTab() {
  const [s, setS] = useState<Record<string, string> | null>(null);
  const [hol, setHol] = useState<{ id: number; holiday_date: string; name: string }[]>([]);
  const [newHol, setNewHol] = useState({ holiday_date: '', name: '' });
  const [locating, setLocating] = useState(false);
  const loadHol = useCallback(() => { api.get('/attendance-admin/holidays').then((r) => setHol(r.data)).catch(() => {}); }, []);
  useEffect(() => { api.get('/attendance-admin/settings').then((r) => setS(r.data)).catch(() => showToast('Failed to load', 'error')); loadHol(); }, [loadHol]);
  if (!s) return <p className="text-on-surface-muted">Loading…</p>;
  const set = (k: string, v: string) => setS({ ...s, [k]: v });
  const save = async () => {
    try { const r = await api.put('/attendance-admin/settings', s); setS(r.data); showToast('Saved'); } catch (e) { showToast(errMsg(e, 'Failed to save'), 'error'); }
  };
  const useMine = () => {
    if (!navigator.geolocation) { showToast('This device has no location', 'error'); return; }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (p) => { setLocating(false); setS({ ...s, att_lat: p.coords.latitude.toFixed(6), att_lng: p.coords.longitude.toFixed(6) }); showToast(`Location found (±${Math.round(p.coords.accuracy)} m). Press Save.`, p.coords.accuracy > 30 ? 'warning' : 'success'); },
      () => { setLocating(false); showToast('Could not get location. Allow location for this site.', 'error'); },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  };
  const pct = s.att_face_threshold === '' || s.att_face_threshold === undefined ? '' : String(Math.round((1 - Number(s.att_face_threshold)) * 100));
  const setPct = (v: string) => set('att_face_threshold', v === '' ? '' : String(Math.round((1 - Number(v) / 100) * 100) / 100));
  const tick = (k: string, label: string, hint = '') => (
    <label className="flex items-start gap-2 text-sm text-on-surface">
      <input type="checkbox" className="mt-1" checked={s[k] === 'true'} onChange={(e) => set(k, e.target.checked ? 'true' : 'false')} />
      <span>{label}{hint && <span className="block text-[11px] text-on-surface-muted">{hint}</span>}</span>
    </label>
  );
  const field = (k: string, label: string, type = 'text', hint = '') => (
    <div><label className="input-label">{label}</label><input type={type} className="input-field" value={s[k] ?? ''} onChange={(e) => set(k, e.target.value)} />{hint && <p className="text-[11px] text-on-surface-muted mt-1">{hint}</p>}</div>
  );
  return (
    <div className="grid lg:grid-cols-2 gap-5">
      <div className="glass-card-solid p-5 space-y-4">
        <h3 className="font-bold text-on-surface">Studio location</h3>
        <div className="rounded-xl bg-black/5 dark:bg-white/5 p-3 text-xs">
          <p className="font-bold text-on-surface">{BRAND.name}</p>
          <p className="text-on-surface-variant whitespace-pre-line">{BRAND.address}</p>
          <p className="text-on-surface-muted mt-1">The address comes from Super Admin → Business Profile. For a {s.att_radius_m || 50} m limit the map pin must be exact, so set it from a phone standing inside the studio.</p>
        </div>
        <p className="text-xs text-on-surface-muted">Stand inside the studio with your phone, open this page and press the button, then Save. Or paste the numbers from Google Maps.</p>
        <button className="btn-secondary" onClick={useMine} disabled={locating}><span className="material-symbols-outlined text-[18px] mr-1 align-middle">my_location</span>{locating ? 'Finding…' : 'Use my current location'}</button>
        <div className="grid grid-cols-2 gap-3">{field('att_lat', 'Latitude')}{field('att_lng', 'Longitude')}</div>
        {s.att_lat && s.att_lng && <a className="text-xs text-primary font-semibold" target="_blank" rel="noreferrer" href={`https://www.google.com/maps?q=${s.att_lat},${s.att_lng}`}>Check on Google Maps →</a>}
        <div className="grid grid-cols-2 gap-3">
          {field('att_radius_m', 'Allowed distance (m)', 'number', 'Staff must be within this distance of the studio (50 m)')}
          {field('att_max_accuracy_m', 'Needed GPS accuracy (m)', 'number', 'Weaker GPS readings are refused')}
        </div>
        <label className="flex items-center gap-2 text-sm text-on-surface"><input type="checkbox" checked={s.att_require_face === 'true'} onChange={(e) => set('att_require_face', e.target.checked ? 'true' : 'false')} />Face check with blink is required</label>
        <div>
          <label className="input-label">Face must match at least (%)</label>
          <input type="number" min={30} max={70} step={1} className="input-field" value={pct} onChange={(e) => setPct(e.target.value)} />
          <p className="text-[11px] text-on-surface-muted mt-1">60–70% is a good range. Higher is stricter: a real person can fail more often in poor light.</p>
        </div>
      </div>
      <div className="space-y-5">
        <div className="glass-card-solid p-5 space-y-3">
          <h3 className="font-bold text-on-surface">Staff link: job cards</h3>
          <p className="text-xs text-on-surface-muted">What staff can do with job cards on their phone. No prices or customer mobile numbers are shown. Turn it off for one person in Staff &amp; shifts.</p>
          {tick('att_jobs_enabled', 'Show job cards in the staff link')}
          {s.att_jobs_enabled === 'true' && (
            <>
              <div>
                <label className="input-label">Which job cards</label>
                <select className="input-field" value={s.att_jobs_scope || 'all'} onChange={(e) => set('att_jobs_scope', e.target.value)}>
                  <option value="all">All open job cards</option>
                  <option value="assigned">Only the ones given to them</option>
                </select>
              </div>
              {tick('att_jobs_inspect', 'Do the pre / post inspection', 'Checklists, 360° photos, walk-around video, belongings')}
              {tick('att_jobs_status', 'Press Start work and Work done', 'Billing and delivery stay at the counter')}
            </>
          )}
          <div className="flex justify-end"><button className="btn-primary" onClick={save}>Save settings</button></div>
        </div>
        <div className="glass-card-solid p-5 space-y-4">
          <h3 className="font-bold text-on-surface">Default shift</h3>
          <div className="grid grid-cols-2 gap-3">{field('att_shift_start', 'Starts', 'time')}{field('att_shift_end', 'Ends', 'time')}</div>
          <div className="grid grid-cols-2 gap-3">
            {field('att_grace_minutes', 'Late after (minutes)', 'number', 'Minutes allowed after start')}
            {field('att_ot_after_minutes', 'Overtime after (minutes)', 'number', 'Minutes after shift end')}
          </div>
          {field('att_half_day_if_worked_below', 'Half day if worked less than (% of shift)', 'number')}
          <div>
            <label className="input-label">Weekly off</label>
            <div className="flex gap-1">
              {DAYS.map((l, i) => {
                const on = String(s.att_weekly_off || '').split(',').includes(String(i));
                return <button key={l} onClick={() => { const cur = String(s.att_weekly_off || '').split(',').filter((x) => x !== ''); set('att_weekly_off', (on ? cur.filter((x) => x !== String(i)) : [...cur, String(i)]).join(',')); }}
                  className={`flex-1 py-2 rounded-lg text-xs font-semibold border ${on ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10'}`}>{l}</button>;
              })}
            </div>
          </div>
          <div className="flex justify-end"><button className="btn-primary" onClick={save}>Save settings</button></div>
        </div>
        <div className="glass-card-solid p-5">
          <h3 className="font-bold text-on-surface mb-3">Holidays this year</h3>
          <div className="flex gap-2 mb-3">
            <input type="date" className="input-field" value={newHol.holiday_date} onChange={(e) => setNewHol({ ...newHol, holiday_date: e.target.value })} />
            <input className="input-field" placeholder="Name, e.g. Diwali" value={newHol.name} onChange={(e) => setNewHol({ ...newHol, name: e.target.value })} />
            <button className="btn-primary" onClick={async () => {
              try { await api.post('/attendance-admin/holidays', newHol); setNewHol({ holiday_date: '', name: '' }); loadHol(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
            }}>Add</button>
          </div>
          {hol.length === 0 ? <p className="text-sm text-on-surface-muted">No holidays added.</p> : hol.map((h) => (
            <div key={h.id} className="flex justify-between items-center py-2 border-b border-black/5 dark:border-white/5 text-sm">
              <span className="text-on-surface">{h.holiday_date} · {DAYS[new Date(`${h.holiday_date}T00:00:00`).getDay()]} · {h.name}</span>
              <button className="material-symbols-outlined text-red-500 text-lg" onClick={async () => { await api.delete(`/attendance-admin/holidays/${h.id}`); loadHol(); }}>delete</button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

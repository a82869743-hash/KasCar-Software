// Expense tracker: today / month / year totals, averages, by category, by month vs last year,
// day by day, every entry (add / edit / delete) and recurring monthly expenses.
import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { useChartColors } from '../utils/chartColors';

type Tab = 'overview' | 'entries' | 'recurring';
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const rs = (v: number | string | null | undefined) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;
const short = (v: number) => (v >= 100000 ? `${(v / 100000).toFixed(1)}L` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card'], ['bank', 'Bank transfer'], ['cheque', 'Cheque']];

export default function Expenses() {
  const [tab, setTab] = useState<Tab>('overview');
  const [adding, setAdding] = useState(false);
  const [bump, setBump] = useState(0);
  const tabs: [Tab, string, string][] = [['overview', 'Overview', 'insights'], ['entries', 'All entries', 'list'], ['recurring', 'Monthly bills', 'event_repeat']];
  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Expenses</h1>
          <p className="text-sm text-on-surface-variant">Everything that goes out: daily, monthly and yearly, by category.</p>
        </div>
        <button className="btn-primary" onClick={() => setAdding(true)}><span className="material-symbols-outlined text-[18px] mr-1 align-middle">add</span>Add expense</button>
      </div>
      <div className="flex gap-1 overflow-x-auto mb-5 border-b border-black/5 dark:border-white/10">
        {tabs.map(([k, l, i]) => (
          <button key={k} onClick={() => setTab(k)} className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px ${tab === k ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}>
            <span className="material-symbols-outlined text-[18px]">{i}</span>{l}
          </button>
        ))}
      </div>
      {tab === 'overview' && <Overview key={bump} />}
      {tab === 'entries' && <Entries key={bump} />}
      {tab === 'recurring' && <Recurring onPosted={() => setBump((b) => b + 1)} />}
      {adding && <EntryModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); setBump((b) => b + 1); }} />}
    </AnimatedPage>
  );
}

function useCategories() {
  const [cats, setCats] = useState<string[]>([]);
  useEffect(() => { api.get('/expenses/categories').then((r) => setCats(r.data.categories)).catch(() => {}); }, []);
  return cats;
}

// ───────── Overview ─────────
interface Summary {
  year: string; month: string;
  cards: { today: number; this_month: number; last_month: number; year: number; last_year: number; avg_per_month: number; avg_per_day: number; avg_per_day_month: number };
  months: { month: string; total: number; last_year: number }[];
  by_category_month: { category: string; total: number; count: number }[];
  by_category_year: { category: string; total: number; count: number }[];
  by_day: { date: string; total: number }[];
  by_mode: { mode: string; total: number }[];
  category_months: { category: string; values: number[]; total: number }[];
}

function Overview() {
  const [year, setYear] = useState(today().slice(0, 4));
  const [month, setMonth] = useState(today().slice(0, 7));
  const [hideStaff, setHideStaff] = useState(false);
  const [d, setD] = useState<Summary | null>(null);
  const c = useChartColors();
  useEffect(() => {
    api.get('/expenses/summary', { params: { year, month: month.startsWith(year) ? month : undefined, staff: hideStaff ? 'hide' : undefined } })
      .then((r) => { setD(r.data); if (!month.startsWith(year)) setMonth(r.data.month); })
      .catch(() => showToast('Failed to load', 'error'));
  }, [year, month, hideStaff]);
  if (!d) return <p className="text-on-surface-muted">Loading…</p>;
  const k = d.cards;
  const change = (a: number, b: number) => (b > 0 ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}% vs ${rs(b)}` : '');
  const monthLabel = `${MONTHS[Number(d.month.slice(5)) - 1]} ${d.month.slice(0, 4)}`;
  const monthData = d.months.map((m) => ({ name: MONTHS[Number(m.month.slice(5)) - 1], [d.year]: m.total, [String(Number(d.year) - 1)]: m.last_year }));
  const days = d.by_day.map((x) => ({ name: x.date.slice(8), total: x.total }));
  const tip = { contentStyle: { background: c.tooltipBg, border: 'none', borderRadius: 10, boxShadow: '0 4px 16px rgba(0,0,0,0.12)', color: c.tooltipText, fontSize: 12 }, formatter: (v: unknown) => rs(Number(v)), cursor: { fill: c.grid } };
  const maxCat = Math.max(1, ...d.by_category_month.map((x) => x.total));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <select className="input-field w-auto" value={year} onChange={(e) => setYear(e.target.value)}>
          {Array.from({ length: 5 }, (_, i) => String(Number(today().slice(0, 4)) - i)).map((y) => <option key={y}>{y}</option>)}
        </select>
        <input type="month" className="input-field w-auto" value={month} min={`${year}-01`} max={year === today().slice(0, 4) ? today().slice(0, 7) : `${year}-12`} onChange={(e) => setMonth(e.target.value)} />
        <label className="flex items-center gap-2 text-sm text-on-surface"><input type="checkbox" checked={hideStaff} onChange={(e) => setHideStaff(e.target.checked)} />Leave out staff salary and advances</label>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          ['Today', rs(k.today), ''],
          [monthLabel, rs(k.this_month), change(k.this_month, k.last_month)],
          [`Year ${d.year}`, rs(k.year), change(k.year, k.last_year)],
          ['Average a month', rs(k.avg_per_month), `this year`],
          ['Average a day', rs(k.avg_per_day), `${rs(k.avg_per_day_month)} in ${MONTHS[Number(d.month.slice(5)) - 1]}`],
        ].map(([l, v, s]) => (
          <div key={l} className="glass-card-solid p-4">
            <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p>
            <p className="text-2xl font-extrabold text-on-surface tabular-nums">{v}</p>
            <p className="text-xs text-on-surface-muted h-4">{s}</p>
          </div>
        ))}
      </div>

      <div className="grid xl:grid-cols-3 gap-5">
        <div className="glass-card-solid p-4 xl:col-span-2">
          <h3 className="font-bold text-on-surface mb-3">Spending by month, {d.year} and {Number(d.year) - 1}</h3>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={monthData} barGap={2} barCategoryGap="22%">
                <CartesianGrid vertical={false} stroke={c.grid} />
                <XAxis dataKey="name" tick={{ fill: c.axis, fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={short} tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} width={44} />
                <Tooltip {...tip} />
                <Legend wrapperStyle={{ fontSize: 12, color: c.axis }} iconType="circle" />
                <Bar dataKey={String(Number(d.year) - 1)} fill={c.lastYear} radius={[4, 4, 0, 0]} maxBarSize={18} />
                <Bar dataKey={d.year} fill={c.thisYear} radius={[4, 4, 0, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
        <div className="glass-card-solid p-4">
          <h3 className="font-bold text-on-surface mb-3">{monthLabel} by category</h3>
          {d.by_category_month.length === 0 ? <p className="text-sm text-on-surface-muted">No expenses this month.</p> : (
            <div className="space-y-2.5">
              {d.by_category_month.map((x) => (
                <div key={x.category} title={`${x.count} entries`}>
                  <div className="flex justify-between text-sm"><span className="text-on-surface">{x.category}</span><span className="tabular-nums text-on-surface font-semibold">{rs(x.total)}</span></div>
                  <div className="h-2 rounded-full bg-black/5 dark:bg-white/5 mt-1"><div className="h-2 rounded-full" style={{ width: `${(x.total / maxCat) * 100}%`, background: c.thisYear }} /></div>
                </div>
              ))}
            </div>
          )}
          {d.by_mode.length > 0 && (
            <p className="text-xs text-on-surface-muted mt-4">Paid this year by: {d.by_mode.map((m) => `${m.mode.toUpperCase()} ${rs(m.total)}`).join(' · ')}</p>
          )}
        </div>
      </div>

      <div className="glass-card-solid p-4">
        <h3 className="font-bold text-on-surface mb-3">Spending each day, {monthLabel}</h3>
        {days.length === 0 ? <p className="text-sm text-on-surface-muted">No expenses this month.</p> : (
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={days} barCategoryGap="18%">
                <CartesianGrid vertical={false} stroke={c.grid} />
                <XAxis dataKey="name" tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tickFormatter={short} tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} width={44} />
                <Tooltip {...tip} labelFormatter={(l) => `${l} ${MONTHS[Number(d.month.slice(5)) - 1]}`} />
                <Bar dataKey="total" name="Spent" fill={c.thisYear} radius={[4, 4, 0, 0]} maxBarSize={22} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      <div className="glass-card-solid p-4 overflow-x-auto">
        <h3 className="font-bold text-on-surface mb-3">Category by month, {d.year}</h3>
        <table className="w-full text-xs">
          <thead><tr className="text-on-surface-muted"><th className="p-2 text-left">Category</th>{MONTHS.map((m) => <th key={m} className="p-2 text-right">{m}</th>)}<th className="p-2 text-right">Year</th><th className="p-2 text-right">Avg / month</th></tr></thead>
          <tbody>
            {d.category_months.map((r) => (
              <tr key={r.category} className="border-t border-black/5 dark:border-white/5">
                <td className="p-2 font-semibold text-on-surface">{r.category}</td>
                {r.values.map((v, i) => <td key={i} className="p-2 text-right tabular-nums text-on-surface-variant">{v ? short(v) : ''}</td>)}
                <td className="p-2 text-right tabular-nums font-bold text-on-surface">{rs(r.total)}</td>
                <td className="p-2 text-right tabular-nums text-on-surface-variant">{rs(r.total / (d.year === today().slice(0, 4) ? Number(today().slice(5, 7)) : 12))}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-black/10 dark:border-white/10 font-bold">
              <td className="p-2 text-on-surface">Total</td>
              {d.months.map((m) => <td key={m.month} className="p-2 text-right tabular-nums">{m.total ? short(m.total) : ''}</td>)}
              <td className="p-2 text-right tabular-nums">{rs(k.year)}</td><td className="p-2 text-right tabular-nums">{rs(k.avg_per_month)}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ───────── Entries ─────────
interface Entry { id: number; amount: string; category: string; description: string; entry_date: string; payment_mode: string; source: string | null; editable: boolean }
function Entries() {
  const cats = useCategories();
  const [f, setF] = useState({ from: `${today().slice(0, 7)}-01`, to: today(), category: '', mode: '', q: '', staff: '' });
  const [d, setD] = useState<{ total: number; data: Entry[] } | null>(null);
  const [edit, setEdit] = useState<Entry | null>(null);
  const load = useCallback(() => {
    api.get('/expenses/entries', { params: { ...f, category: f.category || undefined, mode: f.mode || undefined, q: f.q || undefined, staff: f.staff || undefined } })
      .then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error'));
  }, [f]);
  useEffect(() => { load(); }, [load]);
  const del = async (e: Entry) => {
    if (!window.confirm(`Delete ${rs(e.amount)} ${e.category}?`)) return;
    try { await api.delete(`/expenses/entries/${e.id}`); showToast('Deleted'); load(); } catch (er) { showToast(errMsg(er, 'Failed'), 'error'); }
  };
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        <input type="date" className="input-field w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        <span className="text-on-surface-muted">to</span>
        <input type="date" className="input-field w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} />
        <select className="input-field w-auto" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          <option value="">All categories</option>{cats.map((c) => <option key={c}>{c}</option>)}
          <option>Staff Salary</option><option>Staff Advance</option><option>Spare Parts Purchase</option><option>Vendor Payment</option>
        </select>
        <select className="input-field w-auto" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}><option value="">All modes</option>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <input className="input-field w-48" placeholder="Search text" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} />
        <label className="flex items-center gap-2 text-sm text-on-surface"><input type="checkbox" checked={f.staff === 'hide'} onChange={(e) => setF({ ...f, staff: e.target.checked ? 'hide' : '' })} />No staff pay</label>
        <div className="flex-1" />
        {d && <span className="text-sm text-on-surface-variant">{d.data.length} entries · <b className="text-on-surface">{rs(d.total)}</b></span>}
      </div>
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-3">Date</th><th className="p-3">Category</th><th className="p-3">Details</th><th className="p-3">Mode</th><th className="p-3 text-right">Amount</th><th className="p-3" />
          </tr></thead>
          <tbody>
            {d?.data.map((e) => (
              <tr key={e.id} className="border-b border-black/5 dark:border-white/5">
                <td className="p-3 whitespace-nowrap">{String(e.entry_date).slice(0, 10)}</td>
                <td className="p-3 font-semibold text-on-surface">{e.category}</td>
                <td className="p-3 text-on-surface-variant">{e.description}</td>
                <td className="p-3 text-xs uppercase">{e.payment_mode}</td>
                <td className="p-3 text-right tabular-nums font-semibold">{rs(e.amount)}</td>
                <td className="p-3 text-right whitespace-nowrap">
                  {e.editable ? <>
                    <button className="text-xs font-semibold text-primary px-2" onClick={() => setEdit(e)}>Edit</button>
                    <button className="text-xs font-semibold text-red-600 px-2" onClick={() => del(e)}>Delete</button>
                  </> : <span className="text-[10px] text-on-surface-muted" title="Made from another page; change it there">auto</span>}
                </td>
              </tr>
            ))}
            {d && d.data.length === 0 && <tr><td colSpan={6} className="p-6 text-center text-on-surface-muted">No expenses in these dates.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && <EntryModal entry={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function EntryModal({ entry, onClose, onSaved }: { entry?: Entry; onClose: () => void; onSaved: () => void }) {
  const cats = useCategories();
  const [f, setF] = useState({
    amount: entry ? String(Number(entry.amount)) : '', category: entry?.category || '', description: entry?.description || '',
    date: entry ? String(entry.entry_date).slice(0, 10) : today(), payment_mode: entry?.payment_mode || 'cash',
  });
  const [newCat, setNewCat] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const category = f.category === '__new' ? newCat.trim() : f.category;
      if (f.category === '__new' && category) await api.post('/accounts/categories', { category_name: category }).catch(() => {});
      const body = { ...f, category, amount: Number(f.amount) };
      if (entry) await api.put(`/expenses/entries/${entry.id}`, body); else await api.post('/expenses/entries', body);
      showToast(entry ? 'Saved' : 'Expense added');
      onSaved();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title={entry ? 'Edit expense' : 'Add expense'} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <div><label className="input-label">Amount</label><input type="number" autoFocus className="input-field" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          <div><label className="input-label">Date</label><input type="date" className="input-field" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></div>
        </div>
        <div>
          <label className="input-label">Category</label>
          <select className="input-field" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            <option value="">Choose…</option>{cats.map((c) => <option key={c}>{c}</option>)}<option value="__new">+ New category</option>
          </select>
          {f.category === '__new' && <input className="input-field mt-2" placeholder="New category name" value={newCat} onChange={(e) => setNewCat(e.target.value)} />}
        </div>
        <div><label className="input-label">Details</label><input className="input-field" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} placeholder="e.g. December light bill" /></div>
        <div>
          <label className="input-label">Paid by</label>
          <div className="flex flex-wrap gap-2">{MODES.map(([k, l]) => (
            <button key={k} onClick={() => setF({ ...f, payment_mode: k })} className={`px-3 py-1.5 rounded-lg text-sm font-semibold border ${f.payment_mode === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10'}`}>{l}</button>
          ))}</div>
        </div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button></div>
      </div>
    </Modal>
  );
}

// ───────── Recurring monthly bills ─────────
interface Rec { id: number; name: string; category: string; amount: string; payment_mode: string; day_of_month: number; is_active: number; last_posted_month: string | null; due: boolean }
function Recurring({ onPosted }: { onPosted: () => void }) {
  const cats = useCategories();
  const [list, setList] = useState<Rec[]>([]);
  const [edit, setEdit] = useState<Partial<Rec> | null>(null);
  const load = useCallback(() => { api.get('/expenses/recurring').then((r) => setList(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  useEffect(() => { load(); }, [load]);
  const post = async (r: Rec) => {
    const amt = window.prompt(`Amount for ${r.name} this month`, String(Number(r.amount)));
    if (amt === null) return;
    try { const x = await api.post(`/expenses/recurring/${r.id}/post`, { amount: Number(amt) }); showToast(x.data.message); load(); onPosted(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const save = async () => {
    if (!edit) return;
    try {
      if (edit.id) await api.put(`/expenses/recurring/${edit.id}`, edit); else await api.post('/expenses/recurring', edit);
      setEdit(null); load();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const month = today().slice(0, 7);
  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <p className="text-sm text-on-surface-variant">Rent, internet, salaries of outside workers… Add them once and record each month with one click.</p>
        <button className="btn-primary" onClick={() => setEdit({ day_of_month: 1, payment_mode: 'cash', is_active: 1 })}>Add monthly bill</button>
      </div>
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-3">Name</th><th className="p-3">Category</th><th className="p-3">Day</th><th className="p-3">Mode</th><th className="p-3 text-right">Amount</th><th className="p-3">This month</th><th className="p-3" />
          </tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id} className={`border-b border-black/5 dark:border-white/5 ${r.is_active ? '' : 'opacity-50'}`}>
                <td className="p-3 font-semibold text-on-surface">{r.name}</td><td className="p-3">{r.category}</td><td className="p-3">{r.day_of_month}</td>
                <td className="p-3 text-xs uppercase">{r.payment_mode}</td><td className="p-3 text-right tabular-nums">{rs(r.amount)}</td>
                <td className="p-3">{r.last_posted_month === month ? <span className="text-xs font-semibold text-green-600">Recorded</span>
                  : r.is_active ? <button className={`text-xs font-semibold px-3 py-1 rounded-full ${r.due ? 'bg-amber-500/15 text-amber-700' : 'bg-slate-500/10 text-on-surface-variant'}`} onClick={() => post(r)}>{r.due ? 'Due – record now' : 'Record now'}</button> : '—'}</td>
                <td className="p-3 text-right whitespace-nowrap">
                  <button className="text-xs font-semibold text-primary px-2" onClick={() => setEdit(r)}>Edit</button>
                  <button className="text-xs font-semibold text-red-600 px-2" onClick={async () => { if (window.confirm('Remove this monthly bill? Past entries stay.')) { await api.delete(`/expenses/recurring/${r.id}`); load(); } }}>Remove</button>
                </td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-on-surface-muted">No monthly bills yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title={edit.id ? 'Edit monthly bill' : 'Add monthly bill'} onClose={() => setEdit(null)}>
          <div className="space-y-4">
            <div><label className="input-label">Name</label><input className="input-field" value={edit.name || ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Shop rent" /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="input-label">Category</label><select className="input-field" value={edit.category || ''} onChange={(e) => setEdit({ ...edit, category: e.target.value })}><option value="">Choose…</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></div>
              <div><label className="input-label">Amount</label><input type="number" className="input-field" value={edit.amount || ''} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /></div>
              <div><label className="input-label">Day of month</label><input type="number" min={1} max={28} className="input-field" value={edit.day_of_month || 1} onChange={(e) => setEdit({ ...edit, day_of_month: Number(e.target.value) })} /></div>
              <div><label className="input-label">Paid by</label><select className="input-field" value={edit.payment_mode} onChange={(e) => setEdit({ ...edit, payment_mode: e.target.value })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            </div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!edit.is_active} onChange={(e) => setEdit({ ...edit, is_active: e.target.checked ? 1 : 0 })} />Active</label>
            <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

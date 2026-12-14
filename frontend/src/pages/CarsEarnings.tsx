// Cars & Earnings: cars received and delivered by type of work (wash, detailing, PPF...), what was
// billed and collected (by payment mode), dues, a day-by-day view and the list of cars.
// Home page of the accountant login; admins and roles with Reports access see it too.
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { downloadExcel } from '../utils/download';
import { getLocalDateString } from '../utils/format';
import { useChartColors } from '../utils/chartColors';

interface TypeRow { key: string; label: string; cars_in: number; cars_out: number; billed: number; collected: number }
interface ModeRow { key: string; label: string; cars: number; counter: number; total: number }
interface DayRow { date: string; cars_in: number; cars_out: number; billed: number; collected: number }
interface CarRow {
  ref: string; job_card_id: number | null; reg_no: string | null; car: string | null; customer: string | null; status: string;
  types: string; received: string | null; delivered: string | null; bill_no: string | null; bill_kind: string | null;
  billed: number | null; paid_in_range: number; due: number | null; job_value: number;
}
interface Report {
  from: string; to: string;
  summary: { cars_in: number; cars_out: number; bills: number; billed: number; avg_bill: number; collected_cars: number; counter_sales: number; collected: number; discounts: number; due: number; bills_due: number; in_workshop: number };
  types: TypeRow[]; modes: ModeRow[]; days: DayRow[]; cars: CarRow[];
}

type Preset = 'today' | 'yesterday' | 'week' | 'month' | 'last_month' | 'custom';
const PRESETS: [Preset, string][] = [['today', 'Today'], ['yesterday', 'Yesterday'], ['week', 'This week'], ['month', 'This month'], ['last_month', 'Last month'], ['custom', 'Pick dates']];

function rangeFor(p: Preset): [string, string] {
  const now = new Date();
  const d = (y: number, m: number, day: number) => getLocalDateString(new Date(y, m, day));
  const y = now.getFullYear(), m = now.getMonth(), day = now.getDate();
  switch (p) {
    case 'yesterday': return [d(y, m, day - 1), d(y, m, day - 1)];
    case 'week': { const back = (now.getDay() + 6) % 7; return [d(y, m, day - back), d(y, m, day)]; } // Monday to today
    case 'month': return [d(y, m, 1), d(y, m, day)];
    case 'last_month': return [d(y, m - 1, 1), d(y, m, 0)];
    default: return [d(y, m, day), d(y, m, day)];
  }
}

const rs = (v: number | null | undefined) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`;
const short = (v: number) => (Math.abs(v) >= 100000 ? `${(v / 100000).toFixed(1)}L` : Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
const dmy = (s: string | null) => (s ? s.split('-').reverse().join('-') : '');
const STATUS: Record<string, string> = { estimation: 'Estimate', wip: 'In work', ready: 'Ready', delivered: 'Delivered', invoiced: 'Delivered', cancelled: 'Cancelled', billed: 'Walk-in bill' };

export default function CarsEarnings() {
  const [preset, setPreset] = useState<Preset>('today');
  const [[from, to], setRange] = useState<[string, string]>(rangeFor('today'));
  const [data, setData] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [loadedFor, setLoadedFor] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const c = useChartColors();

  const key = `${from}|${to}`;
  const loading = loadedFor !== key;
  useEffect(() => {
    let live = true;
    api.get('/reports/cars-earnings', { params: { from, to } })
      .then((r) => { if (live) { setData(r.data); setError(''); } })
      .catch((e) => { if (live) { setData(null); setError(e.response?.data?.error || 'Could not load the report'); } })
      .finally(() => { if (live) setLoadedFor(`${from}|${to}`); });
    return () => { live = false; };
  }, [from, to]);

  const pick = (p: Preset) => { setPreset(p); if (p !== 'custom') setRange(rangeFor(p)); };
  const oneDay = from === to;
  const title = oneDay ? dmy(from) : `${dmy(from)} to ${dmy(to)}`;

  const cars = useMemo(() => {
    const q = search.trim().toLowerCase();
    const label = data?.types.find((t) => t.key === typeFilter)?.label;
    return (data?.cars || []).filter((car) => (!label || car.types.split(', ').includes(label))
      && (!q || [car.ref, car.reg_no, car.car, car.customer, car.bill_no].some((v) => String(v || '').toLowerCase().includes(q))));
  }, [data, typeFilter, search]);

  const download = async () => {
    try {
      await downloadExcel(api, '/reports/cars-earnings', `Cars_Earnings_${from}${oneDay ? '' : `_to_${to}`}.xlsx`, { from, to, format: 'xlsx' });
    } catch (e) { showToast(e instanceof Error ? e.message : 'Download failed', 'error'); }
  };

  const s = data?.summary;
  const types = (data?.types || []).filter((t) => t.key !== 'other' || t.cars_in || t.cars_out || t.billed || t.collected);
  const maxBilled = Math.max(1, ...types.map((t) => t.billed));
  const modes = (data?.modes || []).filter((m) => m.key !== 'other' || m.total);
  const activeDays = (data?.days || []).filter((d) => d.cars_in || d.cars_out || d.billed || d.collected);

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto space-y-6">
      <style>{`@media print { .no-print { display: none !important; } body { background: white !important; } .glass-card-solid { box-shadow: none !important; border: 1px solid #ddd !important; break-inside: avoid; } }`}</style>

      <header className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Cars &amp; Earnings</h1>
          <p className="text-sm text-on-surface-variant">{title} · cars in and out by type of work, money billed and collected</p>
        </div>
        <div className="no-print flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1 rounded-xl bg-surface-muted p-1" role="group" aria-label="Date range">
            {PRESETS.map(([k, l]) => (
              <button key={k} type="button" onClick={() => pick(k)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${preset === k ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface'}`}>{l}</button>
            ))}
          </div>
          {preset === 'custom' && (
            <div className="flex items-center gap-2">
              <input type="date" aria-label="From" className="input-field w-auto py-1.5 text-sm" value={from} max={to}
                onChange={(e) => e.target.value && setRange([e.target.value, e.target.value > to ? e.target.value : to])} />
              <span className="text-xs text-on-surface-muted">to</span>
              <input type="date" aria-label="To" className="input-field w-auto py-1.5 text-sm" value={to} min={from}
                onChange={(e) => e.target.value && setRange([e.target.value < from ? e.target.value : from, e.target.value])} />
            </div>
          )}
          <button type="button" className="btn-secondary text-sm flex items-center gap-1" onClick={download} disabled={!data}>
            <span className="material-symbols-outlined text-base">download</span>Excel
          </button>
          <button type="button" className="btn-secondary text-sm flex items-center gap-1" onClick={() => window.print()} disabled={!data}>
            <span className="material-symbols-outlined text-base">print</span>Print
          </button>
        </div>
      </header>

      {loading && !data && (
        <div className="flex justify-center py-24"><div className="w-9 h-9 border-4 border-primary border-t-transparent rounded-full animate-spin" /></div>
      )}
      {error && <div className="glass-card-solid p-6 text-sm text-red-600">{error}</div>}

      {data && s && (
        <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60' : ''}`}>
          {/* Headline numbers */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {([
              ['Cars received', String(s.cars_in), `${s.in_workshop} in the workshop now`],
              ['Cars delivered', String(s.cars_out), `${s.bills} bill${s.bills === 1 ? '' : 's'} made · average ${rs(s.avg_bill)}`],
              ['Billed', rs(s.billed), s.discounts ? `after ${rs(s.discounts)} discount given` : 'GST, non-GST and estimate bills'],
              ['Collected', rs(s.collected), `${rs(s.collected_cars)} from cars · ${rs(s.counter_sales)} counter sales`],
            ] as const).map(([l, v, sub]) => (
              <div key={l} className="glass-card-solid p-4">
                <p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p>
                <p className="text-2xl font-extrabold text-on-surface tabular-nums">{v}</p>
                <p className="text-xs text-on-surface-muted">{sub}</p>
              </div>
            ))}
          </div>
          {s.due > 0 && (
            <div className="glass-card-solid p-4 flex flex-wrap items-center gap-2 text-sm">
              <span className="material-symbols-outlined text-amber-600" aria-hidden>warning</span>
              <span className="text-on-surface"><b className="tabular-nums">{rs(s.due)}</b> still to collect on {s.bills_due} bill{s.bills_due === 1 ? '' : 's'} made in this period.</span>
              <Link to="/customer-payments" className="no-print text-primary font-bold hover:underline ml-auto">Record a payment</Link>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
            {/* By type of work */}
            <section className="glass-card-solid xl:col-span-3 overflow-x-auto">
              <div className="p-4 pb-2">
                <h2 className="font-bold text-on-surface">By type of work</h2>
                <p className="text-xs text-on-surface-muted">A car with two types of work counts under both; its money is split by the price of each service.</p>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-on-surface-muted border-b border-black/5 dark:border-white/10">
                    <th className="p-2.5 text-left">Type of work</th><th className="p-2.5 text-right">Cars in</th><th className="p-2.5 text-right">Delivered</th>
                    <th className="p-2.5 text-right">Billed</th><th className="p-2.5 w-28 hidden sm:table-cell"><span className="sr-only">Share</span></th><th className="p-2.5 text-right">Collected</th>
                  </tr>
                </thead>
                <tbody>
                  {types.map((t) => (
                    <tr key={t.key} className="border-b border-black/5 dark:border-white/5">
                      <td className="p-2.5">
                        <button type="button" onClick={() => setTypeFilter(typeFilter === t.key ? '' : t.key)} title="Show these cars below"
                          className={`font-semibold text-left hover:text-primary ${typeFilter === t.key ? 'text-primary' : 'text-on-surface'}`}>{t.label}</button>
                      </td>
                      <td className="p-2.5 text-right tabular-nums text-on-surface">{t.cars_in || ''}</td>
                      <td className="p-2.5 text-right tabular-nums text-on-surface">{t.cars_out || ''}</td>
                      <td className="p-2.5 text-right tabular-nums font-bold text-on-surface">{t.billed ? rs(t.billed) : ''}</td>
                      <td className="p-2.5 hidden sm:table-cell">
                        {t.billed > 0 && <div className="h-2 rounded-full" style={{ width: `${Math.max(4, (t.billed / maxBilled) * 100)}%`, background: c.thisYear }} />}
                      </td>
                      <td className="p-2.5 text-right tabular-nums text-on-surface-variant">{t.collected ? rs(t.collected) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>

            {/* By payment mode */}
            <section className="glass-card-solid xl:col-span-2 overflow-x-auto">
              <div className="p-4 pb-2">
                <h2 className="font-bold text-on-surface">Money received by mode</h2>
                <p className="text-xs text-on-surface-muted">Payments and advances on cars, plus product and parts sold at the counter.</p>
              </div>
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-xs text-on-surface-muted border-b border-black/5 dark:border-white/10">
                    <th className="p-2.5 text-left">Mode</th><th className="p-2.5 text-right">From cars</th><th className="p-2.5 text-right">Counter</th><th className="p-2.5 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {modes.map((m) => (
                    <tr key={m.key} className="border-b border-black/5 dark:border-white/5">
                      <td className="p-2.5 font-semibold text-on-surface">{m.label}</td>
                      <td className="p-2.5 text-right tabular-nums text-on-surface-variant">{m.cars ? rs(m.cars) : ''}</td>
                      <td className="p-2.5 text-right tabular-nums text-on-surface-variant">{m.counter ? rs(m.counter) : ''}</td>
                      <td className="p-2.5 text-right tabular-nums font-bold text-on-surface">{m.total ? rs(m.total) : ''}</td>
                    </tr>
                  ))}
                  <tr className="font-bold border-t-2 border-black/10 dark:border-white/10">
                    <td className="p-2.5 text-on-surface">Total</td>
                    <td className="p-2.5 text-right tabular-nums">{rs(s.collected_cars)}</td>
                    <td className="p-2.5 text-right tabular-nums">{rs(s.counter_sales)}</td>
                    <td className="p-2.5 text-right tabular-nums">{rs(s.collected)}</td>
                  </tr>
                </tbody>
              </table>
            </section>
          </div>

          {/* Day by day (ranges only) */}
          {!oneDay && (
            <section className="glass-card-solid p-4 space-y-3">
              <h2 className="font-bold text-on-surface">Money collected each day</h2>
              <div className="h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.days.map((d) => ({ ...d, name: d.date.slice(8) + '/' + d.date.slice(5, 7) }))} barCategoryGap="20%">
                    <CartesianGrid vertical={false} stroke={c.grid} />
                    <XAxis dataKey="name" tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={8} />
                    <YAxis tickFormatter={short} tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} width={44} />
                    <Tooltip formatter={(v) => [rs(Number(v)), 'Collected']} labelFormatter={(_, p) => dmy(String(p?.[0]?.payload?.date || ''))} cursor={{ fill: c.grid }}
                      contentStyle={{ background: c.tooltipBg, border: 'none', borderRadius: 10, color: c.tooltipText, fontSize: 12, boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }} />
                    <Bar dataKey="collected" fill={c.thisYear} radius={[4, 4, 0, 0]} maxBarSize={22} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-on-surface-muted border-b border-black/5 dark:border-white/10">
                      <th className="p-2 text-left">Date</th><th className="p-2 text-right">Cars in</th><th className="p-2 text-right">Delivered</th><th className="p-2 text-right">Billed</th><th className="p-2 text-right">Collected</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activeDays.map((d) => (
                      <tr key={d.date} className="border-b border-black/5 dark:border-white/5">
                        <td className="p-2 text-on-surface">{dmy(d.date)}</td>
                        <td className="p-2 text-right tabular-nums">{d.cars_in || ''}</td>
                        <td className="p-2 text-right tabular-nums">{d.cars_out || ''}</td>
                        <td className="p-2 text-right tabular-nums">{d.billed ? rs(d.billed) : ''}</td>
                        <td className="p-2 text-right tabular-nums font-semibold text-on-surface">{d.collected ? rs(d.collected) : ''}</td>
                      </tr>
                    ))}
                    {!activeDays.length && <tr><td colSpan={5} className="p-4 text-center text-on-surface-muted">Nothing in this period.</td></tr>}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Car list */}
          <section className="glass-card-solid overflow-hidden">
            <div className="p-4 flex flex-wrap items-center gap-3">
              <div className="mr-auto">
                <h2 className="font-bold text-on-surface">Cars <span className="text-on-surface-muted font-normal">({cars.length})</span></h2>
                <p className="text-xs text-on-surface-muted">Every car received, delivered, billed or paid for in this period.</p>
              </div>
              {typeFilter && (
                <button type="button" className="no-print text-xs font-bold px-2.5 py-1 rounded-full bg-primary/10 text-primary flex items-center gap-1" onClick={() => setTypeFilter('')}>
                  {data.types.find((t) => t.key === typeFilter)?.label}<span className="material-symbols-outlined text-sm" aria-label="Clear">close</span>
                </button>
              )}
              <input className="no-print input-field w-full sm:w-64 py-1.5 text-sm" placeholder="Search vehicle no, customer, bill no" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-on-surface-muted border-y border-black/5 dark:border-white/10">
                    <th className="p-2.5 text-left">Job / bill</th><th className="p-2.5 text-left">Vehicle</th><th className="p-2.5 text-left">Customer</th><th className="p-2.5 text-left">Type of work</th>
                    <th className="p-2.5 text-left">Status</th><th className="p-2.5 text-left">Received</th><th className="p-2.5 text-left">Delivered</th>
                    <th className="p-2.5 text-right">Bill</th><th className="p-2.5 text-right">Paid in period</th><th className="p-2.5 text-right">Due</th>
                  </tr>
                </thead>
                <tbody>
                  {cars.map((car) => (
                    <tr key={`${car.job_card_id ? 'j' : 'e'}${car.ref}`} className="border-b border-black/5 dark:border-white/5 align-top">
                      <td className="p-2.5 font-semibold whitespace-nowrap">
                        {car.job_card_id ? <Link className="text-primary hover:underline" to={`/print/${car.job_card_id}`}>{car.ref}</Link> : <span className="text-on-surface">{car.ref}</span>}
                      </td>
                      <td className="p-2.5 text-on-surface whitespace-nowrap">{car.reg_no}<div className="text-on-surface-muted">{car.car}</div></td>
                      <td className="p-2.5 text-on-surface">{car.customer}</td>
                      <td className="p-2.5 text-on-surface-variant">{car.types}</td>
                      <td className="p-2.5 text-on-surface-variant whitespace-nowrap">{STATUS[car.status] || car.status}</td>
                      <td className="p-2.5 whitespace-nowrap">{dmy(car.received)}</td>
                      <td className="p-2.5 whitespace-nowrap">{dmy(car.delivered)}</td>
                      <td className="p-2.5 text-right tabular-nums whitespace-nowrap">
                        {car.billed !== null ? <>{rs(car.billed)}<div className="text-on-surface-muted">{car.bill_no}</div></> : <span className="text-on-surface-muted" title="Value of the job so far">{car.job_value ? `(${rs(car.job_value)})` : ''}</span>}
                      </td>
                      <td className="p-2.5 text-right tabular-nums">{car.paid_in_range ? rs(car.paid_in_range) : ''}</td>
                      <td className={`p-2.5 text-right tabular-nums font-semibold ${car.due ? 'text-red-600' : 'text-on-surface-muted'}`}>{car.due === null ? '' : car.due ? rs(car.due) : 'Paid'}</td>
                    </tr>
                  ))}
                  {!cars.length && <tr><td colSpan={10} className="p-6 text-center text-on-surface-muted">No cars in this period.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="p-3 text-[11px] text-on-surface-muted">Bill in brackets: value of a job not billed in this period. Due counts only bills made in this period.</p>
          </section>
        </div>
      )}
    </AnimatedPage>
  );
}

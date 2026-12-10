// Monthly turnover for a year, compared with the year before, with what came in and went out.
import { useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import api from '../api/axios';
import { useChartColors } from '../utils/chartColors';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const rs = (v: number) => `₹${Math.round(v || 0).toLocaleString('en-IN')}`;
const short = (v: number) => (Math.abs(v) >= 100000 ? `${(v / 100000).toFixed(1)}L` : Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
interface Row { month: string; gst_sales: number; gst_tax: number; non_gst_sales: number; product_sales: number; discounts: number; other_income: number; bills: number; collected: number; expenses: number; salaries: number; turnover: number; turnover_ex_gst: number; total_out: number; profit: number }
interface Data { year: number; months: Row[]; last_year: Row[]; totals: Omit<Row, 'month'>; last_year_totals: Omit<Row, 'month'>; avg_monthly_turnover: number; best_month: string | null }

export default function TurnoverSection() {
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [d, setD] = useState<Data | null>(null);
  const c = useChartColors();
  useEffect(() => { api.get('/accounts/turnover', { params: { year } }).then((r) => setD(r.data)).catch(() => setD(null)); }, [year]);
  if (!d) return null;
  const chart = d.months.map((m, i) => ({ name: MONTHS[i], [String(year)]: m.turnover, [String(year - 1)]: d.last_year[i].turnover }));
  const t = d.totals;
  const lt = d.last_year_totals;
  const growth = lt.turnover > 0 ? Math.round(((t.turnover - lt.turnover) / lt.turnover) * 100) : null;
  const cols: [keyof Row, string][] = [['gst_sales', 'GST bills'], ['gst_tax', 'GST in it'], ['non_gst_sales', 'Non-GST bills'], ['product_sales', 'Product & parts'], ['discounts', 'Discounts'], ['turnover', 'Turnover'], ['collected', 'Collected'], ['other_income', 'Other income'], ['expenses', 'Expenses'], ['salaries', 'Salaries'], ['profit', 'Profit']];
  const exportCsv = () => {
    const rows = [['Month', ...cols.map(([, l]) => l)], ...d.months.map((m, i) => [MONTHS[i], ...cols.map(([k]) => m[k])]), [`Total ${year}`, ...cols.map(([k]) => (t as Record<string, number>)[k])]];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.map((r) => r.join(',')).join('\n')], { type: 'text/csv' }));
    a.download = `turnover-${year}.csv`;
    a.click();
  };
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-xl font-extrabold text-on-surface font-headline">Monthly turnover</h3>
          <p className="text-xs text-on-surface-variant">Bills raised each month (GST, non-GST, product and parts sales) after discounts.</p>
        </div>
        <div className="flex gap-2">
          <select className="input-field w-auto" value={year} onChange={(e) => setYear(Number(e.target.value))}>{Array.from({ length: 5 }, (_, i) => thisYear - i).map((y) => <option key={y}>{y}</option>)}</select>
          <button className="btn-secondary text-sm" onClick={exportCsv}>Download CSV</button>
        </div>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[[`Turnover ${year}`, rs(t.turnover), growth === null ? '' : `${growth >= 0 ? '+' : ''}${growth}% vs ${year - 1}`], ['Average a month', rs(d.avg_monthly_turnover), d.best_month ? `best: ${MONTHS[Number(d.best_month.slice(5)) - 1]}` : ''], ['Collected', rs(t.collected), ''], ['Profit (turnover − expenses − salaries)', rs(t.profit), '']].map(([l, v, s]) => (
          <div key={l} className="glass-card-solid p-4"><p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p><p className="text-2xl font-extrabold text-on-surface tabular-nums">{v}</p><p className="text-xs text-on-surface-muted h-4">{s}</p></div>
        ))}
      </div>
      <div className="glass-card-solid p-4">
        <h4 className="font-bold text-on-surface mb-3">Turnover by month, {year} and {year - 1}</h4>
        <div className="h-72">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chart} barGap={2} barCategoryGap="22%">
              <CartesianGrid vertical={false} stroke={c.grid} />
              <XAxis dataKey="name" tick={{ fill: c.axis, fontSize: 12 }} axisLine={false} tickLine={false} />
              <YAxis tickFormatter={short} tick={{ fill: c.axis, fontSize: 11 }} axisLine={false} tickLine={false} width={48} />
              <Tooltip formatter={(v) => rs(Number(v))} cursor={{ fill: c.grid }} contentStyle={{ background: c.tooltipBg, border: 'none', borderRadius: 10, color: c.tooltipText, fontSize: 12, boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }} />
              <Legend wrapperStyle={{ fontSize: 12, color: c.axis }} iconType="circle" />
              <Bar dataKey={String(year - 1)} fill={c.lastYear} radius={[4, 4, 0, 0]} maxBarSize={18} />
              <Bar dataKey={String(year)} fill={c.thisYear} radius={[4, 4, 0, 0]} maxBarSize={18} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-xs">
          <thead><tr className="text-on-surface-muted border-b border-black/5 dark:border-white/10"><th className="p-2.5 text-left">Month</th>{cols.map(([, l]) => <th key={l} className="p-2.5 text-right whitespace-nowrap">{l}</th>)}</tr></thead>
          <tbody>
            {d.months.map((m, i) => (
              <tr key={m.month} className="border-b border-black/5 dark:border-white/5">
                <td className="p-2.5 font-semibold text-on-surface">{MONTHS[i]}</td>
                {cols.map(([k]) => <td key={k} className={`p-2.5 text-right tabular-nums ${k === 'turnover' ? 'font-bold text-on-surface' : k === 'profit' && m.profit < 0 ? 'text-red-600' : 'text-on-surface-variant'}`}>{m[k] ? rs(m[k] as number) : ''}</td>)}
              </tr>
            ))}
            <tr className="font-bold border-t-2 border-black/10 dark:border-white/10">
              <td className="p-2.5 text-on-surface">Total {year}</td>
              {cols.map(([k]) => <td key={k} className="p-2.5 text-right tabular-nums">{rs((t as Record<string, number>)[k])}</td>)}
            </tr>
            <tr className="text-on-surface-muted">
              <td className="p-2.5">Total {year - 1}</td>
              {cols.map(([k]) => <td key={k} className="p-2.5 text-right tabular-nums">{rs((lt as Record<string, number>)[k])}</td>)}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

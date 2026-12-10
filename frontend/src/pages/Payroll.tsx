// Payroll: monthly salary run from attendance (draft → lock → pay), advances and their
// recovery, each person's salary structure, and the payroll rules.
import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';

type Tab = 'run' | 'advances' | 'structure' | 'rules' | 'history';
const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const rs = (v: number | string | null | undefined) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;
const n = (v: unknown) => Number(v || 0);
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque']];
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

interface Item {
  id: number; staff_id: number; staff_name: string; staff_code: string; role: string; mobile_no: string | null; pay_type: string;
  monthly_salary: string; day_rate: string; days_in_month: number; present: string; half_days: string; absent: string; leave_days: string; paid_leave: string;
  weekoffs: string; holidays: string; extra_days: string; late_count: number; late_cut_days: string; lop_days: string; payable_days: string; ot_hours: string;
  earned: string; allowance: string; ot_amount: string; bonus: string; fixed_deduction: string; other_deduction: string; advance_recovery: string; advance_override: number;
  gross: string; net_pay: string; paid_amount: string; paid_at: string | null; payment_mode: string | null; note: string | null;
  details: { basis: number; not_employed: number; pending: number; unpaid_leave: number; advance_balance: number; allocation: { advance_id: number; amount: number }[]; unpaid_days: { date: string; days: number; why: string }[] };
}
interface Run { month: string; run: { id: number; status: 'draft' | 'locked'; locked_at: string | null } | null; items: Item[]; totals: Record<string, number> | null }

export default function Payroll() {
  const [tab, setTab] = useState<Tab>('run');
  const tabs: [Tab, string, string][] = [
    ['run', 'Monthly payroll', 'payments'], ['advances', 'Advances', 'savings'], ['structure', 'Salary structure', 'badge'],
    ['rules', 'Rules', 'tune'], ['history', 'Payment history', 'history'],
  ];
  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <h1 className="text-2xl font-extrabold text-on-surface font-headline">Payroll</h1>
      <p className="text-sm text-on-surface-variant mb-5">Salary is worked out from attendance. Check it, lock the month, then pay. Advances are cut automatically.</p>
      <div className="flex gap-1 overflow-x-auto mb-5 border-b border-black/5 dark:border-white/10">
        {tabs.map(([k, l, i]) => (
          <button key={k} onClick={() => setTab(k)} className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px ${tab === k ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}>
            <span className="material-symbols-outlined text-[18px]">{i}</span>{l}
          </button>
        ))}
      </div>
      {tab === 'run' && <RunTab />}
      {tab === 'advances' && <AdvancesTab />}
      {tab === 'structure' && <StructureTab />}
      {tab === 'rules' && <RulesTab />}
      {tab === 'history' && <HistoryTab />}
    </AnimatedPage>
  );
}

// ───────── Monthly run ─────────
function RunTab() {
  const [month, setMonth] = useState(lastMonth());
  const [data, setData] = useState<Run | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(() => { api.get(`/payroll/runs/${month}`).then((r) => setData(r.data)).catch((e) => showToast(errMsg(e, 'Failed to load'), 'error')); }, [month]);
  useEffect(() => { load(); }, [load]);
  const call = async (path: string, ok: string) => {
    setBusy(true);
    try { const r = await api.post(path, {}); setData(r.data); showToast(ok); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } finally { setBusy(false); }
  };
  const status = data?.run?.status;
  const t = data?.totals;
  const item = data?.items.find((i) => i.id === open) || null;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <input type="month" className="input-field w-auto" value={month} max={today().slice(0, 7)} onChange={(e) => setMonth(e.target.value)} />
        {status && <span className={`text-xs font-bold uppercase tracking-wider px-2.5 py-1 rounded-full ${status === 'locked' ? 'bg-green-500/15 text-green-700' : 'bg-amber-500/15 text-amber-700'}`}>{status === 'locked' ? 'Locked' : 'Draft'}</span>}
        <div className="flex-1" />
        {status !== 'locked' && <button className="btn-primary" disabled={busy} onClick={() => call(`/payroll/runs/${month}/calculate`, 'Payroll worked out from attendance')}>{data?.run ? 'Recalculate' : 'Run payroll for this month'}</button>}
        {status === 'draft' && <button className="btn-secondary" disabled={busy} onClick={() => { if (window.confirm('Lock this month? Numbers stop changing and you can start paying.')) call(`/payroll/runs/${month}/lock`, 'Month locked'); }}>Lock month</button>}
        {status === 'locked' && n(t?.paid) === 0 && <button className="btn-secondary" disabled={busy} onClick={() => call(`/payroll/runs/${month}/unlock`, 'Unlocked')}>Unlock</button>}
      </div>
      {t && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-5">
          {[['Staff', String(t.staff)], ['Gross', rs(t.gross)], ['Advance cut', rs(t.advance_recovery)], ['Net to pay', rs(t.net_pay)], ['Still to pay', rs(t.due)]].map(([l, v]) => (
            <div key={l} className="glass-card-solid p-3"><p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p><p className="text-xl font-extrabold text-on-surface">{v}</p></div>
          ))}
        </div>
      )}
      {!data ? <p className="text-on-surface-muted">Loading…</p> : !data.run ? (
        <div className="glass-card-solid p-8 text-center text-on-surface-variant">No payroll for this month yet. Mark attendance first, then press “Run payroll for this month”.</div>
      ) : (
        <div className="glass-card-solid overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Staff</th><th className="p-3 text-right">Salary</th><th className="p-3 text-right">Days paid</th><th className="p-3 text-right">Unpaid days</th>
                <th className="p-3 text-right">Earned</th><th className="p-3 text-right">Extra</th><th className="p-3 text-right">Cuts</th><th className="p-3 text-right">Advance</th>
                <th className="p-3 text-right">Net pay</th><th className="p-3">Paid</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((i) => {
                const due = n(i.net_pay) - n(i.paid_amount);
                return (
                  <tr key={i.id} onClick={() => setOpen(i.id)} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover cursor-pointer">
                    <td className="p-3"><p className="font-semibold text-on-surface">{i.staff_name}</p><p className="text-xs text-on-surface-muted">{i.pay_type === 'daily' ? `Daily ${rs(i.day_rate)}` : i.role || i.staff_code}</p></td>
                    <td className="p-3 text-right tabular-nums">{i.pay_type === 'daily' ? '—' : rs(i.monthly_salary)}</td>
                    <td className="p-3 text-right tabular-nums">{n(i.payable_days)} / {i.days_in_month}</td>
                    <td className={`p-3 text-right tabular-nums ${n(i.lop_days) > 0 ? 'text-red-600 font-semibold' : 'text-on-surface-muted'}`}>{n(i.lop_days)}</td>
                    <td className="p-3 text-right tabular-nums">{rs(i.earned)}</td>
                    <td className="p-3 text-right tabular-nums text-green-700">{n(i.allowance) + n(i.ot_amount) + n(i.bonus) ? `+${rs(n(i.allowance) + n(i.ot_amount) + n(i.bonus))}` : '—'}</td>
                    <td className="p-3 text-right tabular-nums text-red-600">{n(i.fixed_deduction) + n(i.other_deduction) ? `−${rs(n(i.fixed_deduction) + n(i.other_deduction))}` : '—'}</td>
                    <td className="p-3 text-right tabular-nums text-red-600">{n(i.advance_recovery) ? `−${rs(i.advance_recovery)}` : '—'}</td>
                    <td className="p-3 text-right tabular-nums font-bold text-on-surface">{rs(i.net_pay)}</td>
                    <td className="p-3">{i.paid_at ? (due > 0.5 ? <span className="text-xs font-semibold text-amber-600">{rs(i.paid_amount)} paid</span> : <span className="text-xs font-semibold text-green-600">Paid</span>) : <span className="text-xs text-on-surface-muted">Not paid</span>}</td>
                  </tr>
                );
              })}
              {data.items.length === 0 && <tr><td colSpan={10} className="p-6 text-center text-on-surface-muted">No staff with a salary. Set salaries in “Salary structure”.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {item && data?.run && <ItemModal item={item} month={month} locked={data.run.status === 'locked'} onClose={() => setOpen(null)} onChange={setData} />}
    </div>
  );
}

function ItemModal({ item: i, month, locked, onClose, onChange }: { item: Item; month: string; locked: boolean; onClose: () => void; onChange: (r: Run) => void }) {
  const [bonus, setBonus] = useState(String(n(i.bonus) || ''));
  const [other, setOther] = useState(String(n(i.other_deduction) || ''));
  const [adv, setAdv] = useState(i.advance_override ? String(n(i.advance_recovery)) : '');
  const [note, setNote] = useState(i.note || '');
  const [mode, setMode] = useState('cash');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today());
  const [busy, setBusy] = useState(false);
  const due = Math.round((n(i.net_pay) - n(i.paid_amount)) * 100) / 100;
  const paid = n(i.paid_amount) > 0 || !!i.paid_at;

  const saveAdj = async () => {
    setBusy(true);
    try {
      const r = await api.put(`/payroll/items/${i.id}`, { bonus: Number(bonus || 0), other_deduction: Number(other || 0), advance_recovery: adv === '' ? null : Number(adv), note });
      onChange(r.data); showToast('Updated');
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } finally { setBusy(false); }
  };
  const pay = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/payroll/items/${i.id}/pay`, { payment_mode: mode, amount: amount === '' ? undefined : Number(amount), payment_date: date });
      onChange(r.data); showToast('Payment saved in cash book and staff ledger'); setAmount('');
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } finally { setBusy(false); }
  };
  const sendWa = async () => {
    try {
      const r = await api.post(`/payroll/items/${i.id}/send`, {});
      if (r.data.success) showToast('Payslip sent on WhatsApp');
      else if (r.data.fallbackUrl) window.open(r.data.fallbackUrl, '_blank');
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const print = async () => {
    try {
      const r = await api.get(`/payroll/items/${i.id}/payslip`);
      const p = r.data;
      const it: Item = p.item;
      const row = (l: string, v: string, b = false) => `<tr><td>${escapeHtml(l)}</td><td style="text-align:right${b ? ';font-weight:700' : ''}">${escapeHtml(v)}</td></tr>`;
      const w = window.open('', '_blank');
      if (!w) return;
      w.document.write(`<html><head><title>Payslip ${escapeHtml(p.staff.full_name)} ${escapeHtml(p.month_name)}</title>
        <style>body{font-family:Arial,sans-serif;max-width:640px;margin:24px auto;color:#111}h1{font-size:20px;margin:0}table{width:100%;border-collapse:collapse;margin-top:12px}td{padding:6px 4px;border-bottom:1px solid #eee;font-size:14px}.muted{color:#666;font-size:12px}</style></head><body>
        <h1>${escapeHtml(p.business.name)}</h1><div class="muted">${escapeHtml(p.business.address || '')} ${escapeHtml(p.business.phone || '')}</div>
        <h2 style="font-size:16px;margin-top:18px">Salary slip – ${escapeHtml(p.month_name)}</h2>
        <div>${escapeHtml(p.staff.full_name)} (${escapeHtml(p.staff.staff_code || '')}) ${escapeHtml(p.staff.role || '')}</div>
        <table>${row('Days in month', String(it.days_in_month))}${row('Present / half days', `${n(it.present)} / ${n(it.half_days)}`)}${row('Absent / leave', `${n(it.absent)} / ${n(it.leave_days)}`)}${row('Weekly offs / holidays', `${n(it.weekoffs)} / ${n(it.holidays)}`)}${row('Late marks', String(it.late_count))}${row('Unpaid days', String(n(it.lop_days)))}${row('Days paid', String(n(it.payable_days)))}</table>
        <table>${row(it.pay_type === 'daily' ? `Wages (${rs(it.day_rate)} a day)` : `Salary ${rs(it.monthly_salary)} – earned`, rs(it.earned))}${n(it.allowance) ? row('Allowance', rs(it.allowance)) : ''}${n(it.ot_amount) ? row(`Overtime (${n(it.ot_hours)} h)`, rs(it.ot_amount)) : ''}${n(it.bonus) ? row('Bonus', rs(it.bonus)) : ''}${row('Gross', rs(it.gross), true)}
        ${n(it.fixed_deduction) ? row('Fixed deduction', `−${rs(it.fixed_deduction)}`) : ''}${n(it.other_deduction) ? row('Other deduction', `−${rs(it.other_deduction)}`) : ''}${n(it.advance_recovery) ? row('Advance recovered', `−${rs(it.advance_recovery)}`) : ''}${row('Net pay', rs(it.net_pay), true)}${n(it.paid_amount) ? row(`Paid${it.paid_at ? ` on ${String(it.paid_at).slice(0, 10)}` : ''}`, rs(it.paid_amount)) : ''}</table>
        ${it.note ? `<p class="muted">Note: ${escapeHtml(it.note)}</p>` : ''}
        <p style="margin-top:48px;display:flex;justify-content:space-between"><span>Employee signature</span><span>Authorised signature</span></p>
        <script>window.onload=()=>window.print()</script></body></html>`);
      w.document.close();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };

  const line = (l: string, v: string, cls = '') => <div className="flex justify-between py-1.5 border-b border-black/5 dark:border-white/5"><span className="text-on-surface-variant">{l}</span><span className={`tabular-nums ${cls}`}>{v}</span></div>;
  return (
    <Modal title={`${i.staff_name} · ${month}`} onClose={onClose} maxWidth="max-w-3xl">
      <div className="grid md:grid-cols-2 gap-5 text-sm">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2">Days</p>
          {line('Present', String(n(i.present)))}
          {line('Half days', String(n(i.half_days)))}
          {line('Absent (incl. not marked)', String(n(i.absent)), n(i.absent) ? 'text-red-600' : '')}
          {line('Leave (paid)', `${n(i.leave_days)} (${n(i.paid_leave)})`)}
          {line('Weekly offs / holidays', `${n(i.weekoffs)} / ${n(i.holidays)}`)}
          {n(i.extra_days) > 0 && line('Worked on an off day', `+${n(i.extra_days)}`, 'text-green-600')}
          {line('Late marks', `${i.late_count}${n(i.late_cut_days) ? ` → ${n(i.late_cut_days)} day cut` : ''}`)}
          {line('Unpaid days', String(n(i.lop_days)), 'font-bold')}
          {line('Days paid', `${n(i.payable_days)} of ${i.days_in_month}`, 'font-bold')}
          {i.details?.pending > 0 && <p className="text-xs text-amber-600 mt-2">{i.details.pending} day(s) of this month are still to come and are counted as paid.</p>}
          {i.details?.unpaid_days?.length > 0 && (
            <details className="mt-2"><summary className="text-xs text-primary cursor-pointer">Which days were unpaid</summary>
              <p className="text-xs text-on-surface-variant mt-1">{i.details.unpaid_days.map((u) => `${u.date.slice(8)} (${u.why})`).join(', ')}</p></details>
          )}
        </div>
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2">Pay</p>
          {line(i.pay_type === 'daily' ? `Wages (${rs(i.day_rate)}/day)` : `Earned (${rs(i.day_rate)}/day)`, rs(i.earned))}
          {n(i.allowance) > 0 && line('Allowance', rs(i.allowance))}
          {n(i.ot_amount) > 0 && line(`Overtime ${n(i.ot_hours)} h`, rs(i.ot_amount))}
          {n(i.bonus) > 0 && line('Bonus', rs(i.bonus))}
          {line('Gross', rs(i.gross), 'font-semibold')}
          {n(i.fixed_deduction) > 0 && line('Fixed deduction', `−${rs(i.fixed_deduction)}`, 'text-red-600')}
          {n(i.other_deduction) > 0 && line('Other deduction', `−${rs(i.other_deduction)}`, 'text-red-600')}
          {line(`Advance cut (balance ${rs(i.details?.advance_balance)})`, `−${rs(i.advance_recovery)}`, 'text-red-600')}
          {line('Net pay', rs(i.net_pay), 'font-extrabold text-lg')}
          {n(i.paid_amount) > 0 && line('Paid so far', rs(i.paid_amount), 'text-green-600')}
        </div>
      </div>

      {!locked && !paid && (
        <div className="mt-5 p-4 rounded-xl border border-black/10 dark:border-white/10">
          <p className="text-sm font-semibold text-on-surface mb-3">Change this month only</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div><label className="input-label">Bonus</label><input type="number" min="0" className="input-field" value={bonus} onChange={(e) => setBonus(e.target.value)} /></div>
            <div><label className="input-label">Other deduction</label><input type="number" min="0" className="input-field" value={other} onChange={(e) => setOther(e.target.value)} /></div>
            <div><label className="input-label">Advance cut</label><input type="number" min="0" className="input-field" placeholder="automatic" value={adv} onChange={(e) => setAdv(e.target.value)} /></div>
            <div><label className="input-label">Note</label><input className="input-field" value={note} onChange={(e) => setNote(e.target.value)} /></div>
          </div>
          <div className="flex justify-end mt-3"><button className="btn-primary" disabled={busy} onClick={saveAdj}>Update</button></div>
        </div>
      )}
      {locked && due > 0.004 && (
        <div className="mt-5 p-4 rounded-xl border border-black/10 dark:border-white/10">
          <p className="text-sm font-semibold text-on-surface mb-3">Pay salary ({rs(due)} left)</p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
            <div><label className="input-label">Paid by</label><select className="input-field" value={mode} onChange={(e) => setMode(e.target.value)}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
            <div><label className="input-label">Amount</label><input type="number" className="input-field" placeholder={String(due)} value={amount} onChange={(e) => setAmount(e.target.value)} /></div>
            <div><label className="input-label">Date</label><input type="date" className="input-field" value={date} max={today()} onChange={(e) => setDate(e.target.value)} /></div>
            <button className="btn-primary" disabled={busy} onClick={pay}>{busy ? 'Saving…' : 'Pay'}</button>
          </div>
        </div>
      )}
      {locked && due <= 0.004 && !i.paid_at && (
        <div className="mt-5 flex items-center justify-between p-4 rounded-xl border border-black/10 dark:border-white/10">
          <p className="text-sm text-on-surface-variant">Nothing to pay (all taken by the advance cut). Settle it to record the advance cut.</p>
          <button className="btn-primary" disabled={busy} onClick={pay}>Settle</button>
        </div>
      )}
      {!locked && <p className="text-xs text-on-surface-muted mt-3">Lock the month to pay salaries.</p>}
      <div className="flex justify-end gap-2 mt-5">
        <button className="btn-secondary" onClick={print}>Print payslip</button>
        {i.mobile_no && <button className="btn-secondary" onClick={sendWa}>Send payslip on WhatsApp</button>}
      </div>
    </Modal>
  );
}

// ───────── Advances ─────────
interface Advance { id: number; staff_id: number; staff_name: string; amount: string; recovered: string; balance: string; given_date: string; payment_mode: string; recovery: string; installment: string; status: string; is_opening: number; note: string | null; recoveries: { month: string; amount: string }[] }
interface StaffLite { id: number; full_name: string; is_active: number }
function AdvancesTab() {
  const [list, setList] = useState<Advance[]>([]);
  const [legacy, setLegacy] = useState<{ staff_id: number; name: string; old_balance: number; carried: boolean }[]>([]);
  const [staff, setStaff] = useState<StaffLite[]>([]);
  const [add, setAdd] = useState<{ opening?: boolean; staff_id?: number; amount?: number } | null>(null);
  const [show, setShow] = useState<'open' | 'all'>('open');
  const load = useCallback(() => {
    api.get('/payroll/advances', { params: show === 'open' ? { status: 'open' } : {} }).then((r) => setList(r.data)).catch(() => showToast('Failed to load', 'error'));
    api.get('/payroll/advances/legacy').then((r) => setLegacy(r.data)).catch(() => {});
  }, [show]);
  useEffect(() => { load(); api.get('/payroll/structure').then((r) => setStaff(r.data)).catch(() => {}); }, [load]);
  const remove = async (a: Advance) => {
    if (!window.confirm('Delete this advance? Its cash book entry is removed too.')) return;
    try { await api.delete(`/payroll/advances/${a.id}`); showToast('Deleted'); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const close = async (a: Advance) => {
    if (!window.confirm('Mark this advance as settled? The rest will not be cut from salary.')) return;
    try { await api.put(`/payroll/advances/${a.id}`, { status: 'closed' }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const total = list.filter((a) => a.status === 'open').reduce((s, a) => s + n(a.balance), 0);
  const toCarry = legacy.filter((l) => !l.carried && l.old_balance > 0);
  return (
    <div>
      {toCarry.length > 0 && (
        <div className="glass-card-solid p-4 mb-4 border-l-4 border-amber-500">
          <p className="font-semibold text-on-surface mb-1">Advance balances from the old Salary page</p>
          <p className="text-xs text-on-surface-muted mb-3">Bring each one in once, so it is cut from future salaries. Check the amount first (Staff Ledger has the details).</p>
          {toCarry.map((l) => (
            <div key={l.staff_id} className="flex items-center gap-3 py-1.5 text-sm">
              <span className="flex-1 text-on-surface">{l.name}</span><span className="tabular-nums font-semibold">{rs(l.old_balance)}</span>
              <button className="btn-secondary text-xs px-3 py-1" onClick={() => setAdd({ opening: true, staff_id: l.staff_id, amount: l.old_balance })}>Bring in</button>
            </div>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <select className="input-field w-auto" value={show} onChange={(e) => setShow(e.target.value as 'open' | 'all')}><option value="open">Still to recover</option><option value="all">All advances</option></select>
        <span className="text-sm text-on-surface-variant">Total still to recover: <b className="text-on-surface">{rs(total)}</b></span>
        <div className="flex-1" />
        <button className="btn-secondary" onClick={() => setAdd({ opening: true })}>Add old balance</button>
        <button className="btn-primary" onClick={() => setAdd({})}>Give advance</button>
      </div>
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-3">Staff</th><th className="p-3">Given</th><th className="p-3 text-right">Amount</th><th className="p-3">How it is cut</th><th className="p-3 text-right">Recovered</th><th className="p-3 text-right">Balance</th><th className="p-3">Status</th><th className="p-3" />
          </tr></thead>
          <tbody>
            {list.map((a) => (
              <tr key={a.id} className="border-b border-black/5 dark:border-white/5">
                <td className="p-3 font-semibold text-on-surface">{a.staff_name}{a.note && <p className="text-xs font-normal text-on-surface-muted">{a.note}</p>}</td>
                <td className="p-3 text-on-surface-variant">{String(a.given_date).slice(0, 10)}<p className="text-xs">{a.is_opening ? 'old balance' : a.payment_mode}</p></td>
                <td className="p-3 text-right tabular-nums">{rs(a.amount)}</td>
                <td className="p-3 text-xs">{a.recovery === 'monthly' ? `${rs(a.installment)} a month` : 'All from next salary'}</td>
                <td className="p-3 text-right tabular-nums">{rs(a.recovered)}{a.recoveries.length > 0 && <p className="text-[10px] text-on-surface-muted">{a.recoveries.map((r) => r.month).join(', ')}</p>}</td>
                <td className="p-3 text-right tabular-nums font-bold">{rs(a.balance)}</td>
                <td className="p-3"><span className={`text-xs font-semibold ${a.status === 'open' ? 'text-amber-600' : 'text-green-600'}`}>{a.status === 'open' ? 'Open' : 'Settled'}</span></td>
                <td className="p-3 text-right whitespace-nowrap">
                  {a.status === 'open' && n(a.recovered) > 0 && <button className="text-xs font-semibold text-on-surface-variant px-2" onClick={() => close(a)}>Settle</button>}
                  {n(a.recovered) === 0 && <button className="text-xs font-semibold text-red-600 px-2" onClick={() => remove(a)}>Delete</button>}
                </td>
              </tr>
            ))}
            {list.length === 0 && <tr><td colSpan={8} className="p-6 text-center text-on-surface-muted">No advances.</td></tr>}
          </tbody>
        </table>
      </div>
      {add && <AdvanceModal init={add} staff={staff.filter((s) => s.is_active)} onClose={() => setAdd(null)} onSaved={() => { setAdd(null); load(); }} />}
    </div>
  );
}

function AdvanceModal({ init, staff, onClose, onSaved }: { init: { opening?: boolean; staff_id?: number; amount?: number }; staff: StaffLite[]; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ staff_id: String(init.staff_id || ''), amount: String(init.amount || ''), given_date: today(), payment_mode: 'cash', recovery: 'full', installment: '', note: '' });
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await api.post('/payroll/advances', { ...f, staff_id: Number(f.staff_id), amount: Number(f.amount), installment: Number(f.installment || 0), is_opening: !!init.opening });
      showToast(init.opening ? 'Old balance added' : 'Advance saved in cash book and staff ledger');
      onSaved();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } finally { setBusy(false); }
  };
  return (
    <Modal title={init.opening ? 'Add old advance balance' : 'Give advance'} onClose={onClose}>
      <div className="space-y-4">
        {init.opening && <p className="text-xs text-on-surface-muted">For money given before this system. It is not added to the cash book again.</p>}
        <div><label className="input-label">Staff</label><select className="input-field" value={f.staff_id} onChange={(e) => setF({ ...f, staff_id: e.target.value })}><option value="">Choose…</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}</select></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label className="input-label">Amount</label><input type="number" className="input-field" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></div>
          <div><label className="input-label">Date</label><input type="date" className="input-field" value={f.given_date} max={today()} onChange={(e) => setF({ ...f, given_date: e.target.value })} /></div>
        </div>
        {!init.opening && <div><label className="input-label">Paid by</label><select className="input-field" value={f.payment_mode} onChange={(e) => setF({ ...f, payment_mode: e.target.value })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>}
        <div>
          <label className="input-label">Cut from salary</label>
          <div className="grid grid-cols-2 gap-2">
            {[['full', 'All from next salary'], ['monthly', 'A fixed amount each month']].map(([k, l]) => (
              <button key={k} onClick={() => setF({ ...f, recovery: k })} className={`py-2 rounded-xl text-sm font-semibold border ${f.recovery === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10'}`}>{l}</button>
            ))}
          </div>
        </div>
        {f.recovery === 'monthly' && <div><label className="input-label">Amount each month</label><input type="number" className="input-field" value={f.installment} onChange={(e) => setF({ ...f, installment: e.target.value })} /></div>}
        <div><label className="input-label">Note</label><input className="input-field" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" disabled={busy} onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

// ───────── Salary structure ─────────
interface Struct { id: number; staff_code: string; full_name: string; role: string; is_active: number; date_of_joining: string | null; date_of_leaving: string | null; monthly_salary: string; pay_type: string; daily_wage: string; allowance: string; fixed_deduction: string; paid_leaves_per_month: string; ot_rate_per_hour: string; advance_balance: number }
function StructureTab() {
  const [list, setList] = useState<Struct[]>([]);
  const [edit, setEdit] = useState<Struct | null>(null);
  const load = useCallback(() => { api.get('/payroll/structure').then((r) => setList(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="glass-card-solid overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
          <th className="p-3">Staff</th><th className="p-3">Pay</th><th className="p-3 text-right">Allowance</th><th className="p-3 text-right">Fixed cut</th><th className="p-3 text-right">Paid leaves</th><th className="p-3 text-right">OT / hour</th><th className="p-3">Joined</th><th className="p-3 text-right">Advance due</th><th className="p-3" />
        </tr></thead>
        <tbody>
          {list.map((s) => (
            <tr key={s.id} className={`border-b border-black/5 dark:border-white/5 ${s.is_active ? '' : 'opacity-60'}`}>
              <td className="p-3 font-semibold text-on-surface">{s.full_name}<p className="text-xs font-normal text-on-surface-muted">{s.role || s.staff_code}{!s.is_active && ' · left'}</p></td>
              <td className="p-3 tabular-nums">{s.pay_type === 'daily' ? `${rs(s.daily_wage)} a day` : `${rs(s.monthly_salary)} a month`}</td>
              <td className="p-3 text-right tabular-nums">{n(s.allowance) ? rs(s.allowance) : '—'}</td>
              <td className="p-3 text-right tabular-nums">{n(s.fixed_deduction) ? rs(s.fixed_deduction) : '—'}</td>
              <td className="p-3 text-right">{n(s.paid_leaves_per_month) || '—'}</td>
              <td className="p-3 text-right tabular-nums">{n(s.ot_rate_per_hour) ? rs(s.ot_rate_per_hour) : '—'}</td>
              <td className="p-3 text-xs text-on-surface-variant">{s.date_of_joining ? String(s.date_of_joining).slice(0, 10) : '—'}{s.date_of_leaving && <><br />left {String(s.date_of_leaving).slice(0, 10)}</>}</td>
              <td className="p-3 text-right tabular-nums">{s.advance_balance ? rs(s.advance_balance) : '—'}</td>
              <td className="p-3 text-right"><button className="text-xs font-semibold text-primary" onClick={() => setEdit(s)}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {edit && <StructModal s={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
    </div>
  );
}

function StructModal({ s, onClose, onSaved }: { s: Struct; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    pay_type: s.pay_type || 'monthly', monthly_salary: String(n(s.monthly_salary)), daily_wage: String(n(s.daily_wage)), allowance: String(n(s.allowance)),
    fixed_deduction: String(n(s.fixed_deduction)), paid_leaves_per_month: String(n(s.paid_leaves_per_month)), ot_rate_per_hour: String(n(s.ot_rate_per_hour)),
    date_of_joining: s.date_of_joining ? String(s.date_of_joining).slice(0, 10) : '', date_of_leaving: s.date_of_leaving ? String(s.date_of_leaving).slice(0, 10) : '',
  });
  const save = async () => {
    try { await api.put(`/payroll/structure/${s.id}`, f); showToast('Saved'); onSaved(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const inp = (k: keyof typeof f, l: string, type = 'number') => <div><label className="input-label">{l}</label><input type={type} className="input-field" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  return (
    <Modal title={`Salary – ${s.full_name}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          {[['monthly', 'Monthly salary'], ['daily', 'Daily wage']].map(([k, l]) => (
            <button key={k} onClick={() => setF({ ...f, pay_type: k })} className={`py-2 rounded-xl text-sm font-semibold border ${f.pay_type === k ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10'}`}>{l}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {f.pay_type === 'daily' ? inp('daily_wage', 'Wage per day') : inp('monthly_salary', 'Monthly salary')}
          {inp('allowance', 'Allowance each month')}
          {inp('fixed_deduction', 'Fixed deduction each month')}
          {inp('paid_leaves_per_month', 'Paid leaves per month')}
          {inp('ot_rate_per_hour', 'Overtime per hour')}
          {inp('date_of_joining', 'Joined on', 'date')}
          {inp('date_of_leaving', 'Left on (if left)', 'date')}
        </div>
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

// ───────── Rules ─────────
function RulesTab() {
  const [s, setS] = useState<Record<string, string> | null>(null);
  useEffect(() => { api.get('/payroll/settings').then((r) => setS(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  if (!s) return <p className="text-on-surface-muted">Loading…</p>;
  const save = async () => { try { setS((await api.put('/payroll/settings', s)).data); showToast('Saved. Recalculate draft months to apply.'); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); } };
  const tick = (k: string, l: string, hint: string) => (
    <label className="flex items-start gap-3 py-2"><input type="checkbox" className="mt-1" checked={s[k] === 'true'} onChange={(e) => setS({ ...s, [k]: e.target.checked ? 'true' : 'false' })} />
      <span><span className="text-sm font-semibold text-on-surface">{l}</span><br /><span className="text-xs text-on-surface-muted">{hint}</span></span></label>
  );
  return (
    <div className="glass-card-solid p-5 max-w-2xl space-y-3">
      <div>
        <label className="input-label">One day's salary =</label>
        <select className="input-field" value={s.payroll_day_basis} onChange={(e) => setS({ ...s, payroll_day_basis: e.target.value })}>
          <option value="calendar">Monthly salary ÷ days in that month (28–31)</option>
          <option value="26">Monthly salary ÷ 26</option>
          <option value="30">Monthly salary ÷ 30</option>
        </select>
      </div>
      <div>
        <label className="input-label">Late marks that make a half-day cut</label>
        <input type="number" min="0" className="input-field" value={s.payroll_lates_per_half_day} onChange={(e) => setS({ ...s, payroll_lates_per_half_day: e.target.value })} />
        <p className="text-xs text-on-surface-muted mt-1">e.g. 3 = every 3 late days cut half a day. 0 = no cut for being late.</p>
      </div>
      {tick('payroll_weekly_off_paid', 'Weekly offs are paid', 'Usual for monthly staff.')}
      {tick('payroll_holiday_paid', 'Holidays are paid', 'Holidays are added on the Attendance page.')}
      {tick('payroll_extra_day_paid', 'Working on a weekly off or holiday pays one extra day', '')}
      {tick('payroll_ot_enabled', 'Pay overtime', "Uses each person's overtime rate per hour (Salary structure).")}
      <p className="text-xs text-on-surface-muted">Leave beyond each person's paid leaves, absent days and days not marked are unpaid. Someone with no working day in a month gets nothing for that month.</p>
      <div className="flex justify-end"><button className="btn-primary" onClick={save}>Save rules</button></div>
    </div>
  );
}

// ───────── History ─────────
function HistoryTab() {
  const [rows, setRows] = useState<{ id: number; staff_name: string; payment_date: string; payment_month: string; paid_amount: string; payment_type: string; payment_mode: string; advance_deducted: string; notes: string | null }[]>([]);
  useEffect(() => { api.get('/payroll/history').then((r) => setRows(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  return (
    <div className="glass-card-solid overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
          <th className="p-3">Date</th><th className="p-3">Staff</th><th className="p-3">For</th><th className="p-3">Type</th><th className="p-3">Mode</th><th className="p-3 text-right">Paid</th><th className="p-3 text-right">Advance cut</th>
        </tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-black/5 dark:border-white/5">
              <td className="p-3">{String(r.payment_date).slice(0, 10)}</td><td className="p-3 font-semibold text-on-surface">{r.staff_name}</td><td className="p-3">{r.payment_month}</td>
              <td className="p-3 capitalize">{r.payment_type}</td><td className="p-3 uppercase text-xs">{r.payment_mode}</td>
              <td className="p-3 text-right tabular-nums">{rs(r.paid_amount)}</td><td className="p-3 text-right tabular-nums">{n(r.advance_deducted) ? rs(r.advance_deducted) : '—'}</td>
            </tr>
          ))}
          {rows.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-on-surface-muted">No payments yet.</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

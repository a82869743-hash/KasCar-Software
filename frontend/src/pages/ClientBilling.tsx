import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { formatCurrency } from '../utils/format';
import { printStatement, fmtDay, type Statement } from '../utils/clientStatement';

interface Client {
  client_key: string;
  customer_id: number | null;
  name: string;
  contact: string | null;
  mobile: string | null;
  customer_type: string | null;
  billing_cycle: string;
  jobs: number;
  cars: number;
  billed: number;
  paid: number;
  balance: number;
  oldest: string;
}
interface IssuedStatement { id: number; statement_no: string; period_from: string | null; period_to: string | null; total_due: string; created_at: string }

const pad = (n: number) => String(n).padStart(2, '0');
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const monthRange = (ym: string) => {
  const [y, m] = ym.split('-').map(Number);
  return { from: `${ym}-01`, to: `${ym}-${pad(new Date(y, m, 0).getDate())}` };
};
const daysSince = (ymd: string) => Math.floor((Date.now() - new Date(`${ymd}T00:00:00`).getTime()) / 86400000);

export default function ClientBilling() {
  const [clients, setClients] = useState<Client[]>([]);
  const [totals, setTotals] = useState({ clients: 0, balance: 0 });
  const [search, setSearch] = useState('');
  const [monthlyOnly, setMonthlyOnly] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Client | null>(null);

  const loadClients = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/client-billing/clients', { params: { search: search || undefined, monthly_only: monthlyOnly || undefined } });
      setClients(res.data.data || []);
      setTotals(res.data.totals || { clients: 0, balance: 0 });
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to load clients', 'error');
    } finally {
      setLoading(false);
    }
  }, [search, monthlyOnly]);

  useEffect(() => {
    const t = setTimeout(loadClients, search ? 300 : 0);
    return () => clearTimeout(t);
  }, [loadClients, search]);

  if (selected) {
    return <ClientStatement client={selected} onBack={() => { setSelected(null); loadClients(); }} />;
  }

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-on-surface flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">request_quote</span>
            Client Billing
          </h1>
          <p className="text-sm text-on-surface-variant mt-1">Pending payments per client, with one combined bill for all their cars.</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-semibold text-on-surface-variant cursor-pointer">
            <input type="checkbox" className="w-4 h-4 accent-primary" checked={monthlyOnly} onChange={e => setMonthlyOnly(e.target.checked)} />
            Monthly credit clients only
          </label>
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search client, company, mobile" className="input-field w-full sm:w-72" />
        </div>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 gap-4 mb-6">
        <Tile label="Clients with dues" value={String(totals.clients)} icon="groups" />
        <Tile label="Total pending" value={formatCurrency(totals.balance)} icon="account_balance_wallet" strong />
        <Tile label="Unpaid bills" value={String(clients.reduce((s, c) => s + c.jobs, 0))} icon="receipt_long" />
      </div>

      <div className="glass-card-solid overflow-x-auto">
        {loading ? (
          <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p>
        ) : clients.length === 0 ? (
          <p className="p-8 text-center text-sm text-on-surface-muted">No pending payments.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-widest text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Client</th><th className="p-3">Mobile</th><th className="p-3 text-right">Unpaid bills</th>
                <th className="p-3 text-right">Cars</th><th className="p-3 text-right">Billed</th><th className="p-3 text-right">Paid</th>
                <th className="p-3 text-right">Balance</th><th className="p-3">Oldest unpaid</th><th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {clients.map(c => {
                const age = daysSince(c.oldest);
                return (
                  <tr key={c.client_key} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover cursor-pointer" onClick={() => setSelected(c)}>
                    <td className="p-3">
                      <div className="font-semibold text-on-surface flex items-center gap-2">
                        {c.name}
                        {c.billing_cycle === 'monthly' && <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-primary-50 text-primary border border-primary/20">Monthly</span>}
                      </div>
                      {c.contact && c.contact !== c.name && <div className="text-[11px] text-on-surface-muted">{c.contact}</div>}
                    </td>
                    <td className="p-3">{c.mobile || '—'}</td>
                    <td className="p-3 text-right">{c.jobs}</td>
                    <td className="p-3 text-right">{c.cars}</td>
                    <td className="p-3 text-right font-mono">{formatCurrency(c.billed)}</td>
                    <td className="p-3 text-right font-mono">{formatCurrency(c.paid)}</td>
                    <td className="p-3 text-right font-mono font-bold text-on-surface">{formatCurrency(c.balance)}</td>
                    <td className="p-3">
                      {fmtDay(c.oldest)}
                      <div className={`text-[11px] font-semibold ${age > 45 ? 'text-red-600' : age > 30 ? 'text-amber-600' : 'text-on-surface-muted'}`}>{age} day{age === 1 ? '' : 's'}</div>
                    </td>
                    <td className="p-3 text-right">
                      <span className="text-xs font-bold text-primary whitespace-nowrap">Statement →</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </AnimatedPage>
  );
}

function Tile({ label, value, icon, strong }: { label: string; value: string; icon: string; strong?: boolean }) {
  return (
    <div className="glass-card-solid p-4">
      <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">
        <span className="material-symbols-outlined text-base">{icon}</span>{label}
      </div>
      <div className={`mt-2 font-mono ${strong ? 'text-2xl font-bold text-primary' : 'text-xl font-bold text-on-surface'}`}>{value}</div>
    </div>
  );
}

function ClientStatement({ client, onBack }: { client: Client; onBack: () => void }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'month' | 'all' | 'custom'>('month');
  const [month, setMonth] = useState(thisMonth());
  const [custom, setCustom] = useState({ from: monthRange(thisMonth()).from, to: monthRange(thisMonth()).to });
  const [st, setSt] = useState<(Statement & { statements: IssuedStatement[] }) | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [paying, setPaying] = useState(false);
  const [cycle, setCycle] = useState(client.billing_cycle);

  const range = mode === 'month' ? monthRange(month) : mode === 'custom' ? custom : { from: '', to: '' };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get(`/client-billing/clients/${encodeURIComponent(client.client_key)}/statement`, {
        params: { from: range.from || undefined, to: range.to || undefined },
      });
      setSt(res.data);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to load statement', 'error');
    } finally {
      setLoading(false);
    }
  }, [client.client_key, range.from, range.to]);

  useEffect(() => { load(); }, [load]);

  const keyPath = `/client-billing/clients/${encodeURIComponent(client.client_key)}`;
  const issueAndPrint = async () => {
    setBusy(true);
    try {
      const res = await api.post(`${keyPath}/statements`, { from: range.from || null, to: range.to || null });
      let business;
      try { business = (await api.get('/settings')).data.data; } catch { /* use brand */ }
      printStatement(res.data, business && { name: business.business_name, address: business.business_address, phone: business.business_phone, gstin: business.business_gstin });
      showToast(`Statement ${res.data.statement_no} created`, 'success');
      load();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to create statement', 'error');
    } finally {
      setBusy(false);
    }
  };
  const sendWhatsApp = async () => {
    setBusy(true);
    try {
      const res = await api.post(`${keyPath}/send-whatsapp`, { from: range.from || null, to: range.to || null });
      if (res.data.success) showToast(`Statement ${res.data.statement_no} sent on WhatsApp`, 'success');
      else if (res.data.fallbackUrl) window.open(res.data.fallbackUrl, '_blank');
      load();
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to send', 'error');
    } finally {
      setBusy(false);
    }
  };
  const toggleCycle = async () => {
    if (!client.customer_id) return;
    const next = cycle === 'monthly' ? 'per_job' : 'monthly';
    try {
      await api.patch(`/client-billing/customers/${client.customer_id}/billing-cycle`, { billing_cycle: next });
      setCycle(next);
      showToast(next === 'monthly' ? 'Marked as monthly credit client' : 'Monthly credit removed', 'success');
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to update', 'error');
    }
  };

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <button onClick={onBack} className="text-sm font-semibold text-on-surface-variant hover:text-on-surface flex items-center gap-1 mb-4">
        <span className="material-symbols-outlined text-lg">arrow_back</span> All clients
      </button>

      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-on-surface">{client.name}</h1>
          <p className="text-sm text-on-surface-variant">
            {[client.contact !== client.name ? client.contact : null, client.mobile].filter(Boolean).join(' · ')}
          </p>
          {client.customer_id ? (
            <label className="mt-2 inline-flex items-center gap-2 text-xs font-semibold text-on-surface-variant cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-primary" checked={cycle === 'monthly'} onChange={toggleCycle} />
              Monthly credit client (pays once a month)
            </label>
          ) : (
            <p className="mt-2 text-[11px] text-on-surface-muted">Grouped by mobile number; this client has no customer record.</p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={issueAndPrint} disabled={busy || !st} className="px-4 py-2 rounded-xl text-sm font-bold bg-surface-card border border-black/10 dark:border-white/10 hover:bg-surface-hover flex items-center gap-1.5 disabled:opacity-50">
            <span className="material-symbols-outlined text-lg">print</span>Print / PDF
          </button>
          <button onClick={sendWhatsApp} disabled={busy || !st || !client.mobile} className="px-4 py-2 rounded-xl text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700 flex items-center gap-1.5 disabled:opacity-50">
            <span className="material-symbols-outlined text-lg">chat</span>WhatsApp
          </button>
          <button onClick={() => setPaying(true)} disabled={!st || st.totals.all_time_due <= 0.5} className="btn-primary px-4 py-2 text-sm flex items-center gap-1.5">
            <span className="material-symbols-outlined text-lg">payments</span>Receive payment
          </button>
        </div>
      </div>

      <div className="glass-card-solid p-4 mb-5 flex flex-wrap items-center gap-3">
        {(['month', 'custom', 'all'] as const).map(m => (
          <button key={m} onClick={() => setMode(m)}
            className={`px-3.5 py-1.5 rounded-full text-xs font-bold border ${mode === m ? 'bg-primary text-white border-primary' : 'border-black/10 dark:border-white/10 text-on-surface-variant hover:bg-surface-hover'}`}>
            {m === 'month' ? 'Month' : m === 'custom' ? 'Custom dates' : 'All bills'}
          </button>
        ))}
        {mode === 'month' && <input type="month" className="input-field w-44" value={month} onChange={e => e.target.value && setMonth(e.target.value)} />}
        {mode === 'custom' && (
          <>
            <input type="date" className="input-field w-44" value={custom.from} onChange={e => setCustom(c => ({ ...c, from: e.target.value }))} />
            <span className="text-xs text-on-surface-muted">to</span>
            <input type="date" className="input-field w-44" value={custom.to} onChange={e => setCustom(c => ({ ...c, to: e.target.value }))} />
          </>
        )}
      </div>

      {loading || !st ? (
        <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-5">
            <Tile label="Billed this period" value={formatCurrency(st.totals.billed)} icon="receipt_long" />
            <Tile label="Paid" value={formatCurrency(st.totals.paid)} icon="check_circle" />
            <Tile label="Previous balance" value={formatCurrency(st.totals.previous_balance)} icon="history" />
            <Tile label="Total due" value={formatCurrency(st.totals.total_due)} icon="account_balance_wallet" strong />
          </div>

          <div className="glass-card-solid overflow-x-auto mb-5">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-widest text-on-surface-muted border-b border-black/5 dark:border-white/10">
                  <th className="p-3">Date</th><th className="p-3">Vehicle</th><th className="p-3">Bill</th><th className="p-3">Work done</th>
                  <th className="p-3 text-right">Amount</th><th className="p-3 text-right">Paid</th><th className="p-3 text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {st.previous_rows.length > 0 && (
                  <tr className="border-b border-black/5 dark:border-white/5 bg-amber-50/60 dark:bg-amber-500/5">
                    <td className="p-3 text-xs font-semibold text-amber-800 dark:text-amber-300" colSpan={6}>
                      Previous balance — {st.previous_rows.length} unpaid bill{st.previous_rows.length === 1 ? '' : 's'} before this period
                      ({st.previous_rows.map(r => r.reg_no).filter((v, i, a) => a.indexOf(v) === i).join(', ')})
                    </td>
                    <td className="p-3 text-right font-mono font-bold">{formatCurrency(st.totals.previous_balance)}</td>
                  </tr>
                )}
                {st.rows.length === 0 && (
                  <tr><td colSpan={7} className="p-6 text-center text-on-surface-muted">No bills in this period.</td></tr>
                )}
                {st.rows.map(r => (
                  <tr key={r.job_card_id} className="border-b border-black/5 dark:border-white/5 hover:bg-surface-hover">
                    <td className="p-3 whitespace-nowrap">{fmtDay(r.bill_date)}</td>
                    <td className="p-3"><span className="font-semibold">{r.reg_no}</span><div className="text-[11px] text-on-surface-muted">{r.car_name}</div></td>
                    <td className="p-3">
                      <button className="text-primary font-semibold hover:underline" onClick={() => navigate(`/job-cards/${r.job_card_id}`)}>{r.bill_no}</button>
                      <div className="text-[11px] text-on-surface-muted">{r.job_no} · {r.bill_type}</div>
                    </td>
                    <td className="p-3 max-w-xs text-on-surface-variant">{r.work_done || '—'}</td>
                    <td className="p-3 text-right font-mono">{formatCurrency(r.billed)}</td>
                    <td className="p-3 text-right font-mono">{formatCurrency(r.paid)}</td>
                    <td className={`p-3 text-right font-mono font-bold ${r.balance > 0.5 ? 'text-on-surface' : 'text-emerald-600'}`}>
                      {r.balance > 0.5 ? formatCurrency(r.balance) : 'Paid'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {st.statements.length > 0 && (
            <div className="glass-card-solid p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted mb-2">Statements issued</p>
              <div className="flex flex-wrap gap-2">
                {st.statements.map(s => (
                  <span key={s.id} className="text-xs px-2.5 py-1 rounded-lg bg-surface-hover">
                    <b>{s.statement_no}</b> · {s.period_from ? `${fmtDay(s.period_from)} – ${fmtDay(s.period_to)}` : 'All bills'} · {formatCurrency(s.total_due)}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {paying && st && (
        <ReceivePaymentModal
          clientName={client.name}
          keyPath={keyPath}
          due={st.totals.all_time_due}
          suggested={st.totals.total_due}
          lastStatementNo={st.statements[0]?.statement_no}
          onClose={() => setPaying(false)}
          onDone={() => { setPaying(false); load(); }}
        />
      )}
    </AnimatedPage>
  );
}

function ReceivePaymentModal({ clientName, keyPath, due, suggested, lastStatementNo, onClose, onDone }: {
  clientName: string; keyPath: string; due: number; suggested: number; lastStatementNo?: string;
  onClose: () => void; onDone: () => void;
}) {
  const now = new Date();
  const [amount, setAmount] = useState(String(suggested > 0 ? suggested : due));
  const [mode, setMode] = useState('bank_transfer');
  const [date, setDate] = useState(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
  const [ref, setRef] = useState('');
  const [statementNo, setStatementNo] = useState(lastStatementNo || '');
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ message: string; allocations: { job_no: string; reg_no: string; bill_no: string; amount: number; fully_paid: boolean }[]; remaining_due: number } | null>(null);

  const submit = async () => {
    const amt = Number(amount);
    if (!(amt > 0)) { showToast('Enter an amount greater than zero', 'error'); return; }
    if (amt > due + 0.5) { showToast(`Amount is more than the total due (${formatCurrency(due)})`, 'error'); return; }
    setSaving(true);
    try {
      const res = await api.post(`${keyPath}/receive`, {
        amount: amt, payment_mode: mode, payment_date: date, transaction_id: ref || null, statement_no: statementNo || null,
      });
      setResult(res.data);
      showToast(res.data.message, 'success');
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to record payment', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title={result ? 'Payment recorded' : `Receive payment — ${clientName}`} onClose={result ? onDone : onClose} maxWidth="max-w-lg">
      {result ? (
        <div className="space-y-3">
          <p className="text-sm text-on-surface">{result.message}. Split oldest bill first:</p>
          <div className="rounded-xl border border-black/10 dark:border-white/10 divide-y divide-black/5 dark:divide-white/5">
            {result.allocations.map(a => (
              <div key={a.job_no} className="flex items-center justify-between px-3 py-2 text-sm">
                <span><b>{a.reg_no}</b> <span className="text-on-surface-muted text-xs">{a.bill_no}</span></span>
                <span className="font-mono">{formatCurrency(a.amount)} {a.fully_paid && <span className="text-[10px] font-bold text-emerald-600 ml-1">PAID</span>}</span>
              </div>
            ))}
          </div>
          <p className="text-sm">Still due: <b className="font-mono">{formatCurrency(result.remaining_due)}</b></p>
          <button onClick={onDone} className="btn-primary w-full py-3">Done</button>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="rounded-xl bg-primary-50 border border-primary/15 p-3 text-xs text-on-surface-variant">
            Total due from this client: <b className="font-mono text-on-surface">{formatCurrency(due)}</b>. The amount is applied to the oldest unpaid bills first.
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="input-label">Amount (₹)</label>
              <input type="number" className="input-field" value={amount} onChange={e => setAmount(e.target.value)} min="0" step="0.01" />
            </div>
            <div>
              <label className="input-label">Mode</label>
              <select className="input-field" value={mode} onChange={e => setMode(e.target.value)}>
                <option value="bank_transfer">Bank transfer</option>
                <option value="upi">UPI</option>
                <option value="cash">Cash</option>
                <option value="card">Card</option>
              </select>
            </div>
            <div>
              <label className="input-label">Date</label>
              <input type="date" className="input-field" value={date} onChange={e => setDate(e.target.value)} />
            </div>
            <div>
              <label className="input-label">Reference / UTR (optional)</label>
              <input className="input-field" value={ref} onChange={e => setRef(e.target.value)} />
            </div>
            <div className="col-span-2">
              <label className="input-label">Statement no. (optional)</label>
              <input className="input-field" value={statementNo} onChange={e => setStatementNo(e.target.value)} placeholder="e.g. STM-2612-001" />
            </div>
          </div>
          <button onClick={submit} disabled={saving} className="btn-primary w-full py-3">{saving ? 'Saving…' : 'Record payment'}</button>
        </div>
      )}
    </Modal>
  );
}

// Vendors (suppliers): who we owe, what is overdue, each vendor's bills and payments.
import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';

const errMsg = (e: unknown, f: string) => (e as { response?: { data?: { error?: string } } })?.response?.data?.error || f;
const rs = (v: number | string | null | undefined) => `₹${Math.round(Number(v || 0)).toLocaleString('en-IN')}`;
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MODES = [['cash', 'Cash'], ['upi', 'UPI'], ['bank', 'Bank transfer'], ['cheque', 'Cheque'], ['card', 'Card']];

interface Vendor { id: number; name: string; phone: string | null; gstin: string | null; address: string | null; category: string | null; opening_balance: string; notes: string | null; is_active: number; billed: number; paid: number; owed: number; overdue: number; last_paid: string | null }
interface Line { kind: 'bill' | 'payment'; id: number; date: string; ref: string | null; text: string | null; due_date?: string | null; amount: number; gst?: number; bill_no?: string | null; mode?: string; balance: number }
interface Bill { id: number; bill_no: string | null; bill_date: string; due_date: string | null; amount: string; left: number }

export default function Vendors() {
  const [d, setD] = useState<{ vendors: Vendor[]; totals: { owed: number; overdue: number; vendors_owed: number } } | null>(null);
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<Partial<Vendor> | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(() => { api.get('/vendors').then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error')); }, []);
  useEffect(() => { load(); }, [load]);
  const list = (d?.vendors || []).filter((v) => !q || `${v.name} ${v.category || ''} ${v.phone || ''}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-2xl font-extrabold text-on-surface font-headline">Vendors</h1>
          <p className="text-sm text-on-surface-variant">Suppliers’ bills, payments to them, and what is still owed.</p>
        </div>
        <button className="btn-primary" onClick={() => setEdit({ is_active: 1 })}>Add vendor</button>
      </div>
      {d && (
        <div className="grid grid-cols-3 gap-3 mb-5">
          {[['We owe', rs(d.totals.owed), 'text-on-surface'], ['Overdue', rs(d.totals.overdue), d.totals.overdue ? 'text-red-600' : 'text-on-surface'], ['Vendors to pay', String(d.totals.vendors_owed), 'text-on-surface']].map(([l, v, c]) => (
            <div key={l} className="glass-card-solid p-4"><p className="text-[11px] uppercase tracking-wider text-on-surface-muted">{l}</p><p className={`text-2xl font-extrabold tabular-nums ${c}`}>{v}</p></div>
          ))}
        </div>
      )}
      <input className="input-field max-w-xs mb-4" placeholder="Search vendor" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="glass-card-solid overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-3">Vendor</th><th className="p-3">Phone</th><th className="p-3 text-right">Billed</th><th className="p-3 text-right">Paid</th><th className="p-3 text-right">We owe</th><th className="p-3 text-right">Overdue</th><th className="p-3">Last paid</th>
          </tr></thead>
          <tbody>
            {list.map((v) => (
              <tr key={v.id} onClick={() => setOpen(v.id)} className={`border-b border-black/5 dark:border-white/5 hover:bg-surface-hover cursor-pointer ${v.is_active ? '' : 'opacity-50'}`}>
                <td className="p-3 font-semibold text-on-surface">{v.name}<p className="text-xs font-normal text-on-surface-muted">{v.category}{!v.is_active && ' · inactive'}</p></td>
                <td className="p-3 font-mono text-xs">{v.phone || '—'}</td>
                <td className="p-3 text-right tabular-nums">{rs(Number(v.billed) + Number(v.opening_balance))}</td>
                <td className="p-3 text-right tabular-nums">{rs(v.paid)}</td>
                <td className={`p-3 text-right tabular-nums font-bold ${v.owed < 0 ? 'text-green-600' : 'text-on-surface'}`}>{v.owed < 0 ? `${rs(-v.owed)} advance` : rs(v.owed)}</td>
                <td className={`p-3 text-right tabular-nums ${v.overdue ? 'text-red-600 font-semibold' : 'text-on-surface-muted'}`}>{v.overdue ? rs(v.overdue) : '—'}</td>
                <td className="p-3 text-xs text-on-surface-variant">{v.last_paid ? String(v.last_paid).slice(0, 10) : '—'}</td>
              </tr>
            ))}
            {d && list.length === 0 && <tr><td colSpan={7} className="p-6 text-center text-on-surface-muted">No vendors yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {edit && <VendorModal v={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); load(); }} />}
      {open && <Statement id={open} onClose={() => { setOpen(null); load(); }} onEdit={(v) => { setOpen(null); setEdit(v); }} />}
    </AnimatedPage>
  );
}

function VendorModal({ v, onClose, onSaved }: { v: Partial<Vendor>; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: v.name || '', phone: v.phone || '', category: v.category || '', gstin: v.gstin || '', address: v.address || '', opening_balance: String(Number(v.opening_balance || 0)), notes: v.notes || '', is_active: v.is_active ?? 1 });
  const save = async () => {
    try {
      if (v.id) await api.put(`/vendors/${v.id}`, f); else await api.post('/vendors', f);
      showToast('Saved'); onSaved();
    } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const inp = (k: keyof typeof f, l: string, type = 'text') => <div><label className="input-label">{l}</label><input type={type} className="input-field" value={String(f[k])} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></div>;
  return (
    <Modal title={v.id ? 'Edit vendor' : 'Add vendor'} onClose={onClose}>
      <div className="space-y-3">
        {inp('name', 'Name')}
        <div className="grid grid-cols-2 gap-3">{inp('phone', 'Phone')}{inp('category', 'Supplies (e.g. chemicals, parts)')}{inp('gstin', 'GSTIN')}{inp('opening_balance', 'Already owed before today', 'number')}</div>
        {inp('address', 'Address')}{inp('notes', 'Notes')}
        {v.id && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!f.is_active} onChange={(e) => setF({ ...f, is_active: e.target.checked ? 1 : 0 })} />Active</label>}
        <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={onClose}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div>
      </div>
    </Modal>
  );
}

function Statement({ id, onClose, onEdit }: { id: number; onClose: () => void; onEdit: (v: Vendor) => void }) {
  const [d, setD] = useState<{ vendor: Vendor; lines: Line[]; bills: Bill[] } | null>(null);
  const [form, setForm] = useState<'bill' | 'pay' | null>(null);
  const [bill, setBill] = useState({ bill_no: '', bill_date: today(), due_date: '', amount: '', gst_amount: '', description: '' });
  const [pay, setPay] = useState({ amount: '', payment_date: today(), payment_mode: 'upi', bill_id: '', reference: '', note: '' });
  const load = useCallback(() => { api.get(`/vendors/${id}`).then((r) => setD(r.data)).catch(() => showToast('Failed to load', 'error')); }, [id]);
  useEffect(() => { load(); }, [load]);
  const addBill = async () => {
    try { await api.post(`/vendors/${id}/bills`, { ...bill, amount: Number(bill.amount), gst_amount: Number(bill.gst_amount || 0) }); showToast('Bill added'); setForm(null); setBill({ ...bill, bill_no: '', amount: '', gst_amount: '', description: '' }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const addPay = async () => {
    try { await api.post(`/vendors/${id}/payments`, { ...pay, amount: Number(pay.amount), bill_id: pay.bill_id ? Number(pay.bill_id) : null }); showToast('Payment saved in cash book'); setForm(null); setPay({ ...pay, amount: '', reference: '', note: '', bill_id: '' }); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  const del = async (l: Line) => {
    if (!window.confirm(`Delete this ${l.kind}?`)) return;
    try { await api.delete(l.kind === 'bill' ? `/vendors/bills/${l.id}` : `/vendors/payments/${l.id}`); load(); } catch (e) { showToast(errMsg(e, 'Failed'), 'error'); }
  };
  if (!d) return null;
  const v = d.vendor;
  return (
    <Modal title={v.name} onClose={onClose} maxWidth="max-w-3xl">
      <div className="flex flex-wrap items-center gap-4 mb-4 text-sm">
        <span>We owe <b className="text-on-surface text-lg">{rs(v.owed)}</b></span>
        {v.overdue > 0 && <span className="text-red-600 font-semibold">Overdue {rs(v.overdue)}</span>}
        <div className="flex-1" />
        <button className="btn-secondary text-sm" onClick={() => onEdit(v)}>Edit vendor</button>
        <button className="btn-secondary text-sm" onClick={() => setForm('bill')}>Add bill</button>
        <button className="btn-primary text-sm" onClick={() => setForm('pay')}>Pay</button>
      </div>
      {form === 'bill' && (
        <div className="p-4 rounded-xl border border-black/10 dark:border-white/10 mb-4 grid grid-cols-2 md:grid-cols-3 gap-3">
          <div><label className="input-label">Bill no.</label><input className="input-field" value={bill.bill_no} onChange={(e) => setBill({ ...bill, bill_no: e.target.value })} /></div>
          <div><label className="input-label">Bill date</label><input type="date" className="input-field" value={bill.bill_date} onChange={(e) => setBill({ ...bill, bill_date: e.target.value })} /></div>
          <div><label className="input-label">Pay by (due date)</label><input type="date" className="input-field" value={bill.due_date} onChange={(e) => setBill({ ...bill, due_date: e.target.value })} /></div>
          <div><label className="input-label">Total amount</label><input type="number" className="input-field" value={bill.amount} onChange={(e) => setBill({ ...bill, amount: e.target.value })} /></div>
          <div><label className="input-label">GST in it</label><input type="number" className="input-field" value={bill.gst_amount} onChange={(e) => setBill({ ...bill, gst_amount: e.target.value })} /></div>
          <div><label className="input-label">What for</label><input className="input-field" value={bill.description} onChange={(e) => setBill({ ...bill, description: e.target.value })} /></div>
          <div className="col-span-full flex justify-end gap-2"><button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button><button className="btn-primary" onClick={addBill}>Save bill</button></div>
        </div>
      )}
      {form === 'pay' && (
        <div className="p-4 rounded-xl border border-black/10 dark:border-white/10 mb-4 grid grid-cols-2 md:grid-cols-3 gap-3">
          <div><label className="input-label">Amount</label><input type="number" className="input-field" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} /></div>
          <div><label className="input-label">Date</label><input type="date" className="input-field" max={today()} value={pay.payment_date} onChange={(e) => setPay({ ...pay, payment_date: e.target.value })} /></div>
          <div><label className="input-label">Paid by</label><select className="input-field" value={pay.payment_mode} onChange={(e) => setPay({ ...pay, payment_mode: e.target.value })}>{MODES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          <div><label className="input-label">Against bill (optional)</label><select className="input-field" value={pay.bill_id} onChange={(e) => { const b = d.bills.find((x) => String(x.id) === e.target.value); setPay({ ...pay, bill_id: e.target.value, amount: b && !pay.amount ? String(b.left) : pay.amount }); }}>
            <option value="">Any / on account</option>{d.bills.filter((b) => b.left > 0).map((b) => <option key={b.id} value={b.id}>{b.bill_no || `Bill ${b.bill_date.slice(0, 10)}`} – {rs(b.left)} left</option>)}</select></div>
          <div><label className="input-label">UTR / cheque no.</label><input className="input-field" value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></div>
          <div><label className="input-label">Note</label><input className="input-field" value={pay.note} onChange={(e) => setPay({ ...pay, note: e.target.value })} /></div>
          <div className="col-span-full flex justify-end gap-2"><button className="btn-secondary" onClick={() => setForm(null)}>Cancel</button><button className="btn-primary" onClick={addPay}>Save payment</button></div>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="text-left text-[11px] uppercase tracking-wider text-on-surface-muted border-b border-black/5 dark:border-white/10">
            <th className="p-2">Date</th><th className="p-2">Entry</th><th className="p-2 text-right">Bill</th><th className="p-2 text-right">Paid</th><th className="p-2 text-right">Balance</th><th className="p-2" />
          </tr></thead>
          <tbody>
            <tr className="border-b border-black/5 dark:border-white/5"><td className="p-2" /><td className="p-2 text-on-surface-variant">Owed before</td><td /><td /><td className="p-2 text-right tabular-nums">{rs(v.opening_balance)}</td><td /></tr>
            {d.lines.map((l) => (
              <tr key={`${l.kind}${l.id}`} className="border-b border-black/5 dark:border-white/5">
                <td className="p-2 whitespace-nowrap">{l.date}</td>
                <td className="p-2">{l.kind === 'bill'
                  ? <>Bill {l.ref || ''}{l.text ? ` · ${l.text}` : ''}{l.due_date && <span className={`text-xs ml-1 ${String(l.due_date).slice(0, 10) < today() ? 'text-red-600' : 'text-on-surface-muted'}`}>due {String(l.due_date).slice(0, 10)}</span>}</>
                  : <>Paid by {String(l.mode).toUpperCase()}{l.bill_no ? ` for bill ${l.bill_no}` : ''}{l.ref ? ` · ${l.ref}` : ''}{l.text ? ` · ${l.text}` : ''}</>}</td>
                <td className="p-2 text-right tabular-nums">{l.kind === 'bill' ? rs(l.amount) : ''}</td>
                <td className="p-2 text-right tabular-nums text-green-700">{l.kind === 'payment' ? rs(l.amount) : ''}</td>
                <td className="p-2 text-right tabular-nums font-semibold">{rs(l.balance)}</td>
                <td className="p-2 text-right"><button className="material-symbols-outlined text-base text-on-surface-muted hover:text-red-600" title="Delete" onClick={() => del(l)}>delete</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// Cash book and UPI & bank book: opening balance, every entry with a running balance, closing.
import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import Modal from './shared/Modal';
import { showToast } from './shared/Toast';

const rs = (v: number | string | null | undefined) => `₹${Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
interface BookData {
  from: string; opening: number; total_in: number; total_out: number; closing: number;
  balances: { cash: number; bank: number }; by_mode: { mode: string; in: number; out: number }[];
  settings: Record<string, string>;
  entries: { id: number; entry_type: 'in' | 'out'; amount: string; category: string; description: string; entry_date: string; payment_mode: string; balance: number }[];
}

export default function CashBooks({ book, from, to }: { book: 'cash' | 'bank'; from: string; to: string }) {
  const [d, setD] = useState<BookData | null>(null);
  const [edit, setEdit] = useState<Record<string, string> | null>(null);
  const load = useCallback(() => {
    api.get('/accounts/books', { params: { book, from, to } }).then((r) => setD(r.data)).catch(() => showToast('Failed to load the book', 'error'));
  }, [book, from, to]);
  useEffect(() => { load(); }, [load]);
  const save = async () => {
    try { await api.put('/accounts/books/settings', edit); setEdit(null); showToast('Opening balances saved'); load(); } catch { showToast('Failed to save', 'error'); }
  };
  if (!d) return <p className="text-on-surface-muted">Loading…</p>;
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[['Opening', d.opening, 'text-on-surface'], ['Money in', d.total_in, 'text-emerald-700'], ['Money out', d.total_out, 'text-red-700'], ['Closing', d.closing, d.closing < 0 ? 'text-red-700' : 'text-on-surface']].map(([l, v, c]) => (
          <div key={l as string} className="bg-white p-5 rounded-xl border border-gray-100 shadow-sm">
            <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-variant mb-1">{l}</p>
            <h3 className={`text-2xl font-black font-headline ${c}`}>{rs(v as number)}</h3>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-4 text-sm text-on-surface-variant">
        <span>Balance now – Cash: <b className="text-on-surface">{rs(d.balances.cash)}</b> · UPI & Bank: <b className="text-on-surface">{rs(d.balances.bank)}</b></span>
        {book === 'bank' && d.by_mode.length > 0 && <span>{d.by_mode.map((m) => `${m.mode.toUpperCase()}: +${rs(m.in)} / −${rs(m.out)}`).join(' · ')}</span>}
        <div className="flex-1" />
        <button className="text-xs font-bold text-primary" onClick={() => setEdit({ ...d.settings })}>
          {d.settings.book_opening_date ? `Opening balances from ${d.settings.book_opening_date}` : 'Set opening balances'}
        </button>
      </div>
      <div className="bg-white rounded-xl overflow-x-auto shadow-sm border border-gray-100">
        <table className="w-full text-left min-w-[680px] text-sm">
          <thead className="text-xs font-bold text-on-surface-variant uppercase tracking-wider bg-gray-50/50">
            <tr className="border-b border-gray-100"><th className="py-3 px-5">Date</th><th className="py-3 px-5">Details</th><th className="py-3 px-5">Mode</th><th className="py-3 px-5 text-right">In</th><th className="py-3 px-5 text-right">Out</th><th className="py-3 px-5 text-right">Balance</th></tr>
          </thead>
          <tbody>
            {d.entries.map((e) => (
              <tr key={e.id} className="border-b border-gray-50">
                <td className="px-5 py-3 whitespace-nowrap">{String(e.entry_date).slice(0, 16).replace('T', ' ')}</td>
                <td className="px-5 py-3"><span className="font-semibold text-on-surface">{e.category}</span><span className="block text-xs text-on-surface-variant max-w-[360px] truncate" title={e.description}>{e.description}</span></td>
                <td className="px-5 py-3 text-xs font-bold uppercase">{e.payment_mode}</td>
                <td className="px-5 py-3 text-right tabular-nums text-emerald-700">{e.entry_type === 'in' ? rs(e.amount) : ''}</td>
                <td className="px-5 py-3 text-right tabular-nums text-red-700">{e.entry_type === 'out' ? rs(e.amount) : ''}</td>
                <td className="px-5 py-3 text-right tabular-nums font-bold">{rs(e.balance)}</td>
              </tr>
            ))}
            {d.entries.length === 0 && <tr><td colSpan={6} className="px-5 py-10 text-center text-on-surface-variant">No entries in these dates.</td></tr>}
            <tr className="bg-gray-50/50"><td className="px-5 py-3" colSpan={5}>Opening balance on {d.from}</td><td className="px-5 py-3 text-right font-bold tabular-nums">{rs(d.opening)}</td></tr>
          </tbody>
        </table>
      </div>
      {edit && (
        <Modal title="Opening balances" onClose={() => setEdit(null)}>
          <div className="space-y-4">
            <p className="text-xs text-on-surface-muted">Count the cash in the drawer and check the bank / UPI balance on one day. Entries before that day are left out of the books.</p>
            <div><label className="input-label">Counted on</label><input type="date" className="input-field" value={edit.book_opening_date || ''} onChange={(e) => setEdit({ ...edit, book_opening_date: e.target.value })} /></div>
            <div className="grid grid-cols-2 gap-3">
              <div><label className="input-label">Cash in hand</label><input type="number" className="input-field" value={edit.book_cash_opening || ''} onChange={(e) => setEdit({ ...edit, book_cash_opening: e.target.value })} /></div>
              <div><label className="input-label">Bank + UPI balance</label><input type="number" className="input-field" value={edit.book_bank_opening || ''} onChange={(e) => setEdit({ ...edit, book_bank_opening: e.target.value })} /></div>
            </div>
            <div className="flex justify-end gap-2"><button className="btn-secondary" onClick={() => setEdit(null)}>Cancel</button><button className="btn-primary" onClick={save}>Save</button></div>
          </div>
        </Modal>
      )}
    </div>
  );
}

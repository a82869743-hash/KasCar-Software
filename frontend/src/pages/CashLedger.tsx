import { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { getLocalDateString } from '../utils/format';
import { useKillSwitchLock } from '../hooks/useKillSwitchLock';
import CashBooks from '../components/CashBooks';

interface LedgerEntry {
  id: number; entry_type: 'in' | 'out'; amount: number; category: string;
  description: string; entry_date: string; payment_mode?: string;
}

export default function CashLedger() {
  const { isLocked } = useKillSwitchLock('cash_ledger');

  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);

  const today = getLocalDateString();
  const [fromDate, setFromDate] = useState(today);
  const [toDate, setToDate] = useState(today);
  const [book, setBook] = useState<'all' | 'cash' | 'bank'>('all');

  // Hidden backup panel state — activated by triple-click on "Account Logs" label
  const [showBackup, setShowBackup] = useState(false);
  const [clickCount, setClickCount] = useState(0);
  const [backupMonth, setBackupMonth] = useState(String(new Date().getMonth() + 1));
  const [backupYear, setBackupYear] = useState(String(new Date().getFullYear()));
  const [exporting, setExporting] = useState(false);

  const handleSecretClick = () => {
    const newCount = clickCount + 1;
    setClickCount(newCount);
    if (newCount >= 3) {
      setShowBackup(!showBackup);
      setClickCount(0);
    }
    // Reset click count after 1 second
    setTimeout(() => setClickCount(0), 1000);
  };

  const handleExportEstimates = async () => {
    setExporting(true);
    try {
      const response = await api.get('/job-cards/export/estimates', {
        params: { month: backupMonth, year: backupYear },
        responseType: 'blob'
      });

      const blob = new Blob([response.data], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `estimates_${backupYear}_${String(backupMonth).padStart(2, '0')}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(url);
      showToast('Estimates backup downloaded', 'success');
    } catch {
      showToast('Failed to export estimates', 'error');
    } finally {
      setExporting(false);
    }
  };

  const fetchEntries = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/cash-ledger', { params: { from: fromDate, to: toDate } });
      setEntries(res.data.data);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [fromDate, toDate]);

  useEffect(() => {
    if (isLocked) return;
    fetchEntries();
  }, [fetchEntries, isLocked]);

  const fmt = (val: any) => {
    const num = Number(val) || 0;
    return `₹${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  const fmtDate = (d: string) => {
    if (!d) return '—';
    const datePart = d.includes(' ') ? d.split(' ')[0] : (d.includes('T') ? d.split('T')[0] : d);
    const parts = datePart.split('-');
    if (parts.length === 3) {
      const dt = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
      return dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    }
    return d;
  };
  const fmtTime = (d: string) => {
    if (!d) return '';
    const timePart = d.includes(' ') ? d.split(' ')[1] : (d.includes('T') ? d.split('T')[1] : '');
    if (!timePart || timePart.startsWith('00:00')) return '12:00 AM';
    const timeClean = timePart.slice(0, 8);
    const parts = timeClean.split(':');
    let h = parseInt(parts[0], 10);
    if (isNaN(h)) return '';
    const m = parts[1] || '00';
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    return `${String(h).padStart(2, '0')}:${m} ${ampm}`;
  };

  const totalIn = entries.filter(e => e.entry_type === 'in').reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);
  const totalOut = entries.filter(e => e.entry_type === 'out').reduce((acc, curr) => acc + (Number(curr.amount) || 0), 0);

  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  if (isLocked) {
    return (
      <AnimatedPage className="pt-[88px] sm:pt-24 p-4 sm:p-8 max-w-6xl mx-auto space-y-8">
        <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
          <div>
            <h2 className="text-3xl font-extrabold text-on-surface tracking-tight font-headline">Cash Ledger History</h2>
          </div>
        </header>
        <div className="bg-white rounded-3xl border border-gray-100 p-12 text-center shadow-sm">
          <span className="material-symbols-outlined text-4xl text-gray-300 mb-2">receipt_long</span>
          <h3 className="text-base font-bold text-gray-700 font-headline">No Ledger Entries Found</h3>
          <p className="text-xs text-gray-400 mt-1">No cash in/out transactions recorded for this period.</p>
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 p-4 sm:p-8 max-w-6xl mx-auto space-y-8">
      {/* Header */}
      <header className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4">
        <div>
          <span
            className="text-[10px] font-bold tracking-[0.2em] text-on-surface-variant uppercase cursor-default select-none transition-colors hover:text-primary"
            onClick={handleSecretClick}
          >
            Account Logs
          </span>
          <h2 className="text-3xl font-extrabold text-on-surface tracking-tight font-headline mt-1">Cash Ledger History</h2>
        </div>
        <div className="flex flex-wrap items-center gap-3 bg-white px-4 py-2.5 rounded-xl border border-gray-100 shadow-sm w-full sm:w-auto">
          <span className="material-symbols-outlined text-primary text-sm">calendar_month</span>
          <input
            type="date"
            className="bg-transparent border-none text-xs font-bold text-primary focus:ring-0 outline-none cursor-pointer"
            value={fromDate} onChange={e => setFromDate(e.target.value)}
          />
          <span className="text-on-surface-variant font-bold text-[10px] uppercase">TO</span>
          <input
            type="date"
            className="bg-transparent border-none text-xs font-bold text-primary focus:ring-0 outline-none cursor-pointer"
            value={toDate} onChange={e => setToDate(e.target.value)}
          />
        </div>
      </header>

      {/* Hidden Estimates Backup Panel — Only visible after triple-click */}
      {showBackup && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-5 animate-in">
          <div className="flex justify-between items-center mb-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-primary/10 rounded-lg text-primary">
                <span className="material-symbols-outlined">cloud_download</span>
              </div>
              <h4 className="font-bold text-sm text-on-surface font-headline">Monthly Data Backup</h4>
            </div>
            <button onClick={() => setShowBackup(false)} className="text-on-surface-variant hover:text-red-500 transition-colors">
              <span className="material-symbols-outlined text-lg">close</span>
            </button>
          </div>
          <div className="flex flex-col sm:flex-row sm:items-end gap-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Month</label>
              <select value={backupMonth} onChange={e => setBackupMonth(e.target.value)}
                className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-2 text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary font-semibold">
                {months.map((m, i) => <option key={i} value={i + 1}>{m}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label className="text-xs font-bold text-on-surface-variant uppercase tracking-wider">Year</label>
              <select value={backupYear} onChange={e => setBackupYear(e.target.value)}
                className="bg-gray-50 border border-gray-200 rounded-xl px-4 py-2 text-sm appearance-none cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary font-semibold">
                {[2024, 2025, 2026, 2027].map(y => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
            <button
              onClick={handleExportEstimates}
              disabled={exporting}
              className="bg-primary hover:bg-primary/90 text-white px-5 py-2.5 rounded-xl text-sm font-bold flex items-center gap-2 transition-all shadow-md shadow-primary/20 disabled:opacity-50 active:scale-[0.98]"
            >
              {exporting ? (
                <><span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> Exporting...</>
              ) : (
                <><span className="material-symbols-outlined text-sm">download</span> Export CSV</>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Book switch: every entry, or the cash book / UPI & bank book with running balance */}
      <div className="flex flex-wrap gap-2">
        {([['all', 'All entries'], ['cash', 'Cash book'], ['bank', 'UPI & Bank book']] as const).map(([k, l]) => (
          <button key={k} onClick={() => setBook(k)}
            className={`px-4 py-2 rounded-xl text-sm font-bold border transition-colors ${book === k ? 'bg-primary text-white border-primary' : 'bg-white text-on-surface-variant border-gray-200 hover:border-primary/40'}`}>{l}</button>
        ))}
      </div>
      {book !== 'all' ? <CashBooks book={book} from={fromDate} to={toDate} /> : <>
      {/* Mini Stats */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-emerald-50 p-6 rounded-xl border border-emerald-200">
          <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-700 mb-2">Total Cash In (Period)</p>
          <h3 className="text-3xl font-black text-emerald-700 font-headline">{fmt(totalIn)}</h3>
        </div>
        <div className="bg-red-50 p-6 rounded-xl border border-red-200">
          <p className="text-[10px] font-bold uppercase tracking-widest text-red-700 mb-2">Total Cash Out (Period)</p>
          <h3 className="text-3xl font-black text-red-700 font-headline">{fmt(totalOut)}</h3>
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl overflow-hidden shadow-sm border border-gray-100">
        <div className="px-6 py-5 border-b border-gray-100 flex items-center gap-3">
          <div className="p-2 bg-secondary/10 rounded-lg text-slate-600">
            <span className="material-symbols-outlined">receipt_long</span>
          </div>
          <h4 className="font-bold font-headline text-on-surface">Recorded Ledger Entries</h4>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left min-w-[600px]">
            <thead className="text-xs font-bold text-on-surface-variant uppercase tracking-wider bg-gray-50/50">
              <tr className="border-b border-gray-100">
                <th className="py-3 px-6">Date & Time</th>
                <th className="py-3 px-6">Description</th>
                <th className="py-3 px-6 text-center">Category</th>
                <th className="py-3 px-6 text-center">Mode</th>
                <th className="py-3 px-6 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="text-sm">
              {loading ? (
                <tr><td colSpan={5} className="px-6 py-12 text-center text-sm font-medium text-on-surface-variant">Loading records...</td></tr>
              ) : entries.length === 0 ? (
                <tr><td colSpan={5} className="px-6 py-12 text-center text-sm font-medium text-on-surface-variant">No ledger entries for selected period.</td></tr>
              ) : (
                entries.map(e => (
                  <tr key={e.id} className="hover:bg-gray-50 transition-colors border-b border-gray-50">
                    <td className="px-6 py-4">
                      <div className="flex flex-col">
                        <span className="font-bold text-on-surface text-sm">{fmtDate(e.entry_date)}</span>
                        <span className="text-[10px] font-mono text-on-surface-variant">{fmtTime(e.entry_date)}</span>
                      </div>
                    </td>
                    <td className="px-6 py-4">
                      <span className="font-semibold text-on-surface text-sm max-w-[300px] truncate block" title={e.description}>{e.description}</span>
                    </td>
                    <td className="px-6 py-4 text-center">
                      <span className="bg-gray-100 px-2.5 py-1 rounded-lg text-[10px] font-bold tracking-wider uppercase text-on-surface-variant border border-gray-200">
                        {e.category}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-center text-[11px] font-bold uppercase text-on-surface-variant">{e.payment_mode || 'cash'}</td>
                    <td className="px-6 py-4 text-right">
                      <span className={`px-3 py-1 text-[10px] font-bold uppercase tracking-widest rounded-full inline-flex items-center gap-1 border ${
                        e.entry_type === 'in'
                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : 'bg-red-50 text-red-700 border-red-200'
                      }`}>
                        {e.entry_type === 'in' ? '+' : '-'} {fmt(e.amount)}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>}
    </AnimatedPage>
  );
}

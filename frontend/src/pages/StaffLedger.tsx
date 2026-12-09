import { useState, useEffect, useCallback } from 'react';
import api from '../api/axios';
import { downloadExcel } from '../utils/download';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { formatCurrency, getLocalDateString } from '../utils/format';
import { useKillSwitchLock } from '../hooks/useKillSwitchLock';
interface LedgerEntry {
  id: number;
  staff_id: number | null;
  staff_name: string;
  entry_date: string;
  veh_no: string | null;
  description: string;
  credit_amount: number;
  debit_amount: number;
  balance: number;
  is_cash_ledger_synced: number;
  cash_ledger_id: number | null;
}

interface StaffTab {
  id: number | null;
  name: string;
  code?: string;
  role?: string;
  is_partner?: boolean;
}

interface StaffSummary {
  staff_name: string;
  total_credit: number;
  total_debit: number;
  net_balance: number;
}

export default function StaffLedger() {
  const { isLocked } = useKillSwitchLock('staff_ledger');
  const today = getLocalDateString();
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [tabs, setTabs] = useState<StaffTab[]>([]);
  const [activeTab, setActiveTab] = useState<string>(''); // staff_name or 'TOTAL_BALANCE'
  const [entries, setEntries] = useState<LedgerEntry[]>([]);
  const [summary, setSummary] = useState<{ total_credit: number; total_debit: number; net_balance: number }>({
    total_credit: 0, total_debit: 0, net_balance: 0
  });
  const [grandSummary, setGrandSummary] = useState<{
    total_credit: number; total_debit: number; net_balance: number; by_staff: StaffSummary[]
  }>({
    total_credit: 0, total_debit: 0, net_balance: 0, by_staff: []
  });

  const [loading, setLoading] = useState(true);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<LedgerEntry | null>(null);
  const [form, setForm] = useState({
    staff_name: '',
    staff_id: '',
    entry_date: today,
    veh_no: '',
    description: '',
    entry_type: 'credit' as 'credit' | 'debit',
    amount: '',
    sync_cash_ledger: true
  });
  const [saving, setSaving] = useState(false);

  // Fetch dynamic tabs (staff members & partners)
  const fetchTabs = useCallback(async () => {
    try {
      const res = await api.get('/staff-ledger/tabs');
      const fetchedTabs: StaffTab[] = res.data.data || [];
      setTabs(fetchedTabs);
      if (fetchedTabs.length > 0 && !activeTab) {
        setActiveTab(fetchedTabs[0].name);
      }
    } catch {
      showToast('Failed to load staff tabs', 'error');
    }
  }, [activeTab]);

  useEffect(() => {
    fetchTabs();
  }, [fetchTabs]);

  // Fetch ledger data for selected tab & date range
  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const params: any = {};
      if (fromDate) params.from = fromDate;
      if (toDate) params.to = toDate;
      if (activeTab && activeTab !== 'TOTAL_BALANCE') {
        params.staff_name = activeTab;
      }

      const res = await api.get('/staff-ledger', { params });
      setEntries(res.data.data || []);
      if (res.data.summary) setSummary(res.data.summary);
      if (res.data.grand_summary) setGrandSummary(res.data.grand_summary);
    } catch {
      showToast('Failed to load ledger records', 'error');
    } finally {
      setLoading(false);
    }
  }, [activeTab, fromDate, toDate]);

  useEffect(() => {
    if (isLocked) return;
    if (activeTab) {
      fetchData();
    }
  }, [activeTab, fetchData, isLocked]);

  const handleOpenAddModal = () => {
    setEditingEntry(null);
    const targetStaff = tabs.find(t => t.name === activeTab && activeTab !== 'TOTAL_BALANCE');
    setForm({
      staff_name: targetStaff ? targetStaff.name : (tabs[0]?.name || 'Partners'),
      staff_id: targetStaff?.id ? String(targetStaff.id) : '',
      entry_date: today,
      veh_no: '',
      description: '',
      entry_type: 'credit',
      amount: '',
      sync_cash_ledger: true
    });
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (entry: LedgerEntry) => {
    setEditingEntry(entry);
    const isCredit = entry.credit_amount > 0;
    setForm({
      staff_name: entry.staff_name,
      staff_id: entry.staff_id ? String(entry.staff_id) : '',
      entry_date: entry.entry_date,
      veh_no: entry.veh_no || '',
      description: entry.description,
      entry_type: isCredit ? 'credit' : 'debit',
      amount: String(isCredit ? entry.credit_amount : entry.debit_amount),
      sync_cash_ledger: Boolean(entry.is_cash_ledger_synced)
    });
    setIsModalOpen(true);
  };

  const handleSubmitModal = async () => {
    if (!form.staff_name.trim() || !form.description.trim() || !form.amount || parseFloat(form.amount) <= 0) {
      showToast('Please fill required fields (Staff name, description, amount)', 'error');
      return;
    }
    setSaving(true);
    try {
      if (editingEntry) {
        await api.put(`/staff-ledger/${editingEntry.id}`, {
          staff_name: form.staff_name.trim(),
          entry_date: form.entry_date,
          veh_no: form.veh_no.trim() || null,
          description: form.description.trim(),
          entry_type: form.entry_type,
          amount: parseFloat(form.amount),
          sync_cash_ledger: form.sync_cash_ledger
        });
        showToast('Ledger entry updated', 'success');
      } else {
        await api.post('/staff-ledger', {
          staff_name: form.staff_name.trim(),
          staff_id: form.staff_id ? parseInt(form.staff_id) : null,
          entry_date: form.entry_date,
          veh_no: form.veh_no.trim() || null,
          description: form.description.trim(),
          entry_type: form.entry_type,
          amount: parseFloat(form.amount),
          sync_cash_ledger: form.sync_cash_ledger
        });
        showToast('Ledger entry added', 'success');
      }
      setIsModalOpen(false);
      fetchData();
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to save entry', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteEntry = async (id: number) => {
    if (!window.confirm('Are you sure you want to delete this ledger entry?')) return;
    try {
      await api.delete(`/staff-ledger/${id}`);
      showToast('Entry deleted', 'success');
      fetchData();
    } catch {
      showToast('Failed to delete entry', 'error');
    }
  };

  const handleExportExcel = async () => {
    try {
      const params: Record<string, string> = {};
      if (fromDate) params.from = fromDate;
      if (toDate) params.to = toDate;
      if (activeTab !== 'TOTAL_BALANCE') params.staff_name = activeTab;
      await downloadExcel(api, '/staff-ledger/export', `Staff_Ledger_${activeTab}_${getLocalDateString()}.xlsx`, params);
      showToast('Staff Ledger exported successfully', 'success');
    } catch (err: any) {
      showToast(err.message || 'Export failed', 'error');
    }
  };

  const fmtDate = (d: string) => {
    if (!d) return '—';
    const parts = d.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0].slice(2)}`;
    }
    return d;
  };

  if (isLocked) {
    return (
      <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 xl:px-10 pb-12 max-w-[1920px] w-full mx-auto space-y-6">
        <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 w-full">
          <div>
            <h2 className="text-3xl font-extrabold text-on-surface tracking-tight font-headline">Staff Ledger</h2>
            <p className="text-on-surface-variant font-medium text-xs mt-1">
              Automated & Manual Staff Accounts, Advances (UPAD), Salaries & Partner Balances
            </p>
          </div>
        </header>
        <div className="bg-white rounded-3xl border border-gray-100 p-12 text-center shadow-sm">
          <span className="material-symbols-outlined text-4xl text-gray-300 mb-2">menu_book</span>
          <h3 className="text-base font-bold text-gray-700 font-headline">No Staff Ledger Entries</h3>
          <p className="text-xs text-gray-400 mt-1">No advance or salary ledger entries exist for the selected staff member.</p>
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 xl:px-10 pb-12 max-w-[1920px] w-full mx-auto space-y-6">
      {/* Page Header */}
      <header className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 w-full">
        <div>
          <h2 className="text-3xl font-extrabold text-on-surface tracking-tight font-headline">Staff Ledger</h2>
          <p className="text-on-surface-variant font-medium text-xs mt-1">
            Automated & Manual Staff Accounts, Advances (UPAD), Salaries & Partner Balances
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto">
          <button
            onClick={handleExportExcel}
            className="bg-emerald-700 hover:bg-emerald-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-md active:scale-95"
          >
            <span className="material-symbols-outlined text-sm font-bold">description</span>
            Export Excel
          </button>
          <button
            onClick={handleOpenAddModal}
            className="bg-blue-700 hover:bg-blue-800 text-white px-4 py-2.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all shadow-md active:scale-95"
          >
            <span className="material-symbols-outlined text-sm font-bold">add</span>
            Add Entry
          </button>
        </div>
      </header>

      {/* Date Filter Bar */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4 bg-white p-4 rounded-xl border border-slate-200 shadow-sm w-full min-w-0">
        <div className="flex items-center gap-3 flex-wrap w-full md:w-auto">
          <span className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1">
            <span className="material-symbols-outlined text-sm">filter_alt</span> Date Filter:
          </span>
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="date"
              value={fromDate}
              onChange={e => setFromDate(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
            <span className="text-slate-400 text-xs font-bold">TO</span>
            <input
              type="date"
              value={toDate}
              onChange={e => setToDate(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
            />
          </div>
          {(fromDate || toDate) && (
            <button
              onClick={() => { setFromDate(''); setToDate(''); }}
              className="text-xs font-bold text-red-500 hover:underline ml-2"
            >
              Clear
            </button>
          )}
        </div>
        <div className="text-xs font-bold text-slate-500 shrink-0">
          Showing: <span className="text-blue-700">{activeTab === 'TOTAL_BALANCE' ? 'All Accounts Combined' : activeTab}</span>
        </div>
      </div>

      {/* Top Dynamic Tabs (Yellow / Blue Excel Spreadsheet Style Bar with PC Navigation Controls) */}
      <div className="relative flex items-center bg-slate-800 p-2.5 rounded-xl shadow-md border border-slate-700 w-full min-w-0">
        <button
          onClick={() => {
            const el = document.getElementById('staff-tabs-container');
            if (el) el.scrollBy({ left: -240, behavior: 'smooth' });
          }}
          className="hidden md:flex items-center justify-center p-1.5 rounded-lg bg-slate-900/90 text-yellow-400 hover:bg-slate-900 border border-slate-700 shadow-md mr-2 shrink-0 transition-all active:scale-95"
          title="Scroll Left"
        >
          <span className="material-symbols-outlined text-sm font-bold">chevron_left</span>
        </button>

        <div id="staff-tabs-container" className="flex items-center gap-2 overflow-x-auto custom-scrollbar scroll-smooth w-full min-w-0 py-1">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.name;
            const staffSummary = grandSummary.by_staff.find(s => s.staff_name.toLowerCase() === tab.name.toLowerCase());
            const bal = staffSummary ? staffSummary.net_balance : 0;

            return (
              <button
                key={tab.name}
                onClick={() => setActiveTab(tab.name)}
                className={`px-4 py-2.5 rounded-lg text-xs font-extrabold transition-all flex items-center gap-2.5 border shrink-0 ${
                  isActive
                    ? 'bg-yellow-400 text-slate-900 border-yellow-300 shadow-md font-black scale-105'
                    : 'bg-slate-700/60 text-slate-200 border-slate-600 hover:bg-slate-700 hover:text-white'
                }`}
              >
                <span>{tab.name}</span>
                {bal !== 0 && (
                  <span className={`text-[10px] px-2 py-0.5 rounded-full font-mono font-bold ${
                    isActive
                      ? (bal >= 0 ? 'bg-slate-900 text-yellow-300' : 'bg-red-700 text-white')
                      : (bal >= 0 ? 'bg-emerald-950 text-emerald-300' : 'bg-red-950 text-red-300')
                  }`}>
                    {bal >= 0 ? '+' : ''}{bal.toLocaleString('en-IN')}
                  </span>
                )}
              </button>
            );
          })}

          <div className="h-6 w-px bg-slate-600 mx-1 shrink-0"></div>

          {/* Total balance tab */}
          <button
            onClick={() => setActiveTab('TOTAL_BALANCE')}
            className={`px-5 py-2.5 rounded-lg text-xs font-black transition-all flex items-center gap-2 border shrink-0 ${
              activeTab === 'TOTAL_BALANCE'
                ? 'bg-blue-600 text-white border-blue-500 shadow-md scale-105'
                : 'bg-blue-950/60 text-blue-300 border-blue-800 hover:bg-blue-900/80 hover:text-white'
            }`}
          >
            <span className="material-symbols-outlined text-sm">account_balance_wallet</span>
            Total balance
          </button>
        </div>

        <button
          onClick={() => {
            const el = document.getElementById('staff-tabs-container');
            if (el) el.scrollBy({ left: 240, behavior: 'smooth' });
          }}
          className="hidden md:flex items-center justify-center p-1.5 rounded-lg bg-slate-900/90 text-yellow-400 hover:bg-slate-900 border border-slate-700 shadow-md ml-2 shrink-0 transition-all active:scale-95"
          title="Scroll Right"
        >
          <span className="material-symbols-outlined text-sm font-bold">chevron_right</span>
        </button>
      </div>

      {/* Main Content View */}
      {activeTab === 'TOTAL_BALANCE' ? (
        /* Overall Balance Overview Card View */
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
            <div className="bg-emerald-50 p-6 rounded-xl border border-emerald-200">
              <p className="text-[10px] font-bold uppercase tracking-widest text-emerald-800 mb-1">Combined Total Credit</p>
              <h3 className="text-3xl font-black text-emerald-700 font-headline font-mono">{formatCurrency(grandSummary.total_credit)}</h3>
            </div>
            <div className="bg-red-50 p-6 rounded-xl border border-red-200">
              <p className="text-[10px] font-bold uppercase tracking-widest text-red-800 mb-1">Combined Total Debit</p>
              <h3 className="text-3xl font-black text-red-700 font-headline font-mono">{formatCurrency(grandSummary.total_debit)}</h3>
            </div>
            <div className="bg-blue-50 p-6 rounded-xl border border-blue-200">
              <p className="text-[10px] font-bold uppercase tracking-widest text-blue-800 mb-1">Combined Net Balance</p>
              <h3 className="text-3xl font-black text-blue-800 font-headline font-mono">{formatCurrency(grandSummary.net_balance)}</h3>
            </div>
          </div>

          <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
            <h3 className="text-base font-extrabold text-slate-800 mb-4 font-headline flex items-center gap-2">
              <span className="material-symbols-outlined text-blue-700">group</span> Staff & Partner Ledger Summary
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {grandSummary.by_staff.map((st, idx) => (
                <div
                  key={idx}
                  onClick={() => setActiveTab(st.staff_name)}
                  className="bg-slate-50 p-4 rounded-xl border border-slate-200 hover:border-blue-300 transition-all cursor-pointer group"
                >
                  <div className="flex justify-between items-center mb-2">
                    <h4 className="font-extrabold text-sm text-slate-800 group-hover:text-blue-700 transition-colors">{st.staff_name}</h4>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800">View Ledger</span>
                  </div>
                  <div className="space-y-1 text-xs">
                    <div className="flex justify-between text-slate-500">
                      <span>Total Credit:</span>
                      <span className="font-bold text-emerald-700">{formatCurrency(st.total_credit)}</span>
                    </div>
                    <div className="flex justify-between text-slate-500">
                      <span>Total Debit:</span>
                      <span className="font-bold text-red-600">{formatCurrency(st.total_debit)}</span>
                    </div>
                    <div className="flex justify-between font-extrabold text-slate-800 pt-2 border-t border-slate-200 mt-2">
                      <span>Net Balance:</span>
                      <span className={`font-mono ${st.net_balance >= 0 ? 'text-blue-700' : 'text-red-700'}`}>
                        {formatCurrency(st.net_balance)}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Excel Table View matching input_file_1.png */
        <div className="bg-white rounded-xl shadow-md border border-slate-300 overflow-hidden">
          {/* Table Container */}
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[750px]">
              {/* Spreadsheet Yellow Header Row matching input_file_1.png */}
              <thead>
                <tr className="bg-yellow-300 text-slate-900 text-xs font-black uppercase tracking-wider border-b-2 border-slate-400">
                  <th className="py-3 px-4 text-center w-28 border-r border-yellow-400">Date</th>
                  <th className="py-3 px-4 text-left w-32 border-r border-yellow-400">Veh. No.</th>
                  <th className="py-3 px-4 text-left border-r border-yellow-400">Description</th>
                  <th className="py-3 px-4 text-right w-36 border-r border-yellow-400">Credit Amount</th>
                  <th className="py-3 px-4 text-right w-36 border-r border-yellow-400">Debit Amount</th>
                  <th className="py-3 px-4 text-right w-36 border-r border-yellow-400">Balance</th>
                  <th className="py-3 px-3 text-center w-20">Actions</th>
                </tr>
              </thead>
              <tbody className="text-xs font-medium text-slate-800 divide-y divide-slate-200">
                {loading ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 font-bold">
                      Loading ledger entries...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400 font-bold">
                      No ledger entries found for {activeTab}.
                    </td>
                  </tr>
                ) : (
                  entries.map((r) => (
                    <tr key={r.id} className="hover:bg-yellow-50/60 transition-colors">
                      <td className="py-3 px-4 text-center font-bold text-slate-600 border-r border-slate-200 font-mono">
                        {fmtDate(r.entry_date)}
                      </td>
                      <td className="py-3 px-4 font-extrabold text-slate-900 border-r border-slate-200 uppercase font-mono">
                        {r.veh_no || '—'}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-800 border-r border-slate-200">
                        {r.description}
                      </td>
                      <td className="py-3 px-4 text-right font-extrabold text-emerald-700 border-r border-slate-200 font-mono">
                        {r.credit_amount > 0 ? formatCurrency(r.credit_amount) : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-extrabold text-red-600 border-r border-slate-200 font-mono">
                        {r.debit_amount > 0 ? formatCurrency(r.debit_amount) : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-extrabold text-blue-900 border-r border-slate-200 font-mono bg-blue-50/30">
                        {formatCurrency(r.balance)}
                      </td>
                      <td className="py-3 px-3 text-center">
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => handleOpenEditModal(r)}
                            className="p-1 text-slate-400 hover:text-blue-600 transition-colors"
                            title="Edit"
                          >
                            <span className="material-symbols-outlined text-base">edit</span>
                          </button>
                          <button
                            onClick={() => handleDeleteEntry(r.id)}
                            className="p-1 text-slate-400 hover:text-red-600 transition-colors"
                            title="Delete"
                          >
                            <span className="material-symbols-outlined text-base">delete</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
              {/* Spreadsheet Summary Footer */}
              {!loading && entries.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-100 text-slate-900 text-xs font-black border-t-2 border-slate-400">
                    <td colSpan={3} className="py-3 px-4 text-right uppercase tracking-wider">
                      Total ({activeTab})
                    </td>
                    <td className="py-3 px-4 text-right font-extrabold text-emerald-700 font-mono">
                      {formatCurrency(summary.total_credit)}
                    </td>
                    <td className="py-3 px-4 text-right font-extrabold text-red-600 font-mono">
                      {formatCurrency(summary.total_debit)}
                    </td>
                    <td className="py-3 px-4 text-right font-black text-blue-900 font-mono text-sm bg-blue-100/50">
                      {formatCurrency(summary.net_balance)}
                    </td>
                    <td></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {/* Manual Entry Modal */}
      {isModalOpen && (
        <Modal
          title={editingEntry ? `Edit Ledger Entry (#${editingEntry.id})` : `New Staff / Partner Ledger Entry`}
          onClose={() => setIsModalOpen(false)}
          maxWidth="max-w-lg"
        >
          <div className="space-y-4 pt-1">
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                Staff / Account Name <span className="text-red-400">*</span>
              </label>
              <select
                value={form.staff_name}
                onChange={e => {
                  const name = e.target.value;
                  const match = tabs.find(t => t.name === name);
                  setForm({
                    ...form,
                    staff_name: name,
                    staff_id: match?.id ? String(match.id) : ''
                  });
                }}
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-600/20"
              >
                {tabs.map(t => (
                  <option key={t.name} value={t.name}>{t.name}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Date <span className="text-red-400">*</span>
                </label>
                <input
                  type="date"
                  value={form.entry_date}
                  onChange={e => setForm({ ...form, entry_date: e.target.value })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-600/20"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Vehicle No. (optional)
                </label>
                <input
                  type="text"
                  value={form.veh_no}
                  onChange={e => setForm({ ...form, veh_no: e.target.value.toUpperCase() })}
                  placeholder="GJ18AC7292, UPAD..."
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-600/20 placeholder:text-slate-300 font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                Description <span className="text-red-400">*</span>
              </label>
              <input
                type="text"
                value={form.description}
                onChange={e => setForm({ ...form, description: e.target.value })}
                placeholder="Innova - D/P work, Cash Withdraw, Bill payment..."
                className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-bold text-slate-800 focus:ring-2 focus:ring-blue-600/20 placeholder:text-slate-300"
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Entry Type <span className="text-red-400">*</span>
                </label>
                <select
                  value={form.entry_type}
                  onChange={e => setForm({ ...form, entry_type: e.target.value as 'credit' | 'debit' })}
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-extrabold focus:ring-2 focus:ring-blue-600/20"
                >
                  <option value="credit">Credit Amount (+ Money Credited)</option>
                  <option value="debit">Debit Amount (- Money Paid / Withdrawal)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                  Amount (₹) <span className="text-red-400">*</span>
                </label>
                <input
                  type="number"
                  value={form.amount}
                  onChange={e => setForm({ ...form, amount: e.target.value })}
                  placeholder="0.00"
                  className="w-full bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 text-xs font-extrabold text-slate-900 focus:ring-2 focus:ring-blue-600/20 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 pt-2">
              <input
                type="checkbox"
                id="syncCashLedger"
                checked={form.sync_cash_ledger}
                onChange={e => setForm({ ...form, sync_cash_ledger: e.target.checked })}
                className="w-4 h-4 rounded text-blue-700 border-slate-300 focus:ring-blue-600/20 cursor-pointer"
              />
              <label htmlFor="syncCashLedger" className="text-xs font-bold text-slate-600 cursor-pointer select-none">
                Sync with Cash Ledger (Record as Cash In / Cash Out entry)
              </label>
            </div>

            <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
              <button
                onClick={() => setIsModalOpen(false)}
                className="btn-secondary text-xs py-2.5 px-4"
              >
                Cancel
              </button>
              <button
                onClick={handleSubmitModal}
                disabled={saving}
                className="btn-primary text-xs py-2.5 px-5 flex items-center gap-1.5"
              >
                {saving ? (
                  <>
                    <span className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin"></span>
                    Saving...
                  </>
                ) : (
                  <>
                    <span className="material-symbols-outlined text-sm">save</span>
                    Save Entry
                  </>
                )}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </AnimatedPage>
  );
}

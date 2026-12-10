import { useCallback, useEffect, useState } from 'react';
import api from '../../api/axios';
import Modal from '../shared/Modal';
import { formatCurrency } from '../../utils/format';

interface Move {
  id: number; part_id: number; part_code: string; part_name: string; unit: string; move_type: string; qty: string; balance_after: string | null;
  unit_cost: string | null; vendor_name: string | null; bill_no: string | null; job_no: string | null; reg_no: string | null; note: string | null;
  user_name: string | null; created_at: string;
}

const TYPES: Record<string, { label: string; cls: string }> = {
  opening: { label: 'Opening', cls: 'bg-slate-100 text-slate-700' },
  in: { label: 'Stock in', cls: 'bg-emerald-100 text-emerald-800' },
  job: { label: 'Used on job', cls: 'bg-primary/10 text-primary' },
  sale: { label: 'Counter sale', cls: 'bg-sky-100 text-sky-800' },
  adjust: { label: 'Correction', cls: 'bg-amber-100 text-amber-800' },
};

export default function StockHistoryModal({ partId, partName, onClose }: { partId?: number; partName?: string; onClose: () => void }) {
  const [rows, setRows] = useState<Move[]>([]);
  const [type, setType] = useState('');
  const [jobNo, setJobNo] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/parts/movements', { params: { part_id: partId || undefined, type: type || undefined, job_no: jobNo.trim() || undefined } });
      setRows(r.data.data || []);
    } finally {
      setLoading(false);
    }
  }, [partId, type, jobNo]);
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t); }, [load]);

  return (
    <Modal title={partName ? `Stock history: ${partName}` : 'Stock history'} onClose={onClose} maxWidth="max-w-4xl">
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <select value={type} onChange={(e) => setType(e.target.value)} className="input-field !w-44">
            <option value="">All changes</option>
            {Object.entries(TYPES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <input value={jobNo} onChange={(e) => setJobNo(e.target.value)} placeholder="Job card no. (parts used on a job)" className="input-field !w-64" />
        </div>
        <div className="overflow-x-auto max-h-[60vh]">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface-card">
              <tr className="text-[10px] uppercase tracking-widest text-on-surface-muted text-left">
                <th className="py-2 pr-3">When</th>{!partId && <th className="py-2 pr-3">Part</th>}<th className="py-2 pr-3">What</th>
                <th className="py-2 pr-3 text-right">Qty</th><th className="py-2 pr-3 text-right">Stock after</th><th className="py-2 pr-3">Details</th>
              </tr>
            </thead>
            <tbody>
              {loading && rows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-on-surface-muted">Loading…</td></tr>}
              {!loading && rows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-on-surface-muted">No stock changes yet. Changes are recorded from now on.</td></tr>}
              {rows.map((m) => {
                const t = TYPES[m.move_type] || { label: m.move_type, cls: 'bg-slate-100 text-slate-700' };
                const q = Number(m.qty);
                return (
                  <tr key={m.id} className="border-t border-black/5 dark:border-white/10">
                    <td className="py-2 pr-3 text-xs text-on-surface-variant whitespace-nowrap">{new Date(m.created_at.replace(' ', 'T')).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</td>
                    {!partId && <td className="py-2 pr-3"><span className="font-semibold text-on-surface">{m.part_name}</span><span className="block text-[10px] font-mono text-on-surface-muted">{m.part_code}</span></td>}
                    <td className="py-2 pr-3"><span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${t.cls}`}>{t.label}</span></td>
                    <td className={`py-2 pr-3 text-right font-mono font-bold ${q < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{q > 0 ? '+' : ''}{q}</td>
                    <td className="py-2 pr-3 text-right font-mono">{m.balance_after === null ? '—' : Number(m.balance_after)}</td>
                    <td className="py-2 pr-3 text-xs text-on-surface-variant">
                      {m.job_no && <span className="font-semibold text-on-surface">{m.job_no}{m.reg_no ? ` · ${m.reg_no}` : ''} </span>}
                      {m.vendor_name && <span>{m.vendor_name} </span>}
                      {m.bill_no && <span>bill {m.bill_no} </span>}
                      {m.unit_cost !== null && <span>@ {formatCurrency(Number(m.unit_cost))} </span>}
                      {m.note && !m.vendor_name && <span>{m.note} </span>}
                      {m.user_name && <span className="text-on-surface-muted">· {m.user_name}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

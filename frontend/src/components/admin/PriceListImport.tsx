import { useState } from 'react';
import api from '../../api/axios';
import Modal from '../shared/Modal';
import { showToast } from '../shared/Toast';
import { apiError } from '../../utils/apiError';
import { formatCurrency } from '../../utils/format';
import { parsePriceList, PRICE_LIST_HELP, type PriceListTarget, type PriceRow } from '../../utils/priceList';

interface ResultRow { line: number; name: string; action: 'add' | 'update' | 'same' | 'error'; rate?: number; old_rate?: number; error?: string }
interface Result { dry_run: boolean; added: number; updated: number; same: number; errors: number; rows: ResultRow[] }

const URL: Record<PriceListTarget, string> = {
  catalog: '/service-catalog/import',
  wash: '/quick-job-cards/packages/import',
};
const TITLE: Record<PriceListTarget, string> = {
  catalog: 'Import service & parts prices',
  wash: 'Import wash & detailing prices',
};
const ACTION: Record<ResultRow['action'], [string, string]> = {
  add: ['New', 'bg-green-100 text-green-800'],
  update: ['Changed', 'bg-amber-100 text-amber-800'],
  same: ['No change', 'bg-gray-100 text-gray-600'],
  error: ['Skipped', 'bg-red-100 text-red-700'],
};

interface Props { target: PriceListTarget; onClose: () => void; onDone: () => void }

export default function PriceListImport({ target, onClose, onDone }: Props) {
  const [text, setText] = useState('');
  const [rows, setRows] = useState<PriceRow[]>([]);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const help = PRICE_LIST_HELP[target];

  const check = async (value = text) => {
    const parsed = parsePriceList(value, target);
    if (!parsed.rows.length) { showToast('Paste your price list first', 'warning'); return; }
    setBusy(true);
    try {
      const r = await api.post(URL[target], { rows: parsed.rows, dry_run: true });
      setRows(parsed.rows);
      setResult(r.data);
    } catch (err) {
      showToast(apiError(err, 'Could not read the price list'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post(URL[target], { rows, dry_run: false });
      const d: Result = r.data;
      showToast(`${d.added} added, ${d.updated} updated${d.errors ? `, ${d.errors} skipped` : ''}`, 'success');
      onDone();
      onClose();
    } catch (err) {
      showToast(apiError(err, 'Could not save the price list'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const readFile = (file: File | undefined) => {
    if (!file) return;
    if (!/\.(csv|txt|tsv)$/i.test(file.name)) {
      showToast('Choose a .csv file. In Excel use File → Save As → CSV, or copy the cells and paste them here.', 'warning');
      return;
    }
    file.text().then((t) => { setText(t); setResult(null); check(t); });
  };

  const changes = result ? result.added + result.updated : 0;

  return (
    <Modal title={TITLE[target]} onClose={onClose} maxWidth="max-w-3xl">
      {!result ? (
        <div className="space-y-4">
          <div className="text-sm text-on-surface-variant space-y-1">
            <p>Copy the rows from Excel or Google Sheets and paste them below, or choose a CSV file.</p>
            <p>Columns: <b className="text-on-surface">{help.columns}</b>. Only the name and price are needed. With a heading row the columns can be in any order.</p>
            <p>Names already in the list get the new price (and type, category or GST if given). Nothing is deleted.</p>
          </div>
          <textarea
            rows={10}
            className="input-field font-mono text-xs w-full"
            placeholder={help.example}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex flex-wrap items-center gap-3">
            <label className="btn-secondary cursor-pointer text-sm inline-flex items-center gap-2">
              <span className="material-symbols-outlined text-base">upload_file</span>
              Choose CSV file
              <input type="file" accept=".csv,.txt,.tsv,text/csv" className="hidden" onChange={(e) => { readFile(e.target.files?.[0]); e.target.value = ''; }} />
            </label>
            <button type="button" className="text-sm font-bold text-primary hover:underline" onClick={() => setText(help.example)}>
              Fill in an example
            </button>
            <div className="flex-1" />
            <button type="button" className="btn-secondary text-sm" onClick={onClose}>Cancel</button>
            <button type="button" className="btn-primary text-sm" disabled={busy || !text.trim()} onClick={() => check()}>
              {busy ? 'Checking…' : 'Check'}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2 text-sm">
            <span className="px-3 py-1 rounded-full bg-green-100 text-green-800 font-bold">{result.added} new</span>
            <span className="px-3 py-1 rounded-full bg-amber-100 text-amber-800 font-bold">{result.updated} changed</span>
            <span className="px-3 py-1 rounded-full bg-gray-100 text-gray-600 font-bold">{result.same} no change</span>
            {result.errors > 0 && <span className="px-3 py-1 rounded-full bg-red-100 text-red-700 font-bold">{result.errors} skipped</span>}
          </div>
          <div className="max-h-[50vh] overflow-auto border border-black/5 rounded-lg">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white dark:bg-slate-900">
                <tr className="text-[10px] uppercase tracking-widest text-on-surface-muted text-left">
                  <th className="py-2 px-3">Line</th><th className="py-2 px-3">Name</th>
                  <th className="py-2 px-3 text-right">Price</th><th className="py-2 px-3">What happens</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.line} className="border-t border-black/5">
                    <td className="py-1.5 px-3 text-on-surface-muted">{r.line}</td>
                    <td className="py-1.5 px-3">{r.name || <i className="text-on-surface-muted">blank</i>}</td>
                    <td className="py-1.5 px-3 text-right whitespace-nowrap">
                      {r.action === 'update' && r.old_rate !== undefined && r.old_rate !== r.rate && (
                        <span className="line-through text-on-surface-muted mr-2">{formatCurrency(r.old_rate)}</span>
                      )}
                      {r.rate !== undefined && formatCurrency(r.rate)}
                    </td>
                    <td className="py-1.5 px-3">
                      <span className={`px-2 py-0.5 rounded text-xs font-bold ${ACTION[r.action][1]}`}>{ACTION[r.action][0]}</span>
                      {r.error && <span className="ml-2 text-xs text-red-700">{r.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {target === 'wash' && (
            <p className="text-xs text-on-surface-variant">The price shown is the one used when no car size is picked (the sedan price if given).</p>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className="btn-secondary text-sm" onClick={() => setResult(null)}>Back</button>
            <button type="button" className="btn-primary text-sm" disabled={busy || changes === 0} onClick={save}>
              {busy ? 'Saving…' : changes === 0 ? 'Nothing to save' : `Save ${changes} ${changes === 1 ? 'item' : 'items'}`}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

import { useState, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';

const IMPORT_TYPES = [
  { value: 'customers', label: 'Customers', icon: 'group', desc: 'Import customer records' },
  { value: 'vehicles', label: 'Vehicles', icon: 'directions_car', desc: 'Import vehicle database' },
  { value: 'service_catalog', label: 'Service Catalog', icon: 'build', desc: 'Import services & parts' },
];

export default function DataImport() {
  const [importType, setImportType] = useState('customers');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<any>(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<any>(null);
  const [skipDupes, setSkipDupes] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const handlePreview = async () => {
    if (!file) { showToast('Select a file', 'error'); return; }
    const fd = new FormData();
    fd.append('file', file);
    fd.append('type', importType);
    try {
      const res = await api.post('/imports/preview', fd);
      setPreview(res.data);
      setResult(null);
      showToast(`${res.data.total_rows} rows found`, 'info');
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Preview failed', 'error');
    }
  };

  const handleImport = async () => {
    if (!file) return;
    setImporting(true);
    const fd = new FormData();
    fd.append('file', file);
    fd.append('type', importType);
    fd.append('skip_duplicates', skipDupes ? 'true' : 'false');
    try {
      const res = await api.post('/imports/execute', fd);
      setResult(res.data);
      setPreview(null);
      showToast(res.data.message, 'success');
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Import failed', 'error');
    } finally {
      setImporting(false);
    }
  };

  const reset = () => {
    setFile(null);
    setPreview(null);
    setResult(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-12 space-y-6">
      <div>
        <h1 className="font-headline text-2xl font-extrabold text-on-surface">Data Import</h1>
        <p className="text-sm text-on-surface-muted mt-0.5">Import customers, vehicles, or services from Excel/CSV files</p>
      </div>

      {/* Type Selection */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {IMPORT_TYPES.map(t => (
          <motion.button key={t.value} whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.98 }}
            onClick={() => { setImportType(t.value); reset(); }}
            className={`p-5 rounded-xl border-2 text-left transition-all ${importType === t.value ? 'border-primary bg-primary/5 shadow-sm' : 'border-gray-200 bg-white hover:border-gray-300'}`}>
            <div className="flex items-center gap-3">
              <div className={`w-10 h-10 rounded-xl flex items-center justify-center ${importType === t.value ? 'bg-primary/10' : 'bg-gray-100'}`}>
                <span className={`material-symbols-outlined text-xl ${importType === t.value ? 'text-primary' : 'text-gray-400'}`}>{t.icon}</span>
              </div>
              <div>
                <p className="font-bold text-on-surface text-sm">{t.label}</p>
                <p className="text-[11px] text-on-surface-muted">{t.desc}</p>
              </div>
            </div>
          </motion.button>
        ))}
      </div>

      {/* Upload Area */}
      <div className="bg-white rounded-xl shadow-sm p-6">
        <div className="border-2 border-dashed border-gray-200 rounded-xl p-8 text-center hover:border-primary/40 transition-colors">
          <span className="material-symbols-outlined text-4xl text-gray-300 block mb-3">upload_file</span>
          <p className="font-bold text-on-surface mb-1">Upload {IMPORT_TYPES.find(t => t.value === importType)?.label} File</p>
          <p className="text-xs text-on-surface-muted mb-4">Supported: .xlsx, .xls, .csv (max 10MB)</p>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" onChange={e => { setFile(e.target.files?.[0] || null); setPreview(null); setResult(null); }} className="hidden" id="import-file" />
          <label htmlFor="import-file" className="btn-primary text-sm py-2.5 px-6 cursor-pointer inline-flex items-center gap-2">
            <span className="material-symbols-outlined text-lg">folder_open</span>Choose File
          </label>
          {file && <p className="mt-3 text-sm font-bold text-primary">{file.name}</p>}
        </div>

        {file && !preview && !result && (
          <div className="mt-4 flex items-center justify-between">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={skipDupes} onChange={e => setSkipDupes(e.target.checked)} className="rounded border-gray-300 text-primary focus:ring-primary" />
              <span className="text-on-surface-muted">Skip duplicate records</span>
            </label>
            <button onClick={handlePreview} className="btn-primary text-sm py-2.5 px-6 flex items-center gap-2">
              <span className="material-symbols-outlined text-lg">preview</span>Preview Data
            </button>
          </div>
        )}
      </div>

      {/* Preview */}
      <AnimatePresence>
        {preview && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="bg-white rounded-xl shadow-sm overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="font-headline font-bold text-on-surface">Preview: {preview.file_name}</h3>
                <p className="text-xs text-on-surface-muted mt-0.5">{preview.total_rows} rows • Columns: {preview.file_columns?.join(', ')}</p>
              </div>
              <div className="flex gap-3">
                <button onClick={reset} className="btn-secondary text-sm py-2 px-4">Cancel</button>
                <button onClick={handleImport} disabled={importing} className="btn-primary text-sm py-2 px-6 disabled:opacity-60 flex items-center gap-2">
                  {importing ? <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" /> : <span className="material-symbols-outlined text-lg">upload</span>}
                  {importing ? 'Importing…' : `Import ${preview.total_rows} Records`}
                </button>
              </div>
            </div>
            <div className="overflow-x-auto max-h-[400px]">
              <table className="data-table min-w-[700px]">
                <thead><tr>{preview.file_columns?.map((c: string) => <th key={c}>{c}</th>)}</tr></thead>
                <tbody>
                  {preview.preview?.slice(0, 20).map((r: any, i: number) => (
                    <tr key={i} className="hover:bg-blue-50/30">
                      {preview.file_columns?.map((c: string) => <td key={c}><span className="text-sm">{r.data?.[c] ?? r[c] ?? '—'}</span></td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Result */}
      <AnimatePresence>
        {result && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="bg-white rounded-xl shadow-sm p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 bg-emerald-100 rounded-xl flex items-center justify-center"><span className="material-symbols-outlined text-emerald-600 text-xl">check_circle</span></div>
              <div><h3 className="font-headline font-bold text-on-surface">{result.message}</h3></div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="p-4 bg-emerald-50 rounded-xl text-center"><p className="text-2xl font-bold text-emerald-600">{result.imported}</p><p className="text-xs text-on-surface-muted font-bold">Imported</p></div>
              <div className="p-4 bg-amber-50 rounded-xl text-center"><p className="text-2xl font-bold text-amber-600">{result.skipped}</p><p className="text-xs text-on-surface-muted font-bold">Skipped</p></div>
              <div className="p-4 bg-red-50 rounded-xl text-center"><p className="text-2xl font-bold text-red-600">{result.errors}</p><p className="text-xs text-on-surface-muted font-bold">Errors</p></div>
            </div>
            {result.error_details?.length > 0 && (
              <div className="mt-4 max-h-[200px] overflow-y-auto">
                <p className="text-xs font-bold text-red-500 mb-2">Errors:</p>
                {result.error_details.map((e: any, i: number) => (
                  <p key={i} className="text-xs text-red-400 mb-1">Row {e.row}: {e.errors?.join(', ')}</p>
                ))}
              </div>
            )}
            <button onClick={reset} className="mt-4 btn-secondary text-sm py-2 px-5">Import Another</button>
          </motion.div>
        )}
      </AnimatePresence>
    </AnimatedPage>
  );
}

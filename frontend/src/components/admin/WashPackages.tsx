import { useCallback, useEffect, useState } from 'react';
import api from '../../api/axios';
import Modal from '../shared/Modal';
import { showToast } from '../shared/Toast';
import { formatCurrency } from '../../utils/format';
import { apiError } from '../../utils/apiError';
import { CAR_SIZES, PACKAGE_CATEGORIES, type WashPackage } from '../../utils/washPackages';
import PriceListImport from './PriceListImport';

const empty = { service_name: '', category: 'wash', includes: '', default_rate: '', price_hatch: '', price_sedan: '', price_suv: '', price_luxury: '', duration_min: '', sort_order: '0', is_active: true };
type Form = typeof empty;

export default function WashPackages() {
  const [rows, setRows] = useState<WashPackage[]>([]);
  const [form, setForm] = useState<(Form & { id?: number }) | null>(null);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(async () => {
    const r = await api.get('/quick-job-cards/packages');
    setRows(r.data.data || []);
  }, []);
  useEffect(() => { load().catch(() => showToast('Could not load packages', 'error')); }, [load]);

  const edit = (p: WashPackage) => setForm({
    id: p.id, service_name: p.service_name, category: p.category || 'wash', includes: p.includes || '',
    default_rate: String(p.default_rate ?? ''), price_hatch: p.price_hatch === null ? '' : String(p.price_hatch), price_sedan: p.price_sedan === null ? '' : String(p.price_sedan),
    price_suv: p.price_suv === null ? '' : String(p.price_suv), price_luxury: p.price_luxury === null ? '' : String(p.price_luxury),
    duration_min: p.duration_min === null ? '' : String(p.duration_min), sort_order: String(p.sort_order || 0), is_active: !!p.is_active,
  });

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      if (form.id) await api.put(`/quick-job-cards/packages/${form.id}`, form);
      else await api.post('/quick-job-cards/packages', form);
      showToast('Package saved', 'success');
      setForm(null);
      load();
    } catch (err) {
      showToast(apiError(err, 'Could not save'), 'error');
    } finally {
      setSaving(false);
    }
  };
  const hide = async (p: WashPackage) => {
    try {
      await api.delete(`/quick-job-cards/packages/${p.id}`);
      showToast('Package hidden', 'success');
      load();
    } catch {
      showToast('Could not hide', 'error');
    }
  };

  const price = (v: string | number | null) => (v === null || v === '' ? '—' : formatCurrency(Number(v)));
  const set = (k: keyof Form, v: string | boolean) => setForm((f) => (f ? { ...f, [k]: v } : f));

  return (
    <div className="glass-card-solid p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-[220px]">
          <h3 className="text-base font-bold text-on-surface">Wash and detailing packages</h3>
          <p className="text-xs text-on-surface-variant">Shown on the quick job card. Set a price for each car size; the right one is filled in when the car size is picked.</p>
        </div>
        <button type="button" onClick={() => setImporting(true)} className="btn-secondary text-sm">Import price list</button>
        <button type="button" onClick={() => setForm({ ...empty })} className="btn-primary text-sm">Add package</button>
      </div>
      {importing && (
        <PriceListImport target="wash" onClose={() => setImporting(false)} onDone={() => { load().catch(() => {}); }} />
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-[10px] uppercase tracking-widest text-on-surface-muted text-left">
              <th className="py-2 pr-3">Package</th><th className="py-2 pr-3">Type</th>
              {CAR_SIZES.map((s) => <th key={s.key} className="py-2 pr-3 text-right">{s.label}</th>)}
              <th className="py-2 pr-3 text-right">Time</th><th className="py-2" />
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={8} className="py-6 text-center text-on-surface-muted">No packages yet. Add your wash and detailing price list.</td></tr>}
            {rows.map((p) => (
              <tr key={p.id} className={`border-t border-black/5 dark:border-white/10 ${p.is_active ? '' : 'opacity-50'}`}>
                <td className="py-2 pr-3">
                  <span className="font-semibold text-on-surface">{p.service_name}</span>
                  {!p.is_active && <span className="ml-2 text-[10px] font-bold text-on-surface-muted">hidden</span>}
                  {p.includes && <span className="block text-[11px] text-on-surface-variant">{p.includes}</span>}
                </td>
                <td className="py-2 pr-3 text-xs text-on-surface-variant capitalize">{p.category || 'wash'}</td>
                {CAR_SIZES.map((s) => <td key={s.key} className="py-2 pr-3 text-right font-mono text-xs">{price(p[`price_${s.key}` as const])}</td>)}
                <td className="py-2 pr-3 text-right text-xs text-on-surface-variant">{p.duration_min ? `${p.duration_min} min` : '—'}</td>
                <td className="py-2 text-right whitespace-nowrap">
                  <button type="button" onClick={() => edit(p)} className="text-xs font-bold text-primary mr-3">Edit</button>
                  {!!p.is_active && <button type="button" onClick={() => hide(p)} className="text-xs font-bold text-red-600">Hide</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {form && (
        <Modal title={form.id ? 'Edit package' : 'New package'} onClose={() => setForm(null)} maxWidth="max-w-xl">
          <div className="space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="input-label">Name</label>
                <input value={form.service_name} onChange={(e) => set('service_name', e.target.value)} maxLength={200} className="input-field" placeholder="e.g. Foam wash" autoFocus />
              </div>
              <div>
                <label className="input-label">Type</label>
                <select value={form.category} onChange={(e) => set('category', e.target.value)} className="input-field">
                  {PACKAGE_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="input-label">What is included</label>
              <input value={form.includes} onChange={(e) => set('includes', e.target.value)} maxLength={500} className="input-field" placeholder="e.g. Foam wash, vacuum, tyre shine, dashboard polish" />
            </div>
            <div>
              <label className="input-label">Price by car size (₹)</label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {CAR_SIZES.map((s) => (
                  <div key={s.key}>
                    <span className="text-[10px] font-bold text-on-surface-muted">{s.label}</span>
                    <input type="number" min={0} value={form[`price_${s.key}` as keyof Form] as string} onChange={(e) => set(`price_${s.key}` as keyof Form, e.target.value)} className="input-field" />
                  </div>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="input-label">Price if size not picked</label>
                <input type="number" min={0} value={form.default_rate} onChange={(e) => set('default_rate', e.target.value)} className="input-field" placeholder="Sedan price" />
              </div>
              <div>
                <label className="input-label">Time (minutes)</label>
                <input type="number" min={0} value={form.duration_min} onChange={(e) => set('duration_min', e.target.value)} className="input-field" />
              </div>
              <div>
                <label className="input-label">Order in list</label>
                <input type="number" value={form.sort_order} onChange={(e) => set('sort_order', e.target.value)} className="input-field" />
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm text-on-surface">
              <input type="checkbox" checked={form.is_active} onChange={(e) => set('is_active', e.target.checked)} /> Show on the quick job card
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setForm(null)} className="btn-secondary">Cancel</button>
              <button type="button" disabled={saving || !form.service_name.trim()} onClick={save} className="btn-primary">Save</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

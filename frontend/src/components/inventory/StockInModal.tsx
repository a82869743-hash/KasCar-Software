import { useEffect, useMemo, useState } from 'react';
import api from '../../api/axios';
import Modal from '../shared/Modal';
import { showToast } from '../shared/Toast';
import { apiError } from '../../utils/apiError';
import { formatCurrency } from '../../utils/format';
import BarcodeScanner from '../BarcodeScanner';

export interface StockPart { id: number; part_code: string; part_name: string; unit: string; buying_price: number | string; selling_price: number | string; stock_qty: number | string; barcode?: string | null; vendor_id?: number | null }
interface Vendor { id: number; name: string; is_active: number }
interface Line { part_id: number; qty: string; unit_cost: string; selling_price: string }

const PAID = [
  { key: 'credit', label: 'On credit (pay later)' },
  { key: 'cash', label: 'Paid cash' },
  { key: 'upi', label: 'Paid UPI' },
  { key: 'bank', label: 'Paid bank transfer' },
  { key: 'card', label: 'Paid card' },
  { key: 'cheque', label: 'Paid cheque' },
];
const today = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);

export default function StockInModal({ parts, firstPart, onClose, onSaved }: {
  parts: StockPart[]; firstPart?: StockPart | null; onClose: () => void; onSaved: () => void;
}) {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [vendorId, setVendorId] = useState(firstPart?.vendor_id ? String(firstPart.vendor_id) : '');
  const [paid, setPaid] = useState('cash');
  const [billNo, setBillNo] = useState('');
  const [billDate, setBillDate] = useState(today());
  const [dueDate, setDueDate] = useState('');
  const [gst, setGst] = useState('');
  const [lines, setLines] = useState<Line[]>(() => (firstPart ? [{ part_id: firstPart.id, qty: '1', unit_cost: String(Number(firstPart.buying_price) || ''), selling_price: '' }] : []));
  const [pick, setPick] = useState('');
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.get('/parts/vendor-options').then((r) => setVendors((r.data.vendors || []).filter((v: Vendor) => v.is_active))).catch(() => {});
  }, []);

  const byId = useMemo(() => new Map(parts.map((p) => [p.id, p])), [parts]);
  const addPart = (p: StockPart | undefined) => {
    if (!p) return;
    setLines((prev) => {
      const at = prev.findIndex((l) => l.part_id === p.id);
      if (at >= 0) return prev.map((l, i) => (i === at ? { ...l, qty: String((Number(l.qty) || 0) + 1) } : l));
      return [...prev, { part_id: p.id, qty: '1', unit_cost: String(Number(p.buying_price) || ''), selling_price: '' }];
    });
    if (!vendorId && p.vendor_id) setVendorId(String(p.vendor_id));
    setPick('');
  };
  const onPick = (value: string) => {
    setPick(value);
    const p = parts.find((x) => `${x.part_name} (${x.part_code})` === value);
    if (p) addPart(p);
  };
  const onScan = (code: string) => {
    setScanning(false);
    const p = parts.find((x) => x.barcode === code || x.part_code === code);
    if (p) { addPart(p); showToast(`Added ${p.part_name}`, 'success'); }
    else showToast(`No part has the code ${code}. Add it to the part first (Edit part → Barcode).`, 'error');
  };

  const subtotal = lines.reduce((s, l) => s + (Number(l.qty) || 0) * (Number(l.unit_cost) || 0), 0);
  const total = Math.round((subtotal + (Number(gst) || 0)) * 100) / 100;
  const vendorName = vendors.find((v) => String(v.id) === vendorId)?.name;

  const save = async () => {
    if (!lines.length) return showToast('Add at least one part', 'error');
    if (paid === 'credit' && !vendorId) return showToast('Pick the supplier to buy on credit', 'error');
    setSaving(true);
    try {
      const r = await api.post('/parts/stock-in', {
        vendor_id: vendorId ? Number(vendorId) : null, paid, bill_no: billNo, bill_date: billDate,
        due_date: paid === 'credit' ? dueDate : '', gst_amount: gst || 0, lines,
      });
      showToast(r.data.message, 'success');
      onSaved();
    } catch (err) {
      showToast(apiError(err, 'Could not save'), 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="Stock in (goods received)" onClose={onClose} maxWidth="max-w-3xl">
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="input-label">Supplier</label>
            <select value={vendorId} onChange={(e) => setVendorId(e.target.value)} className="input-field">
              <option value="">No supplier / not listed</option>
              {vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </div>
          <div>
            <label className="input-label">Bill no.</label>
            <input value={billNo} onChange={(e) => setBillNo(e.target.value)} maxLength={60} className="input-field" />
          </div>
          <div>
            <label className="input-label">Bill date</label>
            <input type="date" value={billDate} max={today()} onChange={(e) => setBillDate(e.target.value)} className="input-field" />
          </div>
        </div>

        <div className="flex gap-2">
          <input list="stockin-parts" value={pick} onChange={(e) => onPick(e.target.value)} placeholder="Type a part name or code to add it" className="input-field flex-1" />
          <datalist id="stockin-parts">
            {parts.map((p) => <option key={p.id} value={`${p.part_name} (${p.part_code})`} />)}
          </datalist>
          <button type="button" onClick={() => setScanning(true)} className="btn-secondary whitespace-nowrap">
            <span className="material-symbols-outlined text-[18px]">barcode_scanner</span> Scan
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-[10px] uppercase tracking-widest text-on-surface-muted text-left">
                <th className="py-2 pr-2">Part</th><th className="py-2 pr-2 w-24">Qty</th><th className="py-2 pr-2 w-28">Cost each (₹)</th>
                <th className="py-2 pr-2 w-28">New MRP (₹)</th><th className="py-2 pr-2 text-right">Amount</th><th />
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-on-surface-muted text-xs">Add parts by name, code or scanning.</td></tr>}
              {lines.map((l, i) => {
                const p = byId.get(l.part_id);
                const set = (k: keyof Line, v: string) => setLines((prev) => prev.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
                return (
                  <tr key={l.part_id} className="border-t border-black/5 dark:border-white/10">
                    <td className="py-2 pr-2">
                      <span className="font-semibold text-on-surface">{p?.part_name}</span>
                      <span className="block text-[10px] text-on-surface-muted font-mono">{p?.part_code} · in stock {Number(p?.stock_qty || 0)} {p?.unit}</span>
                    </td>
                    <td className="py-2 pr-2"><input type="number" min={0} step="any" value={l.qty} onChange={(e) => set('qty', e.target.value)} className="input-field !py-1.5" aria-label="Quantity" /></td>
                    <td className="py-2 pr-2"><input type="number" min={0} step="any" value={l.unit_cost} onChange={(e) => set('unit_cost', e.target.value)} className="input-field !py-1.5" aria-label="Cost each" /></td>
                    <td className="py-2 pr-2"><input type="number" min={0} step="any" value={l.selling_price} placeholder={String(Number(p?.selling_price) || '')} onChange={(e) => set('selling_price', e.target.value)} className="input-field !py-1.5" aria-label="New MRP" /></td>
                    <td className="py-2 pr-2 text-right font-mono">{formatCurrency((Number(l.qty) || 0) * (Number(l.unit_cost) || 0))}</td>
                    <td className="py-2 text-right">
                      <button type="button" onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))} className="text-red-600" aria-label="Remove line">
                        <span className="material-symbols-outlined text-[18px]">close</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="input-label">GST on the bill (₹)</label>
            <input type="number" min={0} step="any" value={gst} onChange={(e) => setGst(e.target.value)} className="input-field" placeholder="0" />
          </div>
          <div>
            <label className="input-label">Payment</label>
            <select value={paid} onChange={(e) => setPaid(e.target.value)} className="input-field">
              {PAID.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </div>
          {paid === 'credit' ? (
            <div>
              <label className="input-label">Pay by (optional)</label>
              <input type="date" value={dueDate} min={billDate} onChange={(e) => setDueDate(e.target.value)} className="input-field" />
            </div>
          ) : <div />}
        </div>

        <div className="rounded-xl bg-surface-hover/60 p-3 flex flex-wrap items-center gap-3">
          <div className="flex-1 text-xs text-on-surface-variant">
            {paid === 'credit'
              ? (vendorName ? `${formatCurrency(total)} will be added to what you owe ${vendorName}.` : 'Pick the supplier to buy on credit.')
              : `${formatCurrency(total)} goes out of the ${paid === 'cash' ? 'Cash' : 'UPI & Bank'} book as Spare Parts Purchase.`}
          </div>
          <span className="text-lg font-black text-primary font-mono">{formatCurrency(total)}</span>
          <button type="button" disabled={saving || !lines.length} onClick={save} className="btn-primary">{saving ? 'Saving…' : 'Add to stock'}</button>
        </div>
      </div>
      {scanning && <BarcodeScanner onCode={onScan} onClose={() => setScanning(false)} />}
    </Modal>
  );
}

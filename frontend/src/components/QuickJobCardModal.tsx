import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import Modal from './shared/Modal';
import api from '../api/axios';
import { showToast } from './shared/Toast';
import { formatCurrency } from '../utils/format';
import { CAR_SIZES, packagePrice, type CarSize } from '../utils/washPackages';

interface QuickService {
  id: number;
  service_name: string;
  default_rate: number;
  sort_order: number;
  category?: string;
  includes?: string | null;
  price_hatch?: number | string | null;
  price_sedan?: number | string | null;
  price_suv?: number | string | null;
  price_luxury?: number | string | null;
  duration_min?: number | null;
}

interface SelectedService {
  service_name: string;
  rate: number;
  qty: number;
  amount: number;
}

interface Props {
  /** Opened from an enquiry on the Leads page: fills in the customer and marks the enquiry converted */
  leadId?: number | null;
  onClose: () => void;
  onCreated: (data: { id: number; job_no: string; tracking_url: string; public_token: string }) => void;
}

export default function QuickJobCardModal({ leadId = null, onClose, onCreated }: Props) {
  const [quickServices, setQuickServices] = useState<QuickService[]>([]);
  const [selectedServices, setSelectedServices] = useState<SelectedService[]>([]);
  const [carSize, setCarSize] = useState<CarSize | ''>('');
  const priceOf = (svc: QuickService, size: CarSize | '' = carSize) => packagePrice({
    default_rate: svc.default_rate, price_hatch: svc.price_hatch ?? null, price_sedan: svc.price_sedan ?? null,
    price_suv: svc.price_suv ?? null, price_luxury: svc.price_luxury ?? null,
  }, size);
  // Picking a car size re-prices the packages already chosen
  const pickSize = (size: CarSize | '') => {
    setCarSize(size);
    setSelectedServices(prev => prev.map(sel => {
      const pkg = quickServices.find(q => q.service_name === sel.service_name);
      if (!pkg) return sel;
      const rate = priceOf(pkg, size);
      return { ...sel, rate, amount: rate * sel.qty };
    }));
  };
  const [customService, setCustomService] = useState('');
  const [customRate, setCustomRate] = useState('');
  const [saving, setSaving] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [saveCustomService, setSaveCustomService] = useState(false);

  // Form fields
  const [regNo, setRegNo] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [mobile, setMobile] = useState('');
  const [carName, setCarName] = useState('');
  const [variant, setVariant] = useState('');
  const [fuelType, setFuelType] = useState<'petrol' | 'diesel' | 'cng' | 'electric' | 'hybrid'>('petrol');
  const [fuelLevel, setFuelLevel] = useState<'Empty' | '1/4' | '1/2' | '3/4' | 'Full'>('1/2');
  const [chargingPct, setChargingPct] = useState('80');
  const [odometer, setOdometer] = useState('');

  useEffect(() => {
    if (!leadId) return;
    api.get(`/leads/${leadId}`).then((r) => {
      const l = r.data;
      setOwnerName(l.customer_name || '');
      setMobile(l.mobile_no || '');
      if (l.reg_no) setRegNo(l.reg_no);
      if (l.car_model) setCarName(l.car_model);
    }).catch(() => {});
  }, [leadId]);

  // Auto-fill suggestions state
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeField, setActiveField] = useState<'regNo' | 'ownerName' | 'mobile' | null>(null);

  const handleSearch = async (val: string, field: 'regNo' | 'ownerName' | 'mobile') => {
    setActiveField(field);
    if (!val || val.length < 2) {
      setSuggestions([]);
      setShowSuggestions(false);
      return;
    }
    try {
      const res = await api.get(`/customers/search-connected`, { params: { q: val } });
      setSuggestions(res.data.data || []);
      setShowSuggestions(true);
    } catch (err) {
      console.error('Connected search error:', err);
      setSuggestions([]);
    }
  };

  const handleSelectSuggestion = (sug: any) => {
    if (sug.reg_no) setRegNo(sug.reg_no);
    setOwnerName(sug.customer_name || '');
    setMobile(sug.customer_mobile || sug.mobile_no || '');
    if (sug.make || sug.model) {
      setCarName([sug.make, sug.model].filter(Boolean).join(' '));
    } else if (sug.car_name) {
      setCarName(sug.car_name);
    }
    if (sug.variant) setVariant(sug.variant);
    if (sug.fuel_type) {
      const ft = String(sug.fuel_type).toLowerCase();
      if (['petrol', 'diesel', 'cng', 'electric', 'hybrid'].includes(ft)) {
        setFuelType(ft as any);
      } else if (ft === 'ev') {
        setFuelType('electric');
      }
    }
    if (sug.fuel_level) setFuelLevel(sug.fuel_level);
    if (sug.charging_pct) setChargingPct(String(sug.charging_pct));
    if (sug.odometer) setOdometer(String(sug.odometer));
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveField(null);
  };

  const renderSuggestions = (field: 'regNo' | 'ownerName' | 'mobile') => {
    if (!showSuggestions || activeField !== field || suggestions.length === 0) return null;
    return (
      <div className="absolute left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto z-50">
        {suggestions.map((sug, idx) => (
          <div
            key={idx}
            onMouseDown={() => handleSelectSuggestion(sug)}
            className="p-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-50 last:border-0 text-xs font-medium text-on-surface"
          >
            <div className="font-bold text-on-surface flex justify-between">
              <span>{sug.customer_name}</span>
              <span className="font-mono text-[10px] text-slate-400">{sug.customer_mobile || sug.mobile_no}</span>
            </div>
            {sug.reg_no && (
              <div className="text-[10px] text-slate-500 mt-0.5">
                🚗 {sug.reg_no} · {[sug.make, sug.model, sug.variant].filter(Boolean).join(' ')}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  useEffect(() => {
    api.get('/quick-job-cards/quick-services')
      .then(res => {
        const raw = res.data.data || [];
        const unique: QuickService[] = [];
        const seen = new Set<string>();
        for (const item of raw) {
          if (!seen.has(item.service_name)) {
            seen.add(item.service_name);
            unique.push(item);
          }
        }
        setQuickServices(unique);
      })
      .catch(() => {});
  }, []);

  const toggleService = (svc: QuickService) => {
    const exists = selectedServices.find(s => s.service_name === svc.service_name);
    if (exists) {
      setSelectedServices(prev => prev.filter(s => s.service_name !== svc.service_name));
    } else {
      const rate = priceOf(svc);
      setSelectedServices(prev => [...prev, {
        service_name: svc.service_name,
        rate,
        qty: 1,
        amount: rate
      }]);
    }
  };

  const isSelected = (name: string) => selectedServices.some(s => s.service_name === name);

  const subtotal = selectedServices.reduce((sum, s) => sum + (parseFloat(String(s.amount)) || 0), 0)
    + (customService.trim() ? parseFloat(customRate) || 0 : 0);
  const gstAmount = subtotal * 0.18;
  const total = subtotal + gstAmount;

  const handleSubmit = async () => {
    if (!regNo.trim() || !ownerName.trim() || !mobile.trim()) {
      showToast('Enter the car number, owner name and mobile', 'error');
      return;
    }
    if (selectedServices.length === 0 && !customService.trim()) {
      showToast('Please select at least one service', 'error');
      return;
    }

    setSaving(true);
    try {
      const res = await api.post('/quick-job-cards', {
        reg_no: regNo.toUpperCase().trim(),
        owner_name: ownerName.trim(),
        mobile: mobile.trim(),
        car_name: carName.trim(),
        variant: variant.trim(),
        fuel_type: fuelType,
        fuel_level: fuelType === 'electric' ? null : fuelLevel,
        charging_pct: fuelType === 'electric' ? (chargingPct || '80') : null,
        odometer: odometer.trim(),
        car_size: carSize || null,
        services: selectedServices,
        custom_service: customService.trim(),
        custom_service_rate: customRate,
        save_custom_service: saveCustomService,
        lead_id: leadId || undefined
      });
      showToast(`Quick job ${res.data.job_no} created!`, 'success');
      onCreated(res.data);
    } catch (err: any) {
      showToast(err?.response?.data?.error || 'Failed to create job card', 'error');
    } finally {
      setSaving(false);
    }
  };

  const inputCls = "w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300";

  return (
    <Modal title="⚡ Quick Job Card" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-5 max-h-[70vh] overflow-y-auto pr-1">

        {/* ── Customer Details ── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="relative">
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Reg. No <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={regNo}
              onChange={(e) => {
                const val = e.target.value.toUpperCase();
                setRegNo(val);
                handleSearch(val, 'regNo');
              }}
              onFocus={() => { if (regNo) setShowSuggestions(true); setActiveField('regNo'); }}
              onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
              placeholder="GJ-06-XX-0000"
              className={inputCls}
              autoFocus
            />
            {renderSuggestions('regNo')}
          </div>
          <div className="relative">
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Owner Name <span className="text-red-400">*</span>
            </label>
            <input
              type="text"
              value={ownerName}
              onChange={(e) => {
                const val = e.target.value;
                setOwnerName(val);
                handleSearch(val, 'ownerName');
              }}
              onFocus={() => { if (ownerName) setShowSuggestions(true); setActiveField('ownerName'); }}
              onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
              placeholder="Customer name"
              className={inputCls}
            />
            {renderSuggestions('ownerName')}
          </div>
          <div className="relative">
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Mobile <span className="text-red-400">*</span>
            </label>
            <input
              type="tel"
              value={mobile}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, '').slice(0, 10);
                setMobile(val);
                handleSearch(val, 'mobile');
              }}
              onFocus={() => { if (mobile) setShowSuggestions(true); setActiveField('mobile'); }}
              onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
              placeholder="9876543210"
              maxLength={10}
              className={inputCls}
            />
            {renderSuggestions('mobile')}
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Car Name / Model <span className="text-on-surface-muted font-normal normal-case">(optional)</span>
            </label>
            <input
              type="text"
              value={carName}
              onChange={(e) => setCarName(e.target.value)}
              placeholder="Swift Dzire, Creta, i20..."
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Variant
            </label>
            <input
              type="text"
              value={variant}
              onChange={(e) => setVariant(e.target.value)}
              placeholder="e.g. VXI, ZXI+, SX, AT"
              className={inputCls}
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Fuel Type
            </label>
            <div className="grid grid-cols-5 gap-1 pt-0.5">
              {[
                { id: 'petrol', label: 'Petrol' },
                { id: 'diesel', label: 'Diesel' },
                { id: 'cng', label: 'CNG' },
                { id: 'electric', label: 'EV' },
                { id: 'hybrid', label: 'Hybrid' },
              ].map(f => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFuelType(f.id as any)}
                  className={`py-2 px-1 text-center rounded-lg text-xs font-bold transition-all border ${
                    fuelType === f.id
                      ? 'bg-blue-700 text-white border-blue-700 shadow-sm'
                      : 'bg-slate-50 text-slate-600 border-transparent hover:bg-slate-100 hover:text-slate-900'
                  }`}
                >
                  <span className="block truncate">{f.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
              Odometer (KM)
            </label>
            <input
              type="number"
              value={odometer}
              onChange={(e) => setOdometer(e.target.value)}
              placeholder="e.g. 45200"
              className={inputCls}
            />
          </div>

          <div className="sm:col-span-2 bg-slate-50/80 p-3.5 rounded-xl border border-slate-100">
            <div className="flex justify-between items-center mb-2.5">
              <label className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                <span className="material-symbols-outlined text-base text-blue-600">
                  {fuelType === 'electric' ? 'battery_charging_full' : 'local_gas_station'}
                </span>
                {fuelType === 'electric' ? 'EV Battery Meter' : 'Fuel Meter'}
              </label>
              <span className="text-xs font-extrabold px-2.5 py-0.5 rounded-full bg-blue-100/70 text-blue-800">
                {fuelType === 'electric' ? `${chargingPct}% Charged` : fuelLevel}
              </span>
            </div>

            {fuelType === 'electric' ? (
              <div className="space-y-2">
                <input
                  type="range"
                  min="0"
                  max="100"
                  value={chargingPct}
                  onChange={(e) => setChargingPct(e.target.value)}
                  className="w-full h-2.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-700"
                />
                <div className="flex justify-between text-[11px] text-slate-500 font-bold px-1">
                  {['0%', '25%', '50%', '75%', '100%'].map(pct => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => setChargingPct(pct.replace('%', ''))}
                      className="hover:text-blue-700 cursor-pointer"
                    >
                      {pct}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-5 gap-2">
                {([
                  { id: 'Empty', label: 'Empty (E)', sub: '0%' },
                  { id: '1/4', label: '1/4', sub: '25%' },
                  { id: '1/2', label: '1/2', sub: '50%' },
                  { id: '3/4', label: '3/4', sub: '75%' },
                  { id: 'Full', label: 'Full (F)', sub: '100%' },
                ] as const).map(lvl => (
                  <button
                    key={lvl.id}
                    type="button"
                    onClick={() => setFuelLevel(lvl.id as any)}
                    className={`py-2 px-1 text-center rounded-lg text-xs font-bold transition-all border flex flex-col items-center justify-center gap-0.5 ${
                      fuelLevel === lvl.id
                        ? 'bg-amber-500 text-white border-amber-500 shadow-sm font-extrabold'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <span>{lvl.label}</span>
                    <span className={`text-[10px] ${fuelLevel === lvl.id ? 'text-amber-100' : 'text-slate-400'}`}>
                      {lvl.sub}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* ── Quick Service Buttons ── */}
        <div>
          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">
            Car size
          </label>
          <div className="flex flex-wrap gap-2 mb-4">
            {CAR_SIZES.map(sz => (
              <button key={sz.key} type="button" onClick={() => pickSize(carSize === sz.key ? '' : sz.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-all ${carSize === sz.key ? 'bg-primary text-white border-primary' : 'bg-white text-on-surface-muted border-gray-200 hover:border-primary/40'}`}>
                {sz.label}
              </button>
            ))}
          </div>
          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-3">
            Packages and quick services
          </label>
          <div className="flex flex-wrap gap-2">
            {quickServices.map(svc => (
              <motion.button
                key={svc.id}
                whileTap={{ scale: 0.95 }}
                type="button"
                onClick={() => toggleService(svc)}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-all border ${
                  isSelected(svc.service_name)
                    ? 'bg-blue-700 text-white border-blue-700 shadow-md'
                    : 'bg-white text-on-surface-muted border-gray-200 hover:border-blue-300 hover:bg-blue-50'
                }`}
              >
                <span className="material-symbols-outlined text-sm">
                  {isSelected(svc.service_name) ? 'check_circle' : 'add_circle_outline'}
                </span>
                <span className="text-left">
                  {svc.service_name}
                  {priceOf(svc) > 0 && <span className="ml-1.5 font-mono opacity-80">{formatCurrency(priceOf(svc))}</span>}
                  {svc.includes && <span className="block text-[10px] font-medium opacity-75 max-w-[220px] truncate" title={svc.includes}>{svc.includes}</span>}
                </span>
              </motion.button>
            ))}
          </div>

          {/* Option to add new preset service */}
          <div className="flex gap-2 mt-3 items-center max-w-sm">
            <input
              type="text"
              placeholder="Save new quick service for future use..."
              value={newPresetName}
              onChange={(e) => setNewPresetName(e.target.value)}
              className="flex-grow bg-slate-50 border border-slate-200 rounded-lg py-1.5 px-3 text-xs font-medium text-on-surface placeholder:text-slate-400"
            />
            <button
              type="button"
              onClick={async () => {
                if (!newPresetName.trim()) return;
                try {
                  await api.post('/quick-job-cards/quick-services', { service_name: newPresetName.trim() });
                  showToast(`Saved "${newPresetName.trim()}" to presets`, 'success');
                  setNewPresetName('');
                  const res = await api.get('/quick-job-cards/quick-services');
                  const raw = res.data.data || [];
                  const unique: QuickService[] = [];
                  const seen = new Set<string>();
                  for (const item of raw) {
                    if (!seen.has(item.service_name)) {
                      seen.add(item.service_name);
                      unique.push(item);
                    }
                  }
                  setQuickServices(unique);
                } catch (err) {
                  showToast('Failed to save preset', 'error');
                }
              }}
              className="bg-blue-700 hover:bg-blue-800 text-white font-bold text-xs px-3 py-1.5 rounded-lg shadow-sm hover:shadow transition-all flex items-center gap-1 shrink-0"
            >
              <span className="material-symbols-outlined text-xs">save</span>
              Save
            </button>
          </div>
        </div>

        {/* ── Selected Services Pricing (Manual) ── */}
        {selectedServices.length > 0 && (
          <div className="space-y-3 bg-slate-50 p-4 rounded-xl border border-slate-100">
            <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">
              Prices (change if needed)
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {selectedServices.map((svc, idx) => (
                <div key={idx} className="flex items-center justify-between bg-white p-2.5 rounded-lg border border-slate-200">
                  <span className="text-xs font-bold text-on-surface truncate pr-2">{svc.service_name}</span>
                  <div className="w-28 relative flex-shrink-0">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">₹</span>
                    <input
                      type="number"
                      placeholder="Rate"
                      value={svc.rate || ''}
                      onChange={(e) => {
                        const val = parseFloat(e.target.value) || 0;
                        setSelectedServices(prev => prev.map((s, i) => i === idx ? { ...s, rate: val, amount: val * s.qty } : s));
                      }}
                      className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-1.5 pl-6 pr-2 text-xs font-bold text-on-surface"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Custom Service (optional) ── */}
        <div className="space-y-2">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="col-span-1 sm:col-span-2">
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">
                Custom Service (optional)
              </label>
              <input
                type="text"
                value={customService}
                onChange={(e) => setCustomService(e.target.value)}
                placeholder="Add any other service..."
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-1.5">Rate ₹</label>
              <input
                type="number"
                value={customRate}
                onChange={(e) => setCustomRate(e.target.value)}
                placeholder="0"
                className={inputCls}
              />
            </div>
          </div>

          <div className="flex items-center gap-2 px-1">
            <input
              type="checkbox"
              id="saveCustomService"
              checked={saveCustomService}
              onChange={(e) => setSaveCustomService(e.target.checked)}
              className="w-4 h-4 rounded text-blue-700 border-gray-300 focus:ring-blue-700/20"
            />
            <label htmlFor="saveCustomService" className="text-xs font-bold text-slate-500 cursor-pointer select-none">
              Save this service to Quick Services list for future use
            </label>
          </div>
        </div>

        {/* ── Total Summary ── */}
        <div className="flex items-center justify-between bg-blue-50 px-5 py-3.5 rounded-xl border border-blue-100">
          <div>
            <p className="text-xs font-bold text-blue-600 uppercase tracking-wider">
              {selectedServices.length + (customService.trim() ? 1 : 0)} services selected
            </p>
            <p className="text-[10px] text-slate-500 font-medium mt-0.5">
              Subtotal: {formatCurrency(subtotal)} &middot; GST (18%): {formatCurrency(gstAmount)}
            </p>
          </div>
          <div className="text-right">
            <p className="text-xs text-blue-500 font-medium">Estimated Total</p>
            <p className="text-xl font-extrabold text-blue-800 font-mono">
              {formatCurrency(total)}
            </p>
          </div>
        </div>

        {/* ── Actions ── */}
        <div className="flex justify-end gap-3 pt-2">
          <button onClick={onClose} className="btn-secondary text-sm py-2.5 px-5">
            Cancel
          </button>
          <motion.button
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.97 }}
            onClick={handleSubmit}
            disabled={saving}
            className="btn-primary text-sm py-2.5 px-6 flex items-center gap-2"
          >
            {saving ? (
              <>
                <span className="material-symbols-outlined text-sm animate-spin">progress_activity</span>
                Creating...
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-sm">bolt</span>
                Create Quick Job
              </>
            )}
          </motion.button>
        </div>
      </div>
    </Modal>
  );
}

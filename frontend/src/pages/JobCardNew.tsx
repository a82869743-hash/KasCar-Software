import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import VehicleSpecFields from '../components/shared/VehicleSpecFields';
import { formatCurrency, getLocalDateString } from '../utils/format';
import { compressImage } from '../utils/mediaCapture';


interface StaffMember { id: number; full_name: string; }
interface ServiceItem {
  service_name: string;
  item_type: 'part' | 'labour';
  part_code: string;
  price_type?: 'price' | 'mrp';
  qty: number | '';
  unit?: string;
  rate: number | '';
  discount_pct: number | '';
  amount: number | '';
  hsn_sac: string;
  tax_pct: number | '';
  tax_amount: number | '';
  old_part?: number;
  package_name?: string;
}

interface GroupedCategory {
  category: string;
  services: ServiceItem[];
}

const steps = [
  { key: 'vehicle', label: 'Vehicle & Customer', icon: 'directions_car' },
  { key: 'details', label: 'Job Details & Estimation', icon: 'assignment' },
  { key: 'review', label: 'Review & Submit', icon: 'check_circle' },
];

// fuelTypes now handled by VehicleSpecFields via vehicle_master DB
const serviceTypes = ['Regular Service', 'Quick Wash', 'Full Detailing', 'PPF Coating', 'Ceramic Coating', 'Dent & Paint', 'AC Service', 'Mechanical Repair', 'Electrical', 'Custom'];

export const JOB_CATEGORY_PRESETS = [
  'Engine Oil Change',
  'Oil Filter Replacement',
  'Air Filter Cleaning/Replacement',
  'Wheel Alignment',
  'Wheel Balancing',
  'Brake Inspection & Service',
  'Battery Check & Replacement',
  'Car Wash & Detailing',
  'AC Service & Gas Refilling',
  'Coolant Top-Up / Radiator Service',
  'Spark Plug Replacement',
  'Tyre Rotation',
  'Tyre Replacement & Puncture Repair',
  'Suspension Check',
  'Engine Diagnostics (OBD Scan)',
  'Transmission Oil Change',
  'Clutch Inspection & Repair',
  'Electrical System Repair',
  'Full Vehicle Inspection',
  'Periodic Maintenance Service'
];



export default function JobCardNew() {
  const navigate = useNavigate();
  const getDraftValue = (_key: string, defaultValue: any) => {
    return defaultValue;
  };

  const [step, setStep] = useState<number>(() => getDraftValue('step', 0));
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [lookupDone, setLookupDone] = useState(false);

  const [isCustomCategory, setIsCustomCategory] = useState(false);
  const [selectedConcernCategory, setSelectedConcernCategory] = useState<string>('');

  // Vehicle
  // Vehicle
  const [vehicle, setVehicle] = useState<{
    reg_no: string; make: string; model: string; year: string; variant: string; vin: string; engine_no: string;
    fuel_type: string; vehicle_color: string; odometer: string; avg_km_day: string;
    service_type: string; service_advisor: string; estimated_delivery: string; is_inhouse: boolean;
    fuel_level: string;
    insurance_expiry: string;
    charging_pct: string;
  }>(() => getDraftValue('vehicle', {
    reg_no: '', make: '', model: '', year: '', variant: '', vin: '', engine_no: '',
    fuel_type: 'petrol', vehicle_color: '', odometer: '', avg_km_day: '25',
    service_type: '', service_advisor: '', estimated_delivery: '', is_inhouse: false,
    fuel_level: '',
    insurance_expiry: '',
    charging_pct: '',
  }));

  // Customer
  const [custType, setCustType] = useState<'individual' | 'corporate' | 'fleet'>(() => getDraftValue('custType', 'individual'));
  const [customer, setCustomer] = useState<{
    customer_name: string; mobile_no: string; alt_mobile: string; email: string; company_name: string;
    gstin: string; ref_no: string; contact_person: string; driver_name: string;
    address_line: string; colony_street: string; city: string; state: string; state_code: string; pincode: string;
  }>(() => getDraftValue('customer', {
    customer_name: '', mobile_no: '', alt_mobile: '', email: '', company_name: '',
    gstin: '', ref_no: '', contact_person: '', driver_name: '',
    address_line: '', colony_street: '', city: '', state: '', state_code: '', pincode: '',
  }));
  const [existingCustomerId, setExistingCustomerId] = useState<number | null>(() => getDraftValue('existingCustomerId', null));

  // Auto-fill suggestions state
  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [activeField, setActiveField] = useState<'regNo' | 'ownerName' | 'mobile' | null>(null);

  const [packagePresets, setPackagePresets] = useState<any[]>([]);
  const [recommendedPresets, setRecommendedPresets] = useState<any[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<GroupedCategory[]>(() => getDraftValue('selectedCategories', []));
  const [customCatInput, setCustomCatInput] = useState('');
  const [carImages, setCarImages] = useState<File[]>([]);
  const [customServiceType, setCustomServiceType] = useState(() => getDraftValue('customServiceType', ''));
  const [activeCatalogSearch, setActiveCatalogSearch] = useState<{ catIdx: number; svcIdx: number } | null>(null);

  const packageToggleLockRef = useRef<Record<string, number>>({});
  const recToggleLockRef = useRef<Record<string, number>>({});
  const isAddingManualRef = useRef(false);

  // Manual Job States
  const [manualCategory, setManualCategory] = useState('Mechanic');
  const [manualType, setManualType] = useState<'part' | 'labour'>('labour');
  const [manualName, setManualName] = useState('');
  const [manualAmount, setManualAmount] = useState('');
  const [manualGst, setManualGst] = useState('18');
  const [showManualSuggestions, setShowManualSuggestions] = useState(false);
  const [manualCatalogSuggestions, setManualCatalogSuggestions] = useState<any[]>([]);
  const [categoriesList, setCategoriesList] = useState<string[]>([
    'Mechanic',
    'Detailing',
    'Electrical',
    'Dent & Paint',
    'AC Service',
    'Car Wash',
    'General'
  ]);

  const handleManualSearch = async (val: string, itemType: string) => {
    setManualName(val);
    if (!val || val.length < 1) {
      setManualCatalogSuggestions([]);
      setShowManualSuggestions(false);
      return;
    }
    try {
      // Query both service catalog and saved suggestions in parallel
      const suggestType = itemType === 'part' ? 'part_name' : 'service_name';
      const [catalogRes, suggestRes] = await Promise.all([
        api.get('/service-catalog', { params: { search: val, item_type: itemType } }),
        api.get('/job-cards/suggestions', { params: { q: val, type: suggestType } }).catch(() => ({ data: { data: [] } })),
      ]);
      const catalogItems = catalogRes.data.data || [];
      const suggestionItems = (suggestRes.data.data || [])
        .filter((s: any) => !catalogItems.some((c: any) => c.item_name?.toLowerCase() === s.suggestion_text?.toLowerCase()))
        .map((s: any) => ({
          item_name: s.suggestion_text,
          default_rate: '',
          default_tax_pct: '18',
          _fromSuggestion: true,
        }));
      setManualCatalogSuggestions([...catalogItems, ...suggestionItems]);
      setShowManualSuggestions(true);
    } catch (err) {
      console.error(err);
      setManualCatalogSuggestions([]);
      setShowManualSuggestions(false);
    }
  };

  const handleSelectManualSuggestion = (item: any) => {
    setManualName(item.item_name);
    setManualAmount(item.default_rate || '');
    setManualGst(item.default_tax_pct || item.tax_pct || '18');
    setShowManualSuggestions(false);
  };

  const handleAddManualItem = async () => {
    if (isAddingManualRef.current) return;
    if (!manualName.trim()) {
      showToast('Please enter a description or part name', 'warning');
      return;
    }

    isAddingManualRef.current = true;
    try {
      let categoryToUse = manualCategory;
      if (isCustomCategory) {
        const trimmedCat = customCatInput.trim();
        if (!trimmedCat) {
          showToast('Please enter a custom category name', 'warning');
          return;
        }
        categoryToUse = trimmedCat;
        if (!categoriesList.includes(trimmedCat)) {
          setCategoriesList(prev => [...prev, trimmedCat]);
          try {
            await api.post('/service-catalog/custom-categories', { category: trimmedCat });
          } catch (err) {
            console.warn('Failed to save custom category:', err);
          }
        }
        setIsCustomCategory(false);
        setCustomCatInput('');
        setManualCategory(trimmedCat);
      }

      const rateVal = parseFloat(manualAmount) || 0;
      const taxPctVal = parseFloat(manualGst) || 18;
      const amountVal = rateVal; // Qty is 1 by default
      const taxAmtVal = parseFloat((amountVal * taxPctVal / 100).toFixed(2));

      const newItem: ServiceItem = {
        service_name: manualName.trim(),
        item_type: manualType,
        part_code: '',
        price_type: 'price',
        qty: 1,
        unit: 'pc',
        rate: rateVal === 0 ? '' : rateVal,
        discount_pct: '',
        amount: amountVal === 0 ? '' : amountVal,
        hsn_sac: '',
        tax_pct: taxPctVal,
        tax_amount: taxAmtVal === 0 ? '' : taxAmtVal,
      };

      setSelectedCategories(prev => {
        const catIdx = prev.findIndex(c => c.category.toLowerCase() === categoryToUse.toLowerCase());
        if (catIdx !== -1) {
          return prev.map((c, idx) => {
            if (idx !== catIdx) return c;
            return {
              ...c,
              services: [...c.services, newItem]
            };
          });
        } else {
          return [...prev, {
            category: categoryToUse,
            services: [newItem]
          }];
        }
      });

      showToast(`Added manual ${manualType}`, 'success');

      setManualName('');
      setManualAmount('');
      setManualGst('18');
      setManualCatalogSuggestions([]);
      setShowManualSuggestions(false);
    } finally {
      setTimeout(() => {
        isAddingManualRef.current = false;
      }, 400);
    }
  };

  const handleAddCustomCategoryManual = async (name: string) => {
    if (!name.trim()) return;
    const trimmed = name.trim();
    if (!categoriesList.includes(trimmed)) {
      setCategoriesList(prev => [...prev, trimmed]);
      try {
        await api.post('/service-catalog/custom-categories', { category: trimmed });
      } catch (err) {
        console.warn('Failed to save custom category:', err);
      }
    }
    setManualCategory(trimmed);
    setIsCustomCategory(false);
    setCustomCatInput('');
  };

  const addCategory = (categoryName: string) => {
    if (!categoryName || categoryName.trim() === '') return;
    const name = categoryName.trim();
    if (selectedCategories.some(c => c.category.toLowerCase() === name.toLowerCase())) {
      showToast('Category already added', 'warning');
      return;
    }
    setSelectedCategories(prev => [...prev, { category: name, services: [] }]);
  };
  void addCategory; // kept for future use

  const removeServiceFromCategory = (catIdx: number, svcIdx: number) => {
    setSelectedCategories(prev => prev.map((cat, i) => {
      if (i !== catIdx) return cat;
      return {
        ...cat,
        services: cat.services.filter((_, j) => j !== svcIdx)
      };
    }));
  };

  const updateServiceInCategory = (catIdx: number, svcIdx: number, field: keyof ServiceItem, value: any) => {
    setSelectedCategories(prev => prev.map((cat, i) => {
      if (i !== catIdx) return cat;
      const services = cat.services.map((item, j) => {
        if (j !== svcIdx) return item;
        const updated = { ...item, [field]: value };
        if (['qty', 'rate', 'discount_pct', 'tax_pct', 'price_type'].includes(field)) {
          const qty = updated.qty === '' ? '' : (parseFloat(String(updated.qty)) || 0);
          const rate = updated.rate === '' ? '' : (parseFloat(String(updated.rate)) || 0);
          const discount_pct = updated.discount_pct === '' ? 0 : (parseFloat(String(updated.discount_pct)) || 0);
          const tax_pct = updated.tax_pct === '' ? 18 : (parseFloat(String(updated.tax_pct)) || 0);
          const price_type = updated.price_type || 'price';

          if (qty === '' || rate === '') {
            updated.amount = '';
            updated.tax_amount = '';
          } else {
            let baseRate = rate;
            if (price_type === 'mrp') {
              baseRate = tax_pct > 0 ? parseFloat((rate / (1 + tax_pct / 100)).toFixed(4)) : rate;
            }
            const base = qty * baseRate;
            const discounted = base * (1 - (discount_pct / 100));
            updated.amount = parseFloat(discounted.toFixed(2));
            updated.tax_amount = tax_pct > 0 ? parseFloat((updated.amount * tax_pct / 100).toFixed(2)) : 0;
          }
        }
        if (field === 'amount') {
          const amt = updated.amount === '' ? '' : (parseFloat(String(updated.amount)) || 0);
          const tax_pct = updated.tax_pct === '' ? 18 : (parseFloat(String(updated.tax_pct)) || 0);
          const qty = updated.qty === '' ? 1 : (parseFloat(String(updated.qty)) || 1);
          const price_type = updated.price_type || 'price';
          if (amt === '') {
            updated.tax_amount = '';
          } else {
            updated.tax_amount = parseFloat((amt * tax_pct / 100).toFixed(2));
            const discount_pct = updated.discount_pct === '' ? 0 : (parseFloat(String(updated.discount_pct)) || 0);
            const baseAmt = amt / (1 - (discount_pct / 100) || 1);
            const baseRate = baseAmt / qty;
            if (price_type === 'mrp') {
              updated.rate = parseFloat((baseRate * (1 + tax_pct / 100)).toFixed(2));
            } else {
              updated.rate = parseFloat(baseRate.toFixed(2));
            }
          }
        }
        return updated;
      });
      return { ...cat, services };
    }));
  };

  const selectCatalogItemForCategory = (catIdx: number, svcIdx: number, item: any) => {
    setSelectedCategories(prev => prev.map((cat, i) => {
      if (i !== catIdx) return cat;
      const services = cat.services.map((svc, j) => {
        if (j !== svcIdx) return svc;
        const rate = parseFloat(item.default_rate) || 0;
        const tax_pct = parseFloat(item.default_tax_pct || item.tax_pct) || 0;
        const qty = svc.qty || 1;
        const price_type = svc.price_type || 'price';
        
        let baseRate = rate;
        if (price_type === 'mrp') {
          baseRate = tax_pct > 0 ? parseFloat((rate / (1 + tax_pct / 100)).toFixed(4)) : rate;
        }
        const base = qty * baseRate;
        const discount_pct = parseFloat(String(svc.discount_pct)) || 0;
        const discounted = base * (1 - (discount_pct / 100));
        const amount = parseFloat(discounted.toFixed(2));
        const tax_amount = tax_pct > 0 ? parseFloat((amount * tax_pct / 100).toFixed(2)) : 0;
        return {
          ...svc,
          service_name: item.item_name,
          qty,
          rate,
          amount,
          tax_pct,
          tax_amount,
          unit: item.unit || 'pc',
          part_code: item.part_code || item.part_no || '',
          hsn_sac: item.hsn_sac || '',
          price_type
        };
      });
      return { ...cat, services };
    }));
    setActiveCatalogSearch(null);
    setCatalogSuggestions([]);
  };

  const getCategoryBadgeStyles = (category: string) => {
    const normalized = category.toLowerCase().trim();
    if (normalized.includes('detailing')) {
      return 'bg-emerald-50 text-emerald-700 border border-emerald-100';
    } else if (normalized.includes('mechanic') || normalized.includes('general')) {
      return 'bg-blue-50 text-blue-700 border border-blue-100';
    } else if (normalized.includes('dent') || normalized.includes('paint')) {
      return 'bg-rose-50 text-rose-700 border border-rose-100';
    } else if (normalized.includes('ac')) {
      return 'bg-cyan-50 text-cyan-700 border border-cyan-100';
    } else {
      return 'bg-slate-50 text-slate-700 border border-slate-100';
    }
  };

  const removePackageFromNew = (pkgName: string) => {
    setSelectedCategories(prev => prev.map(cat => ({
      ...cat,
      services: cat.services.filter(s => s.package_name !== pkgName)
    })).filter(cat => cat.services.length > 0));
  };



  const handleTogglePackage = (pkg: any) => {
    const now = Date.now();
    if (now - (packageToggleLockRef.current[pkg.name] || 0) < 400) return;
    packageToggleLockRef.current[pkg.name] = now;

    let isAdded = false;
    setSelectedCategories(prev => {
      const currentlyAdded = prev.some(cat =>
        cat.services.some(s => s.package_name === pkg.name)
      );

      if (currentlyAdded) {
        isAdded = true;
        return prev.map(cat => ({
          ...cat,
          services: cat.services.filter(s => s.package_name !== pkg.name)
        })).filter(cat => cat.services.length > 0);
      } else {
        isAdded = false;
        // Clean out any stale/accidental entries for this package first
        const cleaned = prev.map(cat => ({
          ...cat,
          services: cat.services.filter(s => s.package_name !== pkg.name)
        }));

        const partsDesc = pkg.parts.length > 0 ? `Parts: ${pkg.parts.join(', ')}` : '';
        const labourDesc = pkg.labour.length > 0 ? `Labour: ${pkg.labour.join(', ')}` : '';
        const fullDesc = `🎁 ${pkg.name} Package\n${partsDesc}\n${labourDesc}`.trim();

        const newItem: ServiceItem = {
          service_name: fullDesc,
          item_type: 'labour',
          part_code: '',
          price_type: 'price',
          qty: 1,
          unit: 'pc',
          rate: '',
          discount_pct: '',
          amount: '',
          hsn_sac: '',
          tax_pct: 18,
          tax_amount: '',
          old_part: 0,
          package_name: pkg.name
        };

        const catIdx = cleaned.findIndex(c => c.category.toLowerCase() === pkg.category.toLowerCase());
        if (catIdx !== -1) {
          return cleaned.map((c, idx) => {
            if (idx !== catIdx) return c;
            return {
              ...c,
              services: [...c.services, newItem]
            };
          });
        } else {
          return [...cleaned, {
            category: pkg.category,
            services: [newItem]
          }];
        }
      }
    });

    if (isAdded) {
      showToast(`Removed "${pkg.name}" package`, 'info');
    } else {
      showToast(`Added "${pkg.name}" package`, 'success');
    }
  };

  const handleToggleRecommended = (rec: any) => {
    const recKey = rec.id || rec.name;
    const now = Date.now();
    if (now - (recToggleLockRef.current[recKey] || 0) < 400) return;
    recToggleLockRef.current[recKey] = now;

    let isAdded = false;
    setSelectedCategories(prev => {
      const currentlyAdded = prev.some(cat =>
        cat.services.some(s => s.service_name.trim().toLowerCase() === rec.name.trim().toLowerCase())
      );

      if (currentlyAdded) {
        isAdded = true;
        return prev.map(cat => ({
          ...cat,
          services: cat.services.filter(s => s.service_name.trim().toLowerCase() !== rec.name.trim().toLowerCase())
        })).filter(cat => cat.services.length > 0);
      } else {
        isAdded = false;
        const finalItemType = rec.item_type === 'part' ? 'part' : 'labour';
        const newItem: ServiceItem = {
          service_name: rec.name.trim(),
          item_type: finalItemType,
          part_code: '',
          price_type: 'price',
          qty: 1,
          unit: 'pc',
          rate: '',
          discount_pct: '',
          amount: '',
          hsn_sac: '',
          tax_pct: 18,
          tax_amount: '',
          old_part: 0,
          package_name: undefined
        };

        const cleaned = prev.map(cat => ({
          ...cat,
          services: cat.services.filter(s => s.service_name.trim().toLowerCase() !== rec.name.trim().toLowerCase())
        }));

        const catIdx = cleaned.findIndex(c => c.category.toLowerCase() === rec.category.toLowerCase());
        if (catIdx !== -1) {
          return cleaned.map((c, idx) => {
            if (idx !== catIdx) return c;
            return {
              ...c,
              services: [...c.services, newItem]
            };
          });
        } else {
          return [...cleaned, {
            category: rec.category,
            services: [newItem]
          }];
        }
      }
    });

    if (isAdded) {
      showToast(`Removed "${rec.name}"`, 'info');
    } else {
      showToast(`Added "${rec.name}"`, 'success');
    }
  };

  const handleAutocompleteSearch = async (val: string, field: 'regNo' | 'ownerName' | 'mobile') => {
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

  const handleSelectAutocomplete = (sug: any) => {
    if (sug.reg_no) {
      setVehicle(prev => ({
        ...prev,
        reg_no: sug.reg_no,
        make: sug.make || '',
        model: sug.model || '',
        year: sug.year?.toString() || '',
        variant: sug.variant || '',
        fuel_type: sug.fuel_type || 'petrol',
        vehicle_color: sug.vehicle_color || '',
        charging_pct: sug.charging_pct?.toString() || '',
        insurance_expiry: sug.insurance_expiry ? sug.insurance_expiry.slice(0, 10) : '',
      }));
    }
    setCustomer(prev => ({
      ...prev,
      customer_name: sug.customer_name || '',
      mobile_no: sug.customer_mobile || sug.mobile_no || '',
      alt_mobile: sug.alt_mobile || '',
      email: sug.customer_email || sug.email || '',
      company_name: sug.company_name || '',
      gstin: sug.gstin || '',
      ref_no: sug.ref_no || '',
      contact_person: sug.contact_person || '',
      driver_name: sug.driver_name || '',
      address_line: sug.address_line || '',
      colony_street: sug.colony_street || '',
      city: sug.customer_city || sug.city || '',
      state: sug.customer_state || sug.state || '',
      state_code: sug.state_code || '',
      pincode: sug.pincode || '',
    }));
    if (sug.customer_type) {
      setCustType(sug.customer_type as any);
    }
    setExistingCustomerId(sug.customer_id);
    setLookupDone(true);
    
    setSuggestions([]);
    setShowSuggestions(false);
    setActiveField(null);
  };

  const renderAutocompleteDropdown = (field: 'regNo' | 'ownerName' | 'mobile') => {
    if (!showSuggestions || activeField !== field || suggestions.length === 0) return null;
    return (
      <div className="absolute left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto z-50">
        {suggestions.map((sug, idx) => (
          <div
            key={idx}
            onMouseDown={() => handleSelectAutocomplete(sug)}
            className="p-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-50 last:border-0 text-xs font-medium text-on-surface"
          >
            <div className="font-bold text-on-surface flex justify-between">
              <span>{sug.customer_name}</span>
              <span className="font-mono text-[10px] text-slate-400">{sug.customer_mobile || sug.mobile_no}</span>
            </div>
            {sug.reg_no && (
              <div className="text-[10px] text-slate-500 mt-0.5">
                🚗 {sug.reg_no} · {[sug.make, sug.model].filter(Boolean).join(' ')}
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  // ── Company Directory Autocomplete & Linked Auto-Fill ──
  const [companySuggestions, setCompanySuggestions] = useState<any[]>([]);
  const [showCompanySuggestions, setShowCompanySuggestions] = useState(false);
  const [companyActiveField, setCompanyActiveField] = useState<'company_name' | 'gstin' | 'address_line' | null>(null);
  const companySearchTimerRef = useRef<any>(null);

  const searchCompanyDirectory = (query: string, field: 'company_name' | 'gstin' | 'address_line') => {
    setCompanyActiveField(field);
    if (companySearchTimerRef.current) clearTimeout(companySearchTimerRef.current);
    companySearchTimerRef.current = setTimeout(async () => {
      try {
        const res = await api.get('/companies/search', { params: { q: (query || '').trim(), field } });
        const items = res.data.data || [];
        setCompanySuggestions(items);
        setShowCompanySuggestions(items.length > 0);
      } catch (err) {
        console.error('Company search error:', err);
        setCompanySuggestions([]);
        setShowCompanySuggestions(false);
      }
    }, 150);
  };

  const handleSelectCompany = (comp: any) => {
    setCustomer(prev => ({
      ...prev,
      company_name: comp.company_name || prev.company_name,
      gstin: comp.gstin || prev.gstin,
      address_line: comp.address_line || prev.address_line,
      colony_street: comp.colony_street || prev.colony_street,
      city: comp.city || prev.city,
      state: comp.state || prev.state,
      state_code: comp.state_code || prev.state_code,
      pincode: comp.pincode || prev.pincode,
    }));
    if (comp.company_name && custType === 'individual') {
      setCustType('corporate');
    }
    setShowCompanySuggestions(false);
    setCompanySuggestions([]);
    setCompanyActiveField(null);
    showToast(`Auto-filled details for "${comp.company_name || comp.gstin}"`, 'success');
  };

  const handleRecordCompany = async () => {
    const compName = customer.company_name?.trim();
    const gstinVal = customer.gstin?.trim();
    if (compName || gstinVal) {
      try {
        await api.post('/companies/record', {
          company_name: compName,
          gstin: gstinVal,
          address_line: customer.address_line?.trim() || null,
          colony_street: customer.colony_street?.trim() || null,
          city: customer.city?.trim() || null,
          state: customer.state?.trim() || null,
          state_code: customer.state_code?.trim() || null,
          pincode: customer.pincode?.trim() || null,
        });
      } catch (err) {
        console.warn('Failed to record company:', err);
      }
    }
  };

  const checkExactCompanyLookup = async (name: string) => {
    if (!name || !name.trim()) return;
    try {
      const res = await api.get('/companies/lookup', { params: { company_name: name.trim() } });
      if (res.data?.data) {
        const comp = res.data.data;
        setCustomer(prev => ({
          ...prev,
          gstin: prev.gstin || comp.gstin || '',
          address_line: prev.address_line || comp.address_line || '',
          colony_street: prev.colony_street || comp.colony_street || '',
          city: prev.city || comp.city || '',
          state: prev.state || comp.state || '',
          state_code: prev.state_code || comp.state_code || '',
          pincode: prev.pincode || comp.pincode || '',
        }));
      }
    } catch { /* noop */ }
  };

  const checkExactGstinLookup = async (gstinVal: string) => {
    if (!gstinVal || !gstinVal.trim()) return;
    try {
      const res = await api.get('/companies/lookup', { params: { gstin: gstinVal.trim() } });
      if (res.data?.data) {
        const comp = res.data.data;
        setCustomer(prev => ({
          ...prev,
          company_name: prev.company_name || comp.company_name || '',
          address_line: prev.address_line || comp.address_line || '',
          colony_street: prev.colony_street || comp.colony_street || '',
          city: prev.city || comp.city || '',
          state: prev.state || comp.state || '',
          state_code: prev.state_code || comp.state_code || '',
          pincode: prev.pincode || comp.pincode || '',
        }));
      }
    } catch { /* noop */ }
  };

  const renderCompanyDropdown = (field: 'company_name' | 'gstin' | 'address_line') => {
    if (!showCompanySuggestions || companyActiveField !== field || companySuggestions.length === 0) return null;
    return (
      <div className="absolute left-0 right-0 mt-1 bg-white border border-blue-200 rounded-xl shadow-xl max-h-64 overflow-y-auto z-50 divide-y divide-slate-100">
        <div className="px-3 py-1.5 bg-blue-50/50 text-[10px] font-bold text-blue-700 uppercase tracking-wider flex items-center justify-between">
          <span className="flex items-center gap-1">
            <span className="material-symbols-outlined text-[13px]">corporate_fare</span>
            Linked Company Profiles
          </span>
          <span className="text-[9px] text-blue-600 font-semibold lowercase">click to auto-fill</span>
        </div>
        {companySuggestions.map((comp, idx) => (
          <div
            key={comp.id || idx}
            onMouseDown={(e) => {
              e.preventDefault();
              handleSelectCompany(comp);
            }}
            className="p-3 hover:bg-blue-50/90 cursor-pointer transition-colors text-xs font-medium text-on-surface"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                <span className="material-symbols-outlined text-base text-blue-600">apartment</span>
                {comp.company_name || '—'}
              </span>
              {comp.gstin && (
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-blue-100/70 text-blue-800 font-semibold border border-blue-200">
                  GST: {comp.gstin}
                </span>
              )}
            </div>
            {(comp.address_line || comp.city || comp.pincode) && (
              <div className="text-[11px] text-slate-500 mt-1 flex items-center gap-1 pl-6">
                <span className="material-symbols-outlined text-[13px] text-slate-400">location_on</span>
                <span className="truncate">
                  {[comp.address_line, comp.colony_street, comp.city, comp.state, comp.pincode].filter(Boolean).join(', ')}
                </span>
              </div>
            )}
          </div>
        ))}
      </div>
    );
  };

  // Concerns
  const [concerns, setConcerns] = useState<string[]>(() => getDraftValue('concerns', []));

  // Opened from an enquiry (Leads page): fill in what the enquiry already has
  const [searchParams] = useSearchParams();
  const leadId = Number(searchParams.get('lead')) || null;
  const [fromLead, setFromLead] = useState<{ customer_name: string; service_interest: string | null } | null>(null);
  useEffect(() => {
    if (!leadId) return;
    api.get(`/leads/${leadId}`).then((r) => {
      const l = r.data;
      setFromLead({ customer_name: l.customer_name, service_interest: l.service_interest });
      setCustomer((c) => ({ ...c, customer_name: c.customer_name || l.customer_name || '', mobile_no: c.mobile_no || l.mobile_no || '' }));
      setVehicle((v) => ({ ...v, reg_no: v.reg_no || l.reg_no || '', model: v.model || l.car_model || '' }));
      if (l.service_interest) setConcerns((cs) => (cs.includes(l.service_interest) ? cs : [...cs, l.service_interest]));
    }).catch(() => showToast('Could not load the enquiry', 'error'));
  }, [leadId]);
  const [newConcern, setNewConcern] = useState('');
  const [concernPresets, setConcernPresets] = useState<{id:number; concern_text:string; category:string}[]>([]);

  // Insurance
  const [insurance, setInsurance] = useState<{
    company: string;
    claim_no: string;
    accident_date: string;
    delivery_date: string;
    approval_status: string;
    approval_date: string;
    approved_amount: string;
  }>(() => getDraftValue('insurance', {
    company: '',
    claim_no: '',
    accident_date: '',
    delivery_date: '',
    approval_status: 'pending',
    approval_date: '',
    approved_amount: '',
  }));

  const [spareWheel, setSpareWheel] = useState<boolean>(() => getDraftValue('spareWheel', false));
  const [pointers, setPointers] = useState<string>(() => getDraftValue('pointers', ''));

  const servicesTotalAmount = selectedCategories.reduce((sum, cat) => {
    return sum + cat.services.reduce((cSum, s) => cSum + (parseFloat(String(s.amount)) || 0), 0);
  }, 0);
  const servicesTotalTax = selectedCategories.reduce((sum, cat) => {
    return sum + cat.services.reduce((cSum, s) => cSum + (parseFloat(String(s.tax_amount)) || 0), 0);
  }, 0);
  const servicesGrandTotal = servicesTotalAmount + servicesTotalTax;

  // Advance Payment
  const [advancePayment, setAdvancePayment] = useState<{
    enabled: boolean;
    payment_type: string;
    bank_name: string;
    cheque_no: string;
    amount: string;
    payment_date: string;
  }>(() => getDraftValue('advancePayment', {
    enabled: false, payment_type: 'cash', bank_name: '', cheque_no: '', amount: '', payment_date: getLocalDateString(),
  }));

  // Staff
  const [assignedStaffId, setAssignedStaffId] = useState<number | null>(() => getDraftValue('assignedStaffId', null));

  // Autocomplete / Search Catalog states for service catalog
  const [catalogSuggestions, setCatalogSuggestions] = useState<any[]>([]);

  // Global Suggestions state
  const [globalSuggestions, setGlobalSuggestions] = useState<Record<string, string[]>>({});

  const loadSuggestions = async (type: string) => {
    try {
      const res = await api.get(`/job-cards/suggestions/list?type=${type}`);
      setGlobalSuggestions(prev => ({ ...prev, [type]: res.data.data || [] }));
    } catch (err) {
      console.warn('Failed to load suggestions for', type, err);
    }
  };

  const recordSuggestion = async (type: string, text: string) => {
    if (!text || !text.trim()) return;
    try {
      await api.post('/job-cards/suggestions/record', { type, text: text.trim() });
      loadSuggestions(type);
    } catch (err) {
      console.warn('Failed to record suggestion', type, text, err);
    }
  };

  const handleCatalogSearch = async (val: string, itemType: string) => {
    if (!val || val.length < 1) {
      setCatalogSuggestions([]);
      return;
    }
    try {
      const res = await api.get('/service-catalog', {
        params: { search: val, item_type: itemType }
      });
      setCatalogSuggestions(res.data.data || []);
    } catch (err) {
      console.error(err);
      setCatalogSuggestions([]);
    }
  };

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [step]);

  useEffect(() => {
    api.get('/staff').then(res => setStaff(res.data.data || [])).catch(() => {});
    api.get('/service-catalog/packages').then(res => setPackagePresets(res.data.data || [])).catch(() => {});
    api.get('/service-catalog/recommended-services').then(res => setRecommendedPresets(res.data.data || [])).catch(() => {});
    // Fetch custom categories
    api.get('/service-catalog/custom-categories').then(res => {
      const cats = res.data.data || [];
      setCategoriesList(prev => Array.from(new Set([...prev, ...cats])).filter(Boolean));
    }).catch(() => {});
    // Fetch concern presets
    api.get('/service-catalog/concern-presets').then(res => {
      const data = res.data.data || [];
      setConcernPresets(data);
      const categories = Array.from(new Set(data.map((p: any) => p.category))).filter(Boolean);
      if (categories.length > 0) {
        setSelectedConcernCategory(categories[0] as string);
      }
    }).catch(() => {});

    const types = [
      'client_name', 'mobile_no', 'alt_mobile', 'email', 'pincode', 'address_line',
      'colony_street', 'city', 'state', 'company_name', 'gstin', 'accessories', 'remarks',
      'tech_notes', 'customer_notes', 'diagnosis', 'complaints', 'part_name', 'service_name'
    ];
    types.forEach(t => loadSuggestions(t));
  }, []);



  useEffect(() => {
    // Draft auto-saving disabled per user request
  }, [
    vehicle,
    custType,
    customer,
    existingCustomerId,
    selectedCategories,
    customServiceType,
    concerns,
    insurance,
    spareWheel,
    pointers,
    advancePayment,
    assignedStaffId,
    step,
  ]);

  // Vehicle lookup
  const lookupVehicle = useCallback(async (regNo: string, force = false) => {
    if (regNo.length < 4 || (lookupDone && !force)) return;
    try {
      const res = await api.get(`/vehicles/lookup/${encodeURIComponent(regNo)}`);
      if (res.data.found) {
        const v = res.data.vehicle;
        setVehicle(prev => ({
          ...prev,
          make: v.make || '',
          model: v.model || '',
          year: v.year?.toString() || '',
          variant: v.variant || '',
          vin: v.vin || '',
          engine_no: v.engine_no || '',
          fuel_type: v.fuel_type || 'petrol',
          vehicle_color: v.vehicle_color || '',
          charging_pct: v.charging_pct?.toString() || '',
        }));
        if (v.customer_name) {
          setCustomer(prev => ({
            ...prev,
            customer_name: v.customer_name || '',
            mobile_no: v.customer_mobile || '',
            alt_mobile: v.alt_mobile || '',
            email: v.email || '',
            company_name: v.company_name || '',
            gstin: v.gstin || '',
            ref_no: v.ref_no || '',
            contact_person: v.contact_person || '',
            driver_name: v.driver_name || '',
            address_line: v.address_line || '',
            colony_street: v.colony_street || '',
            city: v.city || '',
            state: v.state || '',
            state_code: v.state_code || '',
            pincode: v.pincode || '',
          }));
          setExistingCustomerId(v.customer_id);
        }
        setLookupDone(true);
        showToast('Vehicle found — details auto-filled', 'success');
      } else {
        // Clear all fields except reg_no if explicitly searched or typed and not found
        setVehicle(prev => ({
          ...prev,
          make: '',
          model: '',
          year: '',
          variant: '',
          vin: '',
          engine_no: '',
          fuel_type: 'petrol',
          vehicle_color: '',
          charging_pct: ''
        }));
        setCustomer({
          customer_name: '',
          mobile_no: '',
          alt_mobile: '',
          email: '',
          company_name: '',
          gstin: '',
          ref_no: '',
          contact_person: '',
          driver_name: '',
          address_line: '',
          colony_street: '',
          city: '',
          state: '',
          state_code: '',
          pincode: ''
        });
        setExistingCustomerId(null);
        showToast('Vehicle not found. Please enter details manually.', 'info');
      }
    } catch {
      showToast('Error looking up vehicle', 'error');
    }
  }, [lookupDone]);

  const handleVehicleField = (field: string, value: string) => {
    setVehicle(prev => ({ ...prev, [field]: value }));
    if (field === 'reg_no' && value.length >= 4) {
      lookupVehicle(value);
    }
  };

  const handleCustomerField = (field: string, value: string) => {
    setCustomer(prev => ({ ...prev, [field]: value }));
  };

  const addConcern = () => {
    if (newConcern.trim()) {
      setConcerns(prev => [...prev, newConcern.trim()]);
      setNewConcern('');
    }
  };

  const removeConcern = (idx: number) => {
    setConcerns(prev => prev.filter((_, i) => i !== idx));
  };

  const cleanMobileNo = (num: string) => {
    if (!num) return '';
    let cleaned = num.replace(/[\s\-\(\)\+]/g, '');
    if (cleaned.startsWith('91') && cleaned.length > 10) {
      cleaned = cleaned.slice(2);
    }
    return cleaned;
  };  const canProceed = () => {
    if (step === 0) {
      const cleanMobile = cleanMobileNo(customer.mobile_no);
      return vehicle.reg_no.length >= 4 && 
             customer.customer_name.length >= 2 && 
             cleanMobile.length === 10;
    }
    if (step === 1) {
      return vehicle.odometer !== '' && parseInt(vehicle.odometer) > 0;
    }
    return true;
  };

  const handleSubmit = async () => {
    setSubmitting(true);
    try {
      // Flatten grouped category services
      const flattenedServices: any[] = [];
      selectedCategories.forEach(cat => {
        cat.services.forEach(s => {
          if (s.service_name.trim()) {
            flattenedServices.push({
              ...s,
              job_category: cat.category
            });
          }
        });
      });

      const body: Record<string, any> = {
        ...vehicle,
        service_type: vehicle.service_type
          ? vehicle.service_type.split(',').map((s: string) => s.trim() === 'Custom' && customServiceType ? customServiceType : s.trim()).filter(Boolean).join(', ')
          : '',
        year: vehicle.year ? parseInt(vehicle.year) : null,
        odometer: vehicle.odometer ? parseInt(vehicle.odometer) : null,
        avg_km_day: parseInt(vehicle.avg_km_day) || 25,
        car_name: [vehicle.make, vehicle.model, vehicle.variant].filter(Boolean).join(' ') || vehicle.reg_no,
        customer_type: custType,
        ...customer,
        mobile_no: cleanMobileNo(customer.mobile_no),
        customer_id: existingCustomerId,
        owner_name: customer.customer_name,
        assigned_staff_id: assignedStaffId,
        concerns,
        insurance_company: insurance.company || null,
        insurance_claim_no: insurance.claim_no || null,
        claim_no: insurance.claim_no || null,
        accident_date: insurance.accident_date || null,
        delivery_date: insurance.delivery_date || null,
        approval_status: insurance.approval_status || 'pending',
        approval_date: insurance.approval_date || null,
        services: flattenedServices,
        job_category: selectedCategories.map(c => c.category).join(', ') || null,
        job_category_desc: null,
        job_category_amount: 0,
        job_category_gst_pct: 18.00,
        spare_wheel: spareWheel ? 1 : 0,
        pointers: pointers || null,
        lead_id: leadId || undefined,
      };

      if (advancePayment.enabled && parseFloat(advancePayment.amount) > 0) {
        body.advance_payment = {
          payment_type: advancePayment.payment_type,
          bank_name: advancePayment.bank_name,
          cheque_no: advancePayment.cheque_no,
          amount: parseFloat(advancePayment.amount),
          payment_date: advancePayment.payment_date,
        };
      }

      const res = await api.post('/job-cards', body);
      const jobId = res.data.id;

      // Upload car images if any
      if (carImages.length > 0) {
        for (const file of carImages) {
          const formData = new FormData();
          formData.append('media', file.type.startsWith('image/') ? await compressImage(file) : file);
          formData.append('stage', 'before');
          try {
            await api.post(`/job-cards/${jobId}/media`, formData, {
              headers: { 'Content-Type': 'multipart/form-data' },
            });
          } catch (uploadErr) {
            console.error('Failed to upload image:', uploadErr);
          }
        }
      }

      showToast(`Job Card ${res.data.job_no} created!`, 'success');
      localStorage.removeItem('gms_job_card_draft');
      navigate(`/job-cards/${jobId}/edit`);
    } catch (err: any) {
      showToast(err.response?.data?.error || 'Failed to create job card', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const renderStitchInput = (label: string, field: string, obj: Record<string, any>, setter: (f: string, v: string) => void, opts?: { type?: string; placeholder?: string; disabled?: boolean; list?: string; onBlur?: (v: string) => void }) => (
    <div>
      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">{label}</label>
      <input
        type={opts?.type || 'text'}
        value={obj[field] || ''}
        onChange={(e) => setter(field, e.target.value)}
        onBlur={(e) => {
          opts?.onBlur?.(e.target.value);
          recordSuggestion(field, e.target.value);
        }}
        placeholder={opts?.placeholder || ''}
        disabled={opts?.disabled}
        list={opts?.list || `suggestions-${field}`}
        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
      />
      {field === 'mobile_no' && obj[field] && cleanMobileNo(obj[field]).length !== 10 && (
        <p className="mt-1 text-xs text-red-500 font-medium">
          Mobile number must be exactly 10 digits.
        </p>
      )}
    </div>
  );

  const renderStitchSelect = (label: string, field: string, obj: Record<string, any>, setter: (f: string, v: string) => void, options: { value: string; label: string }[]) => (
    <div>
      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">{label}</label>
      <select
        value={obj[field] || ''}
        onChange={(e) => setter(field, e.target.value)}
        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm appearance-none cursor-pointer"
      >
        <option value="">Select...</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );

  const progressWidth = `${((step + 1) / steps.length) * 100}%`;

  return (
    <AnimatedPage className="pt-[88px] sm:pt-24 px-4 sm:px-8 pb-28 min-h-screen">

      {/* ═══ Page Header & Horizontal Progress (Stitch Design) ═══ */}
      <div className="max-w-6xl mx-auto mb-8">
        <div className="flex justify-between items-end mb-10">
          <div>
            <button onClick={() => navigate('/job-cards')} className="text-slate-500 hover:text-blue-700 transition-colors flex items-center gap-1 text-sm font-medium mb-3">
              <span className="material-symbols-outlined text-lg">arrow_back</span> Back to Job Cards
            </button>
            <h2 className="text-3xl font-extrabold font-headline tracking-tight text-on-surface">Create New Job Card</h2>
            <p className="text-slate-500 font-medium">Step {step + 1}: {steps[step].label}</p>
            {fromLead && <p className="mt-2 inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-full bg-primary/10 text-primary"><span className="material-symbols-outlined text-sm">person_search</span>From enquiry: {fromLead.customer_name}{fromLead.service_interest ? ` · ${fromLead.service_interest}` : ''}</p>}
          </div>
          <div className="flex items-center gap-2">
            {/* Draft state indicators removed per user request */}
          </div>
        </div>

        {/* Multi-step horizontal progress indicator */}
        <div className="relative flex justify-between">
          <div className="absolute top-5 left-0 w-full h-1 bg-slate-200 -z-10 rounded-full">
            <motion.div
              className="h-full rounded-full"
              style={{ background: 'linear-gradient(90deg, #111111 0%, #F97316 100%)' }}
              initial={{ width: '0%' }}
              animate={{ width: progressWidth }}
              transition={{ duration: 0.4 }}
            />
          </div>
          {steps.map((s, idx) => (
            <div key={s.key} className={`flex flex-col items-center gap-2 ${idx > step ? 'opacity-40' : ''}`}>
              <div className={`w-10 h-10 rounded-full flex items-center justify-center font-bold ring-4 ring-white transition-all ${
                idx < step ? 'bg-emerald-500 text-white shadow-md' :
                idx === step ? 'bg-blue-700 text-white shadow-lg shadow-blue-700/30' :
                'bg-slate-200 text-slate-500'
              }`}>
                {idx < step ? (
                  <span className="material-symbols-outlined text-sm">check</span>
                ) : (
                  idx + 1
                )}
              </div>
              <span className={`hidden sm:block text-xs font-bold font-headline uppercase tracking-tighter whitespace-nowrap ${
                idx === step ? 'text-blue-700' : idx < step ? 'text-emerald-600' : 'text-slate-500'
              }`}>
                {s.label}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* ═══ Main Content: 2/3 Form + 1/3 Sidebar (Stitch Design) ═══ */}
      <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-3 gap-8 pb-32">

        {/* Main Form (2/3) */}
        <div className="lg:col-span-2 space-y-6">
          <AnimatePresence mode="wait">

            {/* STEP 1: Vehicle & Customer */}
            {step === 0 && (
              <motion.div key="step1" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
                {/* Registration Lookup */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Vehicle Entry</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="md:col-span-2 relative">
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Registration Number *</label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={vehicle.reg_no}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            handleVehicleField('reg_no', val);
                            handleAutocompleteSearch(val, 'regNo');
                          }}
                          onFocus={() => { if (vehicle.reg_no) setShowSuggestions(true); setActiveField('regNo'); }}
                          onBlur={() => { setTimeout(() => { setShowSuggestions(false); }, 200); }}
                          className="flex-1 font-mono uppercase bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 text-lg font-bold placeholder:text-slate-300"
                          placeholder="e.g. GJ 06 XX 1234"
                        />
                        <button
                          type="button"
                          onClick={() => lookupVehicle(vehicle.reg_no, true)}
                          className="bg-blue-700 hover:bg-blue-800 text-white px-6 rounded-lg font-bold flex items-center gap-2 transition-all active:scale-95 shadow-md shadow-blue-700/20"
                        >
                          <span className="material-symbols-outlined text-sm">search</span>
                          Search
                        </button>
                      </div>
                      {renderAutocompleteDropdown('regNo')}
                      <p className="mt-2 text-[10px] text-blue-700 font-semibold flex items-center gap-1">
                        <span className="material-symbols-outlined text-[12px]">info</span>
                        Auto-fills customer data if vehicle exists in records.
                      </p>
                    </div>
                  </div>
                </section>

                {/* Customer Details */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Customer Information</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="md:col-span-2">
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Customer Type</label>
                      <div className="flex flex-col sm:flex-row gap-2.5 sm:gap-4">
                        {(['individual', 'corporate', 'fleet'] as const).map(t => (
                          <label key={t} className={`flex-1 flex items-center justify-center gap-3 p-4 border-2 rounded-lg cursor-pointer transition-all ${
                            custType === t ? 'border-blue-700 bg-blue-700/5' : 'border-transparent bg-slate-50 hover:bg-slate-100'
                          }`}>
                            <input
                              type="radio"
                              name="cust_type"
                              checked={custType === t}
                              onChange={() => setCustType(t)}
                              className="text-blue-700 focus:ring-blue-700 border-slate-300"
                            />
                            <span className={`font-bold text-sm ${custType === t ? 'text-on-surface' : 'text-slate-500'}`}>
                              {t.charAt(0).toUpperCase() + t.slice(1)}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                    <div className="relative">
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Customer Name *</label>
                      <input
                        type="text"
                        value={customer.customer_name}
                        onChange={(e) => {
                          handleCustomerField('customer_name', e.target.value);
                          handleAutocompleteSearch(e.target.value, 'ownerName');
                        }}
                        onFocus={() => { if (customer.customer_name) setShowSuggestions(true); setActiveField('ownerName'); }}
                        onBlur={(e) => {
                          recordSuggestion('client_name', e.target.value);
                          setTimeout(() => { setShowSuggestions(false); }, 200);
                        }}
                        placeholder="John Doe"
                        list="suggestions-client_name"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                      />
                      {renderAutocompleteDropdown('ownerName')}
                    </div>
                    <div className="relative">
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Mobile Number *</label>
                      <input
                        type="tel"
                        value={customer.mobile_no}
                        onChange={(e) => {
                          handleCustomerField('mobile_no', e.target.value);
                          handleAutocompleteSearch(e.target.value, 'mobile');
                        }}
                        onFocus={() => { if (customer.mobile_no) setShowSuggestions(true); setActiveField('mobile'); }}
                        onBlur={(e) => {
                          recordSuggestion('mobile_no', e.target.value);
                          setTimeout(() => { setShowSuggestions(false); }, 200);
                        }}
                        placeholder="98765 43210"
                        list="suggestions-mobile_no"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                      />
                      {customer.mobile_no && cleanMobileNo(customer.mobile_no).length !== 10 && (
                        <p className="mt-1 text-xs text-red-500 font-medium">
                          Mobile number must be exactly 10 digits.
                        </p>
                      )}
                      {renderAutocompleteDropdown('mobile')}
                    </div>
                    {renderStitchInput('Alternate Mobile', 'alt_mobile', customer, handleCustomerField, { placeholder: 'Enter alternate mobile', list: 'suggestions-alt_mobile', onBlur: (v) => recordSuggestion('alt_mobile', v) })}
                    {renderStitchInput('Email', 'email', customer, handleCustomerField, { type: 'email', placeholder: 'Enter email', list: 'suggestions-email', onBlur: (v) => recordSuggestion('email', v) })}
                    {/* Address with Linked Autocomplete */}
                    <div className="relative">
                      <div className="flex justify-between items-center mb-2">
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">Address</label>
                        {customer.company_name && (
                          <span className="text-[10px] text-blue-600 font-semibold flex items-center gap-0.5">
                            <span className="material-symbols-outlined text-[12px]">link</span> Linked to company
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        value={customer.address_line || ''}
                        onChange={(e) => {
                          handleCustomerField('address_line', e.target.value);
                          searchCompanyDirectory(e.target.value, 'address_line');
                        }}
                        onFocus={() => {
                          searchCompanyDirectory(customer.address_line || '', 'address_line');
                        }}
                        onBlur={(e) => {
                          recordSuggestion('address_line', e.target.value);
                          setTimeout(() => setShowCompanySuggestions(false), 250);
                          handleRecordCompany();
                        }}
                        placeholder="Enter address"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                      />
                      {renderCompanyDropdown('address_line')}
                    </div>

                    {renderStitchInput('Area / Colony / Street', 'colony_street', customer, handleCustomerField, { placeholder: 'Enter area', list: 'suggestions-colony_street', onBlur: (v) => recordSuggestion('colony_street', v) })}
                    {renderStitchInput('City', 'city', customer, handleCustomerField, { placeholder: 'Enter city', list: 'suggestions-city', onBlur: (v) => recordSuggestion('city', v) })}
                    {renderStitchInput('State', 'state', customer, handleCustomerField, { placeholder: 'Enter state', list: 'suggestions-state', onBlur: (v) => recordSuggestion('state', v) })}
                    {renderStitchInput('Pin Code', 'pincode', customer, handleCustomerField, { placeholder: 'Enter pin code', list: 'suggestions-pincode', onBlur: (v) => recordSuggestion('pincode', v) })}

                    {/* Company Name with Linked Autocomplete */}
                    <div className="relative">
                      <div className="flex justify-between items-center mb-2">
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">Company Name</label>
                        <span className="text-[10px] text-slate-400 font-medium">Auto-fills GST & Address</span>
                      </div>
                      <input
                        type="text"
                        value={customer.company_name || ''}
                        onChange={(e) => {
                          handleCustomerField('company_name', e.target.value);
                          searchCompanyDirectory(e.target.value, 'company_name');
                        }}
                        onFocus={() => {
                          searchCompanyDirectory(customer.company_name || '', 'company_name');
                        }}
                        onBlur={(e) => {
                          recordSuggestion('company_name', e.target.value);
                          checkExactCompanyLookup(e.target.value);
                          setTimeout(() => setShowCompanySuggestions(false), 250);
                          handleRecordCompany();
                        }}
                        placeholder="Enter company name"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                      />
                      {renderCompanyDropdown('company_name')}
                    </div>

                    {/* GSTIN with Linked Autocomplete */}
                    <div className="relative">
                      <div className="flex justify-between items-center mb-2">
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider">GSTIN</label>
                        <span className="text-[10px] text-slate-400 font-medium">Auto-fills Company & Address</span>
                      </div>
                      <input
                        type="text"
                        value={customer.gstin || ''}
                        onChange={(e) => {
                          const upper = e.target.value.toUpperCase();
                          handleCustomerField('gstin', upper);
                          searchCompanyDirectory(upper, 'gstin');
                        }}
                        onFocus={() => {
                          searchCompanyDirectory(customer.gstin || '', 'gstin');
                        }}
                        onBlur={(e) => {
                          recordSuggestion('gstin', e.target.value);
                          checkExactGstinLookup(e.target.value);
                          setTimeout(() => setShowCompanySuggestions(false), 250);
                          handleRecordCompany();
                        }}
                        placeholder="e.g. 24ABCDE1234F1Z5"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300 uppercase"
                      />
                      {renderCompanyDropdown('gstin')}
                    </div>

                    {/* Insurance details merged directly under Customer Info */}
                    <div className="md:col-span-2 border-t border-slate-100 pt-6 mt-4">
                      <h4 className="text-xs font-extrabold text-blue-700 uppercase tracking-widest mb-4">Insurance Details (Optional)</h4>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <div>
                          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Insurance Company</label>
                          <input
                            type="text"
                            value={insurance.company}
                            onChange={(e) => setInsurance(prev => ({...prev, company: e.target.value}))}
                            placeholder="e.g. ICICI Lombard, HDFC Ergo"
                            className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Insurance Expiry Date</label>
                          <input
                            type="date"
                            value={vehicle.insurance_expiry || ''}
                            onChange={(e) => handleVehicleField('insurance_expiry', e.target.value)}
                            className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Claimant / Policy Holder Name</label>
                          <input
                            type="text"
                            value={insurance.claim_no}
                            onChange={(e) => setInsurance(prev => ({...prev, claim_no: e.target.value}))}
                            placeholder="Owner name for claim"
                            className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface placeholder:text-slate-300"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </section>

                {/* Vehicle Specifications */}
                <VehicleSpecFields
                  value={{
                    make: vehicle.make,
                    model: vehicle.model,
                    year: vehicle.year,
                    fuel_type: vehicle.fuel_type,
                    variant: vehicle.variant,
                    vehicle_color: vehicle.vehicle_color,
                  }}
                  onChange={(updated) => {
                    setVehicle(prev => ({
                      ...prev,
                      make: updated.make,
                      model: updated.model,
                      year: updated.year,
                      fuel_type: updated.fuel_type,
                      variant: updated.variant,
                      vehicle_color: updated.vehicle_color,
                    }));
                  }}
                />

                {/* EV Charge Status - Charging Percentage input */}
                {(vehicle.fuel_type === 'EV' || vehicle.fuel_type === 'Electric') && (
                  <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm border-t-2 border-t-blue-700">
                    <div className="flex items-center gap-4 mb-4">
                      <div className="w-1 h-6 bg-blue-700 rounded-full" />
                      <h3 className="font-headline font-bold text-lg">EV Specifications</h3>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Charging Percentage (%)</label>
                      <input
                        type="number"
                        value={vehicle.charging_pct || ''}
                        onChange={(e) => handleVehicleField('charging_pct', e.target.value)}
                        placeholder="e.g. 85"
                        min="0"
                        max="100"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface"
                      />
                    </div>
                  </section>
                )}
              </motion.div>
            )}

            {/* STEP 2: Job Details & Estimation */}
            {step === 1 && (
              <motion.div key="step2" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }} className="space-y-6">
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Job Configuration</h3>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                    <div className="relative">
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Service Type(s)</label>
                      {(() => {
                        const selectedTypes = vehicle.service_type ? vehicle.service_type.split(',').map((s: string) => s.trim()).filter(Boolean) : [];
                        const toggleType = (type: string) => {
                          if (type === 'Custom') {
                            if (selectedTypes.includes('Custom')) {
                              handleVehicleField('service_type', selectedTypes.filter((t: string) => t !== 'Custom').join(', '));
                              setCustomServiceType('');
                            } else {
                              handleVehicleField('service_type', [...selectedTypes, 'Custom'].join(', '));
                            }
                            return;
                          }
                          const newTypes = selectedTypes.includes(type)
                            ? selectedTypes.filter((t: string) => t !== type)
                            : [...selectedTypes, type];
                          handleVehicleField('service_type', newTypes.join(', '));
                        };
                        return (
                          <>
                            <div
                              className="w-full bg-slate-50 border-none rounded-lg py-3 px-4 font-medium text-sm cursor-pointer flex items-center justify-between min-h-[44px] flex-wrap gap-1.5"
                              onClick={() => {
                                const el = document.getElementById('service-type-dropdown');
                                if (el) el.classList.toggle('hidden');
                              }}
                            >
                              {selectedTypes.length === 0 ? (
                                <span className="text-slate-400">Select service types...</span>
                              ) : (
                                <div className="flex flex-wrap gap-1">
                                  {selectedTypes.map((t: string) => (
                                    <span key={t} className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-100 text-blue-800 text-xs font-bold rounded-full">
                                      {t === 'Custom' && customServiceType ? customServiceType : t}
                                      <button
                                        type="button"
                                        onClick={(e) => { e.stopPropagation(); toggleType(t); }}
                                        className="text-blue-500 hover:text-blue-800 text-xs leading-none"
                                      >×</button>
                                    </span>
                                  ))}
                                </div>
                              )}
                              <span className="material-symbols-outlined text-slate-400 text-base ml-auto">expand_more</span>
                            </div>
                            <div id="service-type-dropdown" className="hidden absolute z-30 mt-1 w-full bg-white rounded-lg shadow-lg border border-slate-200 max-h-60 overflow-y-auto">
                              {serviceTypes.filter(s => s !== 'Custom').map(s => (
                                <label key={s} className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={selectedTypes.includes(s)}
                                    onChange={() => toggleType(s)}
                                    className="w-4 h-4 text-blue-700 rounded border-slate-300 focus:ring-blue-700/20"
                                  />
                                  <span className="text-sm font-medium text-on-surface">{s}</span>
                                </label>
                              ))}
                              <div className="border-t border-slate-100">
                                <label className="flex items-center gap-3 px-4 py-2.5 hover:bg-slate-50 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={selectedTypes.includes('Custom')}
                                    onChange={() => toggleType('Custom')}
                                    className="w-4 h-4 text-blue-700 rounded border-slate-300 focus:ring-blue-700/20"
                                  />
                                  <span className="text-sm font-medium text-on-surface">Custom</span>
                                </label>
                              </div>
                            </div>
                            {selectedTypes.includes('Custom') && (
                              <input
                                type="text"
                                value={customServiceType}
                                onChange={(e) => setCustomServiceType(e.target.value)}
                                placeholder="Enter custom service type"
                                className="mt-2 w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface"
                              />
                            )}
                          </>
                        );
                      })()}
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Service Advisor / Staff</label>
                      <select
                        value={assignedStaffId || ''}
                        onChange={(e) => setAssignedStaffId(e.target.value ? parseInt(e.target.value) : null)}
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm appearance-none cursor-pointer"
                      >
                        <option value="">Select staff...</option>
                        {staff.map(s => <option key={s.id} value={s.id}>{s.full_name}</option>)}
                      </select>
                    </div>
                    {renderStitchInput('Estimated Delivery', 'estimated_delivery', vehicle, handleVehicleField, { type: 'date' })}
                    {renderStitchInput('Odometer Reading (KM) *', 'odometer', vehicle, handleVehicleField, { type: 'number', placeholder: 'e.g. 45000' })}
                    {vehicle.fuel_type === 'electric' ? (
                      <div>
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">EV Charge (%)</label>
                        <div className="flex items-center gap-4 py-2">
                          <input
                            type="range"
                            min="0"
                            max="100"
                            value={vehicle.charging_pct || 0}
                            onChange={(e) => setVehicle(prev => ({ ...prev, charging_pct: e.target.value }))}
                            className="flex-1 h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-primary"
                          />
                          <span className="font-mono text-sm font-bold text-on-surface w-12 text-right">
                            {vehicle.charging_pct || 0}%
                          </span>
                        </div>
                      </div>
                    ) : (
                      renderStitchSelect('Fuel Level', 'fuel_level', vehicle, handleVehicleField, [
                        { value: 'Empty', label: 'Empty' },
                        { value: '1/4', label: '1/4' },
                        { value: '1/2', label: '1/2' },
                        { value: '3/4', label: '3/4' },
                        { value: 'Full', label: 'Full' },
                      ])
                    )}
                    {renderStitchInput('VIN / Chassis No', 'vin', vehicle, handleVehicleField)}
                    {renderStitchInput('Engine No', 'engine_no', vehicle, handleVehicleField)}
                    <div className="md:col-span-2 flex items-center gap-3 p-4 bg-slate-50 rounded-lg">
                      <input type="checkbox" checked={vehicle.is_inhouse} onChange={(e) => setVehicle(prev => ({...prev, is_inhouse: e.target.checked}))} className="w-4 h-4 text-blue-700 rounded border-slate-300 focus:ring-blue-700/20" id="inhouse" />
                      <label htmlFor="inhouse" className="text-sm font-medium text-on-surface cursor-pointer">In-house Vehicle</label>
                    </div>
                    <div className="p-4 bg-slate-50 rounded-lg">
                      <span className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Spare Wheel Present?</span>
                      <div className="flex gap-4 mt-1">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="radio" name="spare_wheel" checked={spareWheel === true} onChange={() => setSpareWheel(true)} className="w-4 h-4 text-blue-700 border-slate-300 focus:ring-blue-700/20 cursor-pointer" />
                          <span className="text-sm font-semibold text-on-surface">Yes</span>
                        </label>
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input type="radio" name="spare_wheel" checked={spareWheel === false} onChange={() => setSpareWheel(false)} className="w-4 h-4 text-blue-700 border-slate-300 focus:ring-blue-700/20 cursor-pointer" />
                          <span className="text-sm font-semibold text-on-surface">No</span>
                        </label>
                      </div>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Pointers / Scratches</label>
                      <input
                        type="text"
                        value={pointers}
                        onChange={(e) => setPointers(e.target.value)}
                        onBlur={(e) => recordSuggestion('remarks', e.target.value)}
                        placeholder="e.g. Scratch on front bumper"
                        list="suggestions-remarks"
                        className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm text-on-surface"
                      />
                    </div>
                  </div>
                </section>

                {/* ─── Customer Concerns ─── */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Customer Concerns</h3>
                  </div>
                  <div className="flex gap-3 mb-4">
                    <input
                      value={newConcern}
                      onChange={(e) => setNewConcern(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && addConcern()}
                      onBlur={(e) => recordSuggestion('complaints', e.target.value)}
                      placeholder="Type a concern and press Enter..."
                      list="suggestions-complaints"
                      className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm flex-1"
                    />
                    <button onClick={addConcern} className="bg-blue-700 text-white px-5 rounded-lg font-bold flex items-center gap-1 hover:bg-blue-800 transition-all active:scale-95">
                      <span className="material-symbols-outlined text-lg">add</span> Add
                    </button>
                  </div>
                  {/* Preset Chips */}
                  {concernPresets.length > 0 && (
                    <div className="mb-6 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                        <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Quick Add Presets</p>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-slate-500">Category:</span>
                          <select
                            value={selectedConcernCategory}
                            onChange={(e) => setSelectedConcernCategory(e.target.value)}
                            className="bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-1.5 px-3 font-semibold text-xs cursor-pointer text-slate-700"
                          >
                            <option value="">Select Category...</option>
                            {Array.from(new Set(concernPresets.map(p => p.category))).filter(Boolean).map(cat => (
                              <option key={cat} value={cat}>{cat}</option>
                            ))}
                          </select>
                        </div>
                      </div>
                      
                      {selectedConcernCategory && (
                        <div className="flex flex-wrap gap-2 max-h-[160px] overflow-y-auto p-1">
                          {concernPresets
                            .filter(p => p.category === selectedConcernCategory && !concerns.includes(p.concern_text))
                            .map(p => (
                              <button
                                key={p.id}
                                type="button"
                                onClick={() => setConcerns(prev => prev.includes(p.concern_text) ? prev : [...prev, p.concern_text])}
                                className="px-3 py-1.5 bg-amber-50 text-amber-700 text-xs font-bold rounded-lg border border-amber-200 hover:bg-amber-100 transition-all"
                              >
                                + {p.concern_text}
                              </button>
                            ))
                          }
                          {concernPresets.filter(p => p.category === selectedConcernCategory && !concerns.includes(p.concern_text)).length === 0 && (
                            <p className="text-xs text-slate-400 italic">All presets in this category have been added.</p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  {concerns.length === 0 ? (
                    <div className="text-center py-12 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                      <span className="material-symbols-outlined text-5xl text-slate-300 mb-3 block">checklist</span>
                      <p className="text-sm font-medium text-slate-500">No concerns added yet</p>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {concerns.map((c, idx) => (
                        <motion.div key={idx} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="flex items-center gap-3 p-4 bg-slate-50 rounded-lg">
                          <span className="w-7 h-7 rounded-full bg-amber-100 flex items-center justify-center text-xs font-bold text-amber-700">{idx + 1}</span>
                          <p className="text-sm text-on-surface flex-1">{c}</p>
                          <button onClick={() => removeConcern(idx)} className="text-slate-400 hover:text-red-500 transition-colors">
                            <span className="material-symbols-outlined text-lg">delete</span>
                          </button>
                        </motion.div>
                      ))}
                    </div>
                  )}
                </section>

                {/* ─── Section 1: Recommended Services ─── */}
                {recommendedPresets.length > 0 && (
                  <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm space-y-4">
                    <div className="flex justify-between items-center mb-2 flex-wrap gap-2">
                      <div className="flex items-center gap-4">
                        <div className="w-1 h-6 bg-indigo-500 rounded-full" />
                        <h3 className="font-headline font-bold text-lg text-slate-800">
                          ⚙ Recommended Services
                        </h3>
                      </div>
                      <span className="text-[10px] font-bold text-slate-400">Select recommended presets to add them to Estimate Items</span>
                    </div>

                    <div className="flex flex-wrap gap-2.5">
                      {recommendedPresets.map((rec) => {
                        const isAdded = selectedCategories.some(cat =>
                          cat.services.some(s => s.service_name === rec.name)
                        );
                        return (
                          <button
                            key={rec.id}
                            type="button"
                            onClick={() => handleToggleRecommended(rec)}
                            className={`px-4 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-2 active:scale-95 shadow-sm ${
                              isAdded
                                ? 'bg-indigo-600 border-indigo-600 text-white'
                                : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                            }`}
                          >
                            <span className="material-symbols-outlined text-[14px]">
                              {isAdded ? 'check' : rec.item_type === 'part' ? 'inventory_2' : 'build'}
                            </span>
                            <span>{rec.name}</span>
                            <span className={`text-[9px] px-1.5 py-0.2 rounded font-black ${
                              isAdded ? 'bg-indigo-500 text-white' : 'bg-slate-100 text-slate-500'
                            }`}>
                              {rec.period}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* ─── Section 2: Service Packages ─── */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm space-y-4">
                  <div className="flex justify-between items-center mb-2 flex-wrap gap-2">
                    <div className="flex items-center gap-4">
                      <div className="w-1 h-6 bg-amber-500 rounded-full" />
                      <h3 className="font-headline font-bold text-lg text-slate-800">
                        🎁 Service Packages
                      </h3>
                    </div>
                    <span className="text-[10px] font-bold text-slate-400">Click a package to auto-add all included parts & labour into Estimate Items</span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                    {packagePresets.map((pkg) => {
                      const isAdded = selectedCategories.some(cat =>
                        cat.services.some(s => s.package_name === pkg.name)
                      );
                      return (
                        <div
                          key={pkg.name}
                          onClick={() => handleTogglePackage(pkg)}
                          className={`p-4 rounded-xl border transition-all cursor-pointer relative flex flex-col justify-between ${
                            isAdded
                              ? 'border-amber-400 bg-amber-50/5 shadow-sm'
                              : 'border-slate-100 bg-white hover:border-slate-200'
                          }`}
                        >
                          {isAdded && (
                            <span className="absolute top-3 right-3 text-[9px] font-extrabold bg-amber-500 text-white px-2 py-0.5 rounded-full uppercase tracking-wider">
                              ✓ Added
                            </span>
                          )}
                          <div>
                            <span className="text-[9px] font-extrabold uppercase text-slate-400 tracking-wider">
                              {pkg.category} PACKAGE
                            </span>
                            <h4 className="text-xs font-black text-slate-700 mt-1 flex items-center gap-1.5">
                              <span className="material-symbols-outlined text-sm text-amber-500">star</span>
                              {pkg.name}
                            </h4>
                            <div className="mt-3 space-y-1">
                              {pkg.parts.length > 0 && (
                                <p className="text-[10px] text-slate-505 text-slate-500 leading-relaxed truncate">
                                  <strong>Parts:</strong> {pkg.parts.join(', ')}
                                </p>
                              )}
                              {pkg.labour.length > 0 && (
                                <p className="text-[10px] text-slate-500 leading-relaxed truncate">
                                  <strong>Labour:</strong> {pkg.labour.join(', ')}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-2 mt-4">
                            {pkg.parts.length > 0 && (
                              <span className="text-[9px] font-bold bg-slate-50 border border-slate-100 text-slate-500 px-2 py-0.5 rounded">
                                {pkg.parts.length} Parts
                              </span>
                            )}
                            {pkg.labour.length > 0 && (
                              <span className="text-[9px] font-bold bg-slate-50 border border-slate-100 text-slate-500 px-2 py-0.5 rounded">
                                {pkg.labour.length} Labour
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>

                {/* ─── Job Categories & Estimation ─── */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm space-y-6">
                  <div className="flex items-center gap-4 mb-4">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Job Categories & Estimation</h3>
                  </div>

                  {/* Add Manual Job Section */}
                  <div className="space-y-4 bg-slate-50/50 border border-slate-100 p-5 rounded-2xl">
                    <h4 className="text-[11px] font-black uppercase text-slate-400 tracking-wider flex items-center gap-1.5">
                      <span className="material-symbols-outlined text-sm text-slate-400">build</span>
                      Add Manual Job
                    </h4>
                    
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end">
                      {/* Category selector */}
                      <div className="col-span-12 sm:col-span-6 lg:col-span-4 w-full">
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">Category *</label>
                        <select
                          value={manualCategory}
                          onChange={(e) => {
                            if (e.target.value === 'custom') {
                              setIsCustomCategory(true);
                            } else {
                              setManualCategory(e.target.value);
                            }
                          }}
                          className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-slate-700 cursor-pointer focus:ring-2 focus:ring-blue-500/20"
                        >
                          {categoriesList.map((cat) => (
                            <option key={cat} value={cat}>{cat}</option>
                          ))}
                          <option value="custom" className="text-blue-700 font-bold">+ Add Custom Category</option>
                        </select>
                      </div>

                      {/* Type selector */}
                      <div className="col-span-12 sm:col-span-6 lg:col-span-3 w-full">
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">Type *</label>
                        <select
                          value={manualType}
                          onChange={(e) => setManualType(e.target.value as 'part' | 'labour')}
                          className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold uppercase text-slate-700 cursor-pointer focus:ring-2 focus:ring-blue-500/20"
                        >
                          <option value="labour">Labour (auto)</option>
                          <option value="part">Part (auto)</option>
                        </select>
                      </div>

                      {/* Name/Description input with autocomplete */}
                      <div className="col-span-12 sm:col-span-12 lg:col-span-5 w-full relative">
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">
                          {manualType === 'labour' ? 'Job Description *' : 'Part Name *'}
                        </label>
                        <input
                          type="text"
                          value={manualName}
                          onChange={(e) => handleManualSearch(e.target.value, manualType)}
                          onBlur={(e) => recordSuggestion(manualType === 'part' ? 'part_name' : 'service_name', e.target.value)}
                          placeholder={manualType === 'labour' ? 'e.g. Paid Service Labour' : 'e.g. Engine Oil (5W-30)'}
                          list={manualType === 'part' ? 'suggestions-part_name' : 'suggestions-service_name'}
                          className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-medium text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                        />
                        
                        {showManualSuggestions && manualCatalogSuggestions.length > 0 && (
                          <div className="absolute left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl max-h-48 overflow-y-auto z-[999] min-w-[280px]">
                            {manualCatalogSuggestions.map((sug, sIdx) => (
                              <div
                                key={sIdx}
                                onMouseDown={() => handleSelectManualSuggestion(sug)}
                                className="p-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-none flex justify-between items-center text-xs"
                              >
                                <div>
                                  <div className="font-bold text-xs text-on-surface">{sug.item_name}</div>
                                  <div className="text-[9px] text-slate-500 mt-0.5 uppercase tracking-wider font-semibold">
                                    {sug.category} · {sug.item_type}
                                  </div>
                                </div>
                                <div className="text-right">
                                  <div className="font-bold text-xs text-primary">₹{sug.default_rate}</div>
                                  {sug.part_code && <div className="text-[8px] font-mono text-slate-400">{sug.part_code}</div>}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Rate / Amount input */}
                      <div className="col-span-12 sm:col-span-4 lg:col-span-4 w-full">
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">Amount (₹) *</label>
                        <input
                          type="number"
                          min="0"
                          value={manualAmount}
                          onChange={(e) => setManualAmount(e.target.value)}
                          placeholder="0.00"
                          className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-right text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                        />
                      </div>

                      {/* GST % input */}
                      <div className="col-span-12 sm:col-span-4 lg:col-span-4 w-full">
                        <label className="block text-[10px] font-extrabold text-slate-500 uppercase tracking-wider mb-2">GST %</label>
                        <input
                          type="number"
                          min="0"
                          value={manualGst}
                          onChange={(e) => setManualGst(e.target.value)}
                          placeholder="18"
                          className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-center text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                        />
                      </div>

                      {/* Add Button */}
                      <button
                        type="button"
                        onClick={handleAddManualItem}
                        className="col-span-12 sm:col-span-4 lg:col-span-4 w-full bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs py-2 px-4 rounded-xl flex items-center justify-center gap-1.5 h-[36px] shadow-sm hover:shadow transition-all"
                      >
                        <span className="material-symbols-outlined text-sm">add</span>
                        Add
                      </button>
                    </div>

                    {/* Custom Category Input */}
                    {isCustomCategory && (
                      <div className="flex gap-2 bg-blue-50/50 border border-blue-100 p-3 rounded-xl max-w-md mt-2">
                        <div className="flex-1">
                          <label className="block text-[9px] font-black text-blue-700 uppercase tracking-wider mb-1.5">Custom Category Name</label>
                          <input
                            type="text"
                            value={customCatInput}
                            onChange={(e) => setCustomCatInput(e.target.value)}
                            placeholder="Enter custom category"
                            className="w-full bg-white border border-blue-200 rounded-lg py-1.5 px-3 font-medium text-xs text-on-surface focus:ring-2 focus:ring-blue-500/20"
                          />
                        </div>
                        <div className="flex items-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleAddCustomCategoryManual(customCatInput)}
                            className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg font-bold text-xs"
                          >
                            Add
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsCustomCategory(false)}
                            className="bg-slate-200 hover:bg-slate-300 text-slate-600 px-3 py-1.5 rounded-lg font-bold text-xs"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* List of Selected Categories */}
                  {(() => {
                    const flatItems: { catIdx: number; svcIdx: number; item: any }[] = [];
                    selectedCategories.forEach((cat, catIdx) => {
                      cat.services.forEach((item, svcIdx) => {
                        flatItems.push({ catIdx, svcIdx, item });
                      });
                    });

                    if (flatItems.length === 0) {
                      return (
                        <div className="text-center py-10 bg-slate-50 rounded-xl border border-dashed border-slate-200">
                          <span className="material-symbols-outlined text-4xl text-slate-300 mb-2 block">receipt_long</span>
                          <p className="text-xs font-medium text-slate-500">No estimate items added yet</p>
                          <p className="text-[10px] text-slate-400">Add services/parts using quick presets or manual form above</p>
                        </div>
                      );
                    }

                    return (
                      <>
                        <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-sm">
                        <div className="bg-slate-50 px-6 py-4 border-b border-slate-100 flex justify-between items-center">
                          <span className="font-bold text-sm text-slate-800 flex items-center gap-2">
                            <span className="material-symbols-outlined text-slate-400">receipt_long</span>
                            Estimate Items
                          </span>
                          <span className="text-[10px] font-bold text-slate-400">{flatItems.length} Items Total</span>
                        </div>

                        <div className="hidden md:block overflow-x-auto scrollbar-thin">
                          <table className="w-full text-left border-collapse min-w-[1250px]">
                            <thead>
                              <tr className="border-b border-slate-200 bg-slate-100/50 text-[10px] font-extrabold uppercase text-slate-500 tracking-wider">
                                <th className="py-3 px-4 text-center w-12">#</th>
                                <th className="py-3 px-4 w-28">Category</th>
                                <th className="py-3 px-4 w-24">Type</th>
                                <th className="py-3 px-4 min-w-[200px]">Job / Part Description</th>
                                <th className="py-3 px-4 w-24">Price Type</th>
                                <th className="py-3 px-4 w-24 text-right">Rate (₹)</th>
                                <th className="py-3 px-4 w-20 text-center">Qty</th>
                                <th className="py-3 px-4 w-20 text-center">Disc %</th>
                                <th className="py-3 px-4 w-28 text-center">HSN/SAC</th>
                                <th className="py-3 px-4 w-20 text-center">Tax %</th>
                                <th className="py-3 px-4 w-28 text-right">Amt (Excl. Tax)</th>
                                <th className="py-3 px-4 w-28 text-right font-bold text-emerald-600">Total (Incl. Tax)</th>
                                <th className="py-3 px-4 text-center w-12"></th>
                              </tr>
                            </thead>
                            {flatItems.map(({ catIdx, svcIdx, item }, idx) => {
                              const totalInclGst = (parseFloat(String(item.amount)) || 0) + (parseFloat(String(item.tax_amount)) || 0);
                              
                              const isPackageItem = !!item.package_name;
                              const packageItemsCount = isPackageItem ? flatItems.filter(f => f.item.package_name === item.package_name).length : 0;
                              const showPackageBanner = isPackageItem && packageItemsCount > 1 && (idx === 0 || flatItems[idx - 1].item.package_name !== item.package_name);

                              return (
                                <tbody key={`${catIdx}-${svcIdx}`} className="border-b border-slate-100 last:border-none hover:bg-slate-50/30 transition-colors">
                                  {showPackageBanner && (
                                    <tr className="bg-amber-50/80 border-b border-amber-100">
                                      <td colSpan={13} className="py-2.5 px-4">
                                        <div className="flex justify-between items-center">
                                          <span className="text-xs font-bold text-amber-800 flex items-center gap-1.5">
                                            <span className="material-symbols-outlined text-sm">redeem</span>
                                            🎁 PACKAGE: {item.package_name} · {packageItemsCount} ITEMS
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => removePackageFromNew(item.package_name!)}
                                            className="text-[10px] font-bold text-red-600 hover:text-red-800 flex items-center gap-1 bg-white border border-red-100 rounded-lg py-1 px-2.5 shadow-sm hover:shadow transition-all"
                                          >
                                            <span className="material-symbols-outlined text-xs">delete</span>
                                            Remove Entire Package
                                          </button>
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                  
                                  <tr className="align-middle">
                                    <td className="py-3 px-4 text-center font-bold text-xs text-slate-400">
                                      {idx + 1}
                                    </td>
                                    
                                    <td className="py-3 px-4">
                                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${getCategoryBadgeStyles(selectedCategories[catIdx].category)}`}>
                                        {selectedCategories[catIdx].category}
                                      </span>
                                    </td>

                                    <td className="py-3 px-4 text-xs font-bold uppercase tracking-wider text-slate-500">
                                      {item.package_name ? 'Part & Labour' : (item.item_type === 'part' ? 'Part' : 'Labour')}
                                    </td>

                                    <td className="py-3 px-4 relative">
                                      {item.package_name ? (
                                        <textarea
                                          rows={2}
                                          value={item.service_name}
                                          onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'service_name', e.target.value)}
                                          className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                                        />
                                      ) : (
                                        <input
                                          type="text"
                                          value={item.service_name}
                                          onChange={(e) => {
                                            updateServiceInCategory(catIdx, svcIdx, 'service_name', e.target.value);
                                            handleCatalogSearch(e.target.value, item.item_type);
                                            setActiveCatalogSearch({ catIdx, svcIdx });
                                          }}
                                          onFocus={() => {
                                            setActiveCatalogSearch({ catIdx, svcIdx });
                                            handleCatalogSearch(item.service_name, item.item_type);
                                          }}
                                          onBlur={() => {
                                            setTimeout(() => setActiveCatalogSearch(null), 250);
                                          }}
                                          className="w-full bg-white border border-slate-200 rounded-xl px-3 py-2 text-xs font-medium focus:ring-2 focus:ring-blue-500 focus:border-blue-500 text-slate-700"
                                          placeholder={item.item_type === 'labour' ? 'e.g. Paid Service Labour' : 'e.g. Engine Oil (5W-30)'}
                                        />
                                      )}

                                      {activeCatalogSearch?.catIdx === catIdx && activeCatalogSearch?.svcIdx === svcIdx && catalogSuggestions.length > 0 && (
                                        <div className="absolute left-4 right-4 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl max-h-48 overflow-y-auto z-[999] min-w-[280px]">
                                          {catalogSuggestions.map((sug, sIdx) => (
                                            <div
                                              key={sIdx}
                                              onMouseDown={() => selectCatalogItemForCategory(catIdx, svcIdx, sug)}
                                              className="p-2.5 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-none flex justify-between items-center text-xs"
                                            >
                                              <div>
                                                <div className="font-bold text-xs text-on-surface">{sug.item_name}</div>
                                                <div className="text-[9px] text-slate-500 mt-0.5 uppercase tracking-wider font-semibold">
                                                  {sug.category} · {sug.item_type}
                                                </div>
                                              </div>
                                              <div className="text-right">
                                                <div className="font-bold text-xs text-primary">₹{sug.default_rate}</div>
                                                {sug.part_code && <div className="text-[8px] font-mono text-slate-400">{sug.part_code}</div>}
                                              </div>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                    </td>

                                    <td className="py-3 px-4">
                                      <select
                                        value={item.price_type || 'price'}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'price_type', e.target.value)}
                                        className="w-full bg-white border border-slate-200 rounded-xl px-2 py-2 text-xs font-bold uppercase text-slate-700"
                                      >
                                        <option value="price">Price</option>
                                        <option value="mrp">MRP</option>
                                      </select>
                                    </td>

                                    <td className="py-3 px-4">
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={item.rate}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'rate', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-right text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                                        placeholder="0.00"
                                      />
                                    </td>

                                    <td className="py-3 px-4">
                                      <input
                                        type="number"
                                        min="0.01"
                                        step="any"
                                        value={item.qty}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'qty', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-center text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                                      />
                                    </td>

                                    <td className="py-3 px-4">
                                      <input
                                        type="number"
                                        value={item.discount_pct}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'discount_pct', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-center text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                                        placeholder="0"
                                      />
                                    </td>

                                    <td className="py-3 px-4">
                                      <input
                                        value={item.hsn_sac || ''}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'hsn_sac', e.target.value)}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-mono uppercase text-center text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                                        placeholder="—"
                                      />
                                    </td>

                                    <td className="py-3 px-4">
                                      <input
                                        type="number"
                                        value={item.tax_pct}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'tax_pct', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-center text-slate-700 focus:ring-2 focus:ring-blue-500/20"
                                        placeholder="18"
                                      />
                                    </td>

                                    <td className="py-3 px-4 text-right">
                                      <input
                                        type="number"
                                        min="0"
                                        value={item.amount}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'amount', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-xl py-2 px-3 text-xs font-bold text-right text-slate-700 focus:ring-2 focus:ring-blue-500/20 inline-block"
                                        placeholder="0.00"
                                      />
                                    </td>

                                    <td className="py-3 px-4 text-right">
                                      <span className="text-xs font-extrabold font-mono text-emerald-600">
                                        {totalInclGst !== 0 ? formatCurrency(totalInclGst) : '—'}
                                      </span>
                                    </td>

                                    <td className="py-3 px-4 text-center">
                                      <button
                                        type="button"
                                        onClick={() => removeServiceFromCategory(catIdx, svcIdx)}
                                        className="text-slate-300 hover:text-red-500 transition-colors p-1"
                                      >
                                        <span className="material-symbols-outlined text-lg">close</span>
                                      </button>
                                    </td>
                                  </tr>
                                </tbody>
                              );
                            })}
                          </table>
                        </div>


                        {/* Mobile Card Layout (visible on phone, hidden on desktop/tablet) */}
                        <div className="block md:hidden divide-y divide-slate-100">
                          {flatItems.map(({ catIdx, svcIdx, item }, idx) => {
                            const totalInclGst = (parseFloat(String(item.amount)) || 0) + (parseFloat(String(item.tax_amount)) || 0);
                            const isPackageItem = !!item.package_name;
                            const packageItemsCount = isPackageItem ? flatItems.filter(f => f.item.package_name === item.package_name).length : 0;
                            const showPackageBanner = isPackageItem && packageItemsCount > 1 && (idx === 0 || flatItems[idx - 1].item.package_name !== item.package_name);

                            return (
                              <div key={`${catIdx}-${svcIdx}`} className="p-4 bg-white hover:bg-slate-50/20 transition-colors">
                                {showPackageBanner && (
                                  <div className="bg-amber-50/80 border border-amber-100 rounded-lg py-2 px-3 mb-3 flex justify-between items-center">
                                    <span className="text-[10px] font-bold text-amber-800 flex items-center gap-1">
                                      <span className="material-symbols-outlined text-xs">redeem</span>
                                      🎁 PACKAGE: {item.package_name}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => removePackageFromNew(item.package_name!)}
                                      className="text-[9px] font-bold text-red-600 hover:text-red-800 bg-white border border-red-100 rounded-md py-0.5 px-2 shadow-sm"
                                    >
                                      Remove
                                    </button>
                                  </div>
                                )}

                                <div className="space-y-3">
                                  {/* Mobile Card Header */}
                                  <div className="flex justify-between items-center">
                                    <div className="flex items-center gap-2">
                                      <span className="text-xs font-bold text-slate-400">#{idx + 1}</span>
                                      <span className={`inline-block px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase tracking-wider ${getCategoryBadgeStyles(selectedCategories[catIdx].category)}`}>
                                        {selectedCategories[catIdx].category}
                                      </span>
                                      <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-400">
                                        {item.package_name ? 'Part & Labour' : (item.item_type === 'part' ? 'Part' : 'Labour')}
                                      </span>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() => removeServiceFromCategory(catIdx, svcIdx)}
                                      className="text-slate-300 hover:text-red-500 transition-colors p-1"
                                    >
                                      <span className="material-symbols-outlined text-lg">close</span>
                                    </button>
                                  </div>

                                  {/* Mobile Card Title Input */}
                                  <div className="relative">
                                    <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Job / Part Description</label>
                                    {item.package_name ? (
                                      <textarea
                                        rows={2}
                                        value={item.service_name}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'service_name', e.target.value)}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-700 focus:ring-2 focus:ring-blue-500"
                                      />
                                    ) : (
                                      <input
                                        type="text"
                                        value={item.service_name}
                                        onChange={(e) => {
                                          updateServiceInCategory(catIdx, svcIdx, 'service_name', e.target.value);
                                          handleCatalogSearch(e.target.value, item.item_type);
                                          setActiveCatalogSearch({ catIdx, svcIdx });
                                        }}
                                        onFocus={() => {
                                          setActiveCatalogSearch({ catIdx, svcIdx });
                                          handleCatalogSearch(item.service_name, item.item_type);
                                        }}
                                        onBlur={() => {
                                          setTimeout(() => setActiveCatalogSearch(null), 250);
                                        }}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:ring-2 focus:ring-blue-500"
                                        placeholder={item.item_type === 'labour' ? 'e.g. Paid Service Labour' : 'e.g. Engine Oil'}
                                      />
                                    )}

                                    {activeCatalogSearch?.catIdx === catIdx && activeCatalogSearch?.svcIdx === svcIdx && catalogSuggestions.length > 0 && (
                                      <div className="absolute left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-xl max-h-40 overflow-y-auto z-[999]">
                                        {catalogSuggestions.map((sug, sIdx) => (
                                          <div
                                            key={sIdx}
                                            onMouseDown={() => selectCatalogItemForCategory(catIdx, svcIdx, sug)}
                                            className="p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-none flex justify-between items-center text-xs"
                                          >
                                            <div>
                                              <div className="font-bold text-xs text-on-surface">{sug.item_name}</div>
                                              <div className="text-[8px] text-slate-500 mt-0.5 uppercase tracking-wider font-semibold">
                                                {sug.category} · {sug.item_type}
                                              </div>
                                            </div>
                                            <div className="text-right">
                                              <div className="font-bold text-xs text-primary">₹{sug.default_rate}</div>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </div>

                                  {/* Mobile Card Pricing Form */}
                                  <div className="grid grid-cols-2 gap-2.5 bg-slate-50/50 p-3 rounded-xl border border-slate-100">
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Price Type</label>
                                      <select
                                        value={item.price_type || 'price'}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'price_type', e.target.value)}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold uppercase text-slate-700"
                                      >
                                        <option value="price">Price</option>
                                        <option value="mrp">MRP</option>
                                      </select>
                                    </div>
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Rate</label>
                                      <input
                                        type="number"
                                        min="0"
                                        step="any"
                                        value={item.rate}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'rate', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-slate-700 text-right"
                                        placeholder="0.00"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Qty</label>
                                      <input
                                        type="number"
                                        min="0.01"
                                        step="any"
                                        value={item.qty}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'qty', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-center text-slate-700"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Disc %</label>
                                      <input
                                        type="number"
                                        value={item.discount_pct}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'discount_pct', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-center text-slate-700"
                                        placeholder="0"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">HSN/SAC</label>
                                      <input
                                        value={item.hsn_sac || ''}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'hsn_sac', e.target.value)}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-mono uppercase text-slate-700"
                                        placeholder="—"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block mb-1">Tax %</label>
                                      <input
                                        type="number"
                                        value={item.tax_pct}
                                        onChange={(e) => updateServiceInCategory(catIdx, svcIdx, 'tax_pct', e.target.value === '' ? '' : parseFloat(e.target.value))}
                                        className="w-full bg-white border border-slate-200 rounded-lg px-2 py-1 text-xs font-bold text-center text-slate-700"
                                        placeholder="18"
                                      />
                                    </div>
                                    <div className="col-span-2 flex justify-between items-center bg-white p-2 rounded-lg mt-1 border border-slate-100">
                                      <span className="text-[9px] font-extrabold text-slate-400 uppercase tracking-wider">Total (incl. GST)</span>
                                      <span className="text-xs font-extrabold font-mono text-emerald-600">
                                        {totalInclGst !== 0 ? formatCurrency(totalInclGst) : '—'}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      {/* Summary calculations */}
                      <div className="bg-slate-50 p-4 rounded-xl space-y-2 text-right mt-6">
                        <div className="flex justify-between text-xs text-slate-500 px-2">
                          <span>Subtotal (all categories)</span>
                          <span className="font-bold font-mono text-slate-700">{formatCurrency(servicesTotalAmount)}</span>
                        </div>
                        <div className="flex justify-between text-xs text-slate-500 px-2">
                          <span>GST Tax Total</span>
                          <span className="font-bold font-mono text-slate-700">{formatCurrency(servicesTotalTax)}</span>
                        </div>
                        <div className="flex justify-between text-sm font-extrabold text-blue-700 px-2 border-t border-slate-200 pt-2">
                          <span>Estimated Grand Total</span>
                          <span className="font-mono text-base">{formatCurrency(servicesGrandTotal)}</span>
                        </div>
                      </div>
                    </>
                  );
                })()}
                </section>

                {/* ─── Car Images Upload ─── */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm space-y-4">
                  <div className="flex items-center gap-4 mb-2">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Car Images</h3>
                  </div>

                  <div className="flex gap-4">
                    <label className="flex-1 flex flex-col items-center justify-center border-2 border-dashed border-slate-200 hover:border-blue-700 rounded-xl p-4 cursor-pointer bg-slate-50/50 hover:bg-blue-50/10 transition-all">
                      <span className="material-symbols-outlined text-2xl text-slate-400 mb-1">photo_camera</span>
                      <span className="text-xs font-bold text-slate-600">Take Photo (Camera)</span>
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            setCarImages(prev => [...prev, e.target.files![0]]);
                          }
                        }}
                        className="hidden"
                      />
                    </label>

                    <label className="flex-1 flex flex-col items-center justify-center border-2 border-dashed border-slate-200 hover:border-blue-700 rounded-xl p-4 cursor-pointer bg-slate-50/50 hover:bg-blue-50/10 transition-all">
                      <span className="material-symbols-outlined text-2xl text-slate-400 mb-1">upload_file</span>
                      <span className="text-xs font-bold text-slate-600">Choose Images (Files)</span>
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        onChange={(e) => {
                          if (e.target.files) {
                            setCarImages(prev => [...prev, ...Array.from(e.target.files!)]);
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                  </div>

                  {carImages.length > 0 && (
                    <div className="grid grid-cols-4 gap-3 pt-2">
                      {carImages.map((file, idx) => {
                        const url = URL.createObjectURL(file);
                        return (
                          <div key={idx} className="relative aspect-square rounded-lg overflow-hidden border border-slate-200 group bg-slate-50">
                            <img src={url} alt="preview" className="w-full h-full object-cover" />
                            <button
                              type="button"
                              onClick={() => {
                                setCarImages(prev => prev.filter((_, i) => i !== idx));
                              }}
                              className="absolute top-1 right-1 bg-red-500 text-white rounded-full w-5 h-5 flex items-center justify-center text-xs shadow-md"
                            >
                              ×
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>

                {/* ─── Advance Payment ─── */}
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm">
                  <div className="flex items-center gap-4 mb-6">
                    <div className="w-1 h-6 bg-blue-700 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Advance Payment</h3>
                  </div>
                  <div className="flex items-center gap-3 mb-6 p-4 bg-slate-50 rounded-lg">
                    <input type="checkbox" checked={advancePayment.enabled}
                      onChange={(e) => setAdvancePayment(prev => ({...prev, enabled: e.target.checked}))}
                      className="w-4 h-4 rounded text-blue-700 border-slate-300 focus:ring-blue-700/20" id="advance" />
                    <label htmlFor="advance" className="text-sm font-medium text-on-surface cursor-pointer">Collect advance payment</label>
                  </div>
                  {advancePayment.enabled && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Payment Type</label>
                        <select value={advancePayment.payment_type}
                          onChange={(e) => setAdvancePayment(prev => ({...prev, payment_type: e.target.value}))}
                          className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm appearance-none cursor-pointer"
                        >
                          <option value="cash">Cash</option>
                          <option value="upi">UPI</option>
                          <option value="bank">Bank Transfer</option>
                          <option value="cheque">Cheque</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Amount (₹)</label>
                        <input type="number" value={advancePayment.amount}
                          onChange={(e) => setAdvancePayment(prev => ({...prev, amount: e.target.value}))}
                          className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm" placeholder="0" min="0" />
                      </div>
                      {(advancePayment.payment_type === 'bank' || advancePayment.payment_type === 'cheque') && (
                        <div>
                          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Bank Name</label>
                          <input value={advancePayment.bank_name}
                            onChange={(e) => setAdvancePayment(prev => ({...prev, bank_name: e.target.value}))}
                            className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm" />
                        </div>
                      )}
                      {advancePayment.payment_type === 'cheque' && (
                        <div>
                          <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Cheque No</label>
                          <input value={advancePayment.cheque_no}
                            onChange={(e) => setAdvancePayment(prev => ({...prev, cheque_no: e.target.value}))}
                            className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm" />
                        </div>
                      )}
                      <div>
                        <label className="block text-xs font-bold text-slate-600 uppercase tracking-wider mb-2">Payment Date</label>
                        <input type="date" value={advancePayment.payment_date}
                          onChange={(e) => setAdvancePayment(prev => ({...prev, payment_date: e.target.value}))}
                          className="w-full bg-slate-50 border-none rounded-lg focus:ring-2 focus:ring-blue-700/20 py-3 px-4 font-medium text-sm" />
                      </div>
                    </div>
                  )}
                </section>
              </motion.div>
            )}

            {/* STEP 3: Review & Submit */}
            {step === 2 && (
              <motion.div key="step3" initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -20 }}>
                <section className="bg-white p-4 sm:p-8 rounded-xl shadow-sm space-y-6">
                  <div className="flex items-center gap-4 mb-2">
                    <div className="w-1 h-6 bg-emerald-500 rounded-full" />
                    <h3 className="font-headline font-bold text-lg">Review Summary</h3>
                  </div>
                  {/* Vehicle Summary */}
                  <div className="p-4 bg-slate-50 rounded-lg">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Vehicle</p>
                    <p className="font-bold text-on-surface">{vehicle.reg_no}</p>
                    <p className="text-sm text-slate-500">{[vehicle.make, vehicle.model, vehicle.variant].filter(Boolean).join(' ') || '—'}</p>
                  </div>
                  {/* Customer Summary */}
                  <div className="p-4 bg-slate-50 rounded-lg">
                    <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Customer</p>
                    <p className="font-bold text-on-surface">{customer.customer_name}</p>
                    <p className="text-sm text-slate-500">{customer.mobile_no}</p>
                  </div>
                  {/* Concerns */}
                  {concerns.length > 0 && (
                    <div className="p-4 bg-slate-50 rounded-lg">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-2">Concerns ({concerns.length})</p>
                      <ul className="space-y-1">
                        {concerns.map((c, i) => (
                          <li key={i} className="text-sm text-slate-600 flex items-start gap-2">
                            <span className="material-symbols-outlined text-amber-500 text-sm mt-0.5">circle</span>
                            {c}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {/* Services Summary */}
                  {selectedCategories.length > 0 && (
                    <div className="p-4 bg-slate-50 rounded-lg">
                      <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400 mb-3">Estimated Services & Categories</p>
                      <div className="space-y-4">
                        {selectedCategories.map((cat, cIdx) => (
                          <div key={cIdx} className="space-y-1">
                            <p className="text-xs font-bold text-slate-600">{cat.category}</p>
                            {cat.services.filter(s => s.service_name.trim()).map((s, i) => (
                              <div key={i} className="flex justify-between items-center text-xs pl-2 text-slate-500">
                                <span>{s.service_name} ({s.item_type})</span>
                                <span className="font-bold font-mono">{formatCurrency(s.amount)}</span>
                              </div>
                            ))}
                          </div>
                        ))}
                      </div>
                      <div className="space-y-1.5 mt-3 pt-3 border-t border-slate-200 text-right">
                        <div className="flex justify-between items-center text-xs text-slate-500">
                          <span>Subtotal</span>
                          <span className="font-mono text-on-surface">{formatCurrency(servicesTotalAmount)}</span>
                        </div>
                        <div className="flex justify-between items-center text-xs text-slate-400">
                          <span>GST</span>
                          <span className="font-mono text-on-surface-muted">{formatCurrency(servicesTotalTax)}</span>
                        </div>
                        <div className="flex justify-between items-center text-sm font-bold text-slate-700 mt-1 pt-1.5 border-t border-dashed border-slate-200">
                          <span>Estimated Total</span>
                          <span className="font-mono text-blue-700 text-base">{formatCurrency(servicesGrandTotal)}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </section>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* ═══ Right Sidebar — Context Panel (Stitch Design) ═══ */}
        <div className="space-y-6">
          {/* Quick Info Card (Dark) */}
          <div className="bg-[#0A0A0A] text-white p-6 rounded-xl shadow-xl">
            <div className="flex items-center gap-3 mb-6">
              <span className="material-symbols-outlined text-blue-300">history</span>
              <h3 className="font-headline font-bold">Quick Info</h3>
            </div>
            <div className="space-y-6">
              <div className="p-4 bg-white/10 rounded-lg border border-white/5">
                <p className="text-[10px] uppercase tracking-widest text-slate-400 mb-1">Status</p>
                <p className="font-bold text-emerald-400 flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  {lookupDone ? 'Vehicle Recognized' : 'Awaiting Input'}
                </p>
              </div>
              <div className="space-y-4">
                <h4 className="text-xs font-bold uppercase tracking-widest text-slate-400">Form Progress</h4>
                <div className="space-y-3">
                  {steps.map((s, idx) => (
                    <div key={s.key} className="flex items-center gap-3">
                      <div className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold ${
                        idx < step ? 'bg-emerald-500 text-white' : idx === step ? 'bg-blue-600 text-white' : 'bg-white/10 text-slate-400'
                      }`}>
                        {idx < step ? <span className="material-symbols-outlined text-[10px]">check</span> : idx + 1}
                      </div>
                      <span className={`text-xs font-medium ${idx <= step ? 'text-white' : 'text-slate-500'}`}>{s.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Pro Tips Card */}
          <div className="bg-blue-50/60 p-6 rounded-xl">
            <h4 className="text-sm font-bold text-on-surface mb-4">Pro Tips</h4>
            <ul className="space-y-4">
              <li className="flex gap-3 text-xs text-slate-600 font-medium leading-relaxed">
                <span className="material-symbols-outlined text-blue-700 text-lg flex-shrink-0">lightbulb</span>
                <span>Enter the <strong>Registration Number</strong> first — it auto-fills customer and vehicle data from existing records.</span>
              </li>
              <li className="flex gap-3 text-xs text-slate-600 font-medium leading-relaxed">
                <span className="material-symbols-outlined text-blue-700 text-lg flex-shrink-0">verified_user</span>
                <span>Verify the mobile number to ensure the customer receives automated SMS updates.</span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      {/* ═══ Sticky Footer Actions (Stitch Design) ═══ */}
      <div className="fixed bottom-0 right-0 w-full lg:w-[calc(100%-260px)] bg-white/80 backdrop-blur-xl border-t border-slate-100 p-4 px-4 sm:px-8 flex flex-col sm:flex-row gap-4 sm:gap-0 justify-between items-center z-40">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate('/job-cards')}
            className="px-6 py-2.5 text-slate-500 hover:bg-slate-100 rounded-lg font-bold text-sm transition-all flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-sm">close</span>
            Discard
          </button>
        </div>
        <div className="flex items-center gap-4">
          {step === 0 && !canProceed() && (
            <p className="text-xs text-slate-400 font-medium mr-4">
              Please enter vehicle reg no (min 4 chars), customer name (min 2 chars), and a valid 10-digit mobile number.
            </p>
          )}
          {step > 0 && (
            <button
              onClick={() => setStep(step - 1)}
              className="px-6 py-2.5 bg-slate-100 text-on-surface hover:bg-slate-200 rounded-lg font-bold text-sm transition-all flex items-center gap-2"
            >
              <span className="material-symbols-outlined text-sm">arrow_back</span>
              Previous
            </button>
          )}
          {step < steps.length - 1 ? (
            <button
              onClick={() => setStep(step + 1)}
              disabled={!canProceed()}
              className="px-8 py-3 text-white rounded-lg font-bold text-sm shadow-lg shadow-blue-700/25 transition-all hover:-translate-y-0.5 active:translate-y-0 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ background: 'linear-gradient(135deg, #111111 0%, #F97316 100%)' }}
            >
              Next: {steps[step + 1].label}
              <span className="material-symbols-outlined text-sm">arrow_forward</span>
            </button>
          ) : (
            <motion.button
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.97 }}
              onClick={handleSubmit}
              disabled={submitting}
              className="px-8 py-3 bg-emerald-600 text-white rounded-lg font-bold text-sm shadow-lg shadow-emerald-600/25 transition-all flex items-center gap-2 disabled:opacity-50"
            >
              {submitting ? (
                <><span className="material-symbols-outlined animate-spin text-lg">progress_activity</span> Creating...</>
              ) : (
                <><span className="material-symbols-outlined text-lg">check_circle</span> Create Job Card</>
              )}
            </motion.button>
          )}
        </div>
      </div>

      {/* ── Suggestions Datalists ── */}
      {Object.entries(globalSuggestions).map(([type, list]) => (
        <datalist key={type} id={`suggestions-${type}`}>
          {list.map((item, idx) => (
            <option key={idx} value={item} />
          ))}
        </datalist>
      ))}
    </AnimatedPage>
  );
}

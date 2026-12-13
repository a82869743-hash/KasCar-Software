import { useState, useEffect } from 'react';
import { useParams } from 'react-router-dom';
import { formatCurrency } from '../utils/format';

import { BRAND } from '../config/brand';
interface TrackedJob {
  job_no: string;
  reg_no: string;
  car_name: string;
  owner_name: string;
  status: string;
  status_label: string;
  job_date: string;
  service_type: string;
  vehicle_make: string;
  vehicle_model: string;
  is_quick_job: number;
  services: { name: string; type: string; qty: number; rate: number; amount: number }[];
  total: number;
  media: { url: string; stage: string; caption: string | null; slot?: string | null; type?: 'image' | 'video' }[];
  vehicle_check?: {
    arrival_done: boolean;
    arrival_issues: { label: string; group: string; answer: string; note: string | null }[];
    handover_done: boolean;
    new_damage: { label: string; answer: string; note: string | null }[];
    fuel_level: string | null;
    odometer: number | null;
    belongings: { item: string; qty: number; note: string | null; returned: boolean }[];
    belongings_saved: boolean;
    belongings_confirmed_at: string | null;
    belongings_confirmed_via: string | null;
  } | null;
}

const SLOT_LABEL: Record<string, string> = { front: 'Front', back: 'Back', left: 'Left side', right: 'Right side', walkaround: 'Walk-around video' };

// Standard steps for normal job card
const NORMAL_STATUS_STEPS = [
  { key: 'estimation', label: 'Check-in & Estimate', desc: 'Vehicle checked in & estimation prepared', icon: 'description' },
  { key: 'wip', label: 'Work in Progress', desc: 'Spares allocated & servicing underway', icon: 'build' },
  { key: 'ready', label: 'Ready for Pickup', desc: 'Quality inspection complete & ready for pickup', icon: 'check_circle' },
  { key: 'delivered', label: 'Delivered', desc: 'Vehicle successfully handed over to customer', icon: 'local_shipping' },
  { key: 'invoiced', label: 'Completed & Invoiced', desc: 'Billing complete & transactions registered', icon: 'receipt' },
];

// Simplified steps for quick job card
const QUICK_STATUS_STEPS = [
  { key: 'estimation', label: 'Express Job Booked', desc: 'Quick service registered in system', icon: 'login' },
  { key: 'wip', label: 'Servicing Underway', desc: 'Technician assigned & work in progress', icon: 'bolt' },
  { key: 'ready', label: 'Ready for Delivery', desc: 'Express checkup & wash complete', icon: 'verified' },
  { key: 'delivered', label: 'Delivered', desc: 'Returned back to customer', icon: 'directions_car' },
  { key: 'invoiced', label: 'Closed & Completed', desc: 'Payment received & card marked done', icon: 'done_all' },
];

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';
const BASE_URL = API_URL.replace('/api', '');

export default function PublicJobCardView() {
  const { token } = useParams<{ token: string }>();
  const [job, setJob] = useState<TrackedJob | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [mediaTab, setMediaTab] = useState<'all' | 'before' | 'after' | 'other'>('all');
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const confirmBelongings = async () => {
    setConfirming(true);
    try {
      const res = await fetch(`${API_URL}/public/job-card/${token}/confirm-belongings`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not confirm');
      await fetchStatus();
    } catch (e) {
      alert((e as Error).message);
    } finally {
      setConfirming(false);
    }
  };

  const fetchStatus = async () => {
    try {
      const res = await fetch(`${API_URL}/public/job-card/${token}`);
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || 'Job card not found');
        return;
      }
      const data = await res.json();
      setJob(data);
      setError('');
    } catch {
      setError('Unable to fetch job card status. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // Initial fetch + auto-refresh + dynamic font/icon imports
  useEffect(() => {
    fetchStatus();
    const interval = setInterval(fetchStatus, 30000);

    // Append Google Font (Outfit) dynamically
    const linkOutfit = document.createElement('link');
    linkOutfit.rel = 'stylesheet';
    linkOutfit.href = 'https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800;900&display=swap';
    document.head.appendChild(linkOutfit);

    // Append Material Symbols Outlined dynamically
    const linkSymbols = document.createElement('link');
    linkSymbols.rel = 'stylesheet';
    linkSymbols.href = 'https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200';
    document.head.appendChild(linkSymbols);

    return () => {
      clearInterval(interval);
      document.head.removeChild(linkOutfit);
      document.head.removeChild(linkSymbols);
    };
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center px-4">
        <div className="w-12 h-12 border-4 border-blue-500/20 border-t-blue-500 rounded-full animate-spin mb-4" />
        <p className="text-slate-400 font-medium text-sm animate-pulse">Loading vehicle status...</p>
      </div>
    );
  }

  if (error || !job) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center px-4 text-center">
        <div className="w-16 h-16 rounded-full bg-red-500/10 border border-red-500/20 flex items-center justify-center mb-6">
          <span className="material-symbols-outlined text-3xl text-red-500">error</span>
        </div>
        <h2 className="text-2xl font-extrabold text-white tracking-tight mb-2">Job Card Not Found</h2>
        <p className="text-slate-400 text-sm max-w-sm leading-relaxed mb-6">
          {error || 'This tracking link may have expired or is invalid.'}
        </p>
        <div className="text-slate-600 text-xs uppercase tracking-widest font-bold">
          {BRAND.name}
        </div>
      </div>
    );
  }

  const isQuick = job.is_quick_job === 1;
  const steps = isQuick ? QUICK_STATUS_STEPS : NORMAL_STATUS_STEPS;

  // Custom step resolver to handle states like 'active' safely
  const getStatusIndex = (status: string) => {
    const idx = steps.findIndex(s => s.key === status);
    if (idx !== -1) return idx;
    if (status === 'active') return 1; // WIP
    if (status === 'cancelled') return -1;
    return 0; // estimation
  };

  const currentIdx = getStatusIndex(job.status);
  const filteredMedia = job.media?.filter(m => mediaTab === 'all' || m.stage === mediaTab) || [];

  return (
    <div className="relative min-h-screen bg-[#060b13] text-slate-100 font-sans pb-16 selection:bg-blue-600 selection:text-white" style={{ fontFamily: "'Outfit', sans-serif" }}>
      {/* Premium Ambient Background Glows */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-full max-w-7xl h-[400px] bg-[radial-gradient(ellipse_at_top,_rgba(191,110,67,0.12)_0%,_transparent_60%)] pointer-events-none z-0" />
      <div className="absolute bottom-10 right-[-10%] w-[300px] h-[300px] bg-blue-500/5 rounded-full blur-[100px] pointer-events-none" />

      <div className="relative max-w-md mx-auto px-4 pt-10 z-10 space-y-6">
        
        {/* ─── Premium Header ─── */}
        <div className="text-center space-y-1">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-blue-500/10 border border-blue-500/20 rounded-full text-[10px] font-bold text-blue-400 uppercase tracking-widest">
            <span className="material-symbols-outlined text-xs animate-pulse">radar</span> Live Tracker
          </div>
          <h1 className="text-2xl font-black tracking-wider text-white uppercase pt-1">
            {BRAND.name.toUpperCase()}
          </h1>
          <p className="text-[10px] text-slate-500 uppercase tracking-widest font-bold">
            Real-time Garage Tracking Portal
          </p>
        </div>

        {/* ─── Vehicle Status Overview Card ─── */}
        <div className="bg-slate-900/50 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl space-y-5">
          <div className="flex justify-between items-start">
            <div className="space-y-1">
              <span className="text-[10px] font-bold text-blue-400 uppercase tracking-wider block">
                Customer Vehicle
              </span>
              <h2 className="text-xl font-extrabold text-white leading-tight">
                {job.car_name}
              </h2>
              {(job.vehicle_make || job.vehicle_model) && (
                <p className="text-xs text-slate-400">
                  {[job.vehicle_make, job.vehicle_model].filter(Boolean).join(' ')}
                </p>
              )}
            </div>
            
            {/* Styled License Plate */}
            <div className="bg-gradient-to-r from-blue-600 to-blue-700 text-white rounded-xl px-3 py-1.5 shadow-md shadow-blue-900/30 border border-blue-400/20">
              <span className="font-mono text-xs font-black tracking-wider uppercase">{job.reg_no}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-y-4 gap-x-6 pt-2 border-t border-white/5">
            <div>
              <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Job Card No</p>
              <p className="text-xs font-semibold text-white font-mono">{job.job_no}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Job Date</p>
              <p className="text-xs font-semibold text-white">
                {new Date(job.job_date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
              </p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Customer Name</p>
              <p className="text-xs font-semibold text-white">{job.owner_name}</p>
            </div>
            <div>
              <p className="text-[9px] font-bold text-slate-500 uppercase tracking-wider mb-0.5">Service Type</p>
              <div className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-blue-500" />
                <p className="text-xs font-semibold text-white">{job.service_type || 'General Service'}</p>
              </div>
            </div>
          </div>

          {/* Quick vs Normal Card Indicator */}
          <div className={`flex items-center gap-2 p-3.5 rounded-2xl border text-xs font-semibold ${
            isQuick 
              ? 'bg-cyan-500/5 border-cyan-500/10 text-cyan-400' 
              : 'bg-indigo-500/5 border-indigo-500/10 text-indigo-400'
          }`}>
            <span className="material-symbols-outlined text-base">
              {isQuick ? 'bolt' : 'verified_user'}
            </span>
            <span>
              {isQuick ? '⚡ Express Job Card — Scheduled for quick dispatch' : '🛠️ Standard Job Card — Scheduled for full check-up'}
            </span>
          </div>
        </div>

        {/* ─── Live Status Timeline Card ─── */}
        <div className="bg-slate-900/50 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl space-y-6">
          <h3 className="text-xs font-extrabold text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
            <span className="material-symbols-outlined text-sm">hourglass_empty</span> Work Pipeline Status
          </h3>

          <div className="space-y-0.5 pl-1.5">
            {steps.map((step, idx) => {
              const isActive = idx < currentIdx;
              const isCurrent = idx === currentIdx;

              return (
                <div key={step.key} className="flex gap-4 items-start relative group">
                  
                  {/* Timeline Badge and Connector */}
                  <div className="flex flex-col items-center flex-shrink-0 relative">
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold transition-all duration-300 border-2 z-10 ${
                      isActive ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400' :
                      isCurrent ? 'bg-blue-600 border-blue-500 text-white shadow-[0_0_15px_rgba(191,110,67,0.4)]' :
                      'bg-slate-950 border-slate-800/80 text-slate-600'
                    }`}>
                      {isActive ? (
                        <span className="material-symbols-outlined text-base font-black">check</span>
                      ) : (
                        <span className="material-symbols-outlined text-base">{step.icon}</span>
                      )}
                    </div>
                    
                    {/* Connecting Vertical Line */}
                    {idx < steps.length - 1 && (
                      <div className={`w-[2px] absolute top-8 bottom-[-8px] transition-all duration-300 ${
                        isActive ? 'bg-emerald-500' : 'bg-slate-800'
                      }`} style={{
                        backgroundImage: isCurrent ? 'linear-gradient(to bottom, #F97316 30%, rgba(30,41,59,0.3) 70%)' : undefined
                      }} />
                    )}
                  </div>

                  {/* Step Description Content */}
                  <div className="pb-6 flex-1 pt-0.5">
                    <p className={`text-sm font-bold transition-all duration-300 ${
                      isCurrent ? 'text-white text-base' :
                      isActive ? 'text-slate-300' : 'text-slate-500'
                    }`}>
                      {step.label}
                      {isCurrent && (
                        <span className="ml-2 inline-flex items-center px-2 py-0.5 bg-blue-500/10 border border-blue-500/20 text-[9px] font-bold text-blue-400 rounded-full animate-pulse uppercase">
                          Active
                        </span>
                      )}
                    </p>
                    <p className={`text-xs mt-1 leading-relaxed transition-all duration-300 ${
                      isCurrent ? 'text-blue-300/80' :
                      isActive ? 'text-slate-400' : 'text-slate-600'
                    }`}>
                      {step.desc}
                    </p>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ─── Services & Billing Card ─── */}
        {job.services && job.services.length > 0 && (
          <div className="bg-slate-900/50 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl space-y-4">
            <h3 className="text-xs font-extrabold text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
              <span className="material-symbols-outlined text-sm">receipt_long</span> Services Summary
            </h3>
            
            <div className="space-y-3 pt-2">
              {job.services.map((svc, idx) => (
                <div key={idx} className="flex justify-between items-start gap-4 py-2.5 border-b border-white/5 last:border-0">
                  <div className="space-y-0.5">
                    <p className="text-sm font-bold text-slate-200">{svc.name}</p>
                    {svc.qty && svc.rate && (
                      <p className="text-[10px] text-slate-500 font-medium uppercase font-mono">
                        {svc.qty} x {formatCurrency(svc.rate)}
                      </p>
                    )}
                  </div>
                  <span className="text-sm font-extrabold font-mono text-white">
                    {formatCurrency(svc.amount)}
                  </span>
                </div>
              ))}

              {/* Total Card Block */}
              <div className="bg-blue-600/5 border border-blue-500/10 rounded-2xl p-4 mt-4 flex justify-between items-center">
                <div>
                  <p className="text-[9px] font-bold text-blue-400 uppercase tracking-wider">Total Est. Bill</p>
                  <p className="text-[10px] text-slate-400">Excluding additional taxes</p>
                </div>
                <span className="text-xl font-black font-mono text-blue-400">
                  {formatCurrency(job.total)}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* ─── Vehicle Check Card: condition at arrival, belongings, handover ─── */}
        {job.vehicle_check && (job.vehicle_check.arrival_done || job.vehicle_check.belongings_saved) && (() => {
          const vc = job.vehicle_check;
          return (
            <div className="bg-slate-900/50 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl space-y-4">
              <h3 className="text-xs font-extrabold text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
                <span className="material-symbols-outlined text-sm">fact_check</span> Vehicle Check
              </h3>
              {(vc.arrival_done || vc.handover_done) && (
                <div className="flex flex-wrap gap-2">
                  {vc.arrival_done && (
                    <a href={`/inspection/${token}/pre`} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600/10 border border-blue-500/20 text-blue-300 text-xs font-bold">
                      <span className="material-symbols-outlined text-sm">description</span>Pre-inspection report
                    </a>
                  )}
                  {vc.handover_done && (
                    <a href={`/inspection/${token}/post`} className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-blue-600/10 border border-blue-500/20 text-blue-300 text-xs font-bold">
                      <span className="material-symbols-outlined text-sm">description</span>Post-inspection report
                    </a>
                  )}
                </div>
              )}
              {vc.arrival_done && (
                <div className="space-y-2">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Pre-inspection: condition when the car came in</p>
                  {vc.arrival_issues.length === 0 ? (
                    <p className="text-sm text-emerald-400 font-semibold">No damage noted.</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {vc.arrival_issues.map((i, k) => (
                        <li key={k} className="flex items-start gap-2 text-sm text-slate-200">
                          <span className={`mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${i.answer === 'missing' ? 'bg-red-500/15 text-red-300' : 'bg-amber-500/15 text-amber-300'}`}>{i.answer}</span>
                          <span>{i.label}{i.note ? <span className="text-slate-400"> · {i.note}</span> : null}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {(vc.fuel_level || vc.odometer) && (
                    <p className="text-xs text-slate-400">
                      {vc.odometer ? `Odometer ${Number(vc.odometer).toLocaleString('en-IN')} km` : ''}{vc.odometer && vc.fuel_level ? ' · ' : ''}{vc.fuel_level ? `Fuel ${vc.fuel_level}` : ''}
                    </p>
                  )}
                </div>
              )}
              {vc.belongings_saved && (
                <div className="space-y-2 pt-2 border-t border-white/5">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Your belongings in the car</p>
                  {vc.belongings.length === 0 ? (
                    <p className="text-sm text-slate-300">Nothing was left in the car.</p>
                  ) : (
                    <ul className="space-y-1">
                      {vc.belongings.map((b, k) => (
                        <li key={k} className="flex items-center gap-2 text-sm text-slate-200">
                          <span className={`material-symbols-outlined text-sm ${b.returned ? 'text-emerald-400' : 'text-slate-500'}`}>{b.returned ? 'check_circle' : 'inventory_2'}</span>
                          <span>{b.item}{b.qty > 1 ? ` ×${b.qty}` : ''}{b.note ? <span className="text-slate-400"> · {b.note}</span> : null}</span>
                          {b.returned && <span className="text-[9px] text-emerald-400 font-bold uppercase">Handed back</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {vc.belongings_confirmed_at ? (
                    <p className="text-xs text-emerald-400 font-semibold">You confirmed this list.</p>
                  ) : !['delivered', 'invoiced', 'cancelled'].includes(job.status) ? (
                    <button onClick={confirmBelongings} disabled={confirming}
                      className="w-full mt-1 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-sm font-bold disabled:opacity-60">
                      {confirming ? 'Confirming…' : 'This list is correct'}
                    </button>
                  ) : null}
                </div>
              )}
              {vc.handover_done && (
                <div className="space-y-1.5 pt-2 border-t border-white/5">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Post-inspection before delivery</p>
                  {vc.new_damage.length === 0
                    ? <p className="text-sm text-emerald-400 font-semibold">Same condition as when it came in.</p>
                    : vc.new_damage.map((d, k) => (
                      <p key={k} className="text-sm text-amber-300">{d.label}: {d.answer}{d.note ? ` · ${d.note}` : ''}</p>
                    ))}
                </div>
              )}
            </div>
          );
        })()}

        {/* ─── Vehicle Photos Card ─── */}
        {job.media && job.media.length > 0 && (
          <div className="bg-slate-900/50 backdrop-blur-xl border border-white/5 rounded-3xl p-6 shadow-2xl space-y-4">
            <h3 className="text-xs font-extrabold text-blue-400 uppercase tracking-wider flex items-center gap-1.5">
              <span className="material-symbols-outlined text-sm">camera_alt</span> Vehicle Photos
            </h3>

            {/* Stage Selector Tabs */}
            <div className="flex gap-1.5 bg-slate-950 p-1 rounded-xl border border-white/5">
              {(['all', 'before', 'after', 'other'] as const).map(tab => (
                <button
                  key={tab}
                  onClick={() => setMediaTab(tab)}
                  className={`flex-1 text-center py-2 rounded-lg text-[10px] font-bold uppercase tracking-wider transition-all ${
                    mediaTab === tab 
                      ? 'bg-blue-600 text-white shadow-md' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* Photos Grid */}
            {filteredMedia.length === 0 ? (
              <div className="text-center py-8 bg-slate-950/40 rounded-2xl border border-dashed border-slate-800">
                <span className="material-symbols-outlined text-3xl text-slate-600 mb-1.5 block">image_not_supported</span>
                <p className="text-xs font-semibold text-slate-500">No photos in this section</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3.5 pt-2">
                {filteredMedia.map((photo, idx) => (
                  <div 
                    key={idx} 
                    onClick={() => setLightboxUrl(`${BASE_URL}/${photo.url}`)}
                    className="group relative rounded-2xl overflow-hidden border border-white/5 bg-slate-950 shadow-md aspect-video cursor-pointer hover:border-blue-500/30 transition-all duration-300"
                  >
                    {photo.type === 'video' ? (
                      <video src={`${BASE_URL}/${photo.url}`} muted playsInline preload="metadata" className="w-full h-full object-cover" />
                    ) : (
                      <img
                        src={`${BASE_URL}/${photo.url}`}
                        alt={photo.caption || (photo.slot ? SLOT_LABEL[photo.slot] : 'Vehicle photo')}
                        className="w-full h-full object-cover group-hover:scale-105 transition-all duration-500"
                        loading="lazy"
                      />
                    )}
                    {photo.type === 'video' && (
                      <span className="absolute inset-0 flex items-center justify-center pointer-events-none">
                        <span className="material-symbols-outlined text-4xl text-white/90 drop-shadow">play_circle</span>
                      </span>
                    )}
                    
                    {/* Glowing Layer */}
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent opacity-60 group-hover:opacity-85 transition-opacity" />
                    
                    {/* Stage Label */}
                    <div className="absolute bottom-2 left-2 right-2 flex justify-between items-center">
                      <span className={`px-2 py-0.5 rounded text-[8px] font-bold uppercase tracking-wider ${
                        photo.stage === 'before' ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20' :
                        photo.stage === 'after' ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' :
                        'bg-slate-500/10 text-slate-400 border border-slate-500/20'
                      }`}>
                        {photo.stage}
                      </span>
                      {(photo.slot || photo.caption) && (
                        <span className="text-[8px] text-slate-300 truncate max-w-[80px]">{photo.slot ? SLOT_LABEL[photo.slot] : photo.caption}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ─── Footer Details ─── */}
        <div className="text-center pt-4 space-y-1 bg-transparent">
          <p className="text-[10px] text-slate-600 flex items-center justify-center gap-1">
            <span className="material-symbols-outlined text-xs animate-spin">sync</span>
            Refreshes automatically every 30 seconds
          </p>
          <p className="text-[9px] text-slate-700 uppercase tracking-widest font-black">
            © {new Date().getFullYear()} {BRAND.name} • {BRAND.city}
          </p>
        </div>

      </div>

      {/* ─── Lightbox Modal Preview ─── */}
      {lightboxUrl && (
        <div 
          className="fixed inset-0 bg-black/95 backdrop-blur-md z-50 flex items-center justify-center p-4 transition-all duration-300"
          onClick={() => setLightboxUrl(null)}
        >
          <button 
            className="absolute top-4 right-4 text-white hover:text-blue-400 transition-colors w-10 h-10 rounded-full bg-slate-900/50 flex items-center justify-center"
            onClick={() => setLightboxUrl(null)}
          >
            <span className="material-symbols-outlined text-2xl">close</span>
          </button>
          
          {/\.(mp4|webm|mov|m4v|3gp)$/i.test(lightboxUrl) ? (
            <video src={lightboxUrl} controls autoPlay playsInline
              className="max-w-full max-h-[85vh] rounded-2xl shadow-2xl border border-white/5"
              onClick={(e) => e.stopPropagation()} />
          ) : (
            <img 
              src={lightboxUrl} 
              alt="Vehicle photo preview" 
              className="max-w-full max-h-[85vh] rounded-2xl shadow-2xl object-contain border border-white/5"
              onClick={(e) => e.stopPropagation()} 
            />
          )}
        </div>
      )}
    </div>
  );
}

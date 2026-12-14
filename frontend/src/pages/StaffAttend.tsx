// Staff link (/attend), opened on the staff member's own phone.
// Login with mobile + PIN, register face once, then check in / check out at the studio:
// location (within the set distance) + live face match with a blink + selfie.
// When the admin allows it, a second tab shows the open job cards: the work to do (no prices),
// the pre / post inspection with photos and videos, and Start work / Work done.
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { BRAND } from '../config/brand';
import { BlinkWatcher, loadFaceApi, readFace, snapshot } from '../utils/faceCapture';
import staffApi, { STAFF_TOKEN_KEY as TOKEN_KEY } from '../api/staffClient';
import VehicleChecksPanel from '../components/VehicleChecksPanel';

interface Me {
  staff: { id: number; name: string; code: string; role: string };
  shift: { start: string; end: string; weekly_off: number[]; grace: number };
  face: 'none' | 'pending' | 'approved' | 'rejected';
  rules: { location_set: boolean; radius: number; face_match_pct?: number; max_accuracy: number; require_face: boolean };
  today: { status: string; check_in_at: string | null; check_out_at: string | null; late_minutes: number; early_minutes: number; overtime_minutes: number } | null;
  month: { present: number; half: number; absent: number; leave: number; late: number };
  recent: { attendance_date: string; status: string; check_in_at: string | null; check_out_at: string | null; late_minutes: number }[];
  pending: { event: string; event_at: string; reason: string }[];
  server_time: string;
  studio?: { name: string; address: string };
  jobs?: Rights;
}

interface Rights { enabled: boolean; scope: 'all' | 'assigned'; inspect: boolean; status: boolean }
interface JobRow {
  id: number; job_no: string; reg_no: string; car_name: string | null; owner_name: string | null; status: string;
  status_text: string; services: string | null; assigned_to: string | null; mine: boolean; received: string; is_quick_job: number;
}
interface JobDetail {
  rights: Rights;
  job: JobRow & { notes: string | null; service_type: string | null; odometer: string | number | null; fuel_level: string | null };
  services: { name: string; qty: number; part: boolean }[];
  concerns: { concern_text: string; is_completed: number }[];
  checks_apply: boolean;
  next: { status: 'wip' | 'ready'; label: string; missing: string[] } | null;
}

type Mode = 'in' | 'out' | 'enrol';
const errText = (e: unknown, fallback: string) =>
  (axios.isAxiosError(e) && (e.response?.data as { error?: string })?.error) || fallback;
const hm = (dt: string | null | undefined) => (dt ? String(dt).slice(11, 16) : '--:--');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS: Record<string, string> = { present: 'Present', half: 'Half day', absent: 'Absent', leave: 'Leave' };

export default function StaffAttend() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_KEY));
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [clock, setClock] = useState(() => new Date());
  const [tab, setTab] = useState<'att' | 'jobs'>('att');

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 15000);
    return () => clearInterval(t);
  }, []);

  const logout = useCallback(() => {
    localStorage.removeItem(TOKEN_KEY);
    setToken(null);
    setMe(null);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await staffApi.get('/staff-app/me');
      setMe(r.data);
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 401) logout();
      else setNotice({ ok: false, text: errText(e, 'Could not load. Check your internet.') });
    } finally {
      setLoading(false);
    }
  }, [logout]);

  useEffect(() => {
    if (token) load();
  }, [token, load]);

  if (!token) return <Shell><Login onDone={(t) => { localStorage.setItem(TOKEN_KEY, t); setToken(t); }} /></Shell>;
  if (!me) return <Shell><p className="text-center text-on-surface-muted py-16">{loading ? 'Loading…' : notice?.text || ''}</p></Shell>;

  const t = me.today;
  const done = !!(t?.check_in_at && t?.check_out_at);
  const next: Mode = t?.check_in_at ? 'out' : 'in';
  const offToday = me.shift.weekly_off.includes(clock.getDay());
  const needFace = me.rules.require_face && me.face !== 'approved';
  const jobsOn = !!me.jobs?.enabled;

  return (
    <Shell wide={jobsOn && tab === 'jobs'}>
      <div className="flex items-center justify-between mb-4">
        <div>
          <p className="text-xs text-on-surface-muted">Hello</p>
          <h1 className="text-xl font-extrabold text-on-surface">{me.staff.name}</h1>
        </div>
        <button onClick={logout} className="text-xs font-semibold text-on-surface-muted px-3 py-2 rounded-lg border border-black/10 dark:border-white/10">Log out</button>
      </div>

      {jobsOn && (
        <div className="grid grid-cols-2 gap-1 p-1 mb-4 rounded-xl bg-black/5 dark:bg-white/5" role="tablist">
          {([['att', 'Attendance', 'how_to_reg'], ['jobs', 'Job cards', 'directions_car']] as const).map(([k, label, icon]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-sm font-bold ${tab === k ? 'bg-surface shadow text-primary' : 'text-on-surface-muted'}`}>
              <span className="material-symbols-outlined text-[18px]">{icon}</span>{label}
            </button>
          ))}
        </div>
      )}

      {jobsOn && tab === 'jobs' ? <JobsTab onSignedOut={logout} /> : (<>

      <div className="glass-card-solid p-5 mb-4 text-center">
        <p className="text-sm text-on-surface-muted">{clock.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <p className="text-4xl font-extrabold text-on-surface my-1 tabular-nums">{clock.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</p>
        <p className="text-xs text-on-surface-muted">Shift {me.shift.start} – {me.shift.end}{offToday ? ' · today is your weekly off' : ''}</p>

        <div className="grid grid-cols-2 gap-3 mt-4">
          <TimeBox label="Check in" value={hm(t?.check_in_at)} sub={t?.late_minutes ? `${t.late_minutes} min late` : ''} />
          <TimeBox label="Check out" value={hm(t?.check_out_at)} sub={t?.overtime_minutes ? `${t.overtime_minutes} min extra` : t?.early_minutes && t?.check_out_at ? `${t.early_minutes} min early` : ''} />
        </div>

        {notice && (
          <p className={`mt-4 text-sm font-semibold rounded-xl px-3 py-2 ${notice.ok ? 'bg-green-500/10 text-green-700 dark:text-green-400' : 'bg-red-500/10 text-red-700 dark:text-red-400'}`}>{notice.text}</p>
        )}

        {!me.rules.location_set ? (
          <p className="mt-4 text-sm text-amber-700 dark:text-amber-400">The garage location is not set yet. Ask the admin.</p>
        ) : needFace ? (
          me.face === 'pending' ? (
            <p className="mt-4 text-sm text-on-surface-variant">Your face is registered and waiting for the admin to approve it.</p>
          ) : (
            <>
              <p className="mt-4 text-sm text-on-surface-variant">{me.face === 'rejected' ? 'The admin asked you to register your face again.' : 'First, register your face (one time).'}</p>
              <button className="btn-primary w-full mt-3 py-4 text-base" onClick={() => { setNotice(null); setMode('enrol'); }}>Register my face</button>
            </>
          )
        ) : done ? (
          <p className="mt-4 text-sm font-semibold text-green-700 dark:text-green-400">Done for today. See you tomorrow!</p>
        ) : (
          <button className="btn-primary w-full mt-4 py-4 text-lg" onClick={() => { setNotice(null); setMode(next); }}>
            {next === 'in' ? 'Check in' : 'Check out'}
          </button>
        )}
        {me.pending.length > 0 && (
          <p className="mt-3 text-xs text-amber-700 dark:text-amber-400">{me.pending.length} request(s) waiting for admin approval.</p>
        )}
        <p className="mt-4 text-[11px] leading-relaxed text-on-surface-muted">
          Check in and out only at the studio: within {me.rules.radius} m
          {me.rules.require_face ? `, live selfie with a face match of at least ${me.rules.face_match_pct ?? 60}%` : ', with a live selfie'}.
        </p>
        {me.studio?.address && (
          <p className="mt-1 text-[11px] leading-relaxed text-on-surface-muted whitespace-pre-line">{me.studio.name}{'\n'}{me.studio.address}</p>
        )}
      </div>

      <div className="glass-card-solid p-4 mb-4">
        <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-3">This month</p>
        <div className="grid grid-cols-5 gap-2 text-center">
          {[['Present', me.month.present], ['Half', me.month.half], ['Absent', me.month.absent], ['Leave', me.month.leave], ['Late', me.month.late]].map(([l, v]) => (
            <div key={l as string}><p className="text-lg font-bold text-on-surface">{v}</p><p className="text-[10px] text-on-surface-muted">{l}</p></div>
          ))}
        </div>
      </div>

      {me.recent.length > 0 && (
        <div className="glass-card-solid p-4">
          <p className="text-xs font-bold uppercase tracking-widest text-on-surface-muted mb-2">Recent days</p>
          {me.recent.map((d) => (
            <div key={d.attendance_date} className="flex items-center justify-between py-2 border-b border-black/5 dark:border-white/5 last:border-0 text-sm">
              <span className="text-on-surface">{DAYS[new Date(`${d.attendance_date}T00:00:00`).getDay()]} {d.attendance_date.slice(8)}/{d.attendance_date.slice(5, 7)}</span>
              <span className="text-on-surface-muted tabular-nums">{hm(d.check_in_at)} – {hm(d.check_out_at)}</span>
              <span className={`text-xs font-semibold ${d.status === 'absent' ? 'text-red-600' : d.status === 'present' ? 'text-green-600' : 'text-amber-600'}`}>
                {STATUS[d.status] || d.status}{d.late_minutes > 0 ? ' · late' : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      </>)}

      {mode && (
        <CaptureSheet
          mode={mode}
          maxAccuracy={me.rules.max_accuracy}
          requireFace={me.rules.require_face}
          onClose={() => setMode(null)}
          onDone={(msg) => { setMode(null); setNotice(msg); load(); }}
        />
      )}
    </Shell>
  );
}

function Shell({ children, wide = false }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="min-h-screen bg-surface px-4 py-6">
      <div className={`${wide ? 'max-w-3xl' : 'max-w-md'} mx-auto`}>
        <p className="text-center text-xs font-bold uppercase tracking-[0.2em] text-primary mb-5">{BRAND.name} · Staff</p>
        {children}
      </div>
    </div>
  );
}

function TimeBox({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-black/10 dark:border-white/10 py-3">
      <p className="text-[10px] uppercase tracking-widest text-on-surface-muted">{label}</p>
      <p className="text-2xl font-bold text-on-surface tabular-nums">{value}</p>
      <p className="text-[11px] text-on-surface-muted h-4">{sub}</p>
    </div>
  );
}

function Login({ onDone }: { onDone: (token: string) => void }) {
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await staffApi.post('/staff-app/login', { mobile, pin });
      onDone(r.data.token);
    } catch (e2) {
      setErr(errText(e2, 'Could not log in. Check your internet.'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="glass-card-solid p-6 space-y-4">
      <h1 className="text-xl font-extrabold text-on-surface text-center">Staff login</h1>
      <div>
        <label className="input-label" htmlFor="m">Mobile number</label>
        <input id="m" className="input-field text-lg" inputMode="numeric" autoComplete="tel" value={mobile} onChange={(e) => setMobile(e.target.value)} placeholder="10-digit mobile" />
      </div>
      <div>
        <label className="input-label" htmlFor="p">PIN</label>
        <input id="p" className="input-field text-lg tracking-[0.5em]" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} placeholder="••••" />
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <button className="btn-primary w-full py-3 text-base" disabled={busy}>{busy ? 'Checking…' : 'Log in'}</button>
      <p className="text-xs text-on-surface-muted text-center">Ask the admin for your PIN.</p>
    </form>
  );
}

// ───────── camera + location sheet ─────────
interface Fix { lat: number; lng: number; accuracy: number }

function CaptureSheet({ mode, maxAccuracy, requireFace, onClose, onDone }: {
  mode: Mode; maxAccuracy: number; requireFace: boolean;
  onClose: () => void; onDone: (msg: { ok: boolean; text: string }) => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stopRef = useRef(false);
  const fixRef = useRef<Fix | null>(null);
  const [fix, setFix] = useState<Fix | null>(null);
  const [gpsErr, setGpsErr] = useState('');
  const [step, setStep] = useState('Starting camera…');
  const [blinked, setBlinked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; canRequest: boolean; payload: Record<string, unknown> } | null>(null);
  const [note, setNote] = useState('');
  const enrol = mode === 'enrol';

  // location: keep the best reading while the sheet is open
  useEffect(() => {
    if (enrol) return;
    if (!('geolocation' in navigator)) { setGpsErr('This phone has no location.'); return; }
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const f = { lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy };
        if (!fixRef.current || f.accuracy <= fixRef.current.accuracy + 2) { fixRef.current = f; setFix(f); }
        setGpsErr('');
      },
      (e) => setGpsErr(e.code === 1 ? 'Location permission is blocked. Allow location for this site in your browser settings.' : 'Getting your location…'),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 },
    );
    return () => navigator.geolocation.clearWatch(id);
  }, [enrol]);

  const send = useCallback(async (payload: Record<string, unknown>) => {
    setBusy(true);
    try {
      if (enrol) {
        const r = await staffApi.post('/staff-app/face', payload);
        onDone({ ok: true, text: r.data.message });
      } else {
        const r = await staffApi.post('/staff-app/punch', payload);
        onDone({ ok: true, text: r.data.message });
      }
    } catch (e) {
      const data = axios.isAxiosError(e) ? (e.response?.data as { error?: string; can_request?: boolean }) : undefined;
      setFailed({ text: data?.error || 'Could not save. Check your internet.', canRequest: !!data?.can_request, payload });
    } finally {
      setBusy(false);
    }
  }, [enrol, onDone]);

  // camera + face loop
  useEffect(() => {
    stopRef.current = false;
    let cancelled = false;
    (async () => {
      try {
        if (!window.isSecureContext) throw new Error('This page must be opened with https:// for the camera and location to work.');
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const v = videoRef.current!;
        v.srcObject = stream;
        await v.play();
        if (!requireFace && !enrol) { setStep('Look at the camera and tap the button.'); return; }
        setStep('Loading face check… (first time takes a few seconds)');
        const faceapi = await loadFaceApi();
        const blink = new BlinkWatcher();
        const samples: number[][] = [];
        let lastSample = 0;
        setStep('Look at the camera');
        while (!stopRef.current && !cancelled) {
          const f = await readFace(faceapi, v);
          if (f.faces === 0) setStep('No face seen. Look straight at the camera in good light.');
          else if (f.faces > 1) setStep('Only you should be in the picture.');
          else if (!f.centred) setStep('Come a little closer and keep your face in the middle.');
          else {
            blink.push(f.ear);
            if (!blink.blinked) setStep('Now blink once');
            else {
              setBlinked(true);
              const eyesOpen = f.ear !== null && f.ear > 0.2;
              if (f.descriptor && eyesOpen) {
                if (!enrol) {
                  stopRef.current = true;
                  const t0 = Date.now();
                  while (!cancelled && (!fixRef.current || fixRef.current.accuracy > maxAccuracy) && Date.now() - t0 < 20000) {
                    setStep('Face OK. Waiting for an accurate location…');
                    await new Promise((r) => setTimeout(r, 500));
                  }
                  setStep('Checking…');
                  const g = fixRef.current;
                  await send({ type: mode, lat: g?.lat ?? null, lng: g?.lng ?? null, accuracy: g?.accuracy ?? null, descriptor: f.descriptor, blink: true, photo: snapshot(v) });
                  break;
                }
                if (Date.now() - lastSample > 700) {
                  samples.push(f.descriptor);
                  lastSample = Date.now();
                  setStep(`Hold still… ${samples.length}/3`);
                  if (samples.length >= 3) {
                    stopRef.current = true;
                    setStep('Saving…');
                    await send({ descriptors: samples, photo: snapshot(v) });
                    break;
                  }
                }
              }
            }
          }
          await new Promise((r) => setTimeout(r, 120));
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : '';
        setStep(/Permission|NotAllowed/i.test(msg) ? 'Camera permission is blocked. Allow the camera for this site in your browser settings.' : msg || 'Camera could not start.');
      }
    })();
    return () => {
      cancelled = true;
      stopRef.current = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [enrol, mode, requireFace, send, maxAccuracy]);

  const gpsOk = !!fix && fix.accuracy <= maxAccuracy;
  const title = enrol ? 'Register your face' : mode === 'in' ? 'Check in' : 'Check out';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
      <div className="bg-surface w-full max-w-md rounded-t-3xl sm:rounded-3xl p-5 max-h-[95vh] overflow-y-auto">
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-lg font-extrabold text-on-surface">{title}</h2>
          <button onClick={onClose} className="material-symbols-outlined text-on-surface-muted p-1" aria-label="Close">close</button>
        </div>
        <div className="relative rounded-2xl overflow-hidden bg-black aspect-[3/4]">
          <video ref={videoRef} playsInline muted className="w-full h-full object-cover" style={{ transform: 'scaleX(-1)' }} />
          <div className={`absolute inset-[12%] rounded-[45%] border-4 ${blinked ? 'border-green-400' : 'border-white/60'} pointer-events-none`} />
          <p className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-center text-sm font-semibold py-3 px-2">{failed ? 'Not saved' : step}</p>
        </div>
        {!enrol && (
          <p className={`mt-3 text-sm ${gpsOk ? 'text-green-700 dark:text-green-400' : 'text-amber-700 dark:text-amber-400'}`}>
            {gpsErr || (fix ? `Location found (accurate to ${Math.round(fix.accuracy)} m)${gpsOk ? '' : ' – waiting for a better signal, step near a door or window'}` : 'Getting your location…')}
          </p>
        )}
        {!requireFace && !enrol && !failed && (
          <button className="btn-primary w-full mt-3 py-3" disabled={busy || !fix} onClick={() => {
            const v = videoRef.current;
            if (!v) return;
            send({ type: mode, lat: fix?.lat, lng: fix?.lng, accuracy: fix?.accuracy, blink: false, photo: snapshot(v) });
          }}>{busy ? 'Saving…' : title}</button>
        )}
        {failed && (
          <div className="mt-3 space-y-3">
            <p className="text-sm font-semibold text-red-700 dark:text-red-400">{failed.text}</p>
            {failed.canRequest ? (
              <>
                <input className="input-field" placeholder="Why? (optional, e.g. GPS wrong inside shop)" value={note} onChange={(e) => setNote(e.target.value)} />
                <button className="btn-primary w-full py-3" disabled={busy} onClick={() => send({ ...failed.payload, request_review: true, note })}>
                  {busy ? 'Sending…' : 'Send to admin for approval'}
                </button>
              </>
            ) : null}
            <button className="btn-secondary w-full py-3" onClick={onClose}>Close and try again</button>
          </div>
        )}
      </div>
    </div>
  );
}

// ───────── job cards tab ─────────
const STATUS_TONE: Record<string, string> = {
  wip: 'bg-blue-500/10 text-blue-700 dark:text-blue-300',
  ready: 'bg-green-500/10 text-green-700 dark:text-green-400',
};
const AMBER = 'bg-amber-500/10 text-amber-700 dark:text-amber-400';

function JobsTab({ onSignedOut }: { onSignedOut: () => void }) {
  const [jobs, setJobs] = useState<JobRow[] | null>(null);
  const [rights, setRights] = useState<Rights | null>(null);
  const [err, setErr] = useState('');
  const [openId, setOpenId] = useState<number | null>(null);
  const [q, setQ] = useState('');

  const [tick, setTick] = useState(0);
  const load = () => setTick((t) => t + 1);

  useEffect(() => {
    let gone = false;
    staffApi.get('/staff-app/jobs')
      .then((r) => { if (gone) return; setErr(''); setJobs(r.data.jobs); setRights(r.data.rights); })
      .catch((e) => {
        if (gone) return;
        if (axios.isAxiosError(e) && e.response?.status === 401) onSignedOut();
        else setErr(errText(e, 'Could not load job cards. Check your internet.'));
      });
    return () => { gone = true; };
  }, [tick, onSignedOut]);

  if (openId) return <JobView id={openId} onBack={() => { setOpenId(null); load(); }} onSignedOut={onSignedOut} />;

  const term = q.trim().toLowerCase();
  const shown = (jobs || []).filter((j) => !term || `${j.reg_no} ${j.car_name || ''} ${j.job_no} ${j.owner_name || ''}`.toLowerCase().includes(term));

  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input className="input-field flex-1" placeholder="Search car number" value={q} onChange={(e) => setQ(e.target.value)} />
        <button onClick={load} className="btn-secondary px-3" aria-label="Refresh"><span className="material-symbols-outlined text-[20px]">refresh</span></button>
      </div>
      {rights?.scope === 'assigned' && <p className="text-xs text-on-surface-muted">Showing the job cards given to you.</p>}
      {err && <p className="text-sm text-red-600">{err}</p>}
      {!jobs && !err && <p className="text-center text-on-surface-muted py-10">Loading…</p>}
      {jobs && shown.length === 0 && <p className="text-center text-on-surface-muted py-10">No open job cards.</p>}
      {shown.map((j) => (
        <button key={j.id} onClick={() => setOpenId(j.id)} className="glass-card-solid w-full text-left p-4 block">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-extrabold text-on-surface tracking-wide">{j.reg_no}</p>
              <p className="text-sm text-on-surface-variant truncate">{j.car_name || '—'} · {j.job_no}</p>
            </div>
            <div className="flex flex-col items-end gap-1 shrink-0">
              <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${STATUS_TONE[j.status] || AMBER}`}>{j.status_text}</span>
              {j.mine && <span className="text-[10px] font-bold text-primary">Your job</span>}
            </div>
          </div>
          {j.services && <p className="text-xs text-on-surface-muted mt-2 line-clamp-2">{j.services}</p>}
          <p className="text-[11px] text-on-surface-muted mt-1">{j.assigned_to ? `With ${j.assigned_to}` : 'Not given to anyone yet'} · in {j.received}</p>
        </button>
      ))}
    </div>
  );
}

function JobView({ id, onBack, onSignedOut }: { id: number; onBack: () => void; onSignedOut: () => void }) {
  const [d, setD] = useState<JobDetail | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [checksKey, setChecksKey] = useState(0);

  const load = useCallback(async () => {
    try {
      const r = await staffApi.get(`/staff-app/jobs/${id}`);
      setD(r.data);
      setErr('');
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 401) onSignedOut();
      else setErr(errText(e, 'Could not load the job card.'));
    }
  }, [id, onSignedOut]);

  useEffect(() => { load(); }, [load]);

  const move = async () => {
    if (!d?.next) return;
    setBusy(true);
    setMsg(null);
    try {
      await staffApi.patch(`/job-cards/${id}/status`, { status: d.next.status });
      setMsg({ ok: true, text: d.next.status === 'wip' ? 'Work started.' : 'Marked as work done.' });
      await load();
      setChecksKey((k) => k + 1);
    } catch (e) {
      setMsg({ ok: false, text: errText(e, 'Could not update. Check your internet.') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="flex items-center gap-1 text-sm font-bold text-primary">
        <span className="material-symbols-outlined text-[18px]">arrow_back</span>All job cards
      </button>
      {err && <p className="text-sm text-red-600">{err}</p>}
      {!d && !err && <p className="text-center text-on-surface-muted py-10">Loading…</p>}
      {d && (
        <>
          <div className="glass-card-solid p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xl font-extrabold text-on-surface tracking-wide">{d.job.reg_no}</p>
                <p className="text-sm text-on-surface-variant">{d.job.car_name || '—'} · {d.job.job_no}</p>
                {d.job.owner_name && <p className="text-xs text-on-surface-muted">Owner: {d.job.owner_name}</p>}
              </div>
              <span className={`text-xs font-bold px-2 py-1 rounded-full ${STATUS_TONE[d.job.status] || AMBER}`}>{d.job.status_text}</span>
            </div>
            <p className="text-xs text-on-surface-muted mt-2">
              {d.job.assigned_to ? `With ${d.job.assigned_to}` : 'Not given to anyone yet'}
              {d.job.odometer ? ` · ${d.job.odometer} km` : ''}{d.job.fuel_level ? ` · fuel ${d.job.fuel_level}` : ''}
            </p>

            <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted mt-4 mb-1">Work to do</p>
            {d.services.length === 0 ? <p className="text-sm text-on-surface-muted">No services added yet.</p> : (
              <ul className="text-sm text-on-surface space-y-1">
                {d.services.map((s, i) => (
                  <li key={i} className="flex gap-2">
                    <span className="material-symbols-outlined text-[16px] text-primary mt-0.5">{s.part ? 'settings' : 'build'}</span>
                    <span>{s.name}{s.qty > 1 ? ` × ${s.qty}` : ''}</span>
                  </li>
                ))}
              </ul>
            )}
            {d.concerns.length > 0 && (
              <>
                <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted mt-4 mb-1">Customer said</p>
                <ul className="text-sm text-on-surface space-y-1 list-disc pl-5">
                  {d.concerns.map((c, i) => <li key={i} className={c.is_completed ? 'line-through text-on-surface-muted' : ''}>{c.concern_text}</li>)}
                </ul>
              </>
            )}
            {d.job.notes && <p className="text-xs text-on-surface-variant mt-3 whitespace-pre-line">Note: {d.job.notes}</p>}

            {d.rights.status && d.next && (
              <div className="mt-4">
                {d.next.missing.length > 0 && (
                  <div className="rounded-xl bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs p-3 mb-2">
                    <p className="font-bold mb-1">Before “{d.next.label}”, finish:</p>
                    <ul className="list-disc pl-4 space-y-0.5">{d.next.missing.map((m, i) => <li key={i}>{m}</li>)}</ul>
                  </div>
                )}
                <button className="btn-primary w-full py-3 text-base" disabled={busy || d.next.missing.length > 0} onClick={move}>
                  {busy ? 'Saving…' : d.next.label}
                </button>
              </div>
            )}
            {msg && <p className={`mt-3 text-sm font-semibold ${msg.ok ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>{msg.text}</p>}
          </div>

          {d.rights.inspect && d.checks_apply && (
            <VehicleChecksPanel jobId={id} client={staffApi} staffMode refreshKey={checksKey} onChange={load} />
          )}
        </>
      )}
    </div>
  );
}

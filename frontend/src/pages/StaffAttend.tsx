// Staff attendance link (/attend), opened on the staff member's own phone.
// Login with mobile + PIN, register face once, then check in / check out at the garage:
// location (within the set distance) + live face match with a blink + selfie.
import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { BRAND } from '../config/brand';
import { BlinkWatcher, loadFaceApi, readFace, snapshot } from '../utils/faceCapture';

const TOKEN_KEY = 'kascar_staff_token';
const staffApi = axios.create({ baseURL: import.meta.env.VITE_API_URL || 'http://localhost:5000/api' });
staffApi.interceptors.request.use((config) => {
  const t = localStorage.getItem(TOKEN_KEY);
  if (t) config.headers.Authorization = `Bearer ${t}`;
  return config;
});

interface Me {
  staff: { id: number; name: string; code: string; role: string };
  shift: { start: string; end: string; weekly_off: number[]; grace: number };
  face: 'none' | 'pending' | 'approved' | 'rejected';
  rules: { location_set: boolean; radius: number; max_accuracy: number; require_face: boolean };
  today: { status: string; check_in_at: string | null; check_out_at: string | null; late_minutes: number; early_minutes: number; overtime_minutes: number } | null;
  month: { present: number; half: number; absent: number; leave: number; late: number };
  recent: { attendance_date: string; status: string; check_in_at: string | null; check_out_at: string | null; late_minutes: number }[];
  pending: { event: string; event_at: string; reason: string }[];
  server_time: string;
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

  return (
    <Shell>
      <div className="flex items-center justify-between mb-4">
        <div>
          <p className="text-xs text-on-surface-muted">Hello</p>
          <h1 className="text-xl font-extrabold text-on-surface">{me.staff.name}</h1>
        </div>
        <button onClick={logout} className="text-xs font-semibold text-on-surface-muted px-3 py-2 rounded-lg border border-black/10 dark:border-white/10">Log out</button>
      </div>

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

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-surface px-4 py-6">
      <div className="max-w-md mx-auto">
        <p className="text-center text-xs font-bold uppercase tracking-[0.2em] text-primary mb-5">{BRAND.name} · Attendance</p>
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

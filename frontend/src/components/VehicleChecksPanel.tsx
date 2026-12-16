import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AxiosInstance } from 'axios';
import defaultApi from '../api/axios';
import Modal from './shared/Modal';
import { showToast } from './shared/Toast';
import { uploadUrl } from '../utils/serverUrl';
import { useAuth } from '../context/AuthContext';
import { compressImage, pickRecorderType, MAX_VIDEO_MB, fileSizeMb } from '../utils/mediaCapture';
import { apiError } from '../utils/apiError';

// ─── Types (mirror backend/src/utils/vehicleChecks.js) ───
type Stage = 'arrival' | 'job_open' | 'job_close' | 'handover';
interface Answer { item_id: number; group: string; label: string; answer: string | null; note: string | null }
interface Template { id: number; stage: string; group_name: string | null; label: string }
interface Shot { id: number; media_type: 'image' | 'video'; stage: string; slot: string; file_path: string; removed_at?: string | null }

/** Shown in place of a video deleted after the keep period (backend utils/mediaCleanup.js). */
function RemovedVideo({ small }: { small?: boolean }) {
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-0.5 bg-surface-hover text-on-surface-muted text-center px-1" title="Videos are deleted some days after delivery to save space">
      <span className={`material-symbols-outlined ${small ? 'text-[18px]' : 'text-[24px]'}`}>videocam_off</span>
      {!small && <span className="text-[10px] font-semibold leading-tight">Video removed after delivery</span>}
    </span>
  );
}
interface Belonging { id: number; item: string; qty: number; note: string | null; is_returned: number }
interface Checklist {
  answers: Answer[]; note: string | null; complete: boolean; completed_at: string | null;
  approved_at: string | null; approved_via: string | null;
}
interface ReportState { ready: boolean; sent: { status: string; error: string | null; at: string } | null }
interface ChecksData {
  job: {
    id: number; status: string; is_quick_job: number; belongings_saved_at: string | null; belongings_confirmed_at: string | null;
    belongings_confirmed_via: string | null; public_token: string | null; reg_no: string | null; car_name: string | null;
    odometer: number | string | null; fuel_level: string | null;
  };
  applies: boolean;
  enforced: boolean;
  waived: { at: string; reason: string } | null;
  checklists: Record<Stage, Checklist>;
  shots: { arrival: Record<string, Shot | null>; handover: Record<string, Shot | null> };
  item_media: { arrival: Record<string, Shot[]>; handover: Record<string, Shot[]> };
  reports: { pre: ReportState; post: ReportState };
  belongings: Belonging[];
  new_damage: { label: string; group: string; answer: string; note: string | null }[];
  missing: { start: string[]; close: string[]; handover: string[] };
  all_missing: { start: string[]; close: string[]; handover: string[] };
  templates: Record<Stage | 'belongings', Template[]>;
  labels: Record<Stage, string>;
  settings: Record<string, string>;
  invoice_approval?: {
    required: boolean; can_approve: boolean; approved_at: string | null; approved_by: string | null; note: string | null;
    returned_at: string | null; returned_by: string | null; returned_note: string | null;
  };
}

const PHOTO_SLOTS = [
  { key: 'front', label: 'Front' },
  { key: 'back', label: 'Back' },
  { key: 'left', label: 'Left side' },
  { key: 'right', label: 'Right side' },
];

// Inspections are ticked: ✓ OK / Issue / N/A ('missing' only appears on jobs checked before)
const CONDITION_OPTIONS = [
  { key: 'ok', label: 'OK', icon: 'check', cls: 'bg-emerald-600 text-white border-emerald-600' },
  { key: 'damaged', label: 'Issue', icon: 'priority_high', cls: 'bg-amber-500 text-white border-amber-500' },
  { key: 'na', label: 'N/A', icon: '', cls: 'bg-slate-500 text-white border-slate-500' },
];
const TICK_OPTIONS = [
  { key: 'done', label: 'Done', icon: 'check', cls: 'bg-emerald-600 text-white border-emerald-600' },
  { key: 'na', label: 'N/A', icon: '', cls: 'bg-slate-500 text-white border-slate-500' },
];
const ANSWER_TEXT: Record<string, string> = { ok: 'OK', damaged: 'Issue', missing: 'Missing', na: 'N/A', done: 'Done' };
const isIssue = (a?: string | null) => a === 'damaged' || a === 'missing';

const errText = (err: unknown, fallback: string) => apiError(err, fallback);

// Which API client the panel uses (the staff link has its own login), and whether it runs on the
// staff link, where counter-only actions (WhatsApp, customer approval, skipping checks, deleting) are hidden.
const ChecksCtx = createContext<{ api: AxiosInstance; staff: boolean }>({ api: defaultApi, staff: false });
const useChecks = () => useContext(ChecksCtx);

const fmtTime = (s: string | null) => (s ? new Date(s.replace(' ', 'T')).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

// ─── Small pieces ───
function StepPill({ label, missing, required }: { label: string; missing: string[]; required: boolean }) {
  const done = missing.length === 0;
  return (
    <div className={`rounded-xl border p-3 ${done ? 'border-emerald-200 bg-emerald-50 dark:bg-emerald-500/10 dark:border-emerald-500/30' : 'border-amber-200 bg-amber-50 dark:bg-amber-500/10 dark:border-amber-500/30'}`}>
      <div className="flex items-center gap-2">
        <span className={`material-symbols-outlined text-[18px] ${done ? 'text-emerald-600' : 'text-amber-600'}`}>{done ? 'check_circle' : 'pending'}</span>
        <span className="text-xs font-bold text-on-surface">{label}</span>
        {!required && <span className="text-[10px] text-on-surface-muted">(optional)</span>}
      </div>
      {!done && <p className="text-[11px] text-on-surface-variant mt-1 leading-snug">Still to do: {missing.join('; ')}</p>}
    </div>
  );
}

function Section({ id, title, icon, done, badge, open, onToggle, children }: {
  id: string; title: string; icon: string; done: boolean; badge?: string; open: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  return (
    <div id={id} className="rounded-xl border border-black/10 dark:border-white/10 overflow-hidden">
      <button type="button" onClick={onToggle} className="w-full flex items-center gap-3 px-4 py-3 bg-surface-hover/40 hover:bg-surface-hover text-left">
        <span className={`material-symbols-outlined text-[20px] ${done ? 'text-emerald-600' : 'text-primary'}`}>{done ? 'task_alt' : icon}</span>
        <span className="text-sm font-bold text-on-surface flex-1">{title}</span>
        {badge && <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${done ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800'}`}>{badge}</span>}
        <span className="material-symbols-outlined text-[20px] text-on-surface-muted">{open ? 'expand_less' : 'expand_more'}</span>
      </button>
      {open && <div className="p-4 space-y-4">{children}</div>}
    </div>
  );
}

// ─── Checklist editor (condition or tick items) ───
function ChecklistEditor({ jobId, stage, condition, templates, saved, compareWith, onSaved, itemMedia, onMediaChanged }: {
  jobId: number; stage: Stage; condition: boolean; templates: Template[]; saved: Checklist;
  compareWith?: Answer[]; onSaved: (d: ChecksData) => void;
  itemMedia?: Record<string, Shot[]>; onMediaChanged?: () => void;
}) {
  const { api } = useChecks();
  // Items: today's list, plus answered items that were later removed from the list
  const items = useMemo(() => {
    const list = templates.map((t) => ({ id: t.id, group: t.group_name || '', label: t.label }));
    for (const a of saved.answers) if (a.answer && !list.some((i) => i.id === a.item_id)) list.push({ id: a.item_id, group: a.group, label: a.label });
    return list;
  }, [templates, saved.answers]);
  const [answers, setAnswers] = useState<Record<number, { answer: string | null; note: string }>>(() =>
    Object.fromEntries(saved.answers.map((a) => [a.item_id, { answer: a.answer, note: a.note || '' }])));
  const [note, setNote] = useState(saved.note || '');
  const [busy, setBusy] = useState(false);
  const options = condition ? CONDITION_OPTIONS : TICK_OPTIONS;
  const before = useMemo(() => new Map((compareWith || []).map((a) => [`${a.group}|${a.label}`, a])), [compareWith]);

  const set = (id: number, patch: Partial<{ answer: string | null; note: string }>) =>
    setAnswers((prev) => ({ ...prev, [id]: { answer: prev[id]?.answer ?? null, note: prev[id]?.note ?? '', ...patch } }));
  const unanswered = items.filter((i) => !answers[i.id]?.answer).length;
  const groups = useMemo(() => {
    const g: { name: string; items: typeof items }[] = [];
    for (const it of items) {
      const last = g[g.length - 1];
      if (last && last.name === it.group) last.items.push(it);
      else g.push({ name: it.group, items: [it] });
    }
    return g;
  }, [items]);

  const fillRest = () => {
    const fill = condition ? 'ok' : 'done';
    setAnswers((prev) => {
      const next = { ...prev };
      for (const it of items) if (!next[it.id]?.answer) next[it.id] = { answer: fill, note: next[it.id]?.note || '' };
      return next;
    });
  };

  const save = async (complete: boolean) => {
    setBusy(true);
    try {
      const body = { complete, note, answers: items.map((i) => ({ item_id: i.id, label: i.label, answer: answers[i.id]?.answer || null, note: answers[i.id]?.note || '' })) };
      const r = await api.put(`/vehicle-checks/job/${jobId}/checklist/${stage}`, body);
      showToast(r.data.message, 'success');
      onSaved(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {saved.complete && (
        <p className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold">Done {fmtTime(saved.completed_at)}. You can still change it and save again.</p>
      )}
      {groups.map((g) => (
        <div key={g.name || '_'} className="space-y-1.5">
          {g.name && <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">{g.name}</p>}
          {g.items.map((it) => {
            const a = answers[it.id];
            const prev = compareWith ? before.get(`${it.group}|${it.label}`) : undefined;
            const worse = !!prev && prev.answer === 'ok' && isIssue(a?.answer);
            const needNote = condition && isIssue(a?.answer);
            const noteRequired = needNote && stage === 'handover';
            return (
              <div key={it.id} className={`rounded-lg border px-3 py-2 ${worse ? 'border-red-300 bg-red-50 dark:bg-red-500/10' : 'border-black/5 dark:border-white/10'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-on-surface flex-1 min-w-[140px]">
                    {it.label}
                    {prev && (
                      <span className={`ml-2 text-[10px] font-semibold ${prev.answer === 'ok' ? 'text-on-surface-muted' : 'text-amber-700'}`}>
                        At arrival: {ANSWER_TEXT[prev.answer || ''] || '—'}{prev.note ? ` (${prev.note})` : ''}
                      </span>
                    )}
                  </span>
                  <div className="flex gap-1" role="group" aria-label={it.label}>
                    {options.map((o) => {
                      const on = a?.answer === o.key || (o.key === 'damaged' && a?.answer === 'missing');
                      return (
                        <button key={o.key} type="button" aria-pressed={on} onClick={() => set(it.id, { answer: on ? null : o.key })}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-[11px] font-bold transition-colors ${on ? o.cls : 'border-black/10 dark:border-white/15 text-on-surface-variant hover:bg-surface-hover'}`}>
                          {o.icon && <span className="material-symbols-outlined text-[14px] leading-none">{o.icon}</span>}
                          {o.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
                {(needNote || a?.note) && (
                  <input value={a?.note || ''} onChange={(e) => set(it.id, { note: e.target.value })} maxLength={200}
                    placeholder={worse ? 'New damage: write what happened (required)' : noteRequired ? 'What is the issue? (required)' : 'Where / what (e.g. scratch near the handle)'}
                    className="input-field mt-2 !py-1.5 text-xs" />
                )}
                {worse && <p className="text-[11px] font-bold text-red-700 mt-1">Not seen at arrival</p>}
                {itemMedia && onMediaChanged && (
                  <ItemMedia jobId={jobId} itemId={it.id} stage={stage === 'handover' ? 'after' : 'before'}
                    files={itemMedia[String(it.id)] || []} onChanged={onMediaChanged} />
                )}
              </div>
            );
          })}
        </div>
      ))}
      <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} placeholder="Any other note (optional)" className="input-field text-sm" />
      <div className="flex flex-wrap items-center gap-2">
        {unanswered > 0 && (
          <button type="button" onClick={fillRest} className="btn-secondary text-xs">
            Mark the other {unanswered} as {condition ? 'OK' : 'Done'}
          </button>
        )}
        <span className="flex-1" />
        <button type="button" disabled={busy} onClick={() => save(false)} className="btn-secondary text-xs">Save for now</button>
        <button type="button" disabled={busy || unanswered > 0} onClick={() => save(true)} className="btn-primary text-xs"
          title={unanswered ? `${unanswered} items still to answer` : ''}>
          {unanswered ? `${unanswered} left` : 'Mark as done'}
        </button>
      </div>
    </div>
  );
}

// ─── Walk-around video recorder ───
function VideoRecorder({ onDone, onClose }: { onDone: (file: File) => void; onClose: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const [state, setState] = useState<'starting' | 'ready' | 'recording' | 'done' | 'error'>('starting');
  const [error, setError] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [result, setResult] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const type = useMemo(() => pickRecorderType(), []);
  const LIMIT = 90;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!type || !navigator.mediaDevices?.getUserMedia) {
        setState('error');
        setError('This browser cannot record here. Use "Upload a video" and record with the phone camera.');
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}); }
        setState('ready');
      } catch {
        setState('error');
        setError('Camera not available. Allow camera access (the site must open with https), or use "Upload a video".');
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, [type]);

  useEffect(() => {
    if (state !== 'recording') return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [state]);

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const stop = useCallback(() => { if (recRef.current?.state === 'recording') recRef.current.stop(); }, []);
  useEffect(() => { if (state === 'recording' && seconds >= LIMIT) stop(); }, [seconds, state, stop]);

  const start = () => {
    if (!streamRef.current || !type) return;
    chunks.current = [];
    const rec = new MediaRecorder(streamRef.current, { mimeType: type.mime, videoBitsPerSecond: 700_000, audioBitsPerSecond: 64_000 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
    rec.onstop = () => {
      const blob = new Blob(chunks.current, { type: type.fileType });
      const file = new File([blob], `walkaround.${type.ext}`, { type: type.fileType });
      setResult(file);
      setPreview(URL.createObjectURL(blob));
      setState('done');
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
    rec.start(1000);
    recRef.current = rec;
    setSeconds(0);
    setState('recording');
  };

  return (
    <Modal title="Walk-around video" onClose={onClose} maxWidth="max-w-xl">
      <div className="space-y-3">
        <p className="text-xs text-on-surface-variant">Walk slowly around the car with the camera on the body, then show the inside and the dashboard (odometer and fuel). Up to {LIMIT} seconds.</p>
        <div className="relative rounded-xl overflow-hidden bg-black aspect-video">
          {state === 'done' && preview
            ? <video src={preview} controls playsInline className="w-full h-full object-contain" />
            : <video ref={videoRef} muted playsInline className="w-full h-full object-cover" />}
          {state === 'recording' && (
            <span className="absolute top-2 left-2 flex items-center gap-1.5 bg-red-600 text-white text-xs font-bold px-2 py-1 rounded-full">
              <span className="w-2 h-2 rounded-full bg-white animate-pulse" /> {seconds}s / {LIMIT}s
            </span>
          )}
        </div>
        {state === 'error' && <p className="text-sm text-red-600">{error}</p>}
        <div className="flex flex-wrap gap-2 justify-end">
          {state === 'ready' && <button type="button" onClick={start} className="btn-primary">Start recording</button>}
          {state === 'recording' && <button type="button" onClick={stop} className="btn-primary !bg-red-600">Stop</button>}
          {state === 'done' && result && (
            <>
              <span className="text-xs text-on-surface-muted self-center mr-auto">{fileSizeMb(result.size)} MB</span>
              <button type="button" onClick={onClose} className="btn-secondary">Cancel</button>
              <button type="button" onClick={() => onDone(result)} className="btn-primary">Use this video</button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ─── Photo / video tiles ───
function ShotTile({ label, shot, video, busy, onPick, onRecord, compare, optional }: {
  label: string; shot: Shot | null; video?: boolean; busy: boolean; onPick: () => void; onRecord?: () => void; compare?: Shot | null; optional?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-bold text-on-surface">{label}</span>
        {shot ? <span className="material-symbols-outlined text-[16px] text-emerald-600">check_circle</span> : <span className="text-[10px] text-on-surface-muted">{optional ? 'optional' : 'needed'}</span>}
      </div>
      <div className={`grid ${compare !== undefined ? 'grid-cols-2' : 'grid-cols-1'} gap-1.5`}>
        {compare !== undefined && (
          <div className="relative aspect-[4/3] rounded-lg overflow-hidden bg-surface-hover border border-black/5">
            {compare?.removed_at ? <RemovedVideo /> : compare
              ? compare.media_type === 'video'
                ? <video src={uploadUrl(compare.file_path)} muted playsInline preload="metadata" className="w-full h-full object-cover opacity-90" />
                : <img src={uploadUrl(compare.file_path)} alt="" className="w-full h-full object-cover opacity-90" />
              : <span className="absolute inset-0 flex items-center justify-center text-[10px] text-on-surface-muted">no arrival photo</span>}
            <span className="absolute bottom-0 inset-x-0 bg-black/55 text-white text-[9px] font-bold px-1.5 py-0.5">Arrival</span>
          </div>
        )}
        <div className="relative aspect-[4/3] rounded-lg overflow-hidden bg-surface-hover border border-dashed border-black/15 dark:border-white/20">
          {shot?.removed_at ? <RemovedVideo /> : shot ? (
            <a href={uploadUrl(shot.file_path)} target="_blank" rel="noreferrer" className="block w-full h-full">
              {video || shot.media_type === 'video'
                ? <video src={uploadUrl(shot.file_path)} muted playsInline preload="metadata" className="w-full h-full object-cover" />
                : <img src={uploadUrl(shot.file_path)} alt={label} className="w-full h-full object-cover" />}
            </a>
          ) : (
            <button type="button" onClick={video && onRecord ? onRecord : onPick} disabled={busy}
              className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-on-surface-muted hover:text-primary">
              <span className="material-symbols-outlined text-[28px]">{busy ? 'progress_activity' : video ? 'videocam' : 'photo_camera'}</span>
              <span className="text-[10px] font-semibold">{busy ? 'Uploading…' : video ? 'Record' : 'Take photo'}</span>
            </button>
          )}
          {compare !== undefined && <span className="absolute bottom-0 inset-x-0 bg-primary/80 text-white text-[9px] font-bold px-1.5 py-0.5">Now</span>}
        </div>
      </div>
      {shot && (
        <div className="flex gap-2">
          {video && onRecord && <button type="button" onClick={onRecord} disabled={busy} className="text-[11px] font-bold text-primary">Record again</button>}
          <button type="button" onClick={onPick} disabled={busy} className="text-[11px] font-bold text-primary">{video ? 'Upload instead' : 'Retake'}</button>
        </div>
      )}
      {!shot && video && <button type="button" onClick={onPick} disabled={busy} className="text-[11px] font-bold text-primary">Upload a video</button>}
    </div>
  );
}

function ShotsGrid({ jobId, stage, shots, compare, requireVideo, requirePhotos = true, onChanged }: {
  jobId: number; stage: 'before' | 'after'; shots: Record<string, Shot | null>; compare?: Record<string, Shot | null>;
  requireVideo: boolean; requirePhotos?: boolean; onChanged: () => void;
}) {
  const { api } = useChecks();
  const inputRef = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);

  const upload = async (slot: string, raw: File) => {
    const isVideo = slot === 'walkaround';
    if (isVideo && !raw.type.startsWith('video/')) return showToast('Pick a video file', 'error');
    if (!isVideo && !raw.type.startsWith('image/')) return showToast('Pick a photo', 'error');
    if (isVideo && raw.size > MAX_VIDEO_MB * 1024 * 1024) {
      return showToast(`Video is ${fileSizeMb(raw.size)} MB. Keep it under ${MAX_VIDEO_MB} MB: use "Record" here, or record a shorter clip.`, 'error');
    }
    setBusySlot(slot);
    try {
      const file = isVideo ? raw : await compressImage(raw);
      const fd = new FormData();
      fd.append('media', file);
      fd.append('stage', stage);
      fd.append('slot', slot);
      await api.post(`/job-cards/${jobId}/media`, fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300000 });
      showToast('Saved', 'success');
      onChanged();
    } catch (err) {
      showToast(errText(err, 'Upload failed'), 'error');
    } finally {
      setBusySlot(null);
    }
  };

  const pick = (slot: string) => {
    setTarget(slot);
    if (inputRef.current) {
      inputRef.current.accept = slot === 'walkaround' ? 'video/*' : 'image/*';
      inputRef.current.value = '';
      inputRef.current.click();
    }
  };

  return (
    <>
      <input ref={inputRef} type="file" capture="environment" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; if (f && target) upload(target, f); }} />
      <div className={`grid gap-3 ${compare ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 md:grid-cols-5'}`}>
        {PHOTO_SLOTS.map((s) => (
          <ShotTile key={s.key} label={s.label} shot={shots[s.key]} busy={busySlot === s.key} onPick={() => pick(s.key)}
            compare={compare ? compare[s.key] : undefined} optional={!requirePhotos} />
        ))}
        <ShotTile label="Walk-around video" optional={!requireVideo} shot={shots.walkaround} video busy={busySlot === 'walkaround'}
          onPick={() => pick('walkaround')} onRecord={() => setRecording(true)} compare={compare ? compare.walkaround : undefined} />
      </div>
      {recording && (
        <VideoRecorder onClose={() => setRecording(false)} onDone={(f) => { setRecording(false); upload('walkaround', f); }} />
      )}
    </>
  );
}

// ─── Photos / videos on one inspection item (any number) ───
function ItemMedia({ jobId, itemId, stage, files, onChanged }: {
  jobId: number; itemId: number; stage: 'before' | 'after'; files: Shot[]; onChanged: () => void;
}) {
  const { api, staff } = useChecks();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  const pick = (kind: 'image' | 'video') => {
    if (!inputRef.current) return;
    inputRef.current.accept = kind === 'video' ? 'video/*' : 'image/*';
    inputRef.current.value = '';
    inputRef.current.click();
  };
  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy(true);
    try {
      for (const raw of Array.from(list)) {
        const video = raw.type.startsWith('video/');
        if (!video && !raw.type.startsWith('image/')) { showToast('Pick a photo or a video', 'error'); continue; }
        if (video && raw.size > MAX_VIDEO_MB * 1024 * 1024) {
          showToast(`Video is ${fileSizeMb(raw.size)} MB. Keep it under ${MAX_VIDEO_MB} MB (record a shorter clip).`, 'error');
          continue;
        }
        const fd = new FormData();
        fd.append('media', video ? raw : await compressImage(raw));
        fd.append('stage', stage);
        fd.append('slot', `item_${itemId}`);
        await api.post(`/job-cards/${jobId}/media`, fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300000 });
      }
      showToast('Saved', 'success');
    } catch (err) {
      showToast(errText(err, 'Upload failed'), 'error');
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const remove = async (f: Shot) => {
    if (!window.confirm('Delete this file?')) return;
    try {
      await api.delete(`/job-cards/${jobId}/media/${f.id}`);
      onChanged();
    } catch (err) {
      showToast(errText(err, 'Could not delete'), 'error');
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5 mt-2">
      <input ref={inputRef} type="file" multiple capture="environment" className="hidden" onChange={(e) => upload(e.target.files)} />
      {files.map((f) => (
        <div key={f.id} className="relative w-14 h-14 rounded-md overflow-hidden border border-black/10 dark:border-white/15 bg-surface-hover">
          {f.removed_at ? <RemovedVideo small /> : <a href={uploadUrl(f.file_path)} target="_blank" rel="noreferrer" className="block w-full h-full">
            {f.media_type === 'video'
              ? <video src={uploadUrl(f.file_path)} muted playsInline preload="metadata" className="w-full h-full object-cover" />
              : <img src={uploadUrl(f.file_path)} alt="" className="w-full h-full object-cover" />}
            {f.media_type === 'video' && <span className="material-symbols-outlined absolute inset-0 m-auto w-fit h-fit text-white text-[20px] drop-shadow pointer-events-none">play_circle</span>}
          </a>}
          {!staff && (
            <button type="button" onClick={() => remove(f)} aria-label="Delete file"
              className="absolute top-0 right-0 bg-black/60 text-white rounded-bl-md leading-none p-0.5">
              <span className="material-symbols-outlined text-[13px]">close</span>
            </button>
          )}
        </div>
      ))}
      <button type="button" disabled={busy} onClick={() => pick('image')}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed border-black/15 dark:border-white/20 text-[11px] font-semibold text-on-surface-variant hover:text-primary hover:border-primary/40">
        <span className="material-symbols-outlined text-[15px]">{busy ? 'progress_activity' : 'add_a_photo'}</span>Photo
      </button>
      <button type="button" disabled={busy} onClick={() => pick('video')}
        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-dashed border-black/15 dark:border-white/20 text-[11px] font-semibold text-on-surface-variant hover:text-primary hover:border-primary/40">
        <span className="material-symbols-outlined text-[15px]">videocam</span>Video
      </button>
      {busy && <span className="text-[10px] text-on-surface-muted">Uploading…</span>}
    </div>
  );
}

// ─── Vehicle details at the top of the pre-inspection ───
function VehicleStrip({ job }: { job: ChecksData['job'] }) {
  const cells = [
    { k: 'Vehicle', v: [job.reg_no, job.car_name].filter(Boolean).join(' · ') },
    { k: 'Odometer', v: job.odometer ? `${Number(job.odometer).toLocaleString('en-IN')} km` : '' },
    { k: 'Fuel', v: job.fuel_level || '' },
  ];
  const empty = cells.filter((c) => !c.v).map((c) => c.k.toLowerCase());
  return (
    <div className="rounded-lg bg-surface-hover/50 px-3 py-2">
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        {cells.map((c) => (
          <div key={c.k} className="text-xs">
            <span className="text-on-surface-muted">{c.k}: </span>
            <span className="font-bold text-on-surface">{c.v || '—'}</span>
          </div>
        ))}
      </div>
      {empty.length > 0 && <p className="text-[11px] text-amber-700 mt-1">Fill the {empty.join(' and ')} on the job card. They are printed on the report.</p>}
    </div>
  );
}

// ─── Report for the customer: status, WhatsApp send, approval ───
function ReportBar({ data, which, missing, onSaved }: {
  data: ChecksData; which: 'pre' | 'post'; missing: string[]; onSaved: (d: ChecksData) => void;
}) {
  const { api, staff } = useChecks();
  const [busy, setBusy] = useState(false);
  const rep = data.reports[which];
  const list = data.checklists[which === 'pre' ? 'arrival' : 'handover'];
  const name = which === 'pre' ? 'Pre-inspection report' : 'Post-inspection report';
  const link = data.job.public_token ? `/inspection/${data.job.public_token}/${which}` : '';

  const send = async () => {
    setBusy(true);
    try {
      const r = await api.post(`/vehicle-checks/job/${data.job.id}/report/${which}/send`);
      showToast(r.data.message, 'success');
    } catch (err) {
      showToast(errText(err, 'Could not send'), 'error');
    } finally {
      setBusy(false);
      api.get(`/vehicle-checks/job/${data.job.id}`).then((r) => onSaved(r.data)).catch(() => {});
    }
  };
  const approve = async () => {
    try {
      const r = await api.post(`/vehicle-checks/job/${data.job.id}/report/${which}/approve`);
      showToast(r.data.message, 'success');
      onSaved(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    }
  };

  const sent = rep.sent;
  return (
    <div className={`rounded-xl border p-3 space-y-2 ${rep.ready ? 'border-primary/30 bg-primary/5' : 'border-black/10 dark:border-white/10'}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="material-symbols-outlined text-[20px] text-primary">description</span>
        <span className="text-sm font-bold text-on-surface flex-1">{name} for the customer</span>
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className="btn-secondary text-xs inline-flex items-center gap-1">
            <span className="material-symbols-outlined text-[15px]">open_in_new</span>Open report
          </a>
        )}
        {rep.ready && !staff && (
          <button type="button" disabled={busy} onClick={send} className="btn-primary text-xs inline-flex items-center gap-1">
            <span className="material-symbols-outlined text-[15px]">send</span>{sent && sent.status !== 'failed' ? 'Send again' : 'Send on WhatsApp'}
          </button>
        )}
      </div>
      {!rep.ready ? (
        <p className="text-[11px] text-on-surface-variant">
          Sent to the customer on WhatsApp automatically once finished. Still to do: {missing.join('; ') || '—'}
        </p>
      ) : (
        <p className="text-[11px] text-on-surface-variant">
          {sent
            ? sent.status === 'failed'
              ? <span className="text-red-700">WhatsApp send failed {fmtTime(sent.at)}{sent.error ? `: ${sent.error}` : ''}</span>
              : <>Sent on WhatsApp {fmtTime(sent.at)}</>
            : 'Not sent on WhatsApp yet (it goes automatically when the WhatsApp agent is running).'}
        </p>
      )}
      {rep.ready && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {list.approved_at ? (
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
              <span className="material-symbols-outlined text-[16px]">verified</span>
              {which === 'post' ? 'Final approval' : 'Approved'} by the customer {list.approved_via === 'link' ? 'on the report link' : 'at the counter'}, {fmtTime(list.approved_at)}
            </span>
          ) : (
            <>
              <span className="text-amber-700">Waiting for the customer's {which === 'post' ? 'final ' : ''}approval</span>
              {!staff && <button type="button" onClick={approve} className="font-bold text-primary">Customer approved in person</button>}
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Approval for invoicing (admin / manager / accountant) ───
function InvoiceApprovalBar({ data, onSaved }: { data: ChecksData; onSaved: (d: ChecksData) => void }) {
  const { api, staff } = useChecks();
  const { user } = useAuth();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const a = data.invoice_approval;
  if (!a || !a.required) return null;
  const mayApprove = !staff && ((user?.role || 'admin') === 'admin' || !!user?.permissions?.perm_approve_invoice);
  const fixed = a.returned_at && data.checklists.handover.completed_at && new Date(data.checklists.handover.completed_at) > new Date(a.returned_at);
  const act = async (action: 'approve' | 'send_back') => {
    if (action === 'send_back' && note.trim().length < 3) { showToast('Write what has to be fixed', 'warning'); return; }
    setBusy(true);
    try {
      const r = await api.post(`/vehicle-checks/job/${data.job.id}/invoice-approval`, { action, note });
      showToast(r.data.message, 'success');
      setNote('');
      onSaved(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    } finally { setBusy(false); }
  };
  return (
    <div className={`rounded-xl border p-3 space-y-2 ${a.approved_at ? 'border-emerald-300 bg-emerald-50/60 dark:bg-emerald-900/10' : 'border-amber-300 bg-amber-50/60 dark:bg-amber-900/10'}`}>
      <div className="flex items-center gap-2">
        <span className={`material-symbols-outlined text-[20px] ${a.approved_at ? 'text-emerald-600' : 'text-amber-600'}`}>{a.approved_at ? 'task_alt' : 'pending_actions'}</span>
        <span className="text-sm font-bold text-on-surface">Approval for invoicing</span>
      </div>
      {a.approved_at ? (
        <p className="text-xs text-emerald-800 dark:text-emerald-300">Approved by <b>{a.approved_by}</b> on {fmtTime(a.approved_at)}{a.note ? ` — ${a.note}` : ''}. The bill can be made now.</p>
      ) : a.returned_at && !fixed ? (
        <p className="text-xs text-red-700">Sent back by <b>{a.returned_by}</b> on {fmtTime(a.returned_at)}: {a.returned_note}. Fix it and save the post-inspection again.</p>
      ) : a.can_approve ? (
        <p className="text-xs text-amber-800 dark:text-amber-300">Waiting for an admin, manager or accountant to check this post-inspection and approve the car. No bill can be made before.</p>
      ) : (
        <p className="text-xs text-on-surface-variant">After the post-inspection is finished, an admin, manager or accountant must approve the car before any bill.</p>
      )}
      {mayApprove && a.can_approve && (
        <div className="flex flex-wrap items-center gap-2">
          <input className="input-field flex-1 min-w-[180px] py-1.5 text-xs" placeholder={a.approved_at ? 'What has to be fixed' : 'Note (needed to send back)'}
            value={note} onChange={(e) => setNote(e.target.value)} aria-label="Approval note" />
          {!a.approved_at && (
            <button type="button" disabled={busy} onClick={() => act('approve')} className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50">
              Approve for invoicing
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => act('send_back')} className="px-3 py-1.5 rounded-lg text-xs font-bold border border-red-300 text-red-700 hover:bg-red-50 disabled:opacity-50">
            Send back
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Belongings ───
function BelongingsEditor({ data, onSaved }: { data: ChecksData; onSaved: (d: ChecksData) => void }) {
  const { api, staff } = useChecks();
  const jobId = data.job.id;
  const [items, setItems] = useState(() => data.belongings.map((b) => ({ id: b.id as number | undefined, item: b.item, qty: b.qty, note: b.note || '' })));
  const [none, setNone] = useState(!!data.job.belongings_saved_at && data.belongings.length === 0);
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);
  const suggestions = data.templates.belongings.map((t) => t.label).filter((l) => !items.some((i) => i.item.toLowerCase() === l.toLowerCase()));

  const add = (item: string) => {
    const t = item.trim();
    if (!t) return;
    setItems((p) => [...p, { id: undefined, item: t, qty: 1, note: '' }]);
    setNone(false);
    setCustom('');
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.put(`/vehicle-checks/job/${jobId}/belongings`, { items, none: none && items.length === 0 });
      showToast(r.data.message, 'success');
      onSaved(r.data.status);
      setItems(r.data.status.belongings.map((b: Belonging) => ({ id: b.id, item: b.item, qty: b.qty, note: b.note || '' })));
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    } finally {
      setBusy(false);
    }
  };
  const confirmCounter = async () => {
    try {
      const r = await api.post(`/vehicle-checks/job/${jobId}/belongings/confirm`);
      showToast(r.data.message, 'success');
      onSaved(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-on-surface-variant">Things the customer leaves in the car. The customer sees this list on the tracking link and can confirm it there.</p>
      {suggestions.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {suggestions.map((s) => (
            <button key={s} type="button" onClick={() => add(s)} className="text-[11px] font-semibold px-2.5 py-1 rounded-full border border-primary/30 text-primary hover:bg-primary/10">+ {s}</button>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <input value={custom} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(custom); } }}
          placeholder="Something else (e.g. laptop bag)" className="input-field text-sm flex-1" maxLength={120} />
        <button type="button" onClick={() => add(custom)} className="btn-secondary text-xs">Add</button>
      </div>
      {items.length > 0 && (
        <div className="space-y-1.5">
          {items.map((b, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-black/5 dark:border-white/10 px-3 py-2">
              <span className="text-sm text-on-surface flex-1 min-w-[120px]">{b.item}</span>
              <input type="number" min={1} max={99} value={b.qty} aria-label="Quantity"
                onChange={(e) => setItems((p) => p.map((x, k) => (k === i ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))}
                className="input-field !w-16 !py-1 text-xs" />
              <input value={b.note} placeholder="Note" maxLength={255}
                onChange={(e) => setItems((p) => p.map((x, k) => (k === i ? { ...x, note: e.target.value } : x)))}
                className="input-field !w-40 !py-1 text-xs" />
              <button type="button" onClick={() => setItems((p) => p.filter((_, k) => k !== i))} className="text-red-600" aria-label={`Remove ${b.item}`}>
                <span className="material-symbols-outlined text-[18px]">close</span>
              </button>
            </div>
          ))}
        </div>
      )}
      {items.length === 0 && (
        <label className="flex items-center gap-2 text-sm text-on-surface">
          <input type="checkbox" checked={none} onChange={(e) => setNone(e.target.checked)} /> Nothing left in the car
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {data.job.belongings_saved_at && (
          data.job.belongings_confirmed_at ? (
            <span className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
              Customer confirmed {data.job.belongings_confirmed_via === 'link' ? 'on the tracking link' : 'at the counter'}, {fmtTime(data.job.belongings_confirmed_at)}
            </span>
          ) : (
            <>
              <span className="text-xs text-amber-700">Not confirmed by the customer yet</span>
              {!staff && <button type="button" onClick={confirmCounter} className="text-xs font-bold text-primary">Customer confirmed at the counter</button>}
            </>
          )
        )}
        <span className="flex-1" />
        <button type="button" disabled={busy || (!items.length && !none)} onClick={save} className="btn-primary text-xs">Save belongings</button>
      </div>
    </div>
  );
}

function ReturnBelongings({ data, onSaved }: { data: ChecksData; onSaved: (d: ChecksData) => void }) {
  const { api } = useChecks();
  const mark = async (body: object) => {
    try {
      const r = await api.post(`/vehicle-checks/job/${data.job.id}/belongings/returned`, body);
      onSaved(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    }
  };
  if (!data.belongings.length) return <p className="text-xs text-on-surface-muted">{data.job.belongings_saved_at ? 'Nothing was left in the car.' : 'No belongings list saved.'}</p>;
  const left = data.belongings.filter((b) => !b.is_returned).length;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">Belongings handed back</p>
        {left > 0 && <button type="button" onClick={() => mark({ all: true })} className="text-xs font-bold text-primary">All handed back</button>}
      </div>
      {data.belongings.map((b) => (
        <label key={b.id} className="flex items-center gap-2 text-sm text-on-surface rounded-lg border border-black/5 dark:border-white/10 px-3 py-2">
          <input type="checkbox" checked={!!b.is_returned} onChange={(e) => mark({ ids: [b.id], returned: e.target.checked })} />
          <span className="flex-1">{b.item}{b.qty > 1 ? ` ×${b.qty}` : ''}{b.note ? <span className="text-on-surface-muted text-xs"> · {b.note}</span> : null}</span>
        </label>
      ))}
    </div>
  );
}

/** The first step that still needs work, opened when the panel loads. */
function firstOpenStep(data: ChecksData): string {
  const shotsMissing = PHOTO_SLOTS.some((s) => !data.shots.arrival[s.key]) || (data.settings.chk_require_video === 'true' && !data.shots.arrival.walkaround);
  if (shotsMissing || !data.checklists.arrival.complete) return 'arrival';
  if (!data.checklists.job_open.complete) return 'job_open';
  if (!data.job.belongings_saved_at) return 'belongings';
  if (data.all_missing.close.length) return 'job_close';
  if (data.all_missing.handover.length) return 'handover';
  return '';
}

// ─── Panel ───
export default function VehicleChecksPanel({ jobId, refreshKey = 0, client, staffMode = false, onChange }: {
  jobId: number; refreshKey?: number; client?: AxiosInstance; staffMode?: boolean;
  /** Called after the checks load or change (the staff link re-reads what is still missing) */
  onChange?: () => void;
}) {
  const { user } = useAuth();
  const api = client || defaultApi;
  const [data, setData] = useState<ChecksData | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [waiving, setWaiving] = useState(false);
  const [reason, setReason] = useState('');

  const load = useCallback(() => {
    api.get(`/vehicle-checks/job/${jobId}`)
      .then((r) => {
        setData(r.data);
        setOpen((o) => (o === null ? firstOpenStep(r.data) : o));
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, [jobId, api]);

  useEffect(() => { load(); }, [load, refreshKey]);

  const onChangeRef = useRef(onChange);
  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);
  useEffect(() => { if (data) onChangeRef.current?.(); }, [data]);

  if (failed) return null;
  if (!data) return <div className="glass-card-solid p-6 mb-6 animate-pulse h-24" />;

  const toggle = (k: string) => setOpen((o) => (o === k ? '' : k));
  // Saves return the checks without the WhatsApp send state: keep the one already loaded
  const updated = (d: ChecksData) => setData((prev) => {
    if (!prev) return prev;
    const reports = d.reports && {
      pre: { ...d.reports.pre, sent: d.reports.pre.sent !== undefined ? d.reports.pre.sent : prev.reports.pre.sent },
      post: { ...d.reports.post, sent: d.reports.post.sent !== undefined ? d.reports.post.sent : prev.reports.post.sent },
    };
    // A report that just became ready is sent on WhatsApp in the background: show the result
    if (d.reports && ((d.reports.pre.ready && !prev.reports.pre.ready) || (d.reports.post.ready && !prev.reports.post.ready))) {
      setTimeout(load, 2500);
    }
    return { ...prev, ...d, ...(reports ? { reports } : {}) };
  });
  // An editor starts over only when its own saved data changes (not when a photo is added)
  const ckey = (st: Stage) => `${st}|${data.checklists[st].completed_at}|${data.checklists[st].note}|${JSON.stringify(data.checklists[st].answers)}`;
  const bkey = `b|${data.job.belongings_saved_at}|${data.belongings.map((b) => `${b.id}:${b.item}:${b.qty}:${b.note}`).join(',')}`;
  const reqVideo = data.settings.chk_require_video === 'true';
  const arrivalShotsDone = PHOTO_SLOTS.filter((s) => data.shots.arrival[s.key]).length + (data.shots.arrival.walkaround ? 1 : 0);
  const arrivalShotsNeeded = 4 + (reqVideo ? 1 : 0);
  const isAdmin = !staffMode && (user?.role || 'admin') === 'admin';
  const optional = !data.enforced;
  const m = data.enforced ? data.missing : data.all_missing;

  const waive = async () => {
    try {
      const r = await api.post(`/vehicle-checks/job/${jobId}/waive`, { reason });
      showToast(r.data.message, 'success');
      setWaiving(false);
      setReason('');
      updated(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    }
  };
  const unwaive = async () => {
    try {
      const r = await api.delete(`/vehicle-checks/job/${jobId}/waive`);
      showToast(r.data.message, 'success');
      updated(r.data.status);
    } catch (err) {
      showToast(errText(err, 'Could not save'), 'error');
    }
  };

  const reqAfter = data.settings.chk_require_after_photos !== 'false';
  const preMissing = [
    !data.checklists.arrival.complete && 'tick every item and press Mark as done',
    PHOTO_SLOTS.some((p) => !data.shots.arrival[p.key]) && 'the 4 photos',
    reqVideo && !data.shots.arrival.walkaround && 'walk-around video',
    !data.job.belongings_saved_at && 'belongings list',
  ].filter(Boolean) as string[];
  const postMissing = [
    !data.checklists.handover.complete && 'tick every item and press Mark as done',
    reqAfter && PHOTO_SLOTS.some((p) => !data.shots.handover[p.key]) && 'the 4 after-service photos',
  ].filter(Boolean) as string[];

  const countDone = (st: Stage) => data.checklists[st].answers.filter((a) => a.answer).length;
  const listBadge = (st: Stage) => (data.checklists[st].complete ? 'Done' : `${countDone(st)} / ${data.templates[st].length}`);

  return (
    <ChecksCtx.Provider value={{ api, staff: staffMode }}>
    <div id="vehicle-checks" className="glass-card-solid p-5 md:p-6 mb-6 space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-10 h-10 rounded-xl bg-primary/10 flex items-center justify-center">
          <span className="material-symbols-outlined text-primary">fact_check</span>
        </div>
        <div className="flex-1 min-w-[200px]">
          <h3 className="text-base font-bold text-on-surface">Vehicle inspection & checks</h3>
          <p className="text-xs text-on-surface-variant">
            {data.waived
              ? `Skipped by admin: ${data.waived.reason}`
              : !data.applies
                ? 'Optional for this job: it was opened before the checks were turned on, or it is a quick job.'
                : 'Pre-inspection before work starts, closing check before Ready, post-inspection before the bill and delivery. The customer gets each report on WhatsApp.'}
          </p>
        </div>
        {isAdmin && data.applies && (data.waived
          ? <button type="button" onClick={unwaive} className="btn-secondary text-xs">Require checks again</button>
          : <button type="button" onClick={() => setWaiving(true)} className="btn-secondary text-xs">Skip checks for this job</button>)}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
        <StepPill label="Before work starts" missing={m.start} required={!optional && data.settings.chk_req_start === 'true'} />
        <StepPill label="Before Ready" missing={m.close} required={!optional && data.settings.chk_req_close === 'true'} />
        <StepPill label="Before the car leaves" missing={m.handover} required={!optional && data.settings.chk_req_handover === 'true'} />
      </div>

      <Section id="vc-arrival" title={data.labels.arrival} icon="directions_car" open={open === 'arrival'} onToggle={() => toggle('arrival')}
        done={data.checklists.arrival.complete && arrivalShotsDone >= arrivalShotsNeeded}
        badge={data.checklists.arrival.complete ? `Done · ${arrivalShotsDone}/${arrivalShotsNeeded} photos` : `${listBadge('arrival')} · ${arrivalShotsDone}/${arrivalShotsNeeded} photos`}>
        <VehicleStrip job={data.job} />
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">360° exterior photos and walk-around video</p>
          <ShotsGrid jobId={jobId} stage="before" shots={data.shots.arrival} requireVideo={reqVideo} onChanged={load} />
        </div>
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">Tick each item · add photos or videos of anything worth noting</p>
          <ChecklistEditor key={ckey('arrival')} jobId={jobId} stage="arrival" condition templates={data.templates.arrival} saved={data.checklists.arrival}
            onSaved={updated} itemMedia={data.item_media.arrival} onMediaChanged={load} />
        </div>
        <ReportBar data={data} which="pre" missing={preMissing} onSaved={updated} />
      </Section>

      <Section id="vc-belongings" title="Belongings in the car" icon="backpack" open={open === 'belongings'} onToggle={() => toggle('belongings')}
        done={!!data.job.belongings_saved_at} badge={data.job.belongings_saved_at ? `${data.belongings.length} saved` : 'Not saved'}>
        <BelongingsEditor key={bkey} data={data} onSaved={updated} />
      </Section>

      <Section id="vc-open" title={data.labels.job_open} icon="assignment" open={open === 'job_open'} onToggle={() => toggle('job_open')}
        done={data.checklists.job_open.complete} badge={listBadge('job_open')}>
        <ChecklistEditor key={ckey('job_open')} jobId={jobId} stage="job_open" condition={false} templates={data.templates.job_open} saved={data.checklists.job_open} onSaved={updated} />
      </Section>

      <Section id="vc-close" title={data.labels.job_close} icon="build_circle" open={open === 'job_close'} onToggle={() => toggle('job_close')}
        done={data.checklists.job_close.complete} badge={listBadge('job_close')}>
        <ChecklistEditor key={ckey('job_close')} jobId={jobId} stage="job_close" condition={false} templates={data.templates.job_close} saved={data.checklists.job_close} onSaved={updated} />
      </Section>

      <Section id="vc-handover" title={data.labels.handover} icon="verified" open={open === 'handover'} onToggle={() => toggle('handover')}
        done={data.checklists.handover.complete && data.all_missing.handover.length === 0}
        badge={data.checklists.handover.complete ? (data.new_damage.length ? `${data.new_damage.length} issue${data.new_damage.length > 1 ? 's' : ''}` : 'Done') : listBadge('handover')}>
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">
            360° after-service photos, next to the arrival photos{reqAfter ? '' : ' (optional)'}
          </p>
          <ShotsGrid jobId={jobId} stage="after" shots={data.shots.handover} compare={data.shots.arrival} requireVideo={false} requirePhotos={reqAfter} onChanged={load} />
        </div>
        <div className="space-y-2">
          <p className="text-[10px] font-bold uppercase tracking-widest text-on-surface-muted">Tick each item before delivery · an issue needs a note</p>
          <ChecklistEditor key={ckey('handover')} jobId={jobId} stage="handover" condition templates={data.templates.handover} saved={data.checklists.handover}
            compareWith={data.checklists.arrival.answers} onSaved={updated} itemMedia={data.item_media.handover} onMediaChanged={load} />
        </div>
        <ReturnBelongings data={data} onSaved={updated} />
        <ReportBar data={data} which="post" missing={postMissing} onSaved={updated} />
        <InvoiceApprovalBar data={data} onSaved={updated} />
      </Section>

      {waiving && (
        <Modal title="Skip vehicle checks for this job" onClose={() => setWaiving(false)}>
          <div className="space-y-3">
            <p className="text-sm text-on-surface-variant">Staff can then move this job without the photos and checklists. The reason is saved on the job.</p>
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} autoFocus placeholder="Why? e.g. towed in, owner not present" className="input-field" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setWaiving(false)} className="btn-secondary">Cancel</button>
              <button type="button" disabled={reason.trim().length < 3} onClick={waive} className="btn-primary">Skip checks</button>
            </div>
          </div>
        </Modal>
      )}
    </div>
    </ChecksCtx.Provider>
  );
}

import { useCallback, useEffect, useState } from 'react';
import api from '../../api/axios';
import { showToast } from '../shared/Toast';
import { apiError } from '../../utils/apiError';

type ListKey = 'arrival' | 'job_open' | 'job_close' | 'handover' | 'belongings';
interface Item { id?: number; label: string; group_name: string }

const LISTS: { key: ListKey; title: string; help: string; grouped: boolean }[] = [
  { key: 'arrival', title: 'Pre-inspection', help: 'Vehicle receiving, before the job starts. Each item is ticked OK / Issue / N/A and can have photos and videos. The report goes to the customer on WhatsApp.', grouped: true },
  { key: 'job_open', title: 'Job opening checklist', help: 'Done when the job is opened, before work starts.', grouped: false },
  { key: 'job_close', title: 'Job closing checklist', help: 'Must be done before the job can be marked Ready.', grouped: false },
  { key: 'handover', title: 'Post-inspection', help: 'Before delivery and the bill. Each item is ticked OK / Issue / N/A (an issue needs a note) and can have photos and videos. The report goes to the customer for final approval.', grouped: true },
  { key: 'belongings', title: 'Belongings suggestions', help: 'Quick buttons for the belongings list. Staff can still type anything else.', grouped: false },
];

const RULES: { key: string; label: string; help: string }[] = [
  { key: 'chk_req_start', label: 'Before work starts', help: 'Pre-inspection, job opening checklist, 4 photos (+ video) and the belongings list.' },
  { key: 'chk_require_video', label: 'Walk-around video is required', help: 'Turn off to need only the 4 photos.' },
  { key: 'chk_req_close', label: 'Before Ready', help: 'Job closing checklist.' },
  { key: 'chk_req_handover', label: 'Before the car leaves (Delivered / invoice)', help: 'Post-inspection, and every belonging ticked as handed back.' },
  { key: 'chk_require_after_photos', label: '4 after-service photos are required', help: 'Front, back, left and right photos at the post-inspection.' },
  { key: 'chk_require_post_approval', label: "Customer's final approval is required", help: 'The customer approves the post-inspection report (on the WhatsApp link, or the counter marks it) before Delivered / invoice.' },
  { key: 'chk_require_invoice_approval', label: 'Approval before any bill', help: 'After the post-inspection, the Super Admin, a manager or the accountant checks the checklist and photos and approves the car (Finance → Invoice Approvals). No GST / non-GST / estimate bill before that.' },
  { key: 'chk_quick_jobs', label: 'Also for quick (wash) job cards', help: 'Off: quick job cards can skip the checks.' },
];

export default function ChecklistSettings() {
  const [lists, setLists] = useState<Record<ListKey, Item[]> | null>(null);
  const [rules, setRules] = useState<Record<string, string>>({});
  const [active, setActive] = useState<ListKey>('arrival');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    const [t, s] = await Promise.all([api.get('/vehicle-checks/templates'), api.get('/vehicle-checks/settings')]);
    const out = {} as Record<ListKey, Item[]>;
    for (const l of LISTS) out[l.key] = (t.data.templates[l.key] || []).map((i: { id: number; label: string; group_name: string | null }) => ({ id: i.id, label: i.label, group_name: i.group_name || '' }));
    setLists(out);
    setRules(s.data.settings);
  }, []);
  useEffect(() => { load().catch(() => showToast('Could not load checklists', 'error')); }, [load]);

  if (!lists) return <div className="glass-card-solid p-6 animate-pulse h-40" />;
  const def = LISTS.find((l) => l.key === active)!;
  const items = lists[active];
  const setItems = (fn: (p: Item[]) => Item[]) => setLists((prev) => (prev ? { ...prev, [active]: fn(prev[active]) } : prev));
  const move = (i: number, d: number) => setItems((p) => {
    const j = i + d;
    if (j < 0 || j >= p.length) return p;
    const n = [...p];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  const saveList = async () => {
    setSaving(true);
    try {
      await api.put(`/vehicle-checks/templates/${active}`, { items: items.filter((i) => i.label.trim()) });
      showToast(`${def.title} saved`, 'success');
      await load();
    } catch (err) {
      showToast(apiError(err, 'Could not save'), 'error');
    } finally {
      setSaving(false);
    }
  };
  const copyArrival = () => setLists((prev) => (prev ? { ...prev, handover: prev.arrival.map((i) => ({ label: i.label, group_name: i.group_name })) } : prev));

  const saveRule = async (key: string, on: boolean | string) => {
    try {
      const r = await api.put('/vehicle-checks/settings', { [key]: on });
      setRules(r.data.settings);
      showToast('Saved', 'success');
    } catch (err) {
      showToast(apiError(err, 'Could not save'), 'error');
    }
  };

  return (
    <div className="space-y-6">
      <div className="glass-card-solid p-6 space-y-3">
        <h3 className="text-base font-bold text-on-surface">When the checks are needed</h3>
        <p className="text-xs text-on-surface-variant">For job cards opened from now on. Older job cards are never blocked. An admin can skip the checks for one job, with a reason.</p>
        <div className="grid md:grid-cols-2 gap-2">
          {RULES.map((r) => (
            <label key={r.key} className="flex items-start gap-3 rounded-xl border border-black/5 dark:border-white/10 p-3 cursor-pointer">
              <input type="checkbox" className="mt-1" checked={rules[r.key] === 'true'} onChange={(e) => saveRule(r.key, e.target.checked)} />
              <span>
                <span className="block text-sm font-bold text-on-surface">{r.label}</span>
                <span className="block text-xs text-on-surface-variant">{r.help}</span>
              </span>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-black/5 dark:border-white/10 p-3">
          <span className="material-symbols-outlined text-on-surface-variant">auto_delete</span>
          <span className="flex-1 min-w-[200px]">
            <span className="block text-sm font-bold text-on-surface">Delete videos after the car leaves</span>
            <span className="block text-xs text-on-surface-variant">Videos fill the server disk. They are deleted this many days after the car is delivered or billed; photos, checklists and reports are kept. 0 = keep for ever.</span>
          </span>
          <label className="flex items-center gap-2 text-sm">
            <input key={rules.chk_video_keep_days} type="number" min={0} max={3650} defaultValue={rules.chk_video_keep_days ?? '60'} aria-label="Days to keep videos"
              className="w-20 rounded-lg border border-black/10 dark:border-white/15 bg-transparent px-2 py-1 text-right"
              onBlur={(e) => { if (e.target.value !== rules.chk_video_keep_days) saveRule('chk_video_keep_days', e.target.value); }} />
            days
          </label>
        </div>
      </div>

      <div className="glass-card-solid p-6 space-y-4">
        <div className="flex flex-wrap gap-2">
          {LISTS.map((l) => (
            <button key={l.key} type="button" onClick={() => setActive(l.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold ${active === l.key ? 'bg-primary text-white' : 'bg-surface-hover text-on-surface-variant hover:text-on-surface'}`}>
              {l.title} <span className="opacity-70">({lists[l.key].length})</span>
            </button>
          ))}
        </div>
        <p className="text-xs text-on-surface-variant">{def.help}</p>
        <div className="space-y-1.5">
          {items.map((it, i) => (
            <div key={it.id ?? `n${i}`} className="flex items-center gap-2">
              {def.grouped && (
                <input value={it.group_name} placeholder="Group" maxLength={60} aria-label="Group"
                  onChange={(e) => setItems((p) => p.map((x, k) => (k === i ? { ...x, group_name: e.target.value } : x)))}
                  className="input-field !w-36 !py-1.5 text-xs" />
              )}
              <input value={it.label} maxLength={120} aria-label="Item"
                onChange={(e) => setItems((p) => p.map((x, k) => (k === i ? { ...x, label: e.target.value } : x)))}
                className="input-field !py-1.5 text-sm flex-1" />
              <button type="button" onClick={() => move(i, -1)} className="text-on-surface-muted hover:text-on-surface" aria-label="Move up"><span className="material-symbols-outlined text-[18px]">arrow_upward</span></button>
              <button type="button" onClick={() => move(i, 1)} className="text-on-surface-muted hover:text-on-surface" aria-label="Move down"><span className="material-symbols-outlined text-[18px]">arrow_downward</span></button>
              <button type="button" onClick={() => setItems((p) => p.filter((_, k) => k !== i))} className="text-red-600" aria-label="Remove"><span className="material-symbols-outlined text-[18px]">delete</span></button>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setItems((p) => [...p, { label: '', group_name: def.grouped && p.length ? p[p.length - 1].group_name : '' }])} className="btn-secondary text-xs">Add item</button>
          {active === 'handover' && <button type="button" onClick={copyArrival} className="btn-secondary text-xs">Copy the arrival list</button>}
          <span className="flex-1" />
          <button type="button" onClick={() => load()} className="btn-secondary text-xs">Undo changes</button>
          <button type="button" disabled={saving} onClick={saveList} className="btn-primary text-xs">Save {def.title.toLowerCase()}</button>
        </div>
        <p className="text-[11px] text-on-surface-muted">Changes apply to new checks. Job cards already checked keep what was ticked at the time.</p>
      </div>
    </div>
  );
}

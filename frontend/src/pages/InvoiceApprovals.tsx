// Invoice Approvals: after the post-inspection, an admin, manager or accountant looks at the checklist
// and approves the car for invoicing, or sends it back with what to fix. No bill can be made before.
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import { showToast } from '../components/shared/Toast';
import { useAuth } from '../context/AuthContext';
import { canOpen } from '../utils/permissions';

interface Issue { label: string; answer: string; note: string | null }
interface Approval { approved_at: string | null; approved_by: string | null; note: string | null; returned_at: string | null; returned_by: string | null; returned_note: string | null }
interface Row {
  id: number; job_no: string; reg_no: string | null; car_name: string | null; owner_name: string | null; status: string;
  value: number; public_token: string | null; post_done_at: string | null; post_ready: boolean;
  issues: Issue[]; new_damage: Issue[]; waived: boolean; approval: Approval;
}
interface Data { waiting: Row[]; approved: Row[]; sent_back: Row[] }

const rs = (v: number) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`;
const when = (s: string | null) => (s ? new Date(s).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const ANSWER: Record<string, string> = { damaged: 'Issue', missing: 'Missing' };

export default function InvoiceApprovals() {
  const { user } = useAuth();
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | null>(null);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const canOpenJobs = canOpen(user, '/job-cards') && user?.role !== 'accountant';

  const load = useCallback(() => api.get('/vehicle-checks/invoice-approvals')
    .then((r) => { setData(r.data); setError(''); })
    .catch((e) => setError(e.response?.data?.error || 'Could not load the list')), []);
  useEffect(() => { load(); }, [load]);

  const act = async (row: Row, action: 'approve' | 'send_back') => {
    const note = (notes[row.id] || '').trim();
    if (action === 'send_back' && note.length < 3) { showToast('Write what has to be fixed in the note box', 'warning'); return; }
    setBusy(row.id);
    try {
      const r = await api.post(`/vehicle-checks/job/${row.id}/invoice-approval`, { action, note });
      showToast(`${row.reg_no || row.job_no}: ${r.data.message}`, 'success');
      setNotes((n) => ({ ...n, [row.id]: '' }));
      await load();
    } catch (e) {
      const err = e as { response?: { data?: { error?: string } } };
      showToast(err.response?.data?.error || 'Could not save', 'error');
    } finally { setBusy(null); }
  };

  const reportLink = (row: Row) => (row.public_token ? `/inspection/${row.public_token}/post` : null);

  const card = (row: Row, mode: 'waiting' | 'approved' | 'sent_back') => {
    const link = reportLink(row);
    const newDamage = new Set(row.new_damage.map((d) => d.label));
    return (
      <div key={row.id} className="glass-card-solid p-4 space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <div className="mr-auto">
            <p className="font-extrabold text-on-surface text-lg leading-tight">{row.reg_no || '—'} <span className="font-semibold text-on-surface-variant text-sm">{row.car_name}</span></p>
            <p className="text-xs text-on-surface-muted">
              {canOpenJobs ? <Link to={`/job-cards/${row.id}`} className="text-primary font-bold hover:underline">{row.job_no}</Link> : <span className="font-bold">{row.job_no}</span>}
              {' · '}{row.owner_name}{' · '}job value {rs(row.value)}
              {row.post_done_at && <> · post-inspection {when(row.post_done_at)}</>}
            </p>
          </div>
          {link && (
            <a href={link} target="_blank" rel="noreferrer" className="btn-secondary text-sm flex items-center gap-1">
              <span className="material-symbols-outlined text-base">fact_check</span>View checklist &amp; photos
            </a>
          )}
        </div>

        {row.waived && <p className="text-xs font-semibold text-amber-700">Vehicle checks were skipped for this job by the admin.</p>}
        {row.issues.length > 0 ? (
          <ul className="text-sm space-y-1">
            {row.issues.map((i) => (
              <li key={i.label} className="flex flex-wrap gap-x-2">
                <span className={`font-bold ${newDamage.has(i.label) ? 'text-red-600' : 'text-amber-700'}`}>{ANSWER[i.answer] || i.answer}{newDamage.has(i.label) ? ' (new, not there at arrival)' : ''}:</span>
                <span className="text-on-surface">{i.label}</span>
                {i.note && <span className="text-on-surface-variant">— {i.note}</span>}
              </li>
            ))}
          </ul>
        ) : !row.waived && <p className="text-sm text-emerald-700 font-semibold">All post-inspection items OK.</p>}

        {mode === 'approved' && (
          <p className="text-sm text-emerald-700"><b>Approved</b> by {row.approval.approved_by} on {when(row.approval.approved_at)}{row.approval.note ? ` — ${row.approval.note}` : ''}. Waiting for the bill.</p>
        )}
        {mode === 'sent_back' && (
          <p className="text-sm text-red-700"><b>Sent back</b> by {row.approval.returned_by} on {when(row.approval.returned_at)}: {row.approval.returned_note}. The workshop must fix it and save the post-inspection again.</p>
        )}

        {mode !== 'sent_back' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input className="input-field flex-1 min-w-[200px] py-1.5 text-sm" placeholder={mode === 'waiting' ? 'Note (needed to send back)' : 'What has to be fixed'}
              value={notes[row.id] || ''} onChange={(e) => setNotes((n) => ({ ...n, [row.id]: e.target.value }))} aria-label="Note" />
            {mode === 'waiting' && (
              <button type="button" disabled={busy === row.id} onClick={() => act(row, 'approve')}
                className="px-4 py-2 rounded-lg text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 disabled:opacity-50">
                <span className="material-symbols-outlined text-base">task_alt</span>Approve for invoicing
              </button>
            )}
            <button type="button" disabled={busy === row.id} onClick={() => act(row, 'send_back')}
              className="px-4 py-2 rounded-lg text-sm font-bold border border-red-300 text-red-700 hover:bg-red-50 flex items-center gap-1 disabled:opacity-50">
              <span className="material-symbols-outlined text-base">undo</span>Send back
            </button>
          </div>
        )}
      </div>
    );
  };

  const section = (title: string, sub: string, rows: Row[], mode: 'waiting' | 'approved' | 'sent_back') => (
    <section className="space-y-3">
      <div>
        <h2 className="font-bold text-on-surface">{title} <span className="text-on-surface-muted font-normal">({rows.length})</span></h2>
        <p className="text-xs text-on-surface-muted">{sub}</p>
      </div>
      {rows.length ? rows.map((r) => card(r, mode)) : <p className="text-sm text-on-surface-muted glass-card-solid p-4">None.</p>}
    </section>
  );

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1100px] mx-auto space-y-6">
      <header>
        <h1 className="text-2xl font-extrabold text-on-surface font-headline">Invoice Approvals</h1>
        <p className="text-sm text-on-surface-variant">After the post-inspection, check the checklist and photos, then approve the car for invoicing. No bill can be made before approval.</p>
      </header>
      {error && <div className="glass-card-solid p-4 text-sm text-red-600">{error}</div>}
      {!data && !error && <div className="flex justify-center py-20"><div className="w-9 h-9 border-4 border-primary border-t-transparent rounded-full animate-spin" /></div>}
      {data && (
        <>
          {section('Waiting for approval', 'Post-inspection is done. Look at the checklist, then approve or send back.', data.waiting, 'waiting')}
          {section('Sent back to the workshop', 'Comes back here when the post-inspection is saved again.', data.sent_back, 'sent_back')}
          {section('Approved, not billed yet', 'These can be invoiced now. Send back if something is wrong.', data.approved, 'approved')}
        </>
      )}
    </AnimatedPage>
  );
}

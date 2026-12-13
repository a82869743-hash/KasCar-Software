import { useCallback, useEffect, useState } from 'react';
import api from '../api/axios';
import AnimatedPage from '../components/shared/AnimatedPage';
import Modal from '../components/shared/Modal';
import { showToast } from '../components/shared/Toast';
import { useAuth } from '../context/AuthContext';
import { can } from '../utils/permissions';
import { offerMessage, type Offer } from '../utils/offers';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tab = 'overview' | 'inbox' | 'campaigns' | 'jobs' | 'settings';

const errMsg = (e: any) => e?.response?.data?.error || e?.message || 'Something went wrong';
const fmt = (ts?: string | null) => {
  if (!ts) return '—';
  const d = new Date(String(ts).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

const STATUS_TEXT: Record<string, { label: string; cls: string }> = {
  connected: { label: 'Connected', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  qr: { label: 'Scan the QR code', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  connecting: { label: 'Connecting…', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  restricted: { label: 'Restricted by WhatsApp', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  logged_out: { label: 'Logged out', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
  disconnected: { label: 'Not connected', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
};

export default function WhatsApp() {
  const { user } = useAuth();
  const manage = can(user, 'perm_settings');
  // ?tab=campaigns opens that tab (the Offers page links here to make a campaign)
  const [tab, setTab] = useState<Tab>(() => (manage && new URLSearchParams(window.location.search).get('tab') === 'campaigns' ? 'campaigns' : manage ? 'overview' : 'inbox'));
  const [status, setStatus] = useState<any>(null);

  const loadStatus = useCallback(async () => {
    try {
      const r = await api.get('/automation/status');
      setStatus(r.data);
    } catch (e) {
      setStatus({ agent: false, error: errMsg(e) });
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(loadStatus, 0); // first load
    return () => clearTimeout(t);
  }, [loadStatus]);

  // poll faster while a QR code is on screen
  const linking = status?.whatsapp?.status === 'qr' || status?.whatsapp?.status === 'connecting';
  useEffect(() => {
    const t = setInterval(loadStatus, linking ? 3000 : 15000);
    return () => clearInterval(t);
  }, [loadStatus, linking]);

  const tabs: { key: Tab; label: string; icon: string; show: boolean; badge?: number }[] = [
    { key: 'overview', label: 'Connection', icon: 'qr_code_2', show: manage },
    { key: 'inbox', label: 'Inbox', icon: 'forum', show: true, badge: status?.needs_attention },
    { key: 'campaigns', label: 'Campaigns', icon: 'campaign', show: manage },
    { key: 'jobs', label: 'Job card messages', icon: 'directions_car', show: manage },
    { key: 'settings', label: 'AI & business info', icon: 'psychology', show: manage },
  ];

  const wa = status?.whatsapp;
  const st = STATUS_TEXT[wa?.status] || STATUS_TEXT.disconnected;

  return (
    <AnimatedPage className="pt-[88px] sm:pt-6 px-4 sm:px-8 pb-12 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-on-surface flex items-center gap-2">
            <span className="material-symbols-outlined text-primary">chat</span>
            WhatsApp
          </h1>
          <p className="text-sm text-on-surface-variant mt-1">
            Job card updates, AI replies and campaigns from your own WhatsApp number.
          </p>
        </div>
        {status?.agent && (
          <span className={`text-xs font-bold px-3 py-1.5 rounded-full border ${st.cls}`}>
            {st.label}{wa?.me?.phone ? ` · +91 ${wa.me.phone}` : ''}
          </span>
        )}
      </div>

      {status && !status.agent && (
        <div className="mb-6 p-4 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-sm">
          <p className="font-bold mb-1">The WhatsApp agent is not reachable</p>
          <p>{status.error}</p>
          <p className="mt-2 text-xs">
            Set <code>AUTOMATION_SECRET</code> in <code>backend/.env</code>, then start the agent on the server:
            <code className="ml-1">cd whatsapp-agent &amp;&amp; npm install &amp;&amp; pm2 start ecosystem.config.cjs</code>
          </p>
        </div>
      )}

      <div className="flex gap-1 mb-6 overflow-x-auto border-b border-black/5 dark:border-white/10">
        {tabs.filter(t => t.show).map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`flex items-center gap-2 px-4 py-2.5 text-sm font-semibold whitespace-nowrap border-b-2 -mb-px transition-colors ${
              tab === t.key ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}>
            <span className="material-symbols-outlined text-[18px]">{t.icon}</span>
            {t.label}
            {!!t.badge && <span className="ml-1 text-[10px] font-bold bg-rose-500 text-white rounded-full px-1.5 py-0.5">{t.badge}</span>}
          </button>
        ))}
      </div>

      {tab === 'overview' && <Overview status={status} reload={loadStatus} />}
      {tab === 'inbox' && <Inbox onChange={loadStatus} />}
      {tab === 'campaigns' && <Campaigns status={status} />}
      {tab === 'jobs' && <JobMessages />}
      {tab === 'settings' && <AiSettings status={status} onSaved={loadStatus} />}
    </AnimatedPage>
  );
}

/* ───────────────────────── Connection ───────────────────────── */
function Overview({ status, reload }: { status: any; reload: () => void }) {
  const [busy, setBusy] = useState('');
  const [alerts, setAlerts] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const wa = status?.whatsapp;

  const loadLists = useCallback(() => {
    api.get('/automation/alerts').then(r => setAlerts(r.data || [])).catch(() => {});
    api.get('/automation/events').then(r => setEvents(r.data || [])).catch(() => {});
  }, []);
  useEffect(() => { if (status?.agent) loadLists(); }, [status?.agent, loadLists]);

  const act = async (path: string, confirmText?: string) => {
    if (confirmText && !window.confirm(confirmText)) return;
    setBusy(path);
    try {
      await api.post(`/automation/${path}`);
      await reload();
    } catch (e) {
      showToast(errMsg(e), 'error');
    } finally {
      setBusy('');
    }
  };
  const toggle = async (key: string, value: boolean) => {
    try {
      await api.put('/automation/settings', { [key]: value });
      showToast('Saved', 'success');
      reload();
    } catch (e) { showToast(errMsg(e), 'error'); }
  };
  const readAll = async () => { await api.post('/automation/alerts/read', {}); loadLists(); reload(); };

  if (!status?.agent) return null;
  const risk = status.ban_risk || {};
  const sw = status.switches || {};

  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <div className="glass-card-solid p-6 lg:col-span-1">
        <h2 className="font-bold text-on-surface mb-4">Link your WhatsApp</h2>
        {wa?.status === 'qr' && wa.qr ? (
          <div className="text-center">
            <img src={wa.qr} alt="WhatsApp QR code" className="mx-auto w-64 h-64 rounded-lg border border-black/10" />
            <p className="text-xs text-on-surface-variant mt-3">
              On the garage phone: WhatsApp → Settings → Linked devices → Link a device, then scan this code.
            </p>
          </div>
        ) : wa?.status === 'connected' || wa?.status === 'restricted' ? (
          <div className="text-sm space-y-2">
            <p className="flex items-center gap-2 text-emerald-700 font-semibold">
              <span className="material-symbols-outlined">check_circle</span> Linked as +91 {wa.me?.phone}
            </p>
            {wa.restriction && (
              <p className="text-rose-700 text-xs">WhatsApp limits new chats until {fmt(wa.restriction.until)}. Replies still work; campaigns wait.</p>
            )}
          </div>
        ) : (
          <p className="text-sm text-on-surface-variant">
            Press <b>Connect</b> to show a QR code. Use the garage's WhatsApp number. Keep that phone online with internet.
          </p>
        )}
        <div className="flex flex-wrap gap-2 mt-5">
          {!['connected', 'restricted', 'qr', 'connecting'].includes(wa?.status) && (
            <button className="btn-primary" disabled={!!busy} onClick={() => act('connect')}>
              {busy === 'connect' ? 'Starting…' : 'Connect'}
            </button>
          )}
          {['connected', 'restricted', 'qr', 'connecting'].includes(wa?.status) && (
            <button className="btn-secondary" disabled={!!busy} onClick={() => act('disconnect')}>Pause</button>
          )}
          {['connected', 'restricted'].includes(wa?.status) && (
            <button className="btn-secondary text-rose-600" disabled={!!busy}
              onClick={() => act('logout', 'Unlink this WhatsApp number? You will need to scan the QR code again. Frequent re-linking is a ban risk.')}>
              Unlink
            </button>
          )}
        </div>
        {wa?.last_error && wa.status !== 'connected' && <p className="text-[11px] text-on-surface-muted mt-3">Last error: {wa.last_error}</p>}
      </div>

      <div className="glass-card-solid p-6 lg:col-span-2">
        <h2 className="font-bold text-on-surface mb-4">What the agent does</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <Switch label="AI replies to customers" hint="Answers chats from customers and enquiries. Waits first so staff can reply."
            checked={!!sw.ai_replies_enabled} onChange={v => toggle('ai_replies_enabled', v)} />
          <Switch label="Reply to new numbers" hint="Unknown numbers asking about the garage become leads."
            checked={sw.reply_to_unknown_numbers !== false} onChange={v => toggle('reply_to_unknown_numbers', v)} />
          <Switch label="AI follow-ups to leads" hint="Gently follows up silent leads (max 3). Leave off for the first week."
            checked={!!sw.outreach_enabled} onChange={v => toggle('outreach_enabled', v)} />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-5">
          <Stat label="Replies received today" value={status.today?.replies_received ?? 0} />
          <Stat label="AI replies today" value={status.today?.ai_replies ?? 0} />
          <Stat label="Messages waiting" value={status.outbox?.pending ?? 0} />
          <Stat label="Campaign messages scheduled" value={status.campaign_pending ?? 0} />
        </div>
        <div className="mt-5 flex flex-wrap gap-2 text-xs">
          <span className={`px-2.5 py-1 rounded-full border ${risk.risk === 'low' || !risk.risk ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-rose-50 text-rose-700 border-rose-200'}`}>
            Ban risk: {risk.risk || 'low'}
          </span>
          <span className={`px-2.5 py-1 rounded-full border ${status.groq_configured ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-amber-50 text-amber-700 border-amber-200'}`}>
            AI (Groq): {status.groq_configured ? 'ready' : 'key not set — AI replies use simple rules, campaigns wait'}
          </span>
          {status.queue?.bulk_paused_reason && (
            <span className="px-2.5 py-1 rounded-full border bg-slate-100 text-slate-600 border-slate-200">Campaigns waiting: {status.queue.bulk_paused_reason}</span>
          )}
        </div>
        {!!risk.warnings?.length && (
          <ul className="mt-3 text-xs text-rose-700 list-disc pl-5">{risk.warnings.map((w: any) => <li key={w.id}>{w.text}</li>)}</ul>
        )}
      </div>

      <div className="glass-card-solid p-6 lg:col-span-2">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-bold text-on-surface">Alerts</h2>
          {alerts.some(a => !a.is_read) && <button className="text-xs font-semibold text-primary" onClick={readAll}>Mark all read</button>}
        </div>
        {alerts.length === 0 ? <p className="text-sm text-on-surface-muted">No alerts.</p> : (
          <ul className="divide-y divide-black/5 dark:divide-white/10 max-h-80 overflow-y-auto">
            {alerts.map(a => (
              <li key={a.id} className={`py-2.5 text-sm ${a.is_read ? 'opacity-60' : ''}`}>
                <p className="font-semibold text-on-surface">{a.title}</p>
                {a.body && <p className="text-xs text-on-surface-variant mt-0.5">{a.body}</p>}
                <p className="text-[10px] text-on-surface-muted mt-0.5">{fmt(a.created_at)}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="glass-card-solid p-6">
        <h2 className="font-bold text-on-surface mb-3">Activity log</h2>
        <ul className="space-y-2 max-h-80 overflow-y-auto text-xs">
          {events.slice(0, 40).map(e => (
            <li key={e.id} className={e.level === 'error' ? 'text-rose-700' : e.level === 'warn' ? 'text-amber-700' : 'text-on-surface-variant'}>
              <span className="text-on-surface-muted">{fmt(e.created_at)}</span> · {e.message}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Switch({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-start gap-3 p-3 rounded-lg border border-black/5 dark:border-white/10 cursor-pointer">
      <input type="checkbox" className="mt-1 w-4 h-4 accent-primary" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-semibold text-on-surface">{label}</span>
        <span className="block text-xs text-on-surface-variant">{hint}</span>
      </span>
    </label>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="p-3 rounded-lg bg-surface-hover">
      <p className="text-[10px] uppercase tracking-widest text-on-surface-muted">{label}</p>
      <p className="text-xl font-bold text-on-surface mt-1">{value}</p>
    </div>
  );
}

/* ───────────────────────── Inbox ───────────────────────── */
function Inbox({ onChange }: { onChange: () => void }) {
  const [filter, setFilter] = useState<'needs_attention' | 'all'>('needs_attention');
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [chat, setChat] = useState<{ phone: string; name: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await api.get('/automation/inbox', { params: filter === 'all' ? {} : { status: filter } });
      setRows(r.data || []);
    } catch (e) { showToast(errMsg(e), 'error'); } finally { setLoading(false); }
  }, [filter]);
  useEffect(() => { load(); }, [load]);

  const done = async (id: number) => {
    await api.post(`/automation/inbox/${id}/done`);
    load(); onChange();
  };

  return (
    <div className="glass-card-solid">
      <div className="flex items-center gap-2 p-4 border-b border-black/5 dark:border-white/10">
        {(['needs_attention', 'all'] as const).map(f => (
          <button key={f} onClick={() => setFilter(f)}
            className={`text-xs font-bold px-3 py-1.5 rounded-full ${filter === f ? 'bg-primary text-white' : 'bg-surface-hover text-on-surface-variant'}`}>
            {f === 'needs_attention' ? 'Needs a reply' : 'All messages'}
          </button>
        ))}
        <button className="ml-auto text-xs font-semibold text-primary" onClick={load}>Refresh</button>
      </div>
      {loading ? <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p> : rows.length === 0 ? (
        <p className="p-8 text-center text-sm text-on-surface-muted">{filter === 'needs_attention' ? 'Nothing waiting for a reply.' : 'No messages yet.'}</p>
      ) : (
        <ul className="divide-y divide-black/5 dark:divide-white/10">
          {rows.map(r => (
            <li key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-start gap-3">
              <div className="flex-1 min-w-0">
                <p className="text-sm font-semibold text-on-surface">
                  {r.display_name || r.name || 'Unknown'} <span className="text-on-surface-muted font-normal">· {r.phone}</span>
                  {r.audience && <span className="ml-2 text-[10px] uppercase tracking-wider text-on-surface-muted">{r.audience}</span>}
                </p>
                <p className="text-sm text-on-surface mt-1 whitespace-pre-wrap">{r.text}</p>
                {r.auto_reply && <p className="text-xs text-emerald-700 mt-1 whitespace-pre-wrap">AI replied: {r.auto_reply}</p>}
                <p className="text-[10px] text-on-surface-muted mt-1">{fmt(r.created_at)} · {r.auto_action || r.status}</p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button className="btn-secondary text-xs" onClick={() => setChat({ phone: r.phone, name: r.display_name || r.name || r.phone })}>Reply</button>
                {r.status === 'needs_attention' && <button className="btn-secondary text-xs" onClick={() => done(r.id)}>Done</button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {chat && <ReplyModal phone={chat.phone} name={chat.name} onClose={() => { setChat(null); load(); onChange(); }} />}
    </div>
  );
}

function ReplyModal({ phone, name, onClose }: { phone: string; name: string; onClose: () => void }) {
  const [messages, setMessages] = useState<any[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  useEffect(() => {
    api.get('/automation/conversations').then(async r => {
      const conv = (r.data || []).find((c: any) => c.phone === phone);
      if (conv) setMessages((await api.get(`/automation/conversations/${conv.id}/messages`)).data || []);
    }).catch(() => {});
  }, [phone]);

  const send = async () => {
    if (!text.trim()) return;
    setSending(true);
    try {
      await api.post('/automation/inbox/reply', { phone, text });
      showToast('Sent. The AI stays quiet in this chat for a while.', 'success');
      onClose();
    } catch (e) { showToast(errMsg(e), 'error'); } finally { setSending(false); }
  };

  return (
    <Modal title={`Reply to ${name}`} onClose={onClose} maxWidth="max-w-xl">
      <div className="max-h-80 overflow-y-auto space-y-2 mb-4 p-2 rounded-lg bg-surface-hover">
        {messages.length === 0 && <p className="text-xs text-on-surface-muted text-center py-4">No earlier messages.</p>}
        {messages.map(m => (
          <div key={m.id} className={`flex ${m.direction === 'out' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[80%] text-sm px-3 py-2 rounded-xl whitespace-pre-wrap ${m.direction === 'out' ? 'bg-primary/10 text-on-surface' : 'bg-white dark:bg-white/10 text-on-surface'}`}>
              {m.body}
              <p className="text-[9px] text-on-surface-muted mt-1">{m.sender} · {fmt(m.created_at)}</p>
            </div>
          </div>
        ))}
      </div>
      <textarea className="input-field w-full h-24" value={text} onChange={e => setText(e.target.value)} placeholder="Type your reply…" />
      <div className="flex justify-end gap-2 mt-3">
        <button className="btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn-primary" disabled={sending || !text.trim()} onClick={send}>{sending ? 'Sending…' : 'Send'}</button>
      </div>
    </Modal>
  );
}

/* ───────────────────────── Campaigns ───────────────────────── */
const AUDIENCES = [
  { type: 'all', label: 'All customers', needsDays: false },
  { type: 'visited', label: 'Visited in the last … days', needsDays: true, defaultDays: 90 },
  { type: 'lapsed', label: 'Not visited for … days', needsDays: true, defaultDays: 180 },
  { type: 'service', label: 'Had a service (keyword)', needsDays: false },
  { type: 'warranty_expiring', label: 'Warranty ending in the next … days', needsDays: true, defaultDays: 30 },
  { type: 'maintenance_due', label: 'Maintenance due in the next … days', needsDays: true, defaultDays: 14 },
  { type: 'leads', label: 'Open enquiries (Leads page)', needsDays: false },
  { type: 'manual', label: 'Paste numbers', needsDays: false },
];

/** A campaign started from the Offers page: name and message waiting in sessionStorage. */
function takeDraft(): { name: string; message: string } | null {
  try {
    const raw = sessionStorage.getItem('campaign_draft');
    if (!raw) return null;
    sessionStorage.removeItem('campaign_draft');
    return JSON.parse(raw);
  } catch { return null; }
}

function Campaigns({ status }: { status: any }) {
  const [list, setList] = useState<any[]>([]);
  const [draft] = useState(takeDraft);
  const [creating, setCreating] = useState(!!draft);
  const [progress, setProgress] = useState<any | null>(null);

  const load = useCallback(() => {
    api.get('/automation/campaigns').then(r => setList(r.data || [])).catch(e => showToast(errMsg(e), 'error'));
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (id: number, what: 'pause' | 'resume' | 'cancel') => {
    if (what === 'cancel' && !window.confirm('Cancel this campaign? Messages not sent yet will not go out.')) return;
    try {
      const r = await api.post(`/automation/campaigns/${id}/${what}`);
      if (what === 'resume' && r.data?.last_send) showToast(`Resumed: spread until ${fmt(r.data.last_send)}`, 'success');
      load();
    } catch (e) { showToast(errMsg(e), 'error'); }
  };
  const openProgress = async (c: any) => {
    const r = await api.get(`/automation/campaigns/${c.id}/progress`);
    setProgress({ campaign: c, rows: r.data || [] });
  };

  return (
    <div className="space-y-6">
      <div className="p-4 rounded-xl border border-black/5 dark:border-white/10 bg-surface-hover text-xs text-on-surface-variant leading-relaxed">
        <b className="text-on-surface">How campaigns are sent safely:</b> never as a blast. Each person gets their own time,
        spread over at least 7 working days, at most 10 campaign messages a day and 4 an hour, at random times inside working hours.
        The AI rewrites the message for every person (same prices, dates and keywords, different words) and gives it a different look:
        a bold headline, bullet points, emoji lines, a question first, spaced lines or one line, never the same look for the last few people.
        It also adds "Reply STOP…". People who said stop are skipped. A campaign with very few replies pauses itself.
        {!status?.groq_configured && <span className="block mt-1 text-amber-700 font-semibold">The Groq key is not set yet, so campaigns are saved and scheduled but wait until it is added.</span>}
      </div>

      <div className="flex justify-between items-center">
        <h2 className="font-bold text-on-surface">Campaigns</h2>
        <button className="btn-primary" onClick={() => setCreating(true)}>New campaign</button>
      </div>

      <div className="glass-card-solid overflow-x-auto">
        {list.length === 0 ? <p className="p-8 text-center text-sm text-on-surface-muted">No campaigns yet.</p> : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-widest text-on-surface-muted border-b border-black/5 dark:border-white/10">
                <th className="p-3">Campaign</th><th className="p-3">Audience</th><th className="p-3">Status</th>
                <th className="p-3 text-right">People</th><th className="p-3 text-right">Sent</th><th className="p-3 text-right">Replied</th>
                <th className="p-3">Next send</th><th className="p-3">Ends</th><th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {list.map(c => (
                <tr key={c.id} className="border-b border-black/5 dark:border-white/5">
                  <td className="p-3"><p className="font-semibold text-on-surface">{c.name}</p><p className="text-xs text-on-surface-muted line-clamp-1 max-w-xs">{c.message}</p></td>
                  <td className="p-3 text-xs">{c.audience}</td>
                  <td className="p-3"><span className="text-xs font-bold capitalize">{c.status}</span></td>
                  <td className="p-3 text-right">{c.recipients}</td>
                  <td className="p-3 text-right">{c.sent_count}{Number(c.failed_count) ? <span className="text-rose-600"> · {c.failed_count} failed</span> : null}</td>
                  <td className="p-3 text-right">{c.replied_count}</td>
                  <td className="p-3 text-xs">{fmt(c.next_send)}</td>
                  <td className="p-3 text-xs">{fmt(c.last_send)}</td>
                  <td className="p-3 whitespace-nowrap text-right">
                    <button className="text-xs font-semibold text-primary mr-3" onClick={() => openProgress(c)}>Details</button>
                    {c.status === 'running' && <button className="text-xs font-semibold mr-3" onClick={() => act(c.id, 'pause')}>Pause</button>}
                    {c.status === 'paused' && <button className="text-xs font-semibold mr-3" onClick={() => act(c.id, 'resume')}>Resume</button>}
                    {['running', 'paused'].includes(c.status) && <button className="text-xs font-semibold text-rose-600" onClick={() => act(c.id, 'cancel')}>Cancel</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {creating && <NewCampaign draft={draft} onClose={() => setCreating(false)} onCreated={() => { setCreating(false); load(); }} />}
      {progress && (
        <Modal title={progress.campaign.name} onClose={() => setProgress(null)} maxWidth="max-w-3xl">
          <div className="max-h-[60vh] overflow-y-auto">
            <table className="w-full text-xs">
              <thead><tr className="text-left text-on-surface-muted"><th className="p-2">Phone</th><th className="p-2">Name</th><th className="p-2">Status</th><th className="p-2">Send after</th><th className="p-2">Sent</th><th className="p-2">Look</th><th className="p-2">Note</th></tr></thead>
              <tbody>
                {progress.rows.map((r: any, i: number) => (
                  <tr key={i} className="border-t border-black/5 dark:border-white/5">
                    <td className="p-2">{r.phone}</td><td className="p-2">{r.name || '—'}</td><td className="p-2 capitalize">{r.status}</td>
                    <td className="p-2">{fmt(r.not_before)}</td><td className="p-2">{fmt(r.sent_at)}</td><td className="p-2">{r.layout ? r.layout.replace(/_/g, ' ') : '—'}</td><td className="p-2 text-on-surface-muted">{r.error || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}
    </div>
  );
}

function NewCampaign({ draft, onClose, onCreated }: { draft?: { name: string; message: string } | null; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState(draft?.name || '');
  const [message, setMessage] = useState(draft ? `Hi {name},\n${draft.message}` : 'Hi {name}, ');
  const [offers, setOffers] = useState<Offer[]>([]);
  useEffect(() => { api.get('/offers?status=active').then(r => setOffers(r.data || [])).catch(() => {}); }, []);
  const [aType, setAType] = useState('all');
  const [aDays, setADays] = useState<number | ''>('');
  const [keyword, setKeyword] = useState('');
  const [numbers, setNumbers] = useState('');
  const [preview, setPreview] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [looks, setLooks] = useState<{ layout: string; text: string }[] | null>(null);
  const def = AUDIENCES.find(a => a.type === aType)!;

  const audience = () => ({
    type: aType,
    days: aDays === '' ? (def.needsDays ? def.defaultDays : undefined) : aDays,
    keyword: aType === 'service' ? keyword : undefined,
    numbers: aType === 'manual' ? numbers : undefined,
  });

  const runPreview = async () => {
    try {
      setPreview((await api.post('/automation/campaigns/preview', { audience: audience() })).data);
    } catch (e) { showToast(errMsg(e), 'error'); setPreview(null); }
  };
  useEffect(() => { setPreview(null); }, [aType, aDays, keyword, numbers]);

  const showLooks = async () => {
    try { setLooks((await api.post('/automation/campaigns/looks', { message })).data); } catch (e) { showToast(errMsg(e), 'error'); }
  };

  const create = async () => {
    if (!name.trim() || message.trim().length < 10) return showToast('Add a name and a message', 'error');
    if (!preview) return showToast('Press "Check audience" first', 'error');
    if (!window.confirm(`Schedule "${name}" for ${preview.count} people? It is spread over at least a week.`)) return;
    setSaving(true);
    try {
      const r = await api.post('/automation/campaigns', { name, message, audience: audience() });
      showToast(`Scheduled ${r.data.queued} messages from ${fmt(r.data.first_send)} to ${fmt(r.data.last_send)}`, 'success');
      onCreated();
    } catch (e) { showToast(errMsg(e), 'error'); } finally { setSaving(false); }
  };

  return (
    <Modal title="New campaign" onClose={onClose} maxWidth="max-w-2xl">
      <div className="space-y-4">
        <div>
          <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">Campaign name (staff only)</label>
          <input className="input-field w-full" value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Monsoon check-up offer" />
        </div>
        <div>
          <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">Message</label>
          <textarea className="input-field w-full h-28" value={message} onChange={e => setMessage(e.target.value)} maxLength={1500} />
          <p className="text-[11px] text-on-surface-muted mt-1">
            {'{name}'} becomes the customer's first name. Prices, dates and CAPITAL words (like SLOT) are kept exactly; the AI only changes the wording.
            No links in campaign messages to new people is safest.
          </p>
          <div className="flex flex-wrap items-center gap-3 mt-1">
            <button type="button" className="text-xs font-semibold text-primary" onClick={showLooks}>Example looks</button>
            {offers.length > 0 && (
              <select className="input-field text-xs py-1 max-w-[220px]" value="" onChange={e => {
                const o = offers.find(x => String(x.id) === e.target.value);
                if (o) setMessage(m => `${m.trimEnd()}\n\n${offerMessage(o)}`.slice(0, 1500));
              }}>
                <option value="">Add an offer to the message…</option>
                {offers.map(o => <option key={o.id} value={o.id}>{o.title}</option>)}
              </select>
            )}
          </div>
          {looks && (
            <div className="mt-2 grid sm:grid-cols-2 gap-2 max-h-72 overflow-y-auto">
              {looks.map(l => (
                <div key={l.layout} className="p-2.5 rounded-lg bg-[#e7f6e9] dark:bg-emerald-900/30 text-[12px] text-slate-800 dark:text-slate-100">
                  <p className="text-[9px] uppercase tracking-widest text-emerald-700 dark:text-emerald-300 mb-1">{l.layout.replace(/_/g, ' ')}</p>
                  <WaText text={l.text} />
                </div>
              ))}
              <p className="sm:col-span-2 text-[11px] text-on-surface-muted">Each person gets one of these looks. The AI also changes the words for each person; prices, dates and CAPITAL words stay exactly.</p>
            </div>
          )}
        </div>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">Who gets it</label>
            <select className="input-field w-full" value={aType} onChange={e => { setAType(e.target.value); setADays(''); }}>
              {AUDIENCES.map(a => <option key={a.type} value={a.type}>{a.label}</option>)}
            </select>
          </div>
          {(def.needsDays || aType === 'service') && (
            <div>
              <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">Days{aType === 'service' ? ' (optional: only last … days)' : ''}</label>
              <input type="number" min={1} className="input-field w-full" value={aDays}
                placeholder={def.needsDays ? String(def.defaultDays) : 'any time'} onChange={e => setADays(e.target.value === '' ? '' : Number(e.target.value))} />
            </div>
          )}
        </div>
        {aType === 'service' && (
          <input className="input-field w-full" value={keyword} onChange={e => setKeyword(e.target.value)} placeholder="Service keyword, e.g. ceramic, PPF, AC service" />
        )}
        {aType === 'manual' && (
          <textarea className="input-field w-full h-28" value={numbers} onChange={e => setNumbers(e.target.value)} placeholder={'One per line:\n9876543210, Amit\n9898989898'} />
        )}
        <div className="flex items-center gap-3">
          <button className="btn-secondary" onClick={runPreview}>Check audience</button>
          {preview && (
            <span className="text-sm text-on-surface">
              <b>{preview.count}</b> people{preview.invalid ? <span className="text-on-surface-muted"> ({preview.invalid} invalid numbers skipped)</span> : null}
            </span>
          )}
        </div>
        {preview?.sample?.length > 0 && (
          <p className="text-xs text-on-surface-muted">e.g. {preview.sample.slice(0, 6).map((s: any) => s.name || s.phone).join(', ')}{preview.count > 6 ? '…' : ''}</p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={saving || !preview?.count} onClick={create}>{saving ? 'Scheduling…' : 'Schedule campaign'}</button>
        </div>
      </div>
    </Modal>
  );
}

/* ───────────────────────── Job card messages ───────────────────────── */
const PLACEHOLDERS = ['{name}', '{car}', '{reg_no}', '{job_no}', '{work}', '{garage}', '{garage_phone}', '{tracking_link}', '{report_link}', '{amount}', '{amount_text}', '{delivery_date}', '{review_text}'];

function JobMessages() {
  const [data, setData] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<Record<string, string>>({});
  const [log, setLog] = useState<any[]>([]);

  const load = useCallback(() => {
    api.get('/automation/job-messages').then(r => setData(r.data)).catch(e => showToast(errMsg(e), 'error'));
    api.get('/automation/job-messages/log').then(r => setLog(r.data?.data || [])).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const setEvent = (key: string, patch: any) => setData((d: any) => ({ ...d, events: d.events.map((e: any) => e.key === key ? { ...e, ...patch } : e) }));
  const save = async () => {
    setSaving(true);
    try {
      const r = await api.put('/automation/job-messages', data);
      setData(r.data);
      showToast('Saved', 'success');
    } catch (e) { showToast(errMsg(e), 'error'); } finally { setSaving(false); }
  };
  const showPreview = async (key: string) => {
    try {
      await api.put('/automation/job-messages', data); // preview what is on screen
      const r = await api.get('/automation/job-messages/preview', { params: { event: key } });
      setPreview(p => ({ ...p, [key]: `${r.data.text}\n\n(example from job ${r.data.job_no})` }));
    } catch (e) { showToast(errMsg(e), 'error'); }
  };

  if (!data) return <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p>;
  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 space-y-4">
        <p className="text-xs text-on-surface-variant">
          Sent automatically to the customer's WhatsApp, once per job card, as soon as the job reaches that stage.
          They are service messages, so they go out right away (about a minute apart), on any day; at night (outside the service hours set under AI & business info) they wait until the morning.
        </p>
        {data.events.map((e: any) => (
          <div key={e.key} className="glass-card-solid p-4">
            <label className="flex items-center gap-2 font-semibold text-sm text-on-surface cursor-pointer">
              <input type="checkbox" className="w-4 h-4 accent-primary" checked={e.enabled} onChange={ev => setEvent(e.key, { enabled: ev.target.checked })} />
              {e.label}
            </label>
            <textarea className="input-field w-full h-28 mt-3 text-sm" value={e.template} onChange={ev => setEvent(e.key, { template: ev.target.value })} />
            <div className="flex gap-3 mt-2 text-xs">
              <button className="font-semibold text-primary" onClick={() => showPreview(e.key)}>Preview</button>
              {e.template !== e.default_template && <button className="font-semibold text-on-surface-variant" onClick={() => setEvent(e.key, { template: e.default_template })}>Reset to default</button>}
            </div>
            {preview[e.key] && <pre className="mt-2 p-3 rounded-lg bg-surface-hover text-xs whitespace-pre-wrap font-sans">{preview[e.key]}</pre>}
          </div>
        ))}
        <div className="glass-card-solid p-4 space-y-3">
          <div>
            <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">Google review link (optional)</label>
            <input className="input-field w-full" value={data.review_link} onChange={e => setData({ ...data, review_link: e.target.value })} placeholder="https://g.page/r/…" />
          </div>
          <label className="flex items-center gap-2 text-sm text-on-surface cursor-pointer">
            <input type="checkbox" className="w-4 h-4 accent-primary" checked={data.auto_reminders} onChange={e => setData({ ...data, auto_reminders: e.target.checked })} />
            Auto-send maintenance and service reminders on their due date
          </label>
        </div>
        <div className="flex justify-end"><button className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save messages'}</button></div>
      </div>
      <div className="space-y-4">
        <div className="glass-card-solid p-4">
          <h3 className="font-bold text-sm text-on-surface mb-2">Placeholders</h3>
          <div className="flex flex-wrap gap-1.5">{PLACEHOLDERS.map(p => <code key={p} className="text-[11px] px-1.5 py-0.5 rounded bg-surface-hover">{p}</code>)}</div>
          <p className="text-[11px] text-on-surface-muted mt-2">{'{report_link}'} is the pre- or post-inspection report (use it in the two inspection messages).</p>
        </div>
        <div className="glass-card-solid p-4">
          <h3 className="font-bold text-sm text-on-surface mb-2">Recently sent</h3>
          {log.length === 0 ? <p className="text-xs text-on-surface-muted">Nothing yet.</p> : (
            <ul className="space-y-2 max-h-[480px] overflow-y-auto">
              {log.map(l => (
                <li key={l.id} className="text-xs border-b border-black/5 dark:border-white/5 pb-2">
                  <p className="font-semibold text-on-surface">{l.job_no} · {l.reg_no} <span className="font-normal text-on-surface-muted">· {l.event.replace(/_/g, ' ')}</span></p>
                  <p className={l.dispatch_status === 'failed' ? 'text-rose-600' : 'text-on-surface-variant'}>
                    {l.dispatch_status}{l.error_message ? `: ${l.error_message}` : ''} · {fmt(l.created_at)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────── AI & business info ───────────────────────── */
const FIELDS: { key: string; label: string; type?: 'textarea' | 'time' | 'number' | 'list'; hint?: string }[] = [
  { key: 'studio_name', label: 'Garage name' },
  { key: 'business_type', label: 'One line about the garage', hint: 'e.g. a car service and detailing garage in Surat' },
  { key: 'agent_name', label: 'Name the AI uses' },
  { key: 'studio_address', label: 'Address' },
  { key: 'studio_area', label: 'Area, city' },
  { key: 'studio_mobile', label: 'Garage phone' },
  { key: 'studio_hours', label: 'Opening hours (text)', hint: 'e.g. Mon–Sat 9 AM – 8 PM' },
  { key: 'business_profile', label: 'Price sheet and info (the ONLY source of prices for the AI)', type: 'textarea' },
  { key: 'goal', label: 'Goal of the chat', type: 'textarea' },
  { key: 'visit_hours_start', label: 'AI books visits from', type: 'time' },
  { key: 'visit_hours_end', label: 'AI books visits until', type: 'time' },
  { key: 'working_hours_start', label: 'Campaigns/follow-ups from', type: 'time' },
  { key: 'working_hours_end', label: 'Campaigns/follow-ups until', type: 'time' },
  { key: 'service_hours_start', label: 'Job card messages and reminders from', type: 'time', hint: 'Any day; messages created at night wait until this time' },
  { key: 'service_hours_end', label: 'Job card messages and reminders until', type: 'time' },
  { key: 'wa_bot_blocklist', label: 'Never reply to these numbers (family, staff) — one per line', type: 'list' },
  { key: 'campaign_max_per_day', label: 'Campaign messages per day (max)', type: 'number' },
  { key: 'reply_wait_customer_ms', label: 'Wait before AI replies to a customer (ms)', type: 'number', hint: 'Gives staff time to answer first' },
];

function AiSettings({ status, onSaved }: { status: any; onSaved: () => void }) {
  const [s, setS] = useState<any | null>(null);
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState({ phone: '', text: '' });
  const [testResult, setTestResult] = useState<any | null>(null);

  useEffect(() => {
    if (!status?.agent) return;
    api.get('/automation/settings').then(r => setS(r.data.settings)).catch(e => showToast(errMsg(e), 'error'));
  }, [status?.agent]);

  const save = async () => {
    setSaving(true);
    try {
      const patch: any = {};
      for (const f of FIELDS) patch[f.key] = s[f.key];
      patch.campaign_max_per_day = Math.min(30, Math.max(1, Number(patch.campaign_max_per_day) || 10));
      const r = await api.put('/automation/settings', patch);
      setS(r.data.settings);
      showToast('Saved', 'success');
      onSaved();
    } catch (e) { showToast(errMsg(e), 'error'); } finally { setSaving(false); }
  };
  const runTest = async () => {
    try { setTestResult((await api.post('/automation/simulate', test)).data); } catch (e) { showToast(errMsg(e), 'error'); }
  };

  if (!status?.agent) return null;
  if (!s) return <p className="p-8 text-center text-sm text-on-surface-muted">Loading…</p>;
  return (
    <div className="grid lg:grid-cols-3 gap-6">
      <div className="glass-card-solid p-6 lg:col-span-2 space-y-4">
        {FIELDS.map(f => (
          <div key={f.key}>
            <label className="text-xs font-bold text-on-surface-variant uppercase block mb-1.5">{f.label}</label>
            {f.type === 'textarea' ? (
              <textarea className="input-field w-full h-40 text-sm" value={s[f.key] || ''} onChange={e => setS({ ...s, [f.key]: e.target.value })} />
            ) : f.type === 'list' ? (
              <textarea className="input-field w-full h-20 text-sm" value={(s[f.key] || []).join('\n')}
                onChange={e => setS({ ...s, [f.key]: e.target.value.split(/\s*\n\s*/).map(x => x.replace(/\D/g, '').slice(-10)).filter(Boolean) })} />
            ) : (
              <input type={f.type || 'text'} className="input-field w-full" value={s[f.key] ?? ''}
                onChange={e => setS({ ...s, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })} />
            )}
            {f.hint && <p className="text-[11px] text-on-surface-muted mt-1">{f.hint}</p>}
          </div>
        ))}
        <div className="flex justify-end"><button className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save'}</button></div>
      </div>
      <div className="glass-card-solid p-6 h-fit">
        <h3 className="font-bold text-sm text-on-surface mb-1">Test the AI</h3>
        <p className="text-xs text-on-surface-variant mb-3">Shows what the bot would answer. Nothing is sent.</p>
        <input className="input-field w-full mb-2" placeholder="Customer mobile (optional)" value={test.phone} onChange={e => setTest({ ...test, phone: e.target.value })} />
        <textarea className="input-field w-full h-20" placeholder="e.g. ceramic coating price for Creta?" value={test.text} onChange={e => setTest({ ...test, text: e.target.value })} />
        <button className="btn-secondary mt-2" disabled={!test.text.trim()} onClick={runTest}>Try</button>
        {testResult && (
          <div className="mt-3 text-xs space-y-1">
            <p><b>Reply:</b> {testResult.auto_reply || '(no reply)'}</p>
            <p className="text-on-surface-muted">Who: {testResult.audience} · action: {testResult.auto_action} · {testResult.status}</p>
          </div>
        )}
        {!status.groq_configured && <p className="text-[11px] text-amber-700 mt-3">The Groq key is not set, so answers come from simple keyword rules until it is.</p>}
      </div>
    </div>
  );
}

/** WhatsApp-style preview: *bold*, _italic_, line breaks. */
function WaText({ text }: { text: string }) {
  return (
    <div className="whitespace-pre-wrap leading-snug">
      {text.split(/(\*[^*\n]+\*|_[^_\n]+_)/g).map((part, i) =>
        /^\*[^*]+\*$/.test(part) ? <b key={i}>{part.slice(1, -1)}</b>
          : /^_[^_]+_$/.test(part) ? <i key={i}>{part.slice(1, -1)}</i>
            : <span key={i}>{part}</span>)}
    </div>
  );
}

// Baileys connection manager: QR login, reconnects, WhatsApp limit signals, human-like sending.
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  isJidBroadcast,
  isJidGroup,
  isJidStatusBroadcast,
  isLidUser,
  jidNormalizedUser,
  useMultiFileAuthState,
} from 'baileys';
import fs from 'fs';
import pino from 'pino';
import QRCode from 'qrcode';
import { config } from './config.js';
import { logEvent, notifyManagers } from './db.js';
import { describeDisconnect, monitor, reconnectThrottle } from './health.js';
import { getSettings, updateSettings } from './settings.js';
import { normalizePhone } from './safety.js';
import { deviceBrowser, forgetUnread, proxyFailed, proxySocketOptions, readBeforeReply, rememberUnread, runTypingPlan, typingPlan } from './human.js';

// AUTOMATION_TEST=1 shrinks human-like delays so the automated tests run in seconds
export const SPEED = process.env.AUTOMATION_TEST ? 0.001 : 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SPEED));

export const wa = {
  sock: null,
  status: 'disconnected', // disconnected | connecting | qr | connected | logged_out | restricted
  qr: null, // data URL of the current QR code
  me: null,
  lastError: null,
  // WhatsApp's own signals - we obey them
  reachoutLock: null, // { isActive, timeEnforcementEnds, enforcementType }
  quota: null, // { total, used, status }
  botSentIds: new Set(), // messages WE sent (to tell staff messages apart)
  sentTimestamps: [], // for the per-minute limit
  onMessage: null, // set by index.js (bot)
  onConnected: null, // set by index.js (resume queued campaigns)
  recentSent: [], // {phone, text, t} - echo detection by text within 2 minutes
  wantConnected: false,
  reconnectAttempts: 0,
  qrLogged: false, // one "QR needed" event per connect attempt, not per QR refresh
  restrictionLogged: null, // the restriction end we already alerted about
};

// Reconnect wait after each failure: 5s, 10s, 20s ... up to 5 minutes (a fast reconnect loop is itself a ban signal)
export function reconnectDelayMs(attempt, code, rnd = Math.random) {
  if (code === 515 && attempt <= 1) return 2000; // normal "restart required" right after scanning the QR
  const base = Math.min(300000, 5000 * 2 ** Math.max(0, attempt - 1));
  const hint = describeDisconnect(code);
  const floor = hint.category === 'rate-limited' ? Number(hint.backoffMs || 0) : 0;
  return Math.round(Math.max(base, floor) * (0.85 + rnd() * 0.3));
}

/** WhatsApp restricted the number: remember it, pause campaigns/follow-ups until it lifts + a cool-down. */
async function onRestricted(lock) {
  const ends = lock.timeEnforcementEnds ? new Date(lock.timeEnforcementEnds) : new Date(Date.now() + 24 * 3600000);
  const key = ends.toISOString();
  if (wa.restrictionLogged === key) return;
  wa.restrictionLogged = key;
  monitor.recordReachoutTimelock(lock.enforcementType || '');
  const s = await getSettings();
  const until = new Date(ends.getTime() + Number(s.cooldown_hours_after_restriction || 0) * 3600000);
  await updateSettings({ bulk_paused_until: until.toISOString() });
  await logEvent('error', 'wa_restricted', `WhatsApp restricted new messages until ${ends.toISOString()} (${lock.enforcementType}). Campaigns and AI follow-ups paused until ${until.toISOString()}.`);
  await notifyManagers(
    '⚠️ WhatsApp number restricted',
    `WhatsApp has limited new messages until ${ends.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}. Campaigns and AI follow-ups stay paused until ${until.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (cool-down). Replies to customers who message you still work. Do not log out or re-scan the QR.`,
  );
}

const logger = pino({ level: 'warn' });

export async function start() {
  wa.wantConnected = true;
  if (wa.sock) return;
  wa.status = 'connecting';
  fs.mkdirSync(config.authDir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
  let version;
  try {
    ({ version } = await fetchLatestBaileysVersion());
  } catch {
    version = undefined;
  }
  const sock = makeWASocket({
    version,
    auth: state,
    logger,
    browser: deviceBrowser(Browsers.macOS('Chrome')), // one fixed real-browser identity per linked number
    ...proxySocketOptions(), // WA_PROXY_URLS, if set
    markOnlineOnConnect: false, // keep phone notifications working, look like a normal linked device
    syncFullHistory: false,
    generateHighQualityLinkPreview: false,
  });
  wa.sock = sock;
  let opened = false;

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', async (u) => {
    if (u.qr) {
      wa.status = 'qr';
      wa.qr = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
      if (!wa.qrLogged) {
        wa.qrLogged = true;
        await logEvent('info', 'wa_qr_shown', 'WhatsApp needs the QR code scanned');
      }
    }
    if (u.reachoutTimeLock) {
      wa.reachoutLock = u.reachoutTimeLock;
      if (u.reachoutTimeLock.isActive) {
        wa.status = 'restricted';
        await onRestricted(u.reachoutTimeLock);
      }
    }
    if (u.connection === 'open') {
      opened = true;
      wa.status = wa.reachoutLock?.isActive ? 'restricted' : 'connected';
      wa.qr = null;
      wa.reconnectAttempts = 0;
      wa.qrLogged = false;
      monitor.recordReconnect();
      reconnectThrottle.onReconnect();
      wa.me = sock.user ? { id: sock.user.id, name: sock.user.name, phone: normalizePhone(sock.user.id.split(':')[0]) } : null;
      await logEvent('info', 'wa_connected', `Connected as ${wa.me?.phone || '?'}`);
      try { wa.onConnected?.(); } catch { /* ignore */ }
      try {
        const lock = await sock.fetchAccountReachoutTimelock();
        if (lock) {
          wa.reachoutLock = lock;
          if (lock.isActive) {
            wa.status = 'restricted';
            await onRestricted(lock);
          }
        }
      } catch { /* optional */ }
      try {
        updateQuota(await sock.fetchNewChatMessageCap());
      } catch { /* optional */ }
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      wa.sock = null;
      wa.lastError = `${code || ''} ${u.lastDisconnect?.error?.message || ''}`.trim();
      monitor.recordDisconnect(code || 'unknown');
      if (!opened && code !== DisconnectReason.loggedOut) {
        const next = proxyFailed();
        if (next) await logEvent('warn', 'wa_proxy', `Could not connect through the proxy; trying ${next}`);
        if (next && wa.reconnectAttempts === 3) {
          await notifyManagers('⚠️ WhatsApp proxy not working', 'WhatsApp could not connect through any proxy in WA_PROXY_URLS. Check the proxy, or remove WA_PROXY_URLS to connect directly. Messages are saved meanwhile.');
        }
      }
      reconnectThrottle.onDisconnect();
      if (wa.status === 'qr' && code === DisconnectReason.timedOut) {
        // nobody scanned the QR: stop here instead of generating new QR codes forever
        wa.status = 'disconnected';
        wa.wantConnected = false;
        wa.qr = null;
        wa.qrLogged = false;
        await logEvent('warn', 'wa_qr_expired', 'QR code was not scanned in time. Press Connect on the WhatsApp page to show a new one.');
        return;
      }
      if (code === DisconnectReason.loggedOut || code === DisconnectReason.forbidden) {
        wa.status = 'logged_out';
        wa.wantConnected = false;
        fs.rmSync(config.authDir, { recursive: true, force: true });
        await logEvent('error', 'wa_logged_out', `Session ended by WhatsApp (code ${code}). Scan the QR again. If this repeats, the number may be banned.`);
        await notifyManagers('⚠️ WhatsApp bot disconnected', `WhatsApp ended the session (code ${code}). Open the WhatsApp page and scan the QR again.`);
        return;
      }
      wa.status = 'disconnected';
      if (wa.wantConnected) {
        wa.reconnectAttempts += 1;
        const delay = reconnectDelayMs(wa.reconnectAttempts, code);
        await logEvent('warn', 'wa_reconnect', `Connection closed (${wa.lastError}); reconnecting in ${Math.round(delay / 1000)}s`);
        setTimeout(() => start().catch((e) => logEvent('error', 'wa_start', e.message)), delay);
      }
    }
  });

  sock.ev.on('message-capping.update', (info) => updateQuota(info));

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    for (const m of messages) {
      try {
        await handleRaw(m);
      } catch (e) {
        await logEvent('error', 'wa_incoming', e.message);
      }
    }
  });
}

function updateQuota(info) {
  if (!info) return;
  wa.quota = { total: Number(info.total_quota), used: Number(info.used_quota), status: info.capping_status || null };
  if (info.capping_status && info.capping_status !== 'NONE') {
    logEvent('warn', 'wa_capping', `WhatsApp new-chat capping status: ${info.capping_status} (${info.used_quota}/${info.total_quota})`);
  }
}

/** Resolve the customer's phone number even when WhatsApp uses privacy LIDs. */
async function phoneOf(key) {
  const candidates = [key.remoteJidAlt, key.remoteJid].filter(Boolean);
  for (const j of candidates) {
    if (j.endsWith('@s.whatsapp.net')) return normalizePhone(j.split('@')[0]);
  }
  if (isLidUser(key.remoteJid) && wa.sock?.signalRepository?.lidMapping) {
    const pn = await wa.sock.signalRepository.lidMapping.getPNForLID(key.remoteJid).catch(() => null);
    if (pn) return normalizePhone(pn.split('@')[0]);
  }
  return null;
}

function textOf(msg) {
  let m = msg.message || {};
  m = m.ephemeralMessage?.message || m.viewOnceMessage?.message || m;
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    m.buttonsResponseMessage?.selectedDisplayText ||
    m.listResponseMessage?.title ||
    ''
  ).trim();
}

/** Remember what the bot sent, so the phone's echo of it is not mistaken for a staff message. */
export function rememberSent(id, phone, text) {
  if (id) {
    wa.botSentIds.add(id);
    if (wa.botSentIds.size > 5000) wa.botSentIds = new Set([...wa.botSentIds].slice(-2000));
  }
  const now = Date.now();
  wa.recentSent = wa.recentSent.filter((x) => now - x.t < 120000);
  wa.recentSent.push({ phone, text: String(text || '').trim(), t: now });
}

function isEcho(id, phone, text) {
  if (id && wa.botSentIds.has(id)) return true;
  const now = Date.now();
  return wa.recentSent.some((x) => x.phone === phone && x.text === String(text || '').trim() && now - x.t < 120000);
}

async function handleRaw(m) {
  const jid = m.key.remoteJid;
  // only 1-to-1 chats: groups, status, broadcasts and newsletters are ignored
  if (!jid || isJidGroup(jid) || isJidBroadcast(jid) || isJidStatusBroadcast(jid) || jid.endsWith('@newsletter')) return;
  if (!jid.endsWith('@s.whatsapp.net') && !isLidUser(jid)) return;
  const phone = await phoneOf(m.key);
  if (!phone) return;
  const text = textOf(m);
  if (m.key.fromMe) {
    if (isEcho(m.key.id, phone, text)) return; // our own bot message
    forgetUnread(phone); // staff answered on the phone, so the chat is read there
    // a real staff message typed on the studio phone / WhatsApp Web -> bot backs off in this chat
    await wa.onMessage?.({ phone, jid, text: text || '[media]', from_me: true, id: m.key.id, key: m.key });
    return;
  }
  rememberUnread(phone, m.key); // marked read only when we answer
  if (!text) return; // text only: media without a caption is skipped
  await wa.onMessage?.({ phone, jid, text, from_me: false, id: m.key.id, key: m.key, name: m.pushName || null });
}

export function canSendNow(maxPerMinute) {
  const now = Date.now();
  wa.sentTimestamps = wa.sentTimestamps.filter((t) => now - t < 60000);
  return wa.sentTimestamps.length < maxPerMinute;
}

/** Send like a person: mark read, pause, "typing…", then the message. Text only - never files. */
export async function sendHuman(jid, text, { readKey = null } = {}) {
  const sock = wa.sock;
  if (!sock || wa.status !== 'connected') throw new Error(`WhatsApp not connected (${wa.status})`);
  const phone = normalizePhone(jid.split('@')[0]);
  if (readKey) rememberUnread(phone, readKey);
  await readBeforeReply(sock, phone);
  await sock.presenceSubscribe(jid).catch(() => {});
  await sleep(800 + Math.random() * 1500);
  await runTypingPlan(sock, jid, typingPlan(text, 'reply'));
  const sent = await sock.sendMessage(jid, { text }, {});
  rememberSent(sent?.key?.id, normalizePhone(jid.split('@')[0]), text);
  wa.sentTimestamps.push(Date.now());
  return sent?.key?.id || null;
}

/** Check a number is on WhatsApp before ever messaging it (messaging non-users is a spam signal). */
export async function lookup(phone10) {
  const res = await wa.sock?.onWhatsApp(`91${phone10}`).catch(() => null);
  const hit = res?.find((r) => r.exists);
  return hit ? jidNormalizedUser(hit.jid) : null;
}

export async function logout() {
  wa.wantConnected = false;
  try {
    await wa.sock?.logout();
  } catch { /* ignore */ }
  wa.sock = null;
  fs.rmSync(config.authDir, { recursive: true, force: true });
  wa.status = 'disconnected';
  wa.qr = null;
  wa.me = null;
}

export async function stop() {
  wa.wantConnected = false;
  try {
    wa.sock?.end(undefined);
  } catch { /* ignore */ }
  wa.sock = null;
  wa.status = 'disconnected';
  wa.qr = null;
}

export function publicStatus() {
  return {
    status: wa.status,
    qr: wa.status === 'qr' ? wa.qr : null,
    me: wa.me,
    last_error: wa.lastError,
    restriction: wa.reachoutLock?.isActive
      ? { until: wa.reachoutLock.timeEnforcementEnds, type: wa.reachoutLock.enforcementType }
      : null,
    whatsapp_quota: wa.quota,
  };
}

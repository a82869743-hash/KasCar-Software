// Human-like behaviour from baileys-antiban: read receipts, WPM typing with pauses, day/night pace,
// one stable device fingerprint per linked number, and an optional fixed proxy with failover.
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';
import { PresenceChoreographer, STEALTH_BROWSER_POOL, getCircadianMultiplier, proxyRotator, readReceiptVariance } from 'baileys-antiban';
import { config } from './config.js';

const SPEED = process.env.AUTOMATION_TEST ? 0.001 : 1;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SPEED));

// ---- pace by time of day (slower late evening, much slower at night) ----
export function dayNightFactor(now = new Date()) {
  try {
    const m = getCircadianMultiplier(now, 'default', config.timezone);
    return Math.min(2, Math.max(1, Number(m) || 1));
  } catch {
    return 1;
  }
}

// ---- typing: words-per-minute model with think pauses, capped per kind of message ----
const choreo = new PresenceChoreographer({ enabled: true, enableTypingModel: true, typingWPM: 45, typingWPMStdDev: 15 });
// replies + job card / service messages | own number at a normal pace | campaigns / follow-ups
const TYPING_CAP_MS = { reply: 12000, high: 15000, campaign: 25000, bulk: 25000 };

export function typingPlan(text, kind = 'reply', now = new Date()) {
  const len = Math.max(1, String(text || '').length);
  let plan = [];
  try {
    plan = choreo.computeTypingPlan(len) || [];
  } catch {
    plan = [];
  }
  if (!plan.length) plan = [{ state: 'composing', durationMs: 1500 + len * 30 }];
  const f = dayNightFactor(now);
  const total = plan.reduce((a, s) => a + s.durationMs, 0) * f;
  const cap = TYPING_CAP_MS[kind] || 12000;
  const scale = total > cap ? cap / total : 1;
  // merge back-to-back steps of the same state so we do not spam presence updates
  const out = [];
  for (const s of plan) {
    const d = Math.max(300, Math.round(s.durationMs * f * scale));
    const last = out[out.length - 1];
    if (last && last.state === s.state) last.durationMs += d;
    else out.push({ state: s.state, durationMs: d });
  }
  return out;
}

export async function runTypingPlan(sock, jid, plan) {
  for (const step of plan) {
    await sock.sendPresenceUpdate(step.state, jid).catch(() => {});
    await sleep(step.durationMs);
  }
  await sock.sendPresenceUpdate('paused', jid).catch(() => {});
}

// ---- read receipts: a chat is marked read only when we answer it (a person reads before replying).
// Messages nobody answers stay unread on the garage phone, so staff still notice them.
const unread = new Map(); // 10-digit phone -> message keys (a chat can arrive as @lid but we reply to the number)
const receipts = readReceiptVariance({ meanMs: 2500, stdDevMs: 1200, minMs: 800, maxMs: 7000 });

export function rememberUnread(phone, key) {
  if (!phone || !key) return;
  const list = unread.get(phone) || [];
  list.push(key);
  unread.set(phone, list.slice(-20));
  if (unread.size > 2000) unread.delete(unread.keys().next().value);
}

/** Staff opened / answered the chat on the phone: it is read there already. */
export function forgetUnread(phone) {
  unread.delete(phone);
}

export async function readBeforeReply(sock, phone) {
  const keys = unread.get(phone);
  if (!keys?.length) return false;
  unread.delete(phone);
  await sleep(Math.min(10000, receipts.delayMs() * dayNightFactor()));
  await sock.readMessages(keys).catch(() => {});
  return true;
}

// ---- device fingerprint: picked once when a number is first linked, then never changed
// (a linked device that keeps changing its browser looks like a different device each time).
const FP_FILE = () => path.join(config.authDir, 'device.json');

export function deviceBrowser(fallback) {
  try {
    const saved = JSON.parse(fs.readFileSync(FP_FILE(), 'utf8'));
    if (Array.isArray(saved.browser) && saved.browser.length === 3) return saved.browser;
  } catch { /* none yet */ }
  const alreadyLinked = fs.existsSync(path.join(config.authDir, 'creds.json'));
  // keep the identity an existing session was linked with; a fresh link gets a random real browser
  const browser = alreadyLinked && fallback
    ? fallback
    : [...STEALTH_BROWSER_POOL[Math.floor(Math.random() * STEALTH_BROWSER_POOL.length)]];
  try {
    fs.mkdirSync(config.authDir, { recursive: true });
    fs.writeFileSync(FP_FILE(), JSON.stringify({ browser, chosen_at: new Date().toISOString() }));
  } catch { /* not fatal */ }
  return browser;
}

// ---- optional proxy (WA_PROXY_URLS). Stays on ONE address; moves to the next only when it stops working.
// Hopping between addresses on purpose makes one number look like it is used from many places.
export function parseProxyUrls(text) {
  return String(text || '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((u, i) => {
      const url = new URL(u);
      const type = url.protocol.replace(':', '');
      if (!['socks5', 'socks5h', 'http', 'https'].includes(type)) throw new Error(`WA_PROXY_URLS: unsupported proxy type "${type}"`);
      return {
        type,
        host: url.hostname,
        port: Number(url.port) || (type.startsWith('socks') ? 1080 : 8080),
        username: url.username ? decodeURIComponent(url.username) : undefined,
        password: url.password ? decodeURIComponent(url.password) : undefined,
        label: `proxy${i + 1}`,
      };
    });
}

let rotator = null;
export function proxy() {
  if (rotator !== null) return rotator || null;
  const pool = parseProxyUrls(process.env.WA_PROXY_URLS);
  rotator = pool.length
    ? proxyRotator({ pool, strategy: 'round-robin', rotateOn: ['manual'], maxFailures: 3, deadCooldownMs: 30 * 60000 })
    : false;
  return rotator || null;
}

// The rotator only picks the address; the agent is built here (its own loader does not work from an ES module).
const requireCjs = createRequire(import.meta.url);
export function agentFor(ep) {
  if (!ep) return null;
  const auth = ep.username ? `${encodeURIComponent(ep.username)}:${encodeURIComponent(ep.password || '')}@` : '';
  const url = `${ep.type}://${auth}${ep.host}:${ep.port}`;
  if (ep.type.startsWith('socks')) return new (requireCjs('socks-proxy-agent').SocksProxyAgent)(url);
  // WhatsApp is wss:// (TLS), so an http(s) proxy is used with CONNECT
  return new (requireCjs('https-proxy-agent').HttpsProxyAgent)(url);
}

/** Socket options for the proxy, if one is set. */
export function proxySocketOptions() {
  const agent = agentFor(proxy()?.current());
  return agent ? { agent, fetchAgent: agent } : {};
}

/** The connection failed before it ever opened: the proxy may be down, try the next one. */
export function proxyFailed() {
  const r = proxy();
  if (!r) return null;
  r.rotate('manual');
  return r.current()?.label || null;
}

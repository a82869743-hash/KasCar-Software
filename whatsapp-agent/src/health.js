// Ban-risk watch for the single WhatsApp number.
// Uses baileys-antiban's HealthMonitor (disconnect / 401 / 403 / timelock scoring) and PostReconnectThrottle
// (slow start after every reconnect), plus WaSP-style warnings that survive restarts because they are
// counted from automation_events: repeated disconnects, repeated QR scans, rapid service restarts.
// Anything at "high" or worse pauses campaigns and AI follow-ups; replies to customers keep working.
import { HealthMonitor, PostReconnectThrottle, classifyDisconnect } from 'baileys-antiban';
import { logEvent, notifyManagers, q } from './db.js';

export const monitor = new HealthMonitor({ disconnectWarningThreshold: 3, disconnectCriticalThreshold: 5, autoPauseAt: 'high' });
export const reconnectThrottle = new PostReconnectThrottle({ enabled: true, rampDurationMs: 30 * 60000, initialRateMultiplier: 0.1, baselineRatePerMinute: () => 1 });

// WaSP thresholds
const RULES = [
  { type: 'wa_reconnect', windowMin: 10, max: 5, block: true, text: (n) => `WhatsApp disconnected ${n} times in 10 minutes` },
  { type: 'wa_qr_shown', windowMin: 10, max: 3, block: true, text: (n) => `QR code needed ${n} times in 10 minutes` },
  { type: 'wa_qr_shown', windowMin: 24 * 60, max: 4, block: true, text: (n) => `QR code needed ${n} times in 24 hours (WhatsApp keeps unlinking the device)` },
  { type: 'service_start', windowMin: 5, max: 3, block: true, text: (n) => `Automation service restarted ${n} times in 5 minutes` },
  { type: 'wa_logged_out', windowMin: 7 * 24 * 60, max: 2, block: true, text: (n) => `WhatsApp ended the session ${n} times in 7 days - the number may be close to a ban` },
  { type: 'wa_restricted', windowMin: 30 * 24 * 60, max: 1, block: false, text: (n) => `WhatsApp restricted this number ${n} time(s) in 30 days` },
];

let warnings = [];
let lastAlertKey = '';

export function describeDisconnect(code) {
  try {
    return classifyDisconnect(Number(code));
  } catch {
    return { category: 'unknown', shouldReconnect: true, message: '' };
  }
}

/** Re-count the warnings from the event log. Alerts managers once per new set of warnings. */
export async function refresh() {
  const found = [];
  for (const r of RULES) {
    const n = Number((await q(
      'SELECT COUNT(*) n FROM automation_events WHERE type = ? AND created_at >= DATE_SUB(NOW(), INTERVAL ? MINUTE)',
      [r.type, r.windowMin],
    ))[0].n);
    if (n >= r.max) found.push({ id: `${r.type}/${r.windowMin}`, text: r.text(n), block: r.block });
  }
  const h = monitor.getStatus();
  if (h.risk !== 'low') found.push({ id: `health/${h.risk}`, text: `Health ${h.risk}: ${h.reasons.join('; ')}`, block: h.risk === 'high' || h.risk === 'critical' });
  warnings = found;
  const key = found.map((w) => w.id).join('|'); // alert once per new set of problems, not when a count changes
  const text = found.map((w) => w.text).join(' | ');
  if (found.length && key !== lastAlertKey) {
    const blocking = found.some((w) => w.block);
    await logEvent('warn', 'wa_ban_risk', text);
    await notifyManagers('⚠️ WhatsApp ban risk', `${text}. ${blocking ? 'Campaigns and AI follow-ups are paused until this clears. ' : ''}${h.recommendation}`);
  }
  lastAlertKey = key;
  return warnings;
}

export function riskState() {
  const h = monitor.getStatus();
  return {
    risk: h.risk,
    score: h.score,
    reasons: h.reasons,
    recommendation: h.recommendation,
    warnings,
    reconnect_ramp: reconnectThrottle.getStats(),
  };
}

/** True when bulk sending (campaigns, AI follow-ups) must stop because the number looks at risk. */
export function bulkBlockedByHealth() {
  const h = monitor.getStatus();
  if (h.risk === 'high' || h.risk === 'critical') return `ban risk ${h.risk}`;
  const w = warnings.find((x) => x.block);
  if (w) return w.text;
  return null;
}

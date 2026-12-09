import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env.AUTOMATION_TEST = '1';
const { reconnectDelayMs } = await import('../src/whatsapp.js');
const { monitor } = await import('../src/health.js');

test('reconnects back off 5s -> 10s -> ... -> 5 min, never a fast loop', () => {
  const mid = () => 0.5; // no jitter
  assert.equal(reconnectDelayMs(1, 500, mid), 5000);
  assert.equal(reconnectDelayMs(2, 500, mid), 10000);
  assert.equal(reconnectDelayMs(4, 500, mid), 40000);
  assert.equal(reconnectDelayMs(20, 500, mid), 300000);
  assert.equal(reconnectDelayMs(1, 515, mid), 2000); // normal restart right after the QR scan
});

test('baileys-antiban health monitor flags a logout as high risk', () => {
  monitor.reset();
  assert.equal(monitor.getStatus().risk, 'low');
  monitor.recordDisconnect(401);
  assert.ok(['high', 'critical'].includes(monitor.getStatus().risk));
  monitor.reset();
});

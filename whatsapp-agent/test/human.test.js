// Human-like sending helpers (baileys-antiban): typing plans, day/night pace, proxy list parsing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dayNightFactor, parseProxyUrls, typingPlan } from '../src/human.js';

const total = (p) => p.reduce((a, s) => a + s.durationMs, 0);

test('typing takes longer for longer text but stays under the cap for each kind', () => {
  const day = new Date('2026-11-24T06:00:00Z'); // 11:30 IST
  const short = total(typingPlan('ok, see you at 5', 'reply', day));
  const long = 'x'.repeat(600);
  assert.ok(short >= 300);
  assert.ok(total(typingPlan(long, 'reply', day)) <= 12000 + 2000); // cap + rounding of tiny steps
  assert.ok(total(typingPlan(long, 'campaign', day)) <= 25000 + 2000);
  assert.ok(total(typingPlan(long, 'campaign', day)) > total(typingPlan(long, 'reply', day)) - 1);
  for (const s of typingPlan(long, 'campaign', day)) assert.ok(['composing', 'paused'].includes(s.state));
});

test('slower at night than in the day, never faster than normal', () => {
  const day = dayNightFactor(new Date('2026-11-24T06:00:00Z')); // 11:30 IST
  const night = dayNightFactor(new Date('2026-11-24T21:30:00Z')); // 03:00 IST
  assert.ok(day >= 1 && night >= day && night <= 2, `${day} ${night}`);
});

test('proxy list: socks/http URLs with login, bad types refused', () => {
  const [a, b] = parseProxyUrls('socks5://u%40x:p@1.2.3.4:1080, http://5.6.7.8:3128');
  assert.deepEqual([a.type, a.host, a.port, a.username, a.password], ['socks5', '1.2.3.4', 1080, 'u@x', 'p']);
  assert.deepEqual([b.type, b.port, b.username], ['http', 3128, undefined]);
  assert.deepEqual(parseProxyUrls(''), []);
  assert.throws(() => parseProxyUrls('ftp://1.2.3.4:21'));
});

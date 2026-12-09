import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dailyCap, humanize, inServiceHours, inWorkingHours, isOptOut, normalizePhone, splitBubbles, stripLinks } from '../src/safety.js';
import { DEFAULTS } from '../src/settings.js';

test('warm-up grows slowly and respects ceiling, reply rate and WhatsApp quota', () => {
  assert.equal(dailyCap(DEFAULTS, 0), 10);
  assert.equal(dailyCap(DEFAULTS, 3), 25);
  assert.equal(dailyCap(DEFAULTS, 100), 50);
  assert.equal(dailyCap(DEFAULTS, 3, null, 2, 40), 12); // poor reply rate halves the cap
  assert.equal(dailyCap(DEFAULTS, 100, { total: 40, used: 20, sentToday: 5 }), 13); // 70% of 40 = 28 - 20 + 5
});

test('working hours in IST', () => {
  assert.equal(inWorkingHours(DEFAULTS, new Date('2026-11-24T06:00:00Z')), true); // 11:30 IST
  assert.equal(inWorkingHours(DEFAULTS, new Date('2026-11-24T15:00:00Z')), false); // 20:30 IST
});

test('service messages are held at night (IST), any day of the week', () => {
  assert.equal(inServiceHours(DEFAULTS, new Date('2026-11-29T03:00:00Z')), true); // Sunday 08:30 IST
  assert.equal(inServiceHours(DEFAULTS, new Date('2026-11-24T15:30:00Z')), true); // 21:00 IST
  assert.equal(inServiceHours(DEFAULTS, new Date('2026-11-24T16:30:00Z')), false); // 22:00 IST
  assert.equal(inServiceHours(DEFAULTS, new Date('2026-11-24T21:30:00Z')), false); // 03:00 IST
});

test('opt-out phrases in English, Hindi, Gujarati', () => {
  for (const t of ['STOP', 'not interested', 'message mat bhejo', 'nahi chahiye bhai', 'मत भेजो', 'nathi joitu', "don't message me"]) {
    assert.equal(isOptOut(t), true, t);
  }
  for (const t of ['ppf price?', 'kal aata hoon', 'stone chip protection hai?', 'interested']) assert.equal(isOptOut(t), false, t);
});

test('phone normalisation', () => {
  assert.equal(normalizePhone('+91 98765-43210'), '9876543210');
  assert.equal(normalizePhone('09876543210'), '9876543210');
});

test('AI text cleaned into WhatsApp style', () => {
  assert.equal(humanize('## Price\n**9,999** only'), 'Price\n*9,999* only');
  assert.equal(humanize('See [our site](https://example.com)'), 'See our site: https://example.com');
  assert.equal(stripLinks('Hi! visit https://x.com now'), 'Hi! visit now');
  assert.equal(splitBubbles('short').length, 1);
  assert.equal(splitBubbles(`${'a'.repeat(150)}\n\n${'b'.repeat(150)}`).length, 2);
});

import { firstName, personalize, spreadSchedule } from '../src/safety.js';

test('campaign names: titles are dropped, no "Hi MR"', () => {
  assert.equal(firstName('MR MEET  PATEL'), 'Meet');
  assert.equal(firstName('MR SHAKTIRAJ ZALA(BAPU)'), 'Shaktiraj');
  assert.equal(firstName('DR'), null);
  assert.equal(firstName('Mrs. Khushbu Gandhi'), 'Khushbu');
  assert.equal(personalize('Hi {name}, offer!', 'MR'), 'Hi, offer!');
  assert.equal(personalize('Hi {name}, offer!', 'samjit parmar'), 'Hi Samjit, offer!');
});

test('campaigns are never a blast: spread over at least 7 working days inside working hours', () => {
  const s = { ...DEFAULTS, working_days: [1, 2, 3, 4, 5, 6], working_hours_start: '10:00', working_hours_end: '19:30' };
  const now = new Date('2026-12-04T03:00:00Z'); // Fri 08:30 IST
  const t = spreadSchedule(61, s, { minDays: 7, perDay: 10, now });
  assert.equal(t.length, 61);
  const days = new Set(t.map((x) => x.slice(0, 10)));
  assert.ok(days.size >= 7, `${days.size} days`);
  assert.ok(!days.has('2026-12-06'), 'no Sunday');
  for (const x of t) {
    const hm = x.slice(11, 16);
    assert.ok(hm >= '10:00' && hm < '19:30', x);
  }
  const perDay = {};
  for (const x of t) perDay[x.slice(0, 10)] = (perDay[x.slice(0, 10)] || 0) + 1;
  assert.ok(Math.max(...Object.values(perDay)) <= 10);
  // a big list takes longer than a week instead of more per day
  assert.equal(new Set(spreadSchedule(200, s, { minDays: 7, perDay: 10, now }).map((x) => x.slice(0, 10))).size, 20);
  // three people still take a week
  assert.equal(new Set(spreadSchedule(3, s, { minDays: 7, perDay: 10, now }).map((x) => x.slice(0, 10))).size, 3);
});

test('campaign layouts: every reshaped version keeps the facts and fits its layout', async () => {
  const { CAMPAIGN_LAYOUTS, shapeToLayout, fitsLayout, keepsFacts: kf, cleanWhatsAppFormat } = await import('../src/safety.js');
  const t = 'Hi Meet, ceramic coating from 14,999 till 31 Dec. Free foam wash with it. Reply SLOT to book.';
  for (const l of CAMPAIGN_LAYOUTS) {
    const v = shapeToLayout(t, l.id, () => 0.3);
    assert.ok(fitsLayout(v, l.id), `${l.id}: ${v}`);
    assert.ok(kf(t, v), `${l.id} lost a fact: ${v}`);
  }
  const long = 'Hi Meet, our full ceramic coating package with interior detailing is now 14,999 till 31 Dec. Reply SLOT.';
  assert.equal(shapeToLayout(long, 'headline').replace(/[*\n]/g, ' ').replace(/\s+/g, ' ').replace(' Reply', '. Reply').trim(), long);
  assert.equal(cleanWhatsAppFormat('## Offer\n**Big** day\n\n\n\nok'), 'Offer\n*Big* day\n\nok');
});

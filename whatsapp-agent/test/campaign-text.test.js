// Unique campaign wording: fake Groq server; earlier messages of the campaign are passed in, no database needed.
import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';

process.env.AUTOMATION_TEST = '1';
process.env.GROQ_API_KEY = 'x';
process.env.GROQ_BASE_URL = 'http://127.0.0.1:4198/v1';

let replies = [];
const prompts = [];
const groq = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    prompts.push(JSON.parse(b).messages.at(-1).content);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: replies.shift() ?? '' }) } }] }));
  });
});

let campaignText, keepsFacts, similarity, DEFAULTS;
before(async () => {
  await new Promise((r) => groq.listen(4198, '127.0.0.1', r));
  ({ campaignText } = await import('../src/queue.js'));
  ({ keepsFacts, similarity } = await import('../src/safety.js'));
  ({ DEFAULTS } = await import('../src/settings.js'));
});
after(async () => {
  groq.close();
  (await import('../src/db.js')).pool.end();
});

const base = 'Hi {name}, premium plan from 9,999 this week only. Reply SLOT to book.';

test('fact guard: prices and reply keywords must stay, nothing invented', () => {
  assert.ok(keepsFacts('Premium plan from 9,999. Reply SLOT', 'Meet, our premium plan starts at just 9,999 - reply SLOT and we will fix a time 🙂'));
  assert.ok(!keepsFacts('Premium plan from 9,999. Reply SLOT', 'Premium plan from 8,999. Reply SLOT')); // price changed
  assert.ok(!keepsFacts('Premium plan from 9,999. Reply SLOT', 'Premium plan from 9,999. Reply now')); // keyword lost
  assert.ok(!keepsFacts('Premium plan from 9,999. Reply SLOT', 'Premium plan from 9,999, 2 years warranty. Reply SLOT')); // new claim
});

test('similarity: same message scores high, a real rewrite scores low', () => {
  const a = 'Hi Meet, premium plan from 9,999 this week only. Reply SLOT to book.';
  assert.ok(similarity(a, a.replace('Meet', 'Ravi')) > 0.5);
  assert.ok(similarity(a, 'This week only: premium plan for your car starts at 9,999 🚗 Want a time? Just reply SLOT.') < 0.5);
});

test('each person gets a fresh AI version with the same facts', async () => {
  const s = { ...DEFAULTS, campaign_unique_messages: true };
  const v = 'Meet, this week only our premium plan starts at 9,999 ✨ Reply SLOT and we will book you in.';
  replies = [v];
  assert.equal(await campaignText({ id: 1, campaign_id: null, name: 'MR MEET PATEL', message: base }, s, { loadSent: async () => [], layout: 'one_line' }), v);
  assert.match(prompts.at(-1), /named Meet/);
  assert.match(prompts.at(-1), /9,999/);
});

test('a version that drops or changes a fact is never sent', async () => {
  const s = { ...DEFAULTS, campaign_unique_messages: true };
  replies = ['Premium plan from 8,999! Reply SLOT', 'Premium plan this week, reply now', 'Premium plan 9,999 with 5 years warranty, reply SLOT'];
  assert.equal(await campaignText({ id: 2, campaign_id: null, name: null, message: base }, s, { loadSent: async () => [], layout: 'one_line' }), null);
});

test('switch off: plain personalised message', async () => {
  const t = await campaignText({ id: 3, campaign_id: null, name: 'DR', message: base }, { ...DEFAULTS, campaign_unique_messages: false }, { layout: 'one_line' });
  assert.equal(t, 'Hi, premium plan from 9,999 this week only. Reply SLOT to book.');
});

test('same campaign, never the same message twice: a version too close to one already sent is rejected', async () => {
  const s = { ...DEFAULTS, campaign_unique_messages: true };
  const already = ['Ravi, this week only our premium plan starts at 9,999 ✨ Reply SLOT and we will book you in.'];
  const fresh = 'Premium plan for your car at 9,999 - only this week 🚗 Want a time slot? Just reply SLOT.';
  replies = ['Meet, this week only our premium plan starts at 9,999 ✨ Reply SLOT and we will book you in.', fresh];
  const t = await campaignText({ id: 4, campaign_id: 7, name: 'Meet', message: base }, s, { loadSent: async () => already, layout: 'one_line' });
  assert.equal(t, fresh);
  assert.match(prompts.at(-1), /EARLIER VERSIONS/);
});

test('the AI is told the layout, and a version in the wrong shape is reshaped with the same words', async () => {
  const s = { ...DEFAULTS, campaign_unique_messages: true };
  replies = ['Meet, this week only our premium plan starts at 9,999. Your car will love it. Reply SLOT and we will book you in.'];
  const row = { id: 5, campaign_id: null, name: 'Meet', message: base };
  const t = await campaignText(row, s, { loadSent: async () => [], layout: 'bullets' });
  assert.match(prompts.at(-1), /LAYOUT for this person: One short opening line/);
  assert.equal(row.layout, 'bullets');
  assert.ok(t.split('\n').filter((l) => l.startsWith('• ')).length >= 2, t);
  assert.ok(keepsFacts('premium plan from 9,999 Reply SLOT', t));
});

test('people in one campaign get different layouts, and the last ones used are avoided', async () => {
  const s = { ...DEFAULTS, campaign_unique_messages: false };
  const seen = [];
  for (let i = 0; i < 8; i++) {
    const row = { id: 10 + i, campaign_id: 9, name: 'Meet', message: base + ' Your car will love it.' };
    await campaignText(row, s, { loadLayouts: async () => [...seen].reverse() });
    assert.ok(!seen.slice(-4).includes(row.layout), `${row.layout} repeated within 4: ${seen}`);
    seen.push(row.layout);
  }
  assert.ok(new Set(seen).size >= 5);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fallbackRule, hasStudioWords, isBareAck, isExplicitCancel, parseDecision, sanitize } from '../src/rules.js';

test('studio words: leads vs friends and family', () => {
  assert.equal(hasStudioWords('bhai premium plan ka rate kya hai creta ke liye?'), true);
  assert.equal(hasStudioWords('basic package price?'), true);
  assert.equal(hasStudioWords('kal appointment mil sakti hai?'), true);
  assert.equal(hasStudioWords('kya kar raha hai bhai, dinner pe chalein?'), false);
  assert.equal(hasStudioWords('Happy birthday bro 🎉'), false);
  assert.equal(hasStudioWords('mummy ne bola ghar jaldi aana'), false);
  assert.equal(hasStudioWords('scary movie tonight?'), false); // "car" inside a word must not match
});

test('explicit cancel vs bare replies', () => {
  assert.equal(isExplicitCancel('please cancel my booking'), true);
  assert.equal(isExplicitCancel('kal nahi aa paunga'), true);
  assert.equal(isExplicitCancel('booking radd karo'), true);
  assert.equal(isExplicitCancel('no'), false);
  for (const t of ['no', 'nahi', 'ok', 'Ok.', 'yes', '👍', 'hmm']) assert.equal(isBareAck(t), true, t);
  assert.equal(isBareAck('no I want to cancel'), false);
});

test('fallback rules never answer unknown numbers', () => {
  assert.equal(fallbackRule('price?', { audience: 'unknown' }), null);
  assert.equal(fallbackRule('price?', { audience: 'lead' }).intent, 'pricing_query');
  assert.equal(fallbackRule('ok', { audience: 'customer' }).reply, '');
  const b = { date_text: 'Mon, 1 Dec', time_text: '10:00' };
  assert.equal(fallbackRule('yes confirm', { audience: 'customer', booking: b }).action, 'confirm_booking');
  assert.equal(fallbackRule('cancel it', { audience: 'customer', booking: b }).action, 'cancel_booking');
});

test('parse agent JSON and sanitize', () => {
  const d = parseDecision('<think>x</think>{"reply":"Hi","intent":"greeting","action":"bogus","about_studio":false}');
  assert.deepEqual(d, { reply: 'Hi', intent: 'greeting', action: 'none', about_studio: false, visit: null });
  assert.equal(parseDecision('not json'), null);
  assert.equal(sanitize('**Price** is [here](https://x.in). As an AI, I cannot.'), '*Price* is here: https://x.in.');
});

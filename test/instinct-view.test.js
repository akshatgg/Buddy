'use strict';

const test = require('node:test');
const assert = require('node:assert');
const instinctView = require('../src/renderer/common/instinct-view.js');

const rows = (view) => Object.fromEntries(view.rows.map((r) => [r.key, r]));

test('everything in place: three rows, all allowed, no button', () => {
  const view = instinctView({ available: true, chat: true, reading: true, sending: 'allowed' });
  assert.deepStrictEqual(view.rows.map((r) => r.key), ['chat', 'sending', 'reading'], 'in the order of the steps');
  assert.deepStrictEqual(view.rows.map((r) => [r.badge, r.ok, r.button]), [['Found', true, null], ['Allowed', true, null], ['Allowed', true, null]]);
  assert.strictEqual(view.ready, true);
});

test('no chat yet (Messages can be read): Open instinct.com, and how to get one', () => {
  const chat = rows(instinctView({ available: true, chat: false, reading: true, sending: 'allowed' })).chat;
  assert.deepStrictEqual([chat.badge, chat.ok, chat.button], ['Not found yet', false, { label: 'Open instinct.com', action: 'open-site' }]);
  assert.strictEqual(chat.line, 'Sign up at instinct.com and text Instinct once from Messages on this Mac.');
});

test('Messages cannot be read: the chat cannot be looked for, so its row waits for the reading step', () => {
  const view = rows(instinctView({ available: true, chat: false, reading: false, sending: 'unknown' }));
  assert.deepStrictEqual([view.chat.badge, view.chat.button], ['Not found yet', null]);
  assert.match(view.chat.line, /step 3/);
  assert.deepStrictEqual([view.reading.badge, view.reading.ok, view.reading.button], ['Not allowed yet', false, { label: 'Open System Settings', action: 'open-disk' }]);
  assert.strictEqual(view.reading.line, 'Turn on Buddy under Full Disk Access, then open Buddy again.');
});

test('sending: not checked yet and not allowed both have Allow; allowed has none', () => {
  const of = (sending) => rows(instinctView({ available: true, chat: true, reading: true, sending })).sending;
  assert.deepStrictEqual([of('unknown').badge, of('unknown').ok, of('unknown').button], ['Not checked yet', false, { label: 'Allow', action: 'allow' }]);
  assert.deepStrictEqual([of('denied').badge, of('denied').ok, of('denied').button], ['Not allowed yet', false, { label: 'Allow', action: 'allow' }]);
  assert.match(of('denied').line, /Automation/);
  assert.strictEqual(of('allowed').button, null);
});

test('ready only when all three are in place', () => {
  const ready = (s) => instinctView({ available: true, chat: true, reading: true, sending: 'allowed', ...s }).ready;
  assert.strictEqual(ready(), true);
  assert.strictEqual(ready({ chat: false }), false);
  assert.strictEqual(ready({ reading: false }), false);
  assert.strictEqual(ready({ sending: 'unknown' }), false);
});

test('without an Instinct, or with no answer, there are no rows', () => {
  for (const status of [{ available: false }, null, undefined, {}]) {
    assert.deepStrictEqual(instinctView(status), { available: false, ready: false, rows: [] }, JSON.stringify(status));
  }
});

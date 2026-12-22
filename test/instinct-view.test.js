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

test('denied: the line says to turn Buddy on under Automation and press Check again', () => {
  const sending = rows(instinctView({ available: true, chat: true, reading: true, sending: 'denied' })).sending;
  assert.strictEqual(sending.line, 'Turn on Messages for Buddy under Automation in System Settings, then press Check again.');
  assert.deepStrictEqual([sending.badge, sending.ok, sending.button], ['Not allowed yet', false, { label: 'Allow', action: 'allow' }]);
});

test('Messages did not answer: step 2 says to check Messages is signed in, and stays "Not checked yet" with Allow', () => {
  const sending = rows(instinctView({ available: true, chat: true, reading: true, sending: 'unknown', problem: 'no_answer' })).sending;
  assert.strictEqual(sending.line, "Messages didn't answer. Open Messages, check it's signed in, then press Allow again.");
  assert.deepStrictEqual([sending.badge, sending.ok, sending.button], ['Not checked yet', false, { label: 'Allow', action: 'allow' }]);
});

test('a problem only shows while the okay is not known: allowed and denied keep their own words', () => {
  const of = (sending) => rows(instinctView({ available: true, chat: true, reading: true, sending, problem: 'no_answer' })).sending;
  assert.strictEqual(of('allowed').badge, 'Allowed');
  assert.match(of('denied').line, /Automation/);
  assert.strictEqual(rows(instinctView({ available: true, chat: true, reading: true, sending: 'unknown', problem: null })).sending.line, 'Click Allow. Your Mac asks once if Buddy may control Messages.');
});

test('Check again asks macOS again only when the okay is denied (it cannot prompt twice); otherwise it only looks', () => {
  assert.strictEqual(instinctView.checkAgainAllows('denied'), true);
  for (const sending of ['unknown', 'allowed', undefined, null]) assert.strictEqual(instinctView.checkAgainAllows(sending), false, String(sending));
});

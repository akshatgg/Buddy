'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { Helper, DEFAULT_TIMEOUTS } = require('../src/main/helper');

/** Stands in for child_process.spawn: each child records what it was sent. */
function fakeSpawn() {
  const children = [];
  function spawnImpl(bin, args, options) {
    const child = new EventEmitter();
    Object.assign(child, { bin, args, options, stdin: new PassThrough(), stdout: new PassThrough(), written: [] });
    child.stdin.on('data', (d) => {
      for (const line of d.toString().trim().split('\n')) child.written.push(JSON.parse(line));
    });
    child.kill = () => child.emit('exit', 0);
    child.reply = (obj) => child.stdout.write(`${JSON.stringify(obj)}\n`);
    children.push(child);
    return child;
  }
  spawnImpl.children = children;
  return spawnImpl;
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function started(options = {}) {
  const spawnImpl = fakeSpawn();
  const helper = new Helper({ binPath: '/x/buddy-helper', spawnImpl, ...options });
  helper.start();
  return { helper, spawnImpl, child: spawnImpl.children[0] };
}

test('starts the helper with the owner pid', () => {
  const { child } = started({ ownerPid: 42 });
  assert.strictEqual(child.bin, '/x/buddy-helper');
  assert.deepStrictEqual(child.args, ['--owner-pid', '42']);
});

test('call sends one JSON line and resolves with the reply', async () => {
  const { helper, child } = started();
  const pending = helper.call('captureSelection', { pid: 7, selectAll: false });
  await tick();
  assert.deepStrictEqual(child.written[0], { id: 1, cmd: 'captureSelection', args: { pid: 7, selectAll: false } });
  child.reply({ id: 1, ok: true, result: { text: 'hello' } });
  assert.deepStrictEqual(await pending, { text: 'hello' });
});

test('an error reply rejects with its code and message', async () => {
  const { helper, child } = started();
  const pending = helper.call('captureSelection', { pid: 7 });
  child.reply({ id: 1, ok: false, error: { code: 'secure_field', message: "I don't read password fields." } });
  await assert.rejects(pending, { code: 'secure_field', message: "I don't read password fields." });
});

test('press and windowTitle: what Send and Undo ask of the helper, and what comes back', async () => {
  const { helper, child } = started();
  const pressed = helper.call('press', { pid: 7, key: 'return', modifiers: ['cmd'] });
  const title = helper.call('windowTitle', { pid: 7 });
  const refused = helper.call('press', { pid: 7, key: 'z', modifiers: ['ctrl'] });
  await tick();
  assert.deepStrictEqual(child.written, [
    { id: 1, cmd: 'press', args: { pid: 7, key: 'return', modifiers: ['cmd'] } },
    { id: 2, cmd: 'windowTitle', args: { pid: 7 } },
    { id: 3, cmd: 'press', args: { pid: 7, key: 'z', modifiers: ['ctrl'] } },
  ]);
  child.reply({ id: 1, ok: true, result: { via: 'activate' } });
  child.reply({ id: 2, ok: true, result: { title: 'Inbox - Gmail' } });
  child.reply({ id: 3, ok: false, error: { code: 'secure_field', message: "I don't type into password fields." } });
  assert.deepStrictEqual(await pressed, { via: 'activate' });
  assert.deepStrictEqual(await title, { title: 'Inbox - Gmail' });
  await assert.rejects(refused, { code: 'secure_field', message: "I don't type into password fields." });
  helper.stop();
});

test('notch: asked with no arguments, and the screens with a notch come back as the helper lists them', async () => {
  const { helper, child } = started();
  const pending = helper.call('notch');
  await tick();
  assert.deepStrictEqual(child.written, [{ id: 1, cmd: 'notch', args: {} }]);
  const notches = [{ screen: { x: 0, y: 0, width: 1512, height: 982 }, notch: { x: 666, y: 0, width: 180, height: 37 } }];
  child.reply({ id: 1, ok: true, result: { notches } });
  assert.deepStrictEqual(await pending, { notches });
  // A Mac without one answers an empty list; a helper that cannot say fails like any other call.
  const none = helper.call('notch');
  child.reply({ id: 2, ok: true, result: { notches: [] } });
  assert.deepStrictEqual(await none, { notches: [] });
  const failing = helper.call('notch');
  child.reply({ id: 3, ok: false, error: { code: 'failed', message: 'Something went wrong. Try again.' } });
  await assert.rejects(failing, { code: 'failed' });
  helper.stop();
});

test('frontApp events update lastApp', async () => {
  const { helper, child } = started();
  assert.strictEqual(helper.lastApp, null);
  child.reply({ event: 'frontApp', pid: 9, bundleId: 'com.google.Chrome', name: 'Google Chrome' });
  await tick();
  assert.deepStrictEqual(helper.lastApp, { pid: 9, bundleId: 'com.google.Chrome', name: 'Google Chrome' });
});

test('if the helper dies, waiting calls fail and it is restarted', async () => {
  const { helper, spawnImpl, child } = started({ restartMs: 5 });
  const pending = helper.call('ping');
  child.emit('exit', 1);
  await assert.rejects(pending, { code: 'helper_exit' });
  await sleep(30);
  assert.strictEqual(spawnImpl.children.length, 2);
  helper.stop();
});

test('stop does not restart it', async () => {
  const { helper, spawnImpl } = started({ restartMs: 5 });
  helper.stop();
  await sleep(30);
  assert.strictEqual(spawnImpl.children.length, 1);
});

test('a call with no helper running fails straight away', async () => {
  const helper = new Helper({ binPath: 'b', spawnImpl: fakeSpawn() });
  await assert.rejects(helper.call('ping'), { code: 'helper_down' });
});

test('a call that gets no answer times out', async () => {
  const { helper } = started({ timeouts: { default: 10 } });
  await assert.rejects(helper.call('ping'), { code: 'timeout' });
  helper.stop();
});

test('a write error on the helper pipe does not throw', () => {
  const { helper, child } = started();
  assert.doesNotThrow(() => child.stdin.emit('error', new Error('EPIPE')));
  helper.stop();
});

test('if the helper cannot be spawned, waiting calls fail and it is retried', async () => {
  const { helper, spawnImpl, child } = started({ restartMs: 5 });
  const pending = helper.call('ping');
  child.emit('error', new Error('spawn ENOENT'));
  await assert.rejects(pending, { code: 'helper_exit' });
  await sleep(30);
  assert.strictEqual(spawnImpl.children.length, 2);
  helper.stop();
});

test('a helper that keeps crashing is restarted more slowly each time', async () => {
  const { helper, spawnImpl, child } = started({ restartMs: 5 });
  child.reply({ event: 'frontApp', pid: 1, bundleId: 'a', name: 'A' });
  await tick();
  child.emit('exit', 1);
  await sleep(20);
  spawnImpl.children[1].reply({ event: 'frontApp', pid: 1, bundleId: 'a', name: 'A' });
  await tick();
  spawnImpl.children[1].emit('exit', 1);
  assert.strictEqual(helper.nextRestartMs, 20);
  helper.stop();
});

test('the helper starts without a console window of its own (Windows would open one for it)', () => {
  const { helper, child } = started();
  assert.strictEqual(child.options.windowsHide, true);
  helper.stop();
});

test('its failures are told in words that fit the Mac and Windows alike', async () => {
  const idle = new Helper({ binPath: 'b', spawnImpl: fakeSpawn() });
  await assert.rejects(idle.call('ping'), { code: 'helper_down', message: "Buddy's helper is not running." });

  const slow = started({ timeouts: { default: 10 } });
  await assert.rejects(slow.helper.call('ping'), { code: 'timeout', message: "Buddy's helper took too long." });
  slow.helper.stop();

  const { helper, child } = started();
  const failing = helper.call('ping');
  child.reply({ id: 1, ok: false });
  await assert.rejects(failing, { code: 'failed', message: "Buddy's helper failed." });
  const waiting = helper.call('ping');
  helper.stop();
  await assert.rejects(waiting, { code: 'helper_exit', message: "Buddy's helper stopped. Try again." });
});

test('a helper that does not answer in time is stopped and started afresh: a hung app must not leave every later call waiting', async () => {
  const { helper, spawnImpl } = started({ timeouts: { ping: 10, default: 1000 }, restartMs: 5 });
  const waiting = helper.call('frontmost');
  await assert.rejects(helper.call('ping'), { code: 'timeout' });
  await assert.rejects(waiting, { code: 'helper_exit' }, 'the calls queued behind it fail with it');
  await sleep(30);
  assert.strictEqual(spawnImpl.children.length, 2, 'and a new helper is started');
  helper.stop();
});

test('reading the selection, pasting and pressing keys wait on the person\'s app, so they get 10 seconds; WhatsApp 15 to find and 20 to send or call; other calls get 5', () => {
  assert.deepStrictEqual(DEFAULT_TIMEOUTS, {
    screenshot: 10_000,
    captureSelection: 10_000,
    paste: 10_000,
    press: 10_000,
    waFind: 15_000,
    waSend: 20_000,
    waCall: 20_000,
    axTree: 8_000,
    axAct: 6_000,
    menu: 6_000,
    keys: 6_000,
    typeText: 30_000,
    insertText: 30_000,
    hitTest: 3_000,
    screenshotScreen: 10_000,
    screenshotRegion: 10_000,
    settle: 12_000,
    apps: 15_000,
    openApp: 8_000,
    default: 5_000,
  });
});

test('waFind and waSend: what messaging on WhatsApp asks of the helper, and what comes back', async () => {
  const { helper, child } = started();
  const found = helper.call('waFind', { name: 'Priya' });
  const sent = helper.call('waSend', { name: 'Priya Sharma', text: 'Running late' });
  const refused = helper.call('waSend', { name: 'Priya Sharma', text: 'Running late' });
  await tick();
  assert.deepStrictEqual(child.written, [
    { id: 1, cmd: 'waFind', args: { name: 'Priya' } },
    { id: 2, cmd: 'waSend', args: { name: 'Priya Sharma', text: 'Running late' } },
    { id: 3, cmd: 'waSend', args: { name: 'Priya Sharma', text: 'Running late' } },
  ]);
  child.reply({ id: 1, ok: true, result: { chats: ['Priya Sharma', 'Priya Verma'] } });
  child.reply({ id: 2, ok: true, result: { chat: 'Priya Sharma' } });
  child.reply({ id: 3, ok: false, error: { code: 'wrong_chat', message: "That opened the wrong chat, so I didn't send it." } });
  assert.deepStrictEqual(await found, { chats: ['Priya Sharma', 'Priya Verma'] });
  assert.deepStrictEqual(await sent, { chat: 'Priya Sharma' });
  await assert.rejects(refused, { code: 'wrong_chat', message: "That opened the wrong chat, so I didn't send it." });
  helper.stop();
});

test('waCall: what a WhatsApp call asks of the helper, and what comes back', async () => {
  const { helper, child } = started();
  const called = helper.call('waCall', { name: 'Prince Sharma', video: true });
  const unsure = helper.call('waCall', { name: 'Prince Sharma', video: false });
  await tick();
  assert.deepStrictEqual(child.written, [
    { id: 1, cmd: 'waCall', args: { name: 'Prince Sharma', video: true } },
    { id: 2, cmd: 'waCall', args: { name: 'Prince Sharma', video: false } },
  ]);
  child.reply({ id: 1, ok: true, result: { chat: 'Prince Sharma' } });
  child.reply({ id: 2, ok: false, error: { code: 'call_unsure', message: "I'm not sure the call started. Check WhatsApp." } });
  assert.deepStrictEqual(await called, { chat: 'Prince Sharma' });
  await assert.rejects(unsure, { code: 'call_unsure' });
  helper.stop();
});

test('waFind gets its own 15 seconds and waSend its 20, not the 5 other calls get', async () => {
  const { helper } = started({ timeouts: { ...DEFAULT_TIMEOUTS, waFind: 30, waSend: 60, default: 10 } });
  const t0 = Date.now();
  await assert.rejects(helper.call('waFind', { name: 'Priya' }), { code: 'timeout' });
  const found = Date.now() - t0;
  assert.ok(found >= 25, `waFind waited ${found} ms, its own timeout`);
  helper.stop();
  const second = started({ timeouts: { ...DEFAULT_TIMEOUTS, waFind: 30, waSend: 60, default: 10 } });
  const t1 = Date.now();
  await assert.rejects(second.helper.call('waSend', { name: 'Priya', text: 'hi' }), { code: 'timeout' });
  assert.ok(Date.now() - t1 >= 55, 'waSend waited its own, longer timeout');
  second.helper.stop();
});

test('says when a helper has started: the first time, and after each restart', async () => {
  const spawnImpl = fakeSpawn();
  const helper = new Helper({ binPath: '/x/buddy-helper', spawnImpl, restartMs: 5 });
  let starts = 0;
  helper.on('started', () => {
    starts += 1;
  });
  helper.start();
  assert.strictEqual(starts, 1);
  spawnImpl.children[0].emit('exit', 1);
  await sleep(30);
  assert.strictEqual(starts, 2, 'a new helper after the old one exited');
  helper.stop();
});

test('passes on what the helper reports about the keys', async () => {
  const { helper, child } = started();
  const heard = [];
  helper.on('keys', (event) => heard.push(event));
  child.reply({ event: 'keys', kind: 'flags', keyCode: 61, flags: 524608, t: 1000 });
  child.reply({ event: 'keys', kind: 'other' });
  await tick();
  assert.deepStrictEqual(heard, [
    { event: 'keys', kind: 'flags', keyCode: 61, flags: 524608, t: 1000 },
    { event: 'keys', kind: 'other' },
  ]);
  helper.stop();
});

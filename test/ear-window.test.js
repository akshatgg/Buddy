'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const { createEarWindow } = require('../src/main/ear-window');

const PAGE = path.join(__dirname, '..', 'src', 'renderer', 'ear', 'index.html');
const PRELOAD = path.join(__dirname, '..', 'src', 'preload', 'ear.js');

function setup(t, { model = null, idleMs = 120000, hearing = null, loadGate = null } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const made = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.destroyed = false;
      this.sent = [];
      this.events = {};
      this.handlers = {};
      const win = this;
      this.webContents = {
        on(event, fn) { win.handlers[event] = fn; },
        setWindowOpenHandler(fn) { win.openHandler = fn; },
        isDestroyed: () => win.destroyed,
        send(channel, value) { win.sent.push([channel, value]); },
        postMessage(channel, value, ports) { win.sent.push([channel, value, ports]); },
      };
      made.push(this);
    }
    loadFile(file, options) { this.loaded = file; this.loadOptions = options; return loadGate || Promise.resolve(); }
    on(event, fn) { this.events[event] = fn; }
    isDestroyed() { return this.destroyed; }
    close() { this.destroy(); }
    destroy() { this.destroyed = true; this.events.closed?.(); }
  }
  const ipcMain = new EventEmitter();
  ipcMain.handlers = {};
  ipcMain.handle = (channel, fn) => { ipcMain.handlers[channel] = fn; };
  const ear = createEarWindow({ BrowserWindow: FakeWindow, ipcMain, idleMs, model, hearing });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  /** The page answers the command sent last. */
  const answer = (win, result, sender = win.webContents) => {
    const [, msg] = win.sent.filter(([c]) => c === 'ear:do').at(-1);
    ipcMain.emit('ear:done', { sender }, { id: msg.id, result });
  };
  return { ear, made, ipcMain, answer, tick };
}

test('call makes the hidden window on first use and sends ear:do; the page answers', async (t) => {
  const { ear, made, answer, tick } = setup(t);
  assert.strictEqual(made.length, 0);
  const p = ear.call('say', { text: 'Send it?' });
  await tick();
  assert.strictEqual(made.length, 1);
  const w = made[0];
  assert.strictEqual(w.options.show, false);
  assert.strictEqual(w.options.skipTaskbar, true);
  assert.strictEqual(w.options.focusable, false);
  assert.deepStrictEqual(w.options.webPreferences, { preload: PRELOAD, sandbox: true, contextIsolation: true, backgroundThrottling: false });
  assert.strictEqual(w.loaded, PAGE);
  assert.strictEqual(w.sent[0][0], 'ear:do');
  assert.deepStrictEqual({ cmd: w.sent[0][1].cmd, args: w.sent[0][1].args }, { cmd: 'say', args: { text: 'Send it?' } });
  answer(w, {});
  assert.deepStrictEqual(await p, {});
  ear.call('say', { text: 'again' });
  await tick();
  assert.strictEqual(made.length, 1, 'the same window');
});

test('ear:done from another page is ignored', async (t) => {
  const { ear, made, answer, tick } = setup(t);
  const p = ear.call('hear', {});
  await tick();
  let done = false;
  p.then(() => { done = true; });
  answer(made[0], { text: 'yes' }, { other: true });
  await tick();
  assert.strictEqual(done, false);
  answer(made[0], { text: 'no' });
  assert.deepStrictEqual(await p, { text: 'no' });
});

test('a page that crashes resolves every call with gone, and the next call makes a new window', async (t) => {
  const { ear, made, tick } = setup(t);
  const a = ear.call('hear', {});
  const b = ear.call('listen', {});
  await tick();
  made[0].handlers['render-process-gone']({}, { reason: 'crashed' });
  assert.deepStrictEqual(await a, { gone: true });
  assert.deepStrictEqual(await b, { gone: true });
  ear.call('say', { text: 'x' });
  await tick();
  assert.strictEqual(made.length, 2);
});

test('a page that does not load is gone too', async (t) => {
  const { ear, made, tick } = setup(t);
  const p = ear.call('say', {});
  await tick();
  made[0].handlers['did-fail-load']({}, -6, 'nope', 'file:///x', true);
  assert.deepStrictEqual(await p, { gone: true });
});

test('the 120 s cap answers gone and tells the page to stop', async (t) => {
  const { ear, made, tick } = setup(t);
  const p = ear.call('hear', {});
  await tick();
  t.mock.timers.tick(120000);
  assert.deepStrictEqual(await p, { gone: true });
  assert.ok(made[0].sent.some(([c]) => c === 'ear:stop'));
});

test('stop() sends ear:stop', async (t) => {
  const { ear, made, tick } = setup(t);
  ear.stop(); // no window: nothing
  ear.call('hear', {});
  await tick();
  ear.stop();
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:stop', undefined]);
});

test('the window closes idleMs after the last call, unless kept', async (t) => {
  const { ear, made, answer, tick } = setup(t, { idleMs: 1000 });
  const p = ear.call('say', {});
  await tick();
  answer(made[0], {});
  await p;
  t.mock.timers.tick(999);
  assert.strictEqual(made[0].destroyed, false);
  t.mock.timers.tick(1);
  assert.strictEqual(made[0].destroyed, true);

  const q = ear.call('say', {});
  await tick();
  ear.keep(true);
  answer(made[1], {});
  await q;
  t.mock.timers.tick(5000);
  assert.strictEqual(made[1].destroyed, false);
  ear.keep(false);
  t.mock.timers.tick(1000);
  assert.strictEqual(made[1].destroyed, true);
});

test('the page gets the model only from the ear page', async (t) => {
  const bytes = Buffer.from([1, 2, 3]);
  const { ear, made, ipcMain, tick } = setup(t, { model: { ready: () => true, bytes: async () => bytes } });
  ear.call('hear', {});
  await tick();
  const mine = await ipcMain.handlers['ear:model']({ sender: made[0].webContents });
  assert.deepStrictEqual(Buffer.from(mine.bytes), bytes);
  assert.deepStrictEqual(await ipcMain.handlers['ear:model']({ sender: {} }), {});
});

test('no model yet: the page gets nothing', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t, { model: { ready: () => false, bytes: async () => Buffer.alloc(1) } });
  ear.call('hear', {});
  await tick();
  assert.deepStrictEqual(await ipcMain.handlers['ear:model']({ sender: made[0].webContents }), {});
});

// ---- the wake loop ----

test('wake sends ear:wake to the page; null ends it and never makes a window', async (t) => {
  const { ear, made, tick } = setup(t);
  await ear.wake(null);
  assert.strictEqual(made.length, 0);
  const args = { phrases: ['hey rahul', 'hey buddy'], floor: 0.6, testOnly: false };
  await ear.wake(args);
  await tick();
  assert.strictEqual(made.length, 1);
  assert.deepStrictEqual(made[0].sent.filter(([c]) => c === 'ear:wake'), [['ear:wake', args]]);
  await ear.wake(null);
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:wake', null]);
});

function fakeHearing({ running = true } = {}) {
  const h = { running: () => running, made: 0, restart: [], broken: 0, onRestart: (fn) => h.restart.push(fn), broken_: null };
  h.broken = () => { h.brokenCalls = (h.brokenCalls || 0) + 1; };
  h.portForPage = () => ({ port: ++h.made });
  h.stop = () => { running = false; };
  return h;
}

test('with the hearing worker running, the port goes in the SAME message as the wake args', async (t) => {
  const hearing = fakeHearing();
  const { ear, made, tick } = setup(t, { hearing });
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  await ear.wake(args);
  await tick();
  assert.deepStrictEqual(made[0].sent, [['ear:wake', args, [{ port: 1 }]]]);
});

test('without the worker there is no port (and without hearing at all, as the tests above, none either)', async (t) => {
  const { ear, made, tick } = setup(t, { hearing: fakeHearing({ running: false }) });
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  await ear.wake(args);
  await tick();
  assert.deepStrictEqual(made[0].sent, [['ear:wake', args]]);
});

test('ending the loop sends no port; a worker that began again after a crash sends the loop and a new port to the page', async (t) => {
  const hearing = fakeHearing();
  const { ear, made, tick } = setup(t, { hearing });
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  await ear.wake(args);
  await tick();
  await ear.wake(null);
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:wake', null]);
  assert.strictEqual(hearing.made, 1);
  await ear.wake(args);
  await tick();
  hearing.restart[0]();
  await tick();
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:wake', args, [{ port: 3 }]]);
  assert.strictEqual(hearing.made, 3);
});

test('a worker that restarts while the page is still loading is sent to the page only once it has loaded, port and args together', async (t) => {
  let open;
  const loadGate = new Promise((resolve) => { open = resolve; });
  const hearing = fakeHearing();
  const { ear, made, tick } = setup(t, { hearing, loadGate });
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  ear.wake(args);
  await tick();
  hearing.restart[0]();
  await tick();
  assert.deepStrictEqual(made[0].sent, [], 'nothing reaches a page that has not loaded');
  open();
  await tick();
  await tick();
  assert.ok(made[0].sent.length >= 1);
  for (const [channel, value, ports] of made[0].sent) {
    assert.strictEqual(channel, 'ear:wake');
    assert.deepStrictEqual(value, args);
    assert.strictEqual(ports.length, 1, 'every wake carries its own port');
  }
  assert.strictEqual(new Set(made[0].sent.map((m) => m[2][0].port)).size, made[0].sent.length, 'and no port is sent twice');
});

test('the page saying its port went quiet reaches the hearing worker\'s broken(), from the ear\'s own page only', async (t) => {
  const hearing = fakeHearing();
  const { ear, made, ipcMain, tick } = setup(t, { hearing });
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  ipcMain.emit('ear:hearing-dead', { sender: {} });
  assert.strictEqual(hearing.brokenCalls, undefined);
  ipcMain.emit('ear:hearing-dead', { sender: made[0].webContents });
  assert.strictEqual(hearing.brokenCalls, 1);
});

test('the page\'s woke and request reach main\'s listeners, only from the ear\'s own page', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  await tick();
  const seen = [];
  ear.on('woke', (m) => seen.push(['woke', m]));
  ear.on('request', (r) => seen.push(r));
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'AAAA' });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, {});
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'A'.repeat(200000) });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 5 });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'AAAA', asks: true });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'AAAA', asks: 'yes' });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'AAAA', engine: 'kws' });
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'AAAA', engine: 'other' });
  ipcMain.emit('ear:request', { sender: made[0].webContents }, { audio: 'x', phrase: 'AAAA' });
  ipcMain.emit('ear:request', { sender: made[0].webContents }, { audio: 5 });
  ipcMain.emit('ear:woke', { sender: {} }, { phrase: 'AAAA' });
  ipcMain.emit('ear:request', { sender: {} }, { audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(seen, [
    ['woke', { phrase: 'AAAA', asks: false, engine: 'vosk' }], ['woke', { phrase: null, asks: false, engine: 'vosk' }],
    ['woke', { phrase: null, asks: false, engine: 'vosk' }], ['woke', { phrase: null, asks: false, engine: 'vosk' }],
    ['woke', { phrase: 'AAAA', asks: true, engine: 'vosk' }], ['woke', { phrase: 'AAAA', asks: false, engine: 'vosk' }],
    ['woke', { phrase: 'AAAA', asks: false, engine: 'kws' }], ['woke', { phrase: 'AAAA', asks: false, engine: 'vosk' }],
    { audio: 'x', phrase: 'AAAA', text: null }, { audio: null, phrase: null, text: null },
  ]);
  ipcMain.emit('ear:woke', { sender: made[0].webContents }, { phrase: 'A'.repeat(128000) });
  assert.strictEqual(seen.at(-1)[1].phrase.length, 128000, 'the longest clip is kept');
});

test("the page's started (a voice began a follow-up request) reaches main's listeners, only from the ear's own page", async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  await tick();
  let started = 0;
  ear.on('started', () => { started += 1; });
  ipcMain.emit('ear:started', { sender: made[0].webContents });
  ipcMain.emit('ear:started', { sender: {} });
  assert.strictEqual(started, 1);
});

test('the idle close does not take the window while the loop is kept', async (t) => {
  const { ear, made, tick } = setup(t);
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  ear.keep(true);
  await tick();
  t.mock.timers.tick(10 * 60 * 1000);
  assert.strictEqual(made[0].destroyed, false);
});

test('a window that goes while the loop runs is told to the listeners', async (t) => {
  const { ear, made, tick } = setup(t);
  let gone = 0;
  ear.on('gone', () => { gone += 1; });
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  await tick();
  made[0].destroy();
  assert.strictEqual(gone, 1);
});

test('an ear:request with no message at all is a request with no audio and no phrase, not a crash', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  await tick();
  const seen = [];
  ear.on('request', (r) => seen.push(r));
  ipcMain.emit('ear:request', { sender: made[0].webContents }, null);
  assert.deepStrictEqual(seen, [{ audio: null, phrase: null, text: null }]);
});

test('a window made only to list the voices is loaded quietly; any other is not', async (t) => {
  const a = setup(t);
  const p = a.ear.call('voices', {}, { quiet: true });
  await a.tick();
  assert.deepStrictEqual(a.made[0].loadOptions, { query: { quiet: '1' } });
  a.answer(a.made[0], { voices: [] });
  await p;
});

test('a window made for any other command is not loaded quietly', async (t) => {
  const b = setup(t);
  const q = b.ear.call('say', { text: 'Hi' });
  await b.tick();
  assert.strictEqual(b.made[0].loadOptions, undefined);
  b.answer(b.made[0], {});
  await q;
});

test('once Buddy quits no window is made: the loop is not told the window went, wake does nothing and call answers gone', async (t) => {
  const { ear, made, tick } = setup(t);
  let gone = 0;
  ear.on('gone', () => { gone += 1; });
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  await tick();
  ear.quit();
  made[0].destroy(); // the quit closes it
  assert.strictEqual(gone, 0);
  await ear.wake({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  assert.deepStrictEqual(await ear.call('say', { text: 'Bye' }), { gone: true });
  assert.strictEqual(made.length, 1);
});

test('a request the page already had written down early arrives as its words, with no audio', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  const seen = [];
  ear.on('request', (r) => seen.push(r));
  const page = { sender: made[0].webContents };
  ipcMain.emit('ear:request', page, { audio: null, phrase: 'AAAA', text: '  open chrome ' });
  ipcMain.emit('ear:request', page, { audio: null, text: '   ' });
  ipcMain.emit('ear:request', page, { audio: null, text: 5 });
  ipcMain.emit('ear:request', page, { audio: null, text: 'x'.repeat(5000) });
  ipcMain.emit('ear:request', { sender: {} }, { text: 'open chrome' });
  assert.deepStrictEqual(seen, [
    { audio: null, phrase: 'AAAA', text: 'open chrome' }, { audio: null, phrase: null, text: null },
    { audio: null, phrase: null, text: null }, { audio: null, phrase: null, text: null },
  ]);
});

test('ear:early hands a recording so far to main and answers its words, only for the ear page and only a recording', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  const asked = [];
  ear.on('early', async (m) => { asked.push(m); return { ok: true, text: 'open chrome' }; });
  const early = ipcMain.handlers['ear:early'];
  const page = { sender: made[0].webContents };
  assert.deepStrictEqual(await early(page, { audio: 'UklG', phrase: 'AAAA' }), { ok: true, text: 'open chrome' });
  assert.deepStrictEqual(asked, [{ audio: 'UklG', phrase: 'AAAA' }]);
  assert.deepStrictEqual(await early(page, { audio: 'UklG', phrase: 7 }), { ok: true, text: 'open chrome' });
  assert.strictEqual(asked[1].phrase, null);
  for (const bad of [null, {}, { audio: 5 }, { audio: '' }, { audio: 'x'.repeat(2_800_001) }]) assert.deepStrictEqual(await early(page, bad), { ok: false });
  assert.deepStrictEqual(await early({ sender: {} }, { audio: 'UklG' }), { ok: false }, 'not the ear page');
  assert.strictEqual(asked.length, 2, 'main was asked only for the two real ones');
});

test('ear:early answers not ok when main refuses, fails or has no listener', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  const page = { sender: made[0].webContents };
  assert.deepStrictEqual(await ipcMain.handlers['ear:early'](page, { audio: 'UklG' }), { ok: false }, 'no listener');
  let answer = { ok: false };
  ear.on('early', async () => answer);
  assert.deepStrictEqual(await ipcMain.handlers['ear:early'](page, { audio: 'UklG' }), { ok: false });
  answer = { ok: true };
  assert.deepStrictEqual(await ipcMain.handlers['ear:early'](page, { audio: 'UklG' }), { ok: false }, 'no words');
  ear.on('early', async () => { throw new Error('x'); });
  answer = { ok: true, text: 'a' };
  assert.deepStrictEqual(await ipcMain.handlers['ear:early'](page, { audio: 'UklG' }), { ok: true, text: 'a' }, 'the first listener answers');
});

test('follow: the page is told live with ear:follow, and a loop that starts again (a crash, new phrases) gets it in its wake args', async (t) => {
  const { ear, made, tick } = setup(t);
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  await ear.wake(args);
  await tick();
  ear.follow(true);
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:follow', true]);
  await ear.wake({ ...args, phrases: ['hey max', 'hey buddy'] });
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:wake', { phrases: ['hey max', 'hey buddy'], floor: 0.6, follow: true }]);
  ear.follow(false);
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:follow', false]);
  await ear.wake(args);
  assert.deepStrictEqual(made[0].sent.at(-1), ['ear:wake', args], 'off: the args are as they were sent');
});

test('follow: with no window there is nobody to tell, and no window is made for it', async (t) => {
  const { ear, made } = setup(t);
  ear.follow(true);
  assert.strictEqual(made.length, 0);
});

test('a request the page took without a wake phrase (follow-up) says so; any other says nothing', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  const seen = [];
  ear.on('request', (r) => seen.push(r));
  const page = { sender: made[0].webContents };
  ipcMain.emit('ear:request', page, { audio: 'x', phrase: 'AAAA', follow: true });
  ipcMain.emit('ear:request', page, { audio: 'x', phrase: 'AAAA', follow: 'yes' });
  assert.deepStrictEqual(seen, [{ audio: 'x', phrase: 'AAAA', text: null, follow: true }, { audio: 'x', phrase: 'AAAA', text: null }]);
});

test('a short follow-up (little voice) says so; short alone, without follow, says nothing', async (t) => {
  const { ear, made, ipcMain, tick } = setup(t);
  await ear.wake({ phrases: ['hey buddy'], floor: 0.6 });
  await tick();
  const seen = [];
  ear.on('request', (r) => seen.push(r));
  const page = { sender: made[0].webContents };
  ipcMain.emit('ear:request', page, { audio: 'x', phrase: 'AAAA', follow: true, short: true });
  ipcMain.emit('ear:request', page, { audio: 'x', phrase: 'AAAA', follow: true, short: 'yes' });
  ipcMain.emit('ear:request', page, { audio: 'x', phrase: 'AAAA', short: true });
  assert.deepStrictEqual(seen, [
    { audio: 'x', phrase: 'AAAA', text: null, follow: true, short: true },
    { audio: 'x', phrase: 'AAAA', text: null, follow: true },
    { audio: 'x', phrase: 'AAAA', text: null },
  ]);
});

test('pcm() sends the natural voice\'s sound to the page once it has loaded, in order; false with no page', async (t) => {
  let open;
  const gate = new Promise((resolve) => { open = resolve; });
  const { ear, made, tick } = setup(t, { loadGate: gate });
  assert.strictEqual(await ear.pcm({ job: 1, seq: 0 }), false, 'no window yet: nothing is made for sound');
  assert.strictEqual(made.length, 0);
  ear.call('say', { natural: { job: 1 } });
  await tick();
  const first = ear.pcm({ job: 1, seq: 0 });
  const second = ear.pcm({ job: 1, end: true });
  await tick();
  assert.deepStrictEqual(made[0].sent.filter(([c]) => c === 'ear:pcm'), [], 'not before the page has loaded');
  open();
  assert.deepStrictEqual(await Promise.all([first, second]), [true, true]);
  assert.deepStrictEqual(made[0].sent.filter(([c]) => c === 'ear:pcm').map(([, m]) => m), [{ job: 1, seq: 0 }, { job: 1, end: true }]);
});

test('pcm() is false once the page is gone', async (t) => {
  const { ear, made, tick } = setup(t);
  ear.call('say', {});
  await tick();
  made[0].destroy();
  assert.strictEqual(await ear.pcm({ job: 1, seq: 0 }), false);
});

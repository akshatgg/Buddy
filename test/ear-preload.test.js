'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

/** Loads src/preload/ear.js against a fake electron and a fake window; answers what it registered and did. */
function loadPreload(t) {
  const handlers = {};
  const exposed = {};
  const posted = [];
  const sent = [];
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api; } },
    ipcRenderer: { on: (channel, fn) => { handlers[channel] = fn; }, send: (...a) => sent.push(a), invoke: async () => ({}) },
  };
  const before = global.window;
  global.window = { postMessage: (...a) => posted.push(a) };
  const load = Module._load;
  Module._load = function patched(request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };
  const file = require.resolve('../src/preload/ear.js');
  delete require.cache[file];
  try {
    require(file);
  } finally {
    Module._load = load;
    t.after(() => { global.window = before; delete require.cache[file]; });
  }
  return { handlers, exposed, posted, sent };
}

test('ear:wake and its port reach the page as ONE message of its window, so a port is never paired with another wake', (t) => {
  const { handlers, posted } = loadPreload(t);
  const port = { name: 'port' };
  const args = { phrases: ['hey buddy'], floor: 0.6 };
  handlers['ear:wake']({ ports: [port] }, args);
  assert.deepStrictEqual(posted, [[{ buddyEarWake: true, args }, '*', [port]]]);
});

test('a wake without a port, and the end of the loop (null), come the same way with no ports', (t) => {
  const { handlers, posted } = loadPreload(t);
  handlers['ear:wake']({ ports: [] }, { phrases: ['hey buddy'] });
  handlers['ear:wake']({}, null);
  assert.deepStrictEqual(posted, [
    [{ buddyEarWake: true, args: { phrases: ['hey buddy'] } }, '*', []],
    [{ buddyEarWake: true, args: null }, '*', []],
  ]);
});

test('the page can say a voice began a follow-up request', (t) => {
  const { exposed, sent } = loadPreload(t);
  exposed.ear.started();
  assert.deepStrictEqual(sent, [['ear:started']]);
});

test('the page can say its port went quiet, and hand woke the engine that heard it', (t) => {
  const { exposed, sent } = loadPreload(t);
  exposed.ear.hearingDead();
  exposed.ear.woke({ phrase: 'AAAA', asks: true, engine: 'kws' });
  exposed.ear.woke({ asks: false, engine: 'whatever' });
  assert.deepStrictEqual(sent, [
    ['ear:hearing-dead'],
    ['ear:woke', { phrase: 'AAAA', asks: true, engine: 'kws' }],
    ['ear:woke', { phrase: null, asks: false, engine: 'vosk' }],
  ]);
  assert.strictEqual(exposed.ear.onWake, undefined, 'the wake no longer goes over the bridge: a port cannot');
});

test('follow: ear:follow reaches the page, and a follow-up request is marked', (t) => {
  const { handlers, exposed, sent } = loadPreload(t);
  const seen = [];
  exposed.ear.onFollow((on) => seen.push(on));
  handlers['ear:follow']({}, true);
  handlers['ear:follow']({}, 0);
  assert.deepStrictEqual(seen, [true, false]);
  exposed.ear.request('AAAA', 'BBBB', null, true);
  exposed.ear.request('AAAA', null, 'hi');
  exposed.ear.request('AAAA', 'BBBB', null, true, true);
  exposed.ear.request('AAAA', 'BBBB', null, false, true); // short only means something for a follow-up
  assert.deepStrictEqual(sent, [
    ['ear:request', { audio: 'AAAA', phrase: 'BBBB', text: null, follow: true }],
    ['ear:request', { audio: 'AAAA', phrase: null, text: 'hi' }],
    ['ear:request', { audio: 'AAAA', phrase: 'BBBB', text: null, follow: true, short: true }],
    ['ear:request', { audio: 'AAAA', phrase: 'BBBB', text: null }],
  ]);
});

test('the natural voice\'s sound reaches the page through onPcm, from main only', (t) => {
  const { handlers, exposed } = loadPreload(t);
  const got = [];
  exposed.ear.onPcm((m) => got.push(m));
  handlers['ear:pcm']({}, { job: 1, seq: 0, samples: new ArrayBuffer(8), rate: 24000 });
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].job, 1);
});

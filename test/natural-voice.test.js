'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createNaturalVoice } = require('../src/main/natural-voice');

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Stand-ins for the ear, the voice worker's client and the model; the test says when the line is spoken. */
function setup({ on = true, ready = true, available = true, voiceId = 'af_heart', sayResult = null, fixedLines = [], cached = {}, failure = null, loaded = true } = {}) {
  const state = { on, ready, available, voiceId };
  const pcm = [];
  const jobs = [];
  const flags = { loaded, busy: false };
  const cacheData = new Map(Object.entries(cached)); // `${voice}|${text}` -> ArrayBuffer
  const stored = [];
  let failureNow = failure;
  const gone = [];
  const ready_ = [];
  const waits = [];
  let ids = 1000;
  let release = null;
  const earSays = [];
  const ear = {
    pcm: async (m) => { pcm.push(m); return true; },
    call: async (cmd, args) => {
      earSays.push([cmd, args]);
      if (sayResult) return sayResult(args);
      return new Promise((resolve) => { release = resolve; });
    },
  };
  const tts = {
    available: () => state.available,
    loaded: () => flags.loaded,
    busy: () => flags.busy,
    newId: () => ++ids,
    resets: 0,
    reset() { this.resets += 1; },
    onGiveUp: (fn) => gone.push(fn),
    onReady: (fn) => ready_.push(fn),
    warmed: 0,
    warm() { this.warmed += 1; },
    cancelAll() { jobs.forEach((j) => j.cancel()); },
    speak(request, h) {
      if (!state.available) return null;
      const job = { id: jobs.length + 1, request, h, cancelled: false, cancel() { this.cancelled = true; } };
      jobs.push(job);
      return job;
    },
    closed: 0,
    close() { this.closed += 1; },
  };
  const cache = {
    get: async (v, text) => { const b = cacheData.get(`${v}|${text}`); return b ? b.slice(0) : null; },
    put: async (v, text, b) => { cacheData.set(`${v}|${text}`, b); stored.push([v, text, b.byteLength]); },
  };
  const failures = { get: () => failureNow, set: (f) => { failureNow = f; } };
  const model = {
    ready: () => state.ready,
    st: state.ready ? 'ready' : 'missing',
    state() { return this.st; },
    percent: () => 40,
    ensure: async ({ onProgress } = {}) => { model.ensured = (model.ensured || 0) + 1; for (const p of model.progress || []) onProgress?.(p); if (model.fail) throw Object.assign(new Error('x'), { code: 'model_failed', kind: model.fail }); state.ready = true; model.st = 'ready'; },
    removed: 0,
    remove() { this.removed += 1; state.ready = false; this.st = 'missing'; },
  };
  const logs = [];
  let clock = 10000;
  const natural = createNaturalVoice({
    ear, tts, model, enabled: () => state.on, voice: () => state.voiceId, now: () => clock, log: (...a) => logs.push(a.join(' ')),
    cache, fixedLines, failures, wait: async (ms) => { waits.push(ms); flags.busy = false; },
  });
  return {
    natural, state, tts, model, pcm, jobs, earSays, logs, release: (r) => release(r), advance: (ms) => { clock += ms; }, tick,
    flags, stored, cacheData, failure: () => failureNow, gone: (reason) => gone.forEach((fn) => fn(reason)), ready: () => ready_.forEach((fn) => fn()), waits,
  };
}

test('usable only when switched on, the model is there and the worker has not been given up', () => {
  assert.strictEqual(setup().natural.usable(), true);
  assert.strictEqual(setup({ on: false }).natural.usable(), false);
  assert.strictEqual(setup({ ready: false }).natural.usable(), false);
  assert.strictEqual(setup({ available: false }).natural.usable(), false);
});

test('not usable: say() answers used:false and touches nothing', async () => {
  const s = setup({ on: false });
  assert.deepStrictEqual(await s.natural.say('Hello there.'), { used: false });
  assert.strictEqual(s.jobs.length, 0);
  assert.strictEqual(s.earSays.length, 0);
});

test('say() chunks the text, starts the worker line with the chosen voice\'s speaker number, and asks the ear to play that line', async () => {
  const s = setup();
  const p = s.natural.say("Sure! I've opened YouTube in Chrome for you. Anything else?", 'am_michael');
  await s.tick();
  assert.deepStrictEqual(s.jobs[0].request, { chunks: ["Sure! I've opened YouTube in Chrome for you.", 'Anything else?'], sid: 16, speed: 1 });
  assert.deepStrictEqual(s.earSays, [['say', { natural: { job: 1 } }]]);
  s.release({});
  assert.deepStrictEqual(await p, { used: true });
});

test('the voice is the saved one when none is chosen, and when the chosen one is not a natural voice', async () => {
  const s = setup({ voiceId: 'hm_omega' });
  const a = s.natural.say('Hello there.');
  await s.tick();
  assert.strictEqual(s.jobs[0].request.sid, 33);
  s.release({});
  await a;
  const b = s.natural.say('Hello there.', 'Samantha');
  await s.tick();
  assert.strictEqual(s.jobs[1].request.sid, 33);
  s.release({});
  await b;
  const c = s.natural.say('Hello there.', null);
  await s.tick();
  assert.strictEqual(s.jobs[2].request.sid, 33);
  s.release({});
  await c;
});

test('sound made by the worker goes to the ear page with the line\'s number, in order, then the end', async () => {
  const s = setup();
  const p = s.natural.say('Hello there. How are you doing today my friend?');
  await s.tick();
  const { h } = s.jobs[0];
  h.onPcm({ seq: 0, samples: new ArrayBuffer(48000), rate: 24000, ms: 300 });
  h.onPcm({ seq: 1, samples: new ArrayBuffer(96000), rate: 24000, ms: 500 });
  h.onDone();
  await s.tick();
  assert.deepStrictEqual(s.pcm.map((m) => [m.job, m.seq, m.end, m.samples ? m.samples.byteLength : null]), [[1, 0, undefined, 48000], [1, 1, undefined, 96000], [1, undefined, true, null]]);
  assert.strictEqual(s.pcm[0].rate, 24000);
  s.release({ startedAt: 10700 });
  await p;
});

test('a line that fails in the worker is told to the page as failed, which answers natural:failed, and then the system voice is used', async () => {
  const s = setup();
  const p = s.natural.say('Hello there.');
  await s.tick();
  s.jobs[0].h.onError('crashed');
  await s.tick();
  assert.deepStrictEqual(s.pcm, [{ job: 1, fail: true }]);
  s.release({ natural: 'failed' });
  assert.deepStrictEqual(await p, { used: false });
});

test('a stop is a stopped line, not a failure: the system voice is NOT used, and the worker is told to cancel', async () => {
  const s = setup();
  const p = s.natural.say('Hello there. And a good long second sentence for the worker.');
  await s.tick();
  s.release({ stopped: true });
  assert.deepStrictEqual(await p, { used: true });
  assert.strictEqual(s.jobs[0].cancelled, true, 'nothing more is made for a line that ended');
});

test('a page that went answers gone, which is passed on', async () => {
  const s = setup();
  const p = s.natural.say('Hello there.');
  await s.tick();
  s.release({ gone: true });
  assert.deepStrictEqual(await p, { used: true, gone: true });
  assert.strictEqual(s.jobs[0].cancelled, true);
});

test('stop() cancels every line in the worker', async () => {
  const s = setup();
  const p = s.natural.say('Hello there.');
  await s.tick();
  s.natural.stop();
  assert.strictEqual(s.jobs[0].cancelled, true);
  s.release({ stopped: true });
  await p;
});

test('no worker to ask (it could not start): used:false', async () => {
  const s = setup();
  s.state.available = true;
  s.tts.speak = () => null;
  assert.deepStrictEqual(await s.natural.say('Hello there.'), { used: false });
  assert.strictEqual(s.earSays.length, 0);
});

test('nothing worth saying (only symbols) is used and silent: no worker, no ear', async () => {
  const s = setup();
  assert.deepStrictEqual(await s.natural.say('🎉 ***'), { used: true });
  assert.strictEqual(s.jobs.length, 0);
  assert.strictEqual(s.earSays.length, 0);
});

test('the time to the first sound is logged once, with no text, then never again', async () => {
  const s = setup();
  const p = s.natural.say('Secret words here for the test.');
  await s.tick();
  s.jobs[0].h.onPcm({ seq: 0, samples: new ArrayBuffer(96000), rate: 24000, ms: 400 });
  s.advance(650);
  s.release({ startedAt: 10650, chunks: 1 });
  await p;
  assert.strictEqual(s.logs.length, 1);
  assert.match(s.logs[0], /natural voice/);
  assert.match(s.logs[0], /first sound 650 ms/);
  assert.match(s.logs[0], /warm/);
  assert.match(s.logs[0], /first chunk 400 ms for 1000 ms of speech/);
  assert.ok(!/Secret|words/.test(s.logs[0]), 'no text');
  const q = s.natural.say('Another line to say.');
  await s.tick();
  s.release({ startedAt: 99999 });
  await q;
  assert.strictEqual(s.logs.length, 1);
});

test('the log says when the worker had to be started for the line', async () => {
  const s = setup();
  s.tts.loaded = () => false;
  const p = s.natural.say('Hello there.');
  await s.tick();
  s.release({ startedAt: 12000 });
  await p;
  assert.match(s.logs[0], /cold/);
});

test('a line that failed is not logged as a first sound', async () => {
  const s = setup();
  const p = s.natural.say('Hello there.');
  await s.tick();
  s.release({ natural: 'failed' });
  await p;
  assert.deepStrictEqual(s.logs, []);
});

test('warm() starts the worker only when the voice is on and the model is there', () => {
  const a = setup();
  a.natural.warm();
  assert.strictEqual(a.tts.warmed, 1);
  const b = setup({ on: false });
  b.natural.warm();
  assert.strictEqual(b.tts.warmed, 0);
  const c = setup({ ready: false });
  c.natural.warm();
  assert.strictEqual(c.tts.warmed, 0);
});

test('sleep() ends the worker', () => {
  const s = setup();
  s.natural.sleep();
  assert.strictEqual(s.tts.closed, 1);
});

test('getting the model: only when the voice is on and the model is not there; the percent is told', async () => {
  const s = setup({ ready: false });
  const told = [];
  s.natural.onChange(() => told.push(s.natural.section().state));
  s.natural.getModel();
  s.natural.getModel();
  await s.tick();
  assert.ok(s.model.ensured >= 1);
  assert.strictEqual(s.tts.warmed, 0, 'the 400 MB worker is not loaded just because the download ended: the first wake or line does it');
  assert.ok(told.length >= 1);
  const off = setup({ ready: false, on: false });
  off.natural.getModel();
  await off.tick();
  assert.strictEqual(off.model.ensured, undefined);
  const there = setup();
  there.natural.getModel();
  await there.tick();
  assert.strictEqual(there.model.ensured, undefined);
});

test('a download that fails is logged without a stack, tells Settings, and does not warm the worker', async () => {
  const s = setup({ ready: false });
  s.model.fail = true;
  let changes = 0;
  s.natural.onChange(() => { changes += 1; });
  s.natural.getModel();
  await s.tick();
  await s.tick();
  assert.ok(changes >= 1);
  assert.strictEqual(s.tts.warmed, 0);
  assert.match(s.logs.at(-1), /natural voice/);
});

test('the Settings section words where it stands', () => {
  const s = setup({ ready: false, on: true });
  s.model.st = 'getting';
  assert.deepStrictEqual(s.natural.section(), { on: true, state: 'getting', percent: 40, line: 'Getting the natural voice… 40%' });
  s.model.st = 'unpacking';
  assert.strictEqual(s.natural.section().line, 'Getting the natural voice… almost done');
  s.model.st = 'failed';
  assert.match(s.natural.section().line, /Couldn't get the natural voice/);
  s.model.st = 'ready';
  s.state.ready = true;
  assert.deepStrictEqual(s.natural.section(), { on: true, state: 'ready', percent: 100, line: '' });
  s.state.on = false;
  assert.deepStrictEqual(s.natural.section(), { on: false, state: 'off', percent: null, line: '' });
  const given = setup();
  given.state.available = false;
  assert.match(given.natural.section().line, /system voice/);
  assert.strictEqual(given.natural.section().state, 'broken');
});

// ---- fixed lines ----

const YES = [['af_heart|Yes?', Float32Array.from([0.1, 0.2, 0.3]).buffer]];

test('a fixed line that is cached is played from the cache at once: no worker line, the ear gets one chunk and the end', async () => {
  const s = setup({ fixedLines: ['Yes?'], cached: Object.fromEntries(YES) });
  const p = s.natural.say('Yes?');
  await s.tick();
  assert.strictEqual(s.jobs.length, 0, 'the worker is not asked');
  assert.deepStrictEqual(s.earSays, [['say', { natural: { job: 1001 } }]]);
  assert.deepStrictEqual(s.pcm.map((m) => [m.job, m.seq, m.end, m.samples ? new Float32Array(m.samples).length : null, m.rate]), [[1001, 0, undefined, 3, 24000], [1001, undefined, true, null, undefined]]);
  s.advance(40);
  s.release({ startedAt: 10040 });
  assert.deepStrictEqual(await p, { used: true });
  assert.match(s.logs[0], /first sound 40 ms.*from the cache/);
});

test('the cache is by voice: the chosen one, else the saved one', async () => {
  const s = setup({ fixedLines: ['Yes?'], cached: { 'am_michael|Yes?': new ArrayBuffer(8) }, voiceId: 'af_heart' });
  assert.deepStrictEqual(await s.natural.say('Yes?'), { used: false }, 'only Michael has it');
  const p = s.natural.say('Yes?', 'am_michael');
  await s.tick();
  s.release({});
  assert.deepStrictEqual(await p, { used: true });
});

test('a fixed line that is not cached yet is left to the system voice at once, and the worker is told to make it for next time', async () => {
  const warm = setup({ fixedLines: ['Yes?'], loaded: false });
  assert.deepStrictEqual(await warm.natural.say('Yes?'), { used: false });
  assert.strictEqual(warm.tts.warmed, 1, 'the worker is loaded, so that it can be made');
  assert.strictEqual(warm.jobs.length, 0);
  assert.strictEqual(warm.earSays.length, 0);
  const loaded = setup({ fixedLines: ['Yes?'] });
  assert.deepStrictEqual(await loaded.natural.say('Yes?'), { used: false });
  await loaded.tick(); await loaded.tick();
  assert.deepStrictEqual(loaded.jobs.map((j) => [j.request.chunks, j.request.low]), [[['Yes?'], true]], 'made at low priority');
});

test('a line that is not fixed is made as before, whatever the cache holds', async () => {
  const s = setup({ fixedLines: ['Yes?'], cached: Object.fromEntries(YES) });
  const p = s.natural.say('Yes? I can do that.');
  await s.tick();
  assert.strictEqual(s.jobs.length, 1);
  s.release({});
  await p;
});

test('fill() makes every missing fixed line one after the other, at low priority, and keeps them', async () => {
  const s = setup({ fixedLines: ['Yes?', 'Okay, not sent.'], cached: {} });
  const done = s.natural.fill();
  await s.tick(); await s.tick();
  assert.strictEqual(s.jobs.length, 1, 'one at a time');
  assert.strictEqual(s.jobs[0].request.low, true);
  assert.strictEqual(s.jobs[0].request.sid, 3);
  s.jobs[0].h.onPcm({ seq: 0, samples: new Float32Array(100).fill(0.5).buffer, rate: 24000, ms: 5 });
  s.jobs[0].h.onDone();
  await s.tick(); await s.tick();
  assert.strictEqual(s.jobs.length, 2);
  s.jobs[1].h.onPcm({ seq: 0, samples: new Float32Array(50).fill(0.5).buffer, rate: 24000, ms: 5 });
  s.jobs[1].h.onDone();
  await done;
  assert.deepStrictEqual(s.stored, [['af_heart', 'Yes?', 400], ['af_heart', 'Okay, not sent.', 200]]);
});

test('fill() skips what is cached, waits while the person\'s own line is being made, and does nothing when the worker is not loaded or the voice is off', async () => {
  const s = setup({ fixedLines: ['Yes?', 'Sent.'], cached: Object.fromEntries(YES) });
  s.flags.busy = true;
  const done = s.natural.fill();
  await s.tick(); await s.tick();
  assert.deepStrictEqual(s.waits, [2000], 'it looked again later');
  assert.strictEqual(s.jobs.length, 1);
  assert.strictEqual(s.jobs[0].request.chunks[0], 'Sent.');
  s.jobs[0].h.onDone(); // nothing made: nothing kept
  await done;
  assert.deepStrictEqual(s.stored, []);
  const cold = setup({ fixedLines: ['Yes?'], loaded: false });
  await cold.natural.fill();
  assert.strictEqual(cold.jobs.length, 0);
  const off = setup({ fixedLines: ['Yes?'], on: false });
  await off.natural.fill();
  assert.strictEqual(off.jobs.length, 0);
});

test('fill() runs when the worker has loaded its model, and only once at a time', async () => {
  const s = setup({ fixedLines: ['Yes?'] });
  s.ready();
  s.ready();
  await s.tick(); await s.tick();
  assert.strictEqual(s.jobs.length, 1);
});

test('a line that fails to be made is only made again next time', async () => {
  const s = setup({ fixedLines: ['Yes?'] });
  const done = s.natural.fill();
  await s.tick(); await s.tick();
  s.jobs[0].h.onError('generate');
  await done;
  assert.deepStrictEqual(s.stored, []);
});

// ---- the download's backoff ----

const DAY = 24 * 60 * 60 * 1000;

test('a failed download is recorded, and is not started again by itself for a day', async () => {
  const s = setup({ ready: false });
  s.model.fail = 'network';
  s.natural.getModel();
  await s.tick(); await s.tick();
  assert.deepStrictEqual(s.failure(), { at: 10000, kind: 'other' });
  s.model.fail = null;
  s.model.st = 'failed';
  s.natural.getModel();
  s.advance(DAY - 1);
  s.natural.getModel();
  await s.tick();
  assert.strictEqual(s.model.ensured, 1, 'still waiting');
  s.advance(2);
  s.natural.getModel();
  await s.tick(); await s.tick();
  assert.strictEqual(s.model.ensured, 2, 'a day later');
  assert.strictEqual(s.failure(), null, 'a good download forgets it');
  assert.strictEqual(s.tts.resets, 1);
});

test('a download that did not match its checksum is never started again by itself', async () => {
  const s = setup({ ready: false });
  s.model.fail = 'checksum';
  s.natural.getModel();
  await s.tick(); await s.tick();
  assert.strictEqual(s.failure().kind, 'checksum');
  s.model.fail = null;
  s.advance(30 * DAY);
  s.natural.getModel();
  await s.tick();
  assert.strictEqual(s.model.ensured, 1);
});

test('switching the voice off and on (forgetFailure) lets it start at once', async () => {
  const s = setup({ ready: false, failure: { at: 10000, kind: 'checksum' } });
  s.natural.getModel();
  await s.tick();
  assert.strictEqual(s.model.ensured, undefined);
  s.natural.forgetFailure();
  assert.strictEqual(s.failure(), null);
  s.natural.getModel();
  await s.tick(); await s.tick();
  assert.strictEqual(s.model.ensured, 1);
});

test('a failure from an earlier run shows in Settings as failed', () => {
  const s = setup({ ready: false, failure: { at: 1, kind: 'other' } });
  assert.strictEqual(s.natural.section().state, 'failed');
  assert.match(s.natural.section().line, /Couldn't get/);
});

test('progress is told to Settings only when the whole percent changes', async () => {
  const s = setup({ ready: false });
  s.model.progress = [1, 1, 1, 2, 2, 3];
  let told = 0;
  s.natural.onChange(() => { told += 1; });
  s.natural.getModel();
  await s.tick(); await s.tick();
  assert.ok(told <= 3 + 2, `${told} times: three percents, the start and the end`);
});

// ---- a model that cannot be loaded ----

test('when the worker is given up because the model would not load, the files are deleted and the failure recorded, so that a new download can repair them', () => {
  const s = setup();
  s.gone('load');
  assert.strictEqual(s.model.removed, 1);
  assert.deepStrictEqual(s.failure(), { at: 10000, kind: 'other' });
  assert.strictEqual(s.tts.resets, 1);
});

test('when the worker is given up for crashes, the files are kept', () => {
  const s = setup();
  s.gone('crash');
  assert.strictEqual(s.model.removed, 0);
  assert.strictEqual(s.failure(), null);
});

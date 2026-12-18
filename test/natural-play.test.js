'use strict';

const test = require('node:test');
const assert = require('node:assert');
const NaturalPlay = require('../src/renderer/ear/natural-play');

/** A stand-in for the page's AudioContext: sources are scheduled on a clock the test moves. */
function fakeAudio({ outputLatency = 0 } = {}) {
  const log = { contexts: [], timers: [] };
  let time = 0;
  class Source {
    constructor() { this.startedAt = null; this.stopped = false; this.onended = null; this.connected = null; }
    connect(node) { this.connected = node; }
    start(at) { this.startedAt = at; }
    stop() { this.stopped = true; }
    end() { if (this.onended) this.onended(); }
  }
  class Context {
    constructor(options) {
      this.options = options;
      this.state = 'suspended';
      this.destination = { name: 'speakers' };
      this.sources = [];
      this.closed = false;
      this.buffers = [];
      this.outputLatency = outputLatency;
      log.contexts.push(this);
    }
    get currentTime() { return time; }
    resume() { this.state = 'running'; return Promise.resolve(); }
    close() { this.closed = true; this.state = 'closed'; return Promise.resolve(); }
    createBuffer(channels, length, rate) {
      const data = new Float32Array(length);
      this.buffers.push(data);
      return { channels, length, sampleRate: rate, duration: length / rate, data, copyToChannel(src) { data.set(src); }, getChannelData: () => data };
    }
    createBufferSource() { const s = new Source(); this.sources.push(s); return s; }
  }
  const timers = [];
  const env = {
    makeContext: (options) => new Context(options),
    now: () => 1000000 + time * 1000,
    setTimer: (fn, ms) => { const t = { fn, ms, off: false }; timers.push(t); return t; },
    clearTimer: (t) => { if (t) t.off = true; },
  };
  return {
    env, log, timers,
    at: (t) => { time = t; },
    fire: (ms) => { for (const t of timers.filter((x) => !x.off && x.ms === ms)) { t.off = true; t.fn(); } },
    pending: () => timers.filter((t) => !t.off).map((t) => t.ms),
  };
}

const sound = (seconds, rate = 24000, value = 0.5) => new Float32Array(Math.round(seconds * rate)).fill(value);
const tick = () => new Promise((resolve) => setImmediate(resolve));

function player(options = {}) {
  const a = fakeAudio(options);
  const p = NaturalPlay.createPlayer({ ...a.env, firstWaitMs: 15000, gapWaitMs: 12000, maxMs: 110000, tailMaxMs: 400, ...options.player });
  return { a, p };
}

test('a line plays chunk after chunk with no gap: each starts exactly where the one before ends', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(1.0).buffer, rate: 24000 });
  await tick();
  const ctx = a.log.contexts[0];
  assert.deepStrictEqual(ctx.options, { sampleRate: 24000 });
  assert.strictEqual(ctx.sources.length, 1);
  const first = ctx.sources[0].startedAt;
  assert.ok(first >= 0 && first < 0.1, 'the first starts at once');
  a.at(0.5);
  p.push({ job: 1, seq: 1, samples: sound(2.0).buffer, rate: 24000 });
  p.push({ job: 1, seq: 2, samples: sound(0.5).buffer, rate: 24000 });
  await tick();
  assert.ok(Math.abs(ctx.sources[1].startedAt - (first + 1.0)) < 1e-9);
  assert.ok(Math.abs(ctx.sources[2].startedAt - (first + 3.0)) < 1e-9);
  assert.strictEqual(ctx.sources[0].connected, ctx.destination);
  p.push({ job: 1, end: true });
  for (const s of ctx.sources) s.end();
  const r = await done;
  assert.strictEqual(r.chunks, 3);
  assert.ok(typeof r.startedAt === 'number');
  assert.strictEqual(ctx.closed, true, 'the context is let go of at the end');
});

test('a chunk that comes late starts when it comes, not in the past', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(1.0).buffer, rate: 24000 });
  await tick();
  a.at(3.0); // the first chunk ended long ago
  p.push({ job: 1, seq: 1, samples: sound(1.0).buffer, rate: 24000 });
  await tick();
  const ctx = a.log.contexts[0];
  assert.ok(ctx.sources[1].startedAt >= 3.0 && ctx.sources[1].startedAt < 3.1);
  p.push({ job: 1, end: true });
  ctx.sources.forEach((s) => s.end());
  await done;
});

test('the ends of every chunk are faded a hair, so that joins never click; the sound between is untouched', async () => {
  const { a, p } = player();
  const done = p.play(1);
  const original = sound(1.0, 24000, 0.8);
  p.push({ job: 1, seq: 0, samples: original.buffer, rate: 24000 });
  await tick();
  const data = a.log.contexts[0].buffers[0];
  assert.strictEqual(data[0], 0);
  assert.strictEqual(data.at(-1), 0);
  assert.ok(data[10] > 0 && data[10] < 0.8);
  assert.strictEqual(data[12000], Math.fround(0.8));
  assert.strictEqual(original[0], Math.fround(0.8), 'the sound that came is not changed');
  p.push({ job: 1, end: true });
  a.log.contexts[0].sources.forEach((s) => s.end());
  await done;
});

test('say returns only when the last sound has finished, and not before the end of the line is known', async () => {
  const { a, p } = player();
  let finished = false;
  const done = p.play(1).then((r) => { finished = true; return r; });
  p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  await tick();
  const ctx = a.log.contexts[0];
  ctx.sources[0].end(); // everything so far has played, but the worker has not said it is done
  await tick();
  assert.strictEqual(finished, false);
  p.push({ job: 1, seq: 1, samples: sound(0.5).buffer, rate: 24000 });
  p.push({ job: 1, end: true });
  await tick();
  ctx.sources[1].end();
  await done;
  assert.strictEqual(finished, true);
});

test('the output\'s own delay is waited for after the last sound (capped), so Buddy never hears its own tail as an answer', async () => {
  const { a, p } = player({ outputLatency: 0.12 });
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  p.push({ job: 1, end: true });
  await tick();
  a.log.contexts[0].sources[0].end();
  await tick();
  assert.ok(a.pending().includes(120), 'waits 120 ms');
  a.fire(120);
  await done;
  const late = player({ outputLatency: 2 });
  const d2 = late.p.play(1);
  late.p.push({ job: 1, seq: 0, samples: sound(0.2).buffer, rate: 24000 });
  late.p.push({ job: 1, end: true });
  await tick();
  late.a.log.contexts[0].sources[0].end();
  await tick();
  assert.ok(late.a.pending().includes(400), 'never more than the cap');
  late.a.fire(400);
  await d2;
});

test('stop() silences at once, drops what was waiting, and the line answers { stopped: true }', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(1).buffer, rate: 24000 });
  p.push({ job: 1, seq: 1, samples: sound(1).buffer, rate: 24000 });
  await tick();
  const ctx = a.log.contexts[0];
  p.stop();
  assert.strictEqual(ctx.closed, true);
  assert.ok(ctx.sources.every((s) => s.stopped));
  assert.deepStrictEqual(await done, { stopped: true });
  // sound that was already on its way arrives after the stop: it is never played
  p.push({ job: 1, seq: 2, samples: sound(1).buffer, rate: 24000 });
  const next = p.play(2);
  p.push({ job: 2, seq: 0, samples: sound(0.2).buffer, rate: 24000 });
  p.push({ job: 2, end: true });
  await tick();
  assert.strictEqual(a.log.contexts.length, 2);
  assert.strictEqual(a.log.contexts[1].sources.length, 1, 'only the new line');
  a.log.contexts[1].sources[0].end();
  await tick();
  a.fire(0);
  await next;
});

test('a stop with nothing playing clears what had been sent ahead', async () => {
  const { a, p } = player();
  p.push({ job: 5, seq: 0, samples: sound(1).buffer, rate: 24000 });
  p.stop();
  const done = p.play(5);
  await tick();
  assert.strictEqual(a.log.contexts.length, 0, 'it was dropped: no sound was ever started');
  p.stop();
  await done;
});

test('sound that arrives before the line begins is kept and played when it does', async () => {
  const { a, p } = player();
  p.push({ job: 3, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  p.push({ job: 3, seq: 1, samples: sound(0.5).buffer, rate: 24000 });
  p.push({ job: 3, end: true });
  const done = p.play(3);
  await tick();
  const ctx = a.log.contexts[0];
  assert.strictEqual(ctx.sources.length, 2);
  ctx.sources.forEach((s) => s.end());
  await tick();
  a.fire(0);
  const r = await done;
  assert.strictEqual(r.chunks, 2);
});

test('sound of an older line that never played is dropped when a newer line begins', async () => {
  const { a, p } = player();
  p.push({ job: 1, seq: 0, samples: sound(1).buffer, rate: 24000 });
  const done = p.play(2);
  p.push({ job: 2, seq: 0, samples: sound(0.1).buffer, rate: 24000 });
  p.push({ job: 2, end: true });
  await tick();
  assert.strictEqual(a.log.contexts[0].sources.length, 1);
  a.log.contexts[0].sources[0].end();
  await tick();
  a.fire(0);
  await done;
});

test('a line that failed before any sound answers natural: failed, so that main speaks it with the system voice', async () => {
  const { p } = player();
  const done = p.play(1);
  p.push({ job: 1, fail: true });
  assert.deepStrictEqual(await done, { natural: 'failed' });
});

test('a line that failed after some sound just ends (it is not said twice)', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  await tick();
  p.push({ job: 1, fail: true });
  a.log.contexts[0].sources[0].end();
  await tick();
  a.fire(0);
  const r = await done;
  assert.strictEqual(r.natural, undefined);
  assert.strictEqual(r.partial, true);
});

test('no sound for firstWaitMs is a failure; silence between chunks for gapWaitMs ends the line', async () => {
  const none = player();
  const first = none.p.play(1);
  assert.ok(none.a.pending().includes(15000));
  none.a.fire(15000);
  assert.deepStrictEqual(await first, { natural: 'failed' });

  const some = player();
  const done = some.p.play(1);
  some.p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  await tick();
  some.a.log.contexts[0].sources[0].end();
  assert.ok(some.a.pending().includes(12000));
  some.a.fire(12000);
  const r = await done;
  assert.strictEqual(r.partial, true);
});

test('the whole line is cut off at maxMs', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  await tick();
  a.fire(110000);
  const r = await done;
  assert.strictEqual(r.partial, true);
  assert.strictEqual(a.log.contexts[0].closed, true);
});

test('a chunk with the wrong shape is ignored; a different sample rate is passed on to the buffer', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push(null);
  p.push({ job: 1, seq: 0, samples: 'nope', rate: 24000 });
  p.push({ job: 1, seq: 1, samples: new ArrayBuffer(0), rate: 24000 });
  p.push({ job: 1, seq: 2, samples: sound(0.5, 16000).buffer, rate: 16000 });
  await tick();
  const ctx = a.log.contexts[0];
  assert.strictEqual(ctx.sources.length, 1);
  assert.strictEqual(ctx.sources[0].buffer.sampleRate, 16000);
  p.push({ job: 1, end: true });
  ctx.sources[0].end();
  await tick();
  a.fire(0);
  await done;
});

test('a context that will not open fails the line the same way', async () => {
  const a = fakeAudio();
  const p = NaturalPlay.createPlayer({ ...a.env, makeContext: () => { throw new Error('no audio'); } });
  const done = p.play(1);
  p.push({ job: 1, seq: 0, samples: sound(0.5).buffer, rate: 24000 });
  assert.deepStrictEqual(await done, { natural: 'failed' });
});

test('a line that ended with no sound at all fails at once, not after the wait: the system voice speaks now', async () => {
  const { a, p } = player();
  const done = p.play(1);
  p.push({ job: 1, end: true });
  assert.deepStrictEqual(await done, { natural: 'failed' });
  assert.ok(!a.pending().includes(15000), 'no timer left waiting');
  const early = player();
  early.p.push({ job: 2, end: true }); // the end came before the line began
  assert.deepStrictEqual(await early.p.play(2), { natural: 'failed' });
});

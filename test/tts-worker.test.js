'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createTtsWorker, ttsConfig } = require('../src/main/tts-worker');

const PATHS = { model: '/m/model.onnx', voices: '/m/voices.bin', tokens: '/m/tokens.txt', dataDir: '/m/espeak', lexicon: '/m/us.txt,/m/zh.txt' };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const until = async (fn) => {
  for (let i = 0; i < 200 && !fn(); i++) await tick();
  assert.ok(fn(), 'timed out');
};

/** A stand-in for sherpa-onnx's OfflineTts: each text makes `text.length * 100` samples of the value `sid / 100`. */
function fakeEngine({ throwOn = null, onGenerate = null } = {}) {
  const calls = [];
  return {
    calls,
    tts: {
      sampleRate: 24000,
      numSpeakers: 54,
      generate(req) {
        calls.push(req);
        if (onGenerate) onGenerate(req);
        if (throwOn && req.text.includes(throwOn)) throw new Error('boom');
        return { samples: new Float32Array(req.text.length * 100).fill(req.sid / 100), sampleRate: 24000 };
      },
    },
  };
}

function setup({ engine = fakeEngine(), loadThrows = false } = {}) {
  const out = [];
  const worker = createTtsWorker({
    load: () => {
      if (loadThrows) throw new Error('no model');
      return engine.tts;
    },
    post: (m) => out.push(m),
    tick,
  });
  return { worker, out, engine };
}

test('the config: the kokoro files, the English and Chinese lexicons, US English, CPU, no more than four threads', () => {
  const config = ttsConfig(PATHS, 8);
  assert.deepStrictEqual(config.model.kokoro, {
    model: '/m/model.onnx', voices: '/m/voices.bin', tokens: '/m/tokens.txt', dataDir: '/m/espeak', lexicon: '/m/us.txt,/m/zh.txt', lang: 'en-us',
  });
  assert.strictEqual(config.model.numThreads, 4);
  assert.strictEqual(config.model.provider, 'cpu');
  assert.strictEqual(config.maxNumSentences, 1);
  assert.strictEqual(ttsConfig(PATHS, 2).model.numThreads, 1, 'a small computer leaves a core to Buddy');
  assert.strictEqual(ttsConfig(PATHS, 1).model.numThreads, 1);
});

test('start() loads the engine and says ready, with how long it took', () => {
  const { worker, out } = setup();
  worker.start();
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].type, 'ready');
  assert.strictEqual(typeof out[0].ms, 'number');
  assert.strictEqual(out[0].sampleRate, 24000);
});

test('a model that will not load is one error, "load"', () => {
  const { worker, out } = setup({ loadThrows: true });
  worker.start();
  assert.deepStrictEqual(out, [{ type: 'error', what: 'load' }]);
  worker.message({ type: 'speak', job: 1, chunks: ['hi'], sid: 3, speed: 1 });
  assert.deepStrictEqual(out.at(-1), { type: 'error', what: 'load', job: 1 }, 'a line asked of a worker with no engine is answered as failed');
});

test('a line is generated chunk by chunk, each sent as soon as it is made; then done', async () => {
  const { worker, out, engine } = setup();
  worker.start();
  worker.message({ type: 'speak', job: 7, chunks: ['one', 'two two', 'three'], sid: 16, speed: 1.1 });
  await until(() => out.some((m) => m.type === 'done'));
  const pcm = out.filter((m) => m.type === 'pcm');
  assert.deepStrictEqual(pcm.map((m) => [m.job, m.seq]), [[7, 0], [7, 1], [7, 2]]);
  assert.deepStrictEqual(pcm.map((m) => new Float32Array(m.samples).length), [300, 700, 500]);
  assert.strictEqual(new Float32Array(pcm[0].samples)[0], Math.fround(0.16));
  assert.strictEqual(pcm[0].rate, 24000);
  assert.ok(pcm.every((m) => m.samples instanceof ArrayBuffer), 'a copy that the process owns, never the engine\'s own buffer');
  assert.deepStrictEqual(out.at(-1), { type: 'done', job: 7 });
  assert.deepStrictEqual(engine.calls.map((c) => [c.text, c.sid, c.speed]), [['one', 16, 1.1], ['two two', 16, 1.1], ['three', 16, 1.1]]);
  assert.ok(engine.calls.every((c) => c.enableExternalBuffer === false), 'Electron refuses a buffer the engine owns');
});

test('the engine\'s samples are copied, not passed on', async () => {
  const shared = new Float32Array([0.1, 0.2]);
  const engine = fakeEngine();
  engine.tts.generate = () => ({ samples: shared, sampleRate: 24000 });
  const { worker, out } = setup({ engine });
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['a'], sid: 0, speed: 1 });
  await until(() => out.some((m) => m.type === 'done'));
  const sent = out.find((m) => m.type === 'pcm');
  assert.notStrictEqual(sent.samples, shared.buffer);
  shared[0] = 9;
  assert.strictEqual(new Float32Array(sent.samples)[0], Math.fround(0.1));
});

test('a cancel between chunks stops the line: nothing more is made, no done', async () => {
  const { worker, out, engine } = setup();
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['a', 'b', 'c', 'd'], sid: 3, speed: 1 });
  await until(() => engine.calls.length === 1);
  worker.message({ type: 'cancel', job: 1 });
  await tick(); await tick(); await tick();
  assert.strictEqual(engine.calls.length, 1, 'only the chunk that was already being made');
  assert.ok(!out.some((m) => m.type === 'done'));
  assert.ok(out.filter((m) => m.type === 'pcm').length <= 1);
});

test('a line waiting behind another one is dropped by a cancel; the next one still runs', async () => {
  const { worker, out, engine } = setup();
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['aa', 'bb'], sid: 3, speed: 1 });
  worker.message({ type: 'speak', job: 2, chunks: ['never'], sid: 3, speed: 1 });
  worker.message({ type: 'speak', job: 3, chunks: ['cc'], sid: 3, speed: 1 });
  worker.message({ type: 'cancel', job: 2 });
  await until(() => out.filter((m) => m.type === 'done').length === 2);
  assert.deepStrictEqual(out.filter((m) => m.type === 'done').map((m) => m.job), [1, 3]);
  assert.ok(!engine.calls.some((c) => c.text === 'never'));
});

test('cancelling a line that is not there changes nothing (and leaves nothing remembered)', async () => {
  const { worker, out } = setup();
  worker.start();
  worker.message({ type: 'cancel', job: 99 });
  worker.message({ type: 'speak', job: 99, chunks: ['hi'], sid: 3, speed: 1 });
  await until(() => out.some((m) => m.type === 'done'));
  assert.deepStrictEqual(out.at(-1), { type: 'done', job: 99 });
});

test('a failure in the engine ends that line with an error, and the next line still works', async () => {
  const { worker, out } = setup({ engine: fakeEngine({ throwOn: 'bad' }) });
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['fine', 'bad one', 'after'], sid: 3, speed: 1 });
  worker.message({ type: 'speak', job: 2, chunks: ['again'], sid: 3, speed: 1 });
  await until(() => out.some((m) => m.type === 'done' && m.job === 2));
  assert.deepStrictEqual(out.filter((m) => m.job === 1).map((m) => m.type), ['pcm', 'error']);
  assert.deepStrictEqual(out.find((m) => m.type === 'error'), { type: 'error', what: 'generate', job: 1 });
});

test('an empty result for a chunk is skipped, not played', async () => {
  const engine = fakeEngine();
  const real = engine.tts.generate;
  engine.tts.generate = (req) => (req.text === 'silent' ? { samples: new Float32Array(0), sampleRate: 24000 } : real(req));
  const { worker, out } = setup({ engine });
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['hello', 'silent'], sid: 3, speed: 1 });
  await until(() => out.some((m) => m.type === 'done'));
  const pcm = out.filter((m) => m.type === 'pcm');
  assert.strictEqual(pcm.length, 1);
  assert.deepStrictEqual(out.at(-1), { type: 'done', job: 1 });
});

test('bad requests are refused, never run', async () => {
  const { worker, out, engine } = setup();
  worker.start();
  for (const bad of [
    null, 'x', {}, { type: 'speak' },
    { type: 'speak', job: 1, chunks: [], sid: 3, speed: 1 },
    { type: 'speak', job: 1, chunks: [5], sid: 3, speed: 1 },
    { type: 'speak', job: 1, chunks: ['a'], sid: -1, speed: 1 },
    { type: 'speak', job: 1, chunks: ['a'], sid: 54, speed: 1 },
    { type: 'speak', job: 1, chunks: ['a'], sid: 1.5, speed: 1 },
    { type: 'speak', job: 1, chunks: ['a'], sid: 3, speed: 9 },
    { type: 'speak', job: 'x', chunks: ['a'], sid: 3, speed: 1 },
  ]) worker.message(bad);
  await tick(); await tick();
  assert.strictEqual(engine.calls.length, 0);
  assert.ok(out.filter((m) => m.type === 'error').every((m) => m.what === 'request'));
});

test('a speed left out is normal speed', async () => {
  const { worker, out, engine } = setup();
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['hi'], sid: 3 });
  await until(() => out.some((m) => m.type === 'done'));
  assert.strictEqual(engine.calls[0].speed, 1);
});

test('a low-priority line (filling the cache) waits behind the person\'s lines, however it came', async () => {
  const { worker, out } = setup();
  worker.start();
  worker.message({ type: 'speak', job: 1, chunks: ['first'], sid: 3, speed: 1 }); // starts at once
  worker.message({ type: 'speak', job: 2, chunks: ['low a'], sid: 3, speed: 1, low: true });
  worker.message({ type: 'speak', job: 3, chunks: ['low b'], sid: 3, speed: 1, low: true });
  worker.message({ type: 'speak', job: 4, chunks: ['real'], sid: 3, speed: 1 });
  await until(() => out.filter((m) => m.type === 'done').length === 4);
  assert.deepStrictEqual(out.filter((m) => m.type === 'done').map((m) => m.job), [1, 4, 2, 3]);
});

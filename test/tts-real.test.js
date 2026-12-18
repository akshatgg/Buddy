'use strict';

// Runs the real Kokoro model, so it is skipped unless BUDDY_TTS_MODEL_DIR names an unpacked kokoro-multi-lang-v1_0 folder.
//   BUDDY_TTS_MODEL_DIR=/path/to/kokoro-multi-lang-v1_0 npm test

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createTtsModel } = require('../src/main/tts-model');
const { createTtsWorker, ttsConfig } = require('../src/main/tts-worker');
const { chunkText } = require('../shared/tts-chunks');
const { TTS_VOICES } = require('../shared/tts-model');

const dir = process.env.BUDDY_TTS_MODEL_DIR;
const skip = dir ? false : 'BUDDY_TTS_MODEL_DIR is not set';

test('the real model: the voices Buddy offers are the model\'s own speakers, by number', { skip }, () => {
  // The model's metadata holds "0->af_alloy,1->af_aoede,...": the table Buddy's voice list was made from.
  const text = fs.readFileSync(path.join(dir, 'model.onnx')).toString('latin1');
  const table = /(\d+->[a-z]{2}_[a-z]+,)+\d+->[a-z]{2}_[a-z]+/.exec(text);
  assert.ok(table, 'the model lists its speakers');
  const byNumber = Object.fromEntries(table[0].split(',').map((pair) => pair.split('->')));
  for (const voice of TTS_VOICES) assert.strictEqual(byNumber[voice.sid], voice.id, `${voice.name} is speaker ${voice.sid}`);
});

test('the real model speaks a line chunk by chunk through the worker, 24 kHz, in the chosen voice', { skip, timeout: 120000 }, async () => {
  const model = createTtsModel({ dir: '/nonexistent', env: { BUDDY_TTS_MODEL_DIR: dir } });
  assert.strictEqual(model.ready(), true);
  const sherpa = require('sherpa-onnx-node');
  const out = [];
  const worker = createTtsWorker({ load: () => new sherpa.OfflineTts(ttsConfig(model.paths(), 4)), post: (m) => out.push(m) });
  worker.start();
  assert.strictEqual(out[0].type, 'ready');
  assert.strictEqual(out[0].sampleRate, 24000);
  const chunks = chunkText("Sure! I've opened YouTube in Chrome for you. Anything else?");
  worker.message({ type: 'speak', job: 1, chunks, sid: 3, speed: 1 });
  for (let i = 0; i < 600 && !out.some((m) => m.type === 'done'); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(out.some((m) => m.type === 'done'), 'the line finished');
  const pcm = out.filter((m) => m.type === 'pcm');
  assert.strictEqual(pcm.length, chunks.length);
  for (const m of pcm) {
    const samples = new Float32Array(m.samples);
    assert.strictEqual(m.rate, 24000);
    assert.ok(samples.length > 24000 * 0.4, 'at least 0.4 s of sound per chunk');
    let peak = 0;
    for (const v of samples) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 0.05 && peak <= 1.5, `a real voice (peak ${peak.toFixed(2)})`);
  }
});

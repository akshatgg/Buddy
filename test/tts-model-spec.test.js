'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { TTS_MODEL, TTS_VOICES, DEFAULT_TTS_VOICE, ttsVoice, isTtsVoice } = require('../shared/tts-model');

test('the model is the upstream sherpa-onnx fp32 multi-language Kokoro, by its size and hash', () => {
  assert.strictEqual(TTS_MODEL.url, 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2');
  assert.strictEqual(TTS_MODEL.bytes, 349886476);
  assert.strictEqual(TTS_MODEL.sha256, '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4');
  assert.strictEqual(TTS_MODEL.files.model, 'model.onnx'); // not the int8 one: it is twice as slow
  assert.strictEqual(TTS_MODEL.sampleRate, 24000);
  for (const file of Object.values(TTS_MODEL.files)) assert.ok(TTS_MODEL.keep.includes(file), `${file} is kept`);
  assert.ok(TTS_MODEL.keepSuffixes.includes('.fst'));
});

test('the voices offered are the ones in the model, by its own speaker numbers', () => {
  const byId = Object.fromEntries(TTS_VOICES.map((v) => [v.id, v.sid]));
  assert.deepStrictEqual(byId, {
    af_heart: 3, af_bella: 2, am_michael: 16, bf_emma: 21, bm_george: 26, hf_alpha: 31, hf_beta: 32, hm_omega: 33, hm_psi: 34,
  });
  assert.strictEqual(new Set(TTS_VOICES.map((v) => v.label)).size, TTS_VOICES.length);
  assert.strictEqual(DEFAULT_TTS_VOICE, 'af_heart');
  assert.strictEqual(TTS_VOICES[0].id, DEFAULT_TTS_VOICE);
});

test('the Hindi voices are labelled Indian; the others by their accent', () => {
  for (const v of TTS_VOICES) {
    const accent = v.id.startsWith('h') ? 'Indian' : v.id.startsWith('b') ? 'UK' : 'US';
    assert.strictEqual(v.label, `${v.name} (${accent})`);
  }
});

test('ttsVoice and isTtsVoice', () => {
  assert.strictEqual(ttsVoice('hm_omega').sid, 33);
  assert.strictEqual(ttsVoice('nobody').id, 'af_heart');
  assert.strictEqual(ttsVoice(null).id, 'af_heart');
  assert.strictEqual(isTtsVoice('bf_emma'), true);
  assert.strictEqual(isTtsVoice('Samantha'), false);
  assert.strictEqual(isTtsVoice(null), false);
});

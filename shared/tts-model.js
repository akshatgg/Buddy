'use strict';

/**
 * Buddy's natural voice: Kokoro (Apache 2.0, 82M parameters) run by sherpa-onnx, in one .tar.bz2 that is not in the
 * installers. The Mac and Windows apps download it directly from sherpa-onnx's own release the first time it is wanted,
 * keep it only when its size and SHA-256 are these, and unpack it with the system's `tar` (macOS and Windows 10 and later
 * both read .bz2). Of the archive only `keep` stays on disk. The fp32 model is used on purpose: measured, the int8 one is
 * about twice as slow, and so is CoreML.
 */
const TTS_MODEL = {
  name: 'kokoro-multi-lang-v1_0',
  file: 'kokoro-multi-lang-v1_0.tar.bz2',
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2',
  sha256: '60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4',
  bytes: 349886476,
  // The archive's one folder is named like the model; its contents are unpacked into the model's own folder.
  keep: ['model.onnx', 'voices.bin', 'tokens.txt', 'espeak-ng-data', 'lexicon-us-en.txt', 'lexicon-gb-en.txt', 'lexicon-zh.txt', 'dict', 'LICENSE'],
  keepSuffixes: ['.fst'], // the number, date and phone rules of the Chinese voices
  // What the engine needs to start (all in the folder); the others are kept as the archive had them.
  files: {
    model: 'model.onnx',
    voices: 'voices.bin',
    tokens: 'tokens.txt',
    dataDir: 'espeak-ng-data',
    lexiconUs: 'lexicon-us-en.txt',
    lexiconZh: 'lexicon-zh.txt',
  },
  sampleRate: 24000,
};

/**
 * The voices Buddy offers, with the speaker number each has in the model (its speaker_names metadata:
 * 0->af_alloy ... 3->af_heart ... 53->em_santa). The "Indian" ones are Kokoro's Hindi voices.
 */
const TTS_VOICES = [
  { id: 'af_heart', sid: 3, name: 'Heart', label: 'Heart (US)' },
  { id: 'af_bella', sid: 2, name: 'Bella', label: 'Bella (US)' },
  { id: 'am_michael', sid: 16, name: 'Michael', label: 'Michael (US)' },
  { id: 'bf_emma', sid: 21, name: 'Emma', label: 'Emma (UK)' },
  { id: 'bm_george', sid: 26, name: 'George', label: 'George (UK)' },
  { id: 'hf_alpha', sid: 31, name: 'Alpha', label: 'Alpha (Indian)' },
  { id: 'hf_beta', sid: 32, name: 'Beta', label: 'Beta (Indian)' },
  { id: 'hm_omega', sid: 33, name: 'Omega', label: 'Omega (Indian)' },
  { id: 'hm_psi', sid: 34, name: 'Psi', label: 'Psi (Indian)' },
];
const DEFAULT_TTS_VOICE = 'af_heart';

/** The voice with this id; the default one for anything else. */
function ttsVoice(id) {
  return TTS_VOICES.find((voice) => voice.id === id) || TTS_VOICES.find((voice) => voice.id === DEFAULT_TTS_VOICE);
}

/** True when `id` is one of Buddy's natural voices. */
const isTtsVoice = (id) => typeof id === 'string' && TTS_VOICES.some((voice) => voice.id === id);

module.exports = { TTS_MODEL, TTS_VOICES, DEFAULT_TTS_VOICE, ttsVoice, isTtsVoice };

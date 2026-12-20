'use strict';

/**
 * Buddy's sharper ears: the keyword-spotting model ("Hey Buddy" heard by sherpa-onnx) and the Silero voice detector, in
 * one .tar.gz that is not in the installers. The Mac and Windows apps download it from Buddy's own GitHub release the
 * first time it is wanted, and keep it only when its SHA-256 is this one. tools/pack-hearing-model.js makes the file and
 * prints the sha256 and bytes to paste here; the owner publishes the release. While they are null the file is not
 * published yet: only a folder named by BUDDY_HEARING_MODEL_DIR works.
 */
const BASE = 'https://github.com/akshatgg/Buddy/releases/download/hearing-model-1';
const HEARING_MODEL = {
  name: 'hearing-model-1',
  tag: 'hearing-model-1',
  file: 'hearing-model-1.tar.gz',
  url: `${BASE}/hearing-model-1.tar.gz`,
  sha256: '7dab2e9e876c58ca172f38727c761ea2c4bbf030d021d2d36b351af0f480c5c0',
  bytes: 4501266,
  // The files in the archive's root. The keyword model is k2-fsa's gigaspeech zipformer 3.3M (Apache 2.0), the voice
  // detector Silero VAD (MIT).
  files: {
    encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
    decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
    joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
    tokens: 'tokens.txt',
    vad: 'silero_vad.onnx',
  },
  upstream: {
    kws: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2',
    vad: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx',
  },
};
module.exports = { HEARING_MODEL };

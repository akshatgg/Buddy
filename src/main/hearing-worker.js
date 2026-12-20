'use strict';

/**
 * Buddy's sharper ears, in a process of their own (an Electron utilityProcess; a native crash here ends only this
 * process): sherpa-onnx's KeywordSpotter listens for the wake phrases while Silero VAD says whether a voice is there.
 * The ear page sends 16 kHz microphone audio over a MessagePort ({ type: 'pcm', from, samples }, `from` = the number of
 * the first sample, counted by the page) and gets back, per chunk, { type: 'vad', from, window: 512, flags: [0|1, ...] }
 * (one flag per 512-sample window) and then, when a phrase was heard, { type: 'spot', keyword, startSample, endSample }.
 * Control is { type: 'start', keywords, kws } (the keywords file text, shared/wake-tokens.js; the numbers, shared/
 * hearing-rules.js) and { type: 'stop' }, from main or from the page. The model files are the JSON on argv's last item.
 * Never a clip or a word is written or logged: the only thing sent out of here but flags and spots is { type: 'error', what }.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const rules = require('../../shared/hearing-rules');
const { createNameGate } = require('./hearing-names');

const RATE = 16000;
const WINDOW = rules.VAD.window;

function makeEars({ paths, sherpa = require('sherpa-onnx-node'), post = () => {}, fail = () => {}, tmpDir = os.tmpdir() }) {
  let spotter = null;
  let vad = null;
  let stream = null;
  let names = null; // the one-word names' gate (hearing-names.js): the recognizer reads them
  let carry = new Float32Array(0); // the rest of the last chunk, less than one window
  let carryFrom = 0; // the number of its first sample

  function stop() {
    spotter = null;
    vad = null;
    stream = null;
    names = null;
    carry = new Float32Array(0);
  }

  function error(what) {
    stop();
    const message = { type: 'error', what };
    fail(message);
    post(message);
  }

  function start({ keywords, kws, names: oneWords }) {
    stop();
    const numbers = { ...rules.WAKE_KWS, ...(kws || {}) };
    let dir = null;
    try {
      // The spotter reads its keywords from a file, once, as it is built.
      dir = fs.mkdtempSync(path.join(tmpDir, 'buddy-kw-'));
      const keywordsFile = path.join(dir, 'keywords.txt');
      fs.writeFileSync(keywordsFile, String(keywords || ''));
      spotter = new sherpa.KeywordSpotter({
        featConfig: { sampleRate: RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
          tokens: paths.tokens,
          numThreads: 1,
          provider: 'cpu',
          debug: 0,
        },
        keywordsFile,
        keywordsThreshold: numbers.threshold,
        keywordsScore: numbers.score,
        numTrailingBlanks: numbers.trailingBlanks,
        maxActivePaths: numbers.maxActivePaths,
      });
      vad = new sherpa.Vad({
        sileroVad: {
          model: paths.vad,
          threshold: rules.VAD.threshold,
          minSilenceDuration: rules.VAD.minSilence,
          minSpeechDuration: rules.VAD.minSpeech,
          windowSize: WINDOW,
        },
        sampleRate: RATE,
        numThreads: 1,
        debug: false,
      }, 30);
      stream = spotter.createStream();
      // A recognizer that will not load is no reason to lose the rest: only the bare names are then not heard.
      if (Array.isArray(oneWords) && oneWords.length && sherpa.OnlineRecognizer) {
        try {
          const recognizer = new sherpa.OnlineRecognizer({
            featConfig: { sampleRate: RATE, featureDim: 80 },
            modelConfig: {
              transducer: { encoder: paths.encoder, decoder: paths.decoder, joiner: paths.joiner },
              tokens: paths.tokens,
              numThreads: 1,
              provider: 'cpu',
              debug: 0,
            },
            decodingMethod: 'greedy_search',
          });
          names = createNameGate({ recognizer, names: oneWords });
        } catch {
          names = null;
        }
      }
    } catch {
      error('load');
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  /** A run of audio that is not the one before it (the loop was paused): the spotter and the detector begin again. */
  function newRun() {
    stream = spotter.createStream();
    vad.reset();
    if (names) names.reset();
    carry = new Float32Array(0);
  }

  function pcm({ from, samples }) {
    if (!spotter || !Number.isFinite(from)) return;
    let ints;
    if (samples instanceof Int16Array) ints = samples;
    else if (samples instanceof ArrayBuffer) ints = new Int16Array(samples);
    else if (ArrayBuffer.isView(samples)) ints = new Int16Array(samples.buffer, samples.byteOffset, Math.floor(samples.byteLength / 2));
    else return;
    try {
      if (from !== carryFrom + carry.length) newRun();
      const all = new Float32Array(carry.length + ints.length);
      all.set(carry);
      for (let i = 0; i < ints.length; i++) all[carry.length + i] = ints[i] / 32768;
      const base = from - carry.length;
      const windows = Math.floor(all.length / WINDOW);
      const flags = [];
      const spots = [];
      for (let w = 0; w < windows; w++) {
        const window = all.subarray(w * WINDOW, (w + 1) * WINDOW);
        const end = base + (w + 1) * WINDOW;
        stream.acceptWaveform({ samples: window, sampleRate: RATE });
        while (spotter.isReady(stream)) {
          spotter.decode(stream);
          const result = spotter.getResult(stream);
          if (result && result.keyword) {
            // A fresh stream, not reset(): after reset() the next phrase was missed in 2 of 6 clips.
            spots.push({ keyword: result.keyword, ...rules.spotSpan(end, result.timestamps) });
            stream = spotter.createStream();
            break;
          }
        }
        vad.acceptWaveform(window);
        const speech = vad.isDetected();
        flags.push(speech ? 1 : 0);
        while (!vad.isEmpty()) vad.pop();
        if (names) spots.push(...names.window({ samples: window, end, speech }));
      }
      carry = all.slice(windows * WINDOW);
      carryFrom = base + windows * WINDOW;
      if (flags.length) post({ type: 'vad', from: base, window: WINDOW, flags });
      for (const spot of spots) post({ type: 'spot', ...spot });
    } catch {
      error('run');
    }
  }

  return {
    handle(message) {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'start') start(message);
      else if (message.type === 'stop') stop();
      else if (message.type === 'pcm') pcm(message);
    },
    stop,
  };
}

if (process.parentPort) {
  let port = null; // the ear page's end of the channel
  const send = (message) => {
    try { if (port) port.postMessage(message); } catch { /* the page is gone */ }
  };
  let paths = null;
  try {
    paths = JSON.parse(process.argv[process.argv.length - 1]);
  } catch { /* no model files: start answers with an error */ }
  const ears = makeEars({ paths: paths || {}, post: send, fail: (m) => process.parentPort.postMessage(m) });
  process.parentPort.on('message', (event) => {
    const data = event.data;
    if (data && data.type === 'port' && event.ports && event.ports[0]) {
      if (port) { try { port.close(); } catch { /* already closed */ } }
      port = event.ports[0]; // a new page (or a page that began again); the spotter goes on, a jump in sample numbers starts a new run
      port.on('message', (e) => ears.handle(e.data));
      port.start();
      return;
    }
    ears.handle(data);
  });
}

module.exports = { makeEars };

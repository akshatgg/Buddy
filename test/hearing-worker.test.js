'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeEars } = require('../src/main/hearing-worker');
const rules = require('../shared/hearing-rules');
const { followDecision } = rules;
const { keywordsText } = require('../shared/wake-tokens');

const PATHS = { encoder: '/m/enc', decoder: '/m/dec', joiner: '/m/join', tokens: '/m/tokens.txt', vad: '/m/vad.onnx' };
const MS = 16;

/**
 * A stand-in for sherpa-onnx-node. A spot is scripted by `spotAt` (how many samples a stream has been fed -> a result);
 * the voice by `speechAt` (the window's first sample -> boolean).
 */
function fakeSherpa({ spotAt = () => null, speechAt = () => false, throwOn = null, say = null } = {}) {
  const log = { spotters: [], streams: [], vads: [], vadWindows: [], keywords: [], recognizers: [], nameStreams: [] };
  class Stream {
    constructor() { this.fed = 0; this.ready = false; log.streams.push(this); }
    acceptWaveform({ samples, sampleRate }) { this.fed += samples.length; this.rate = sampleRate; this.ready = true; this.last = samples; }
  }
  class KeywordSpotter {
    constructor(cfg) {
      if (throwOn === 'spotter') throw new Error('no model');
      this.cfg = cfg;
      log.keywords.push(fs.readFileSync(cfg.keywordsFile, 'utf8'));
      log.keywordsFile = cfg.keywordsFile;
      log.spotters.push(this);
    }
    createStream() { return new Stream(); }
    isReady(s) { return s.ready; }
    decode(s) { s.ready = false; s.result = spotAt(s.fed, log.streams.indexOf(s)); }
    getResult(s) { return s.result || { start_time: 0, keyword: '', timestamps: [], tokens: [] }; }
  }
  class Vad {
    constructor(cfg, seconds) {
      if (throwOn === 'vad') throw new Error('no vad');
      this.cfg = cfg; this.seconds = seconds; this.resets = 0; this.fedTotal = 0; this.popped = 0;
      this.segments = 0;
      log.vads.push(this);
    }
    acceptWaveform(samples) { log.vadWindows.push(samples.length); this.detected = speechAt(this.fedTotal); this.fedTotal += samples.length; this.segments += 1; }
    isDetected() { return !!this.detected; }
    isEmpty() { return this.segments === 0; }
    pop() { this.segments -= 1; this.popped += 1; }
    reset() { this.resets += 1; this.fedTotal = 0; this.detected = false; }
  }
  // The streaming recognizer (hearing-names.js): `say(fedSamples, finished)` is what it has heard so far.
  class OnlineRecognizer {
    constructor(cfg) {
      if (throwOn === 'recognizer') throw new Error('no recognizer');
      this.cfg = cfg;
      log.recognizers.push(this);
    }
    createStream() {
      const st = { fed: 0, finished: false, ready: false, acceptWaveform({ samples }) { this.fed += samples.length; this.ready = true; }, inputFinished() { this.finished = true; this.ready = true; } };
      log.nameStreams.push(st);
      return st;
    }
    isReady(st) { return st.ready; }
    decode(st) { st.ready = false; }
    getResult(st) { return say ? say(st.fed, st.finished) : { text: '', tokens: [], timestamps: [] }; }
  }
  return { sherpa: { KeywordSpotter, Vad, OnlineRecognizer: say ? OnlineRecognizer : undefined }, log };
}

function setup(t, opts = {}) {
  const fake = fakeSherpa(opts);
  const posted = [];
  const failed = [];
  const ears = makeEars({ paths: PATHS, sherpa: fake.sherpa, post: (m) => posted.push(m), fail: (m) => failed.push(m) });
  const keywords = keywordsText(['hey buddy']).text;
  const start = (names) => ears.handle({ type: 'start', keywords, kws: rules.WAKE_KWS, ...(names ? { names } : {}) });
  const pcm = (from, n, value = 1000) => ears.handle({ type: 'pcm', from, samples: new Int16Array(n).fill(value) });
  t.after(() => ears.handle({ type: 'stop' }));
  return { ...fake, ears, posted, failed, start, pcm, keywords };
}

test('start builds the spotter with the keywords file, the model files and the tuned numbers, then removes the file', (t) => {
  const { log, start, keywords } = setup(t);
  start();
  const cfg = log.spotters[0].cfg;
  assert.strictEqual(log.keywords[0], keywords);
  assert.deepStrictEqual(cfg.modelConfig.transducer, { encoder: '/m/enc', decoder: '/m/dec', joiner: '/m/join' });
  assert.strictEqual(cfg.modelConfig.tokens, '/m/tokens.txt');
  assert.deepStrictEqual(cfg.featConfig, { sampleRate: 16000, featureDim: 80 });
  assert.strictEqual(cfg.keywordsThreshold, 0.1);
  assert.strictEqual(cfg.keywordsScore, 2.5);
  assert.strictEqual(cfg.numTrailingBlanks, 1);
  assert.strictEqual(cfg.maxActivePaths, 4);
  assert.strictEqual(fs.existsSync(log.keywordsFile), false, 'the keywords file is only needed while the spotter is built');
  const vad = log.vads[0].cfg;
  assert.strictEqual(vad.sileroVad.model, '/m/vad.onnx');
  assert.strictEqual(vad.sileroVad.windowSize, 512);
  assert.strictEqual(vad.sileroVad.minSilenceDuration, rules.VAD.minSilence);
  assert.strictEqual(vad.sampleRate, 16000);
});

test('a model that will not load is an error answer, to the page and to main, and audio is then ignored', (t) => {
  const { start, pcm, posted, failed } = setup(t, { throwOn: 'spotter' });
  start();
  assert.deepStrictEqual(failed, [{ type: 'error', what: 'load' }]);
  assert.deepStrictEqual(posted, [{ type: 'error', what: 'load' }]);
  pcm(0, 1024);
  assert.strictEqual(posted.length, 1);
});

test('a voice detector that will not load is the same error', (t) => {
  const { start, failed } = setup(t, { throwOn: 'vad' });
  start();
  assert.deepStrictEqual(failed, [{ type: 'error', what: 'load' }]);
});

test('pcm is fed as float to the spotter and in windows of 512 to the voice detector; it answers one vad message per chunk', (t) => {
  const { start, pcm, posted, log } = setup(t, { speechAt: (from) => from >= 512 && from < 1024 });
  start();
  pcm(0, 2048, 16384);
  assert.deepStrictEqual(log.vadWindows, [512, 512, 512, 512]);
  const stream = log.streams[0];
  assert.strictEqual(stream.fed, 2048);
  assert.strictEqual(stream.rate, 16000);
  assert.strictEqual(stream.last[0], 0.5);
  assert.deepStrictEqual(posted, [{ type: 'vad', from: 0, window: 512, flags: [0, 1, 0, 0] }]);
});

test('the voice detector\'s finished segments are popped, so nothing piles up', (t) => {
  const { start, pcm, log } = setup(t);
  start();
  pcm(0, 2048);
  assert.strictEqual(log.vads[0].popped, 4);
});

test('a chunk that is not a multiple of 512 carries its rest to the next one; sample numbers stay exact', (t) => {
  const { start, pcm, posted, log } = setup(t);
  start();
  pcm(0, 700);
  pcm(700, 400);
  assert.deepStrictEqual(posted, [
    { type: 'vad', from: 0, window: 512, flags: [0] },
    { type: 'vad', from: 512, window: 512, flags: [0] },
  ]);
  assert.strictEqual(log.streams[0].fed, 1024, 'the spotter gets whole windows; the 76 left over wait for the next chunk');
});

test('a spot is answered after the vad message of its chunk, with where the phrase is', (t) => {
  const result = { start_time: 0, keyword: 'hey_buddy', timestamps: [0.64, 0.76, 0.96, 1.08, 1.12, 1.16], tokens: [] };
  const { start, pcm, posted } = setup(t, { spotAt: (fed) => (fed === 1536 ? result : null) });
  start();
  pcm(0, 2048);
  assert.strictEqual(posted.length, 2);
  assert.strictEqual(posted[0].type, 'vad');
  const span = rules.spotSpan(1536, result.timestamps);
  assert.deepStrictEqual(posted[1], { type: 'spot', keyword: 'hey_buddy', startSample: span.startSample, endSample: span.endSample });
});

test('the spot\'s end counts from the window the spotter answered in: 40000 fed is answered at the window ending 40448', (t) => {
  const { start, pcm, posted } = setup(t, { spotAt: (fed) => (fed >= 40000 ? { keyword: 'hey_buddy', timestamps: [1, 1.5] } : null) });
  start();
  pcm(0, 40960);
  const spot = posted.find((m) => m.type === 'spot');
  assert.strictEqual(spot.endSample, 40448 - 250 * MS);
});

test('after a spot the spotter gets a fresh stream (reset() was measured to lose the next phrase)', (t) => {
  const { start, pcm, log, posted } = setup(t, { spotAt: (fed, index) => (index === 0 && fed >= 1024 ? { keyword: 'hey_buddy', timestamps: [1, 1.2] } : null) });
  start();
  pcm(0, 4096);
  assert.strictEqual(log.streams.length, 2);
  assert.strictEqual(posted.filter((m) => m.type === 'spot').length, 1);
  assert.strictEqual(log.streams[1].fed, 4096 - 1024, 'the audio after the spot goes to the new stream');
});

test('a gap in the sample numbers (the loop was paused) starts a new run: new stream, voice detector reset, carry dropped', (t) => {
  const { start, pcm, log, posted } = setup(t);
  start();
  pcm(0, 700);
  pcm(50000, 1024);
  assert.strictEqual(log.streams.length, 2);
  assert.strictEqual(log.vads[0].resets, 1);
  assert.deepStrictEqual(posted.at(-1), { type: 'vad', from: 50000, window: 512, flags: [0, 0] });
});

test('start again (other phrases) replaces the spotter; stop ends the work', (t) => {
  const { start, pcm, log, posted, ears } = setup(t);
  start();
  start();
  assert.strictEqual(log.spotters.length, 2);
  pcm(0, 1024);
  assert.strictEqual(log.streams.at(-1).fed, 1024);
  ears.handle({ type: 'stop' });
  const before = posted.length;
  pcm(1024, 1024);
  assert.strictEqual(posted.length, before);
});

test('pcm before start is ignored; samples may come as an ArrayBuffer; a bad message does nothing', (t) => {
  const { start, pcm, ears, posted, log } = setup(t);
  pcm(0, 1024);
  assert.strictEqual(posted.length, 0);
  start();
  ears.handle({ type: 'pcm', from: 0, samples: new Int16Array(1024).buffer });
  assert.strictEqual(log.streams[0].fed, 1024);
  ears.handle(null);
  ears.handle({ type: 'nonsense' });
  ears.handle({ type: 'pcm', from: 'x', samples: 5 });
  assert.strictEqual(log.streams[0].fed, 1024, 'nothing of the bad ones was fed');
  assert.deepStrictEqual(posted.map((m) => m.type), ['vad'], 'and nothing was answered for them');
  assert.strictEqual(log.streams.length, 1);
});

test('the worker never writes anything of what it hears', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main', 'hearing-worker.js'), 'utf8');
  assert.ok(!/console\./.test(src), 'no console output');
  assert.ok(!/process\.std(out|err)/.test(src), 'no raw output either');
});

// The real thing: sherpa-onnx in plain Node over speech made by the Mac's voices. Needs BUDDY_HEARING_MODEL_DIR and `say`.
const MODEL_DIR = process.env.BUDDY_HEARING_MODEL_DIR;
const haveSay = (() => { try { execFileSync('say', ['-v', '?'], { stdio: 'ignore' }); return process.platform === 'darwin'; } catch { return false; } })();
const real = MODEL_DIR && haveSay ? test : test.skip;
const VOICES = ['Rishi', 'Samantha', 'Daniel', 'Flo (English (US))'];

function clip(dir, voice, text) {
  const file = path.join(dir, `${voice.replace(/\W+/g, '_')}-${text.replace(/\W+/g, '_')}.wav`);
  execFileSync('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
  const wav = fs.readFileSync(file);
  const at = wav.indexOf('data') + 8; // 16 kHz mono 16-bit, after the "data" chunk header
  const pcm = new Int16Array(wav.subarray(at, wav.length - ((wav.length - at) % 2)).buffer.slice(wav.byteOffset + at, wav.byteOffset + wav.length - ((wav.length - at) % 2)));
  return pcm;
}

/** The real worker, as the page uses it: a chunk of 2048 samples at a time, 0.5 s of quiet before and 1 s after each clip. */
function realEars(phrases, names = []) {
  const model = require('../src/main/hearing-model').createHearingModel({ dir: os.tmpdir(), env: { BUDDY_HEARING_MODEL_DIR: MODEL_DIR } });
  const posted = [];
  const ears = makeEars({ paths: model.paths(), post: (m) => posted.push(m), fail: (m) => posted.push(m) });
  ears.handle({ type: 'start', keywords: keywordsText(phrases).text, kws: rules.WAKE_KWS, ...(names.length ? { names } : {}) });
  let offset = 0;
  const noise = (n) => Int16Array.from({ length: n }, () => Math.round((Math.random() - 0.5) * 130));
  return {
    stop: () => ears.handle({ type: 'stop' }),
    // Each clip is its own run (the sample numbers jump), so one worker serves every clip.
    listen(pcm) {
      posted.length = 0;
      offset += 100000;
      const all = new Int16Array(8000 + pcm.length + 16000);
      all.set(noise(8000));
      all.set(pcm, 8000);
      all.set(noise(16000), 8000 + pcm.length);
      for (let at = 0; at < all.length; at += 2048) ears.handle({ type: 'pcm', from: offset + at, samples: all.slice(at, at + 2048) });
      const history = rules.createVadHistory(16000 * 60);
      for (const m of posted.filter((x) => x.type === 'vad')) m.flags.forEach((f, i) => history.add({ from: m.from + i * m.window, to: m.from + (i + 1) * m.window, speech: !!f }));
      return { spots: posted.filter((m) => m.type === 'spot'), phraseEnd: offset + 8000 + pcm.length, history };
    },
  };
}

real('real worker: "hey buddy" is spotted in 4 voices (7 of 8 clips at least), where the phrase ends; "Yes?" or the request in the same breath is told apart', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-ears-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ears = realEars(['hey buddy']);
  t.after(ears.stop);
  let caught = 0;
  const lines = [];
  const follow = { 'hey buddy': 'asks', 'hey buddy, open youtube on chrome': 'follows' };
  for (const voice of VOICES) {
    for (const text of Object.keys(follow)) {
      const { spots, phraseEnd, history } = ears.listen(clip(dir, voice, text));
      if (spots.length) caught += 1;
      const decision = spots.length ? followDecision(history, spots[0].endSample, history.end()) : null;
      lines.push(`${voice} / ${text}: ${spots.length ? `spot ${((spots[0].startSample % 100000) / 16000).toFixed(2)}-${((spots[0].endSample % 100000) / 16000).toFixed(2)}s` : 'no spot'} (clip ends ${((phraseEnd % 100000) / 16000).toFixed(2)}s) -> ${decision}`);
      if (spots.length && text === 'hey buddy') {
        assert.ok(Math.abs(spots[0].endSample - phraseEnd) <= 0.3 * 16000, `${voice}: the phrase ends at ${phraseEnd}, the spot says ${spots[0].endSample}`);
      }
      if (spots.length) assert.strictEqual(decision, follow[text], `${voice} / ${text}`);
    }
  }
  console.log(lines.join('\n'));
  assert.ok(caught >= 7, `caught ${caught} of 8`);
});

real('real worker: near misses do not wake it (16 clips)', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-ears-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ears = realEars(['hey buddy', 'hey max']);
  t.after(ears.stop);
  let falseWakes = 0;
  for (const voice of VOICES) {
    for (const text of ['hey daddy', 'hello everybody', 'hey baby', 'he is a body builder']) {
      if (ears.listen(clip(dir, voice, text)).spots.length) falseWakes += 1;
    }
  }
  console.log(`false wakes ${falseWakes}/16`);
  assert.strictEqual(falseWakes, 0);
});


// ---- one-word names, heard by the streaming recognizer (hearing-names.js) ----

test('with one-word names the worker builds a recognizer from the same model files; without them none', (t) => {
  const withNames = setup(t, { say: () => ({ text: '', tokens: [], timestamps: [] }) });
  withNames.start(['max']);
  assert.strictEqual(withNames.log.recognizers.length, 1);
  assert.deepStrictEqual(withNames.log.recognizers[0].cfg.modelConfig.transducer, { encoder: '/m/enc', decoder: '/m/dec', joiner: '/m/join' });
  assert.strictEqual(withNames.log.recognizers[0].cfg.modelConfig.tokens, '/m/tokens.txt');
  const without = setup(t, { say: () => ({ text: '', tokens: [], timestamps: [] }) });
  without.start();
  assert.strictEqual(without.log.recognizers.length, 0);
});

test('a name heard by the recognizer is a spot after the vad message of its chunk', (t) => {
  const word = { text: 'MAX', tokens: [' MA', 'X'], timestamps: [0.1, 0.2] };
  const { start, pcm, posted } = setup(t, { speechAt: (from) => from >= 20000 && from < 24000, say: () => word });
  start(['max']);
  pcm(0, 16384);
  pcm(16384, 16384);
  const spots = posted.filter((m) => m.type === 'spot');
  assert.strictEqual(spots.length, 1);
  assert.strictEqual(spots[0].keyword, 'max');
  assert.strictEqual(spots[0].via, 'asr');
  assert.ok(posted.indexOf(spots[0]) > posted.findIndex((m) => m.type === 'vad'), 'the vad message comes first');
});

test('a recognizer that will not load only means no bare names: the spotter and the voice detector go on', (t) => {
  const { start, pcm, posted, failed } = setup(t, { throwOn: 'recognizer', say: () => ({ text: '', tokens: [], timestamps: [] }) });
  start(['max']);
  pcm(0, 2048);
  assert.deepStrictEqual(failed, []);
  assert.strictEqual(posted.filter((m) => m.type === 'vad').length, 1);
});


// A capture of "hey max" played through the Mac's speakers into its microphone (loud, the "hey" mushed by the room): the dev run's
// real-microphone miss. It must wake, by whichever of the spotter and the recognizer hears it.
const haveModel = MODEL_DIR ? test : test.skip;
function wakesOf(ears, pcm, phrases) {
  const heard = ears.listen(pcm);
  return heard.spots.map((s) => rules.wakeFromSpot(s, phrases)).filter(Boolean);
}
function fixturePcm(name) {
  const wav = fs.readFileSync(path.join(__dirname, 'fixtures', 'hearing', name));
  const at = wav.indexOf('data') + 8;
  const end = wav.length - ((wav.length - at) % 2);
  return new Int16Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + end));
}

haveModel('real worker: "hey max" through the speakers and the room still wakes (a real microphone capture)', () => {
  const phrases = rules.wakeSpotPhrases('Max');
  const ears = realEars(phrases.filter((p) => p.includes(' ')), phrases.filter((p) => !p.includes(' ')));
  try {
    const pcm = fixturePcm('hey-max-through-the-room.wav');
    const quiet = new Int16Array(16000); // a second of quiet before it, as the loop always has
    const all = new Int16Array(quiet.length + pcm.length);
    all.set(pcm, quiet.length);
    assert.ok(wakesOf(ears, all, phrases).length >= 1, 'woke');
  } finally { ears.stop(); }
});

real('real worker: no false wake on sentences with the name or "buddy" in them, or on other names', () => {
  const phrases = rules.wakeSpotPhrases('Max');
  const ears = realEars(phrases.filter((p) => p.includes(' ')), phrases.filter((p) => !p.includes(' ')));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-ears-'));
  try {
    for (const voice of ['Samantha', 'Daniel', 'Rishi']) {
      for (const text of ['the maximum is ten', 'a max of five', 'the buddy system', 'hey mike', 'maximum', 'I am at max level', 'what is the max speed of a car', 'mix it', 'text me', 'relax']) {
        assert.deepStrictEqual(wakesOf(ears, clip(dir, voice, text), phrases), [], `${voice}: ${text}`);
      }
    }
  } finally { ears.stop(); }
});

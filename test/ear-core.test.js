'use strict';

const test = require('node:test');
const assert = require('node:assert');
const EarCore = require('../src/renderer/ear/ear-core');
const VoiceTiming = require('../src/renderer/panel/voice-timing');
const { YES_WORDS, NO_WORDS, heardWords, wantsServer } = require('../shared/voice-words');

const decisive = (verb) => ({ yes: [...YES_WORDS, verb], no: NO_WORDS });

test('isDecisive agrees with heardWords for every case Android is checked with', () => {
  const cases = require('../android/app/src/test/resources/voice-cases.json');
  assert.ok(cases.heard.length > 10);
  for (const c of cases.heard) assert.strictEqual(EarCore.isDecisive(c.text, decisive(c.verb)), heardWords(c.text, c.verb) !== null, c.text);
});

test('an answer turn: a decisive final result decides; a no wins', () => {
  const turn = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: false });
  assert.strictEqual(turn.result('[unk]'), null);
  assert.deepStrictEqual(turn.result('haan'), { text: 'haan' });
});

test('at the deadline: decisive, else the recording when the server must hear it and a voice was heard, else nothing', () => {
  const a = EarCore.createAnswerTurn({ decisive: decisive('call'), needsServer: true });
  a.level(0.2);
  assert.deepStrictEqual(a.timeUp('[unk]'), { audio: true });
  const b = EarCore.createAnswerTurn({ decisive: decisive('call'), needsServer: true });
  assert.deepStrictEqual(b.timeUp(''), { text: '' }, 'nothing said: nothing goes to the server');
  const c = EarCore.createAnswerTurn({ decisive: decisive('call'), needsServer: false });
  c.level(0.2);
  assert.deepStrictEqual(c.timeUp('[unk]'), { text: '[unk]' });
  const d = EarCore.createAnswerTurn({ decisive: decisive('call'), needsServer: true });
  d.level(0.2);
  assert.deepStrictEqual(d.timeUp('no'), { text: 'no' }, 'a decisive word is never sent to the server');
});

test('a quiet level is not a voice', () => {
  const t = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: true });
  t.level(0.001);
  t.level(NaN);
  assert.deepStrictEqual(t.timeUp(''), { text: '' });
});

test('samples are kept up to a limit, newest last', () => {
  const k = new EarCore.PcmKeeper(4);
  k.add(Int16Array.from([1, 2, 3])); k.add(Int16Array.from([4, 5]));
  assert.deepStrictEqual([...k.all()], [2, 3, 4, 5]);
  assert.deepStrictEqual([...k.from(3)], [4, 5], 'from the 4th sample ever kept');
  assert.deepStrictEqual([...k.from(0)], [2, 3, 4, 5]);
});

test('float samples become PCM16, clipped', () => {
  assert.deepStrictEqual([...EarCore.toPcm16(Float32Array.from([0, 0.5, -1, 2]))], [0, 16383, -32768, 32767]);
});

test('wantsServer agrees with voice-words.js for every case Android is checked with', () => {
  const cases = require('../android/app/src/test/resources/voice-cases.json');
  assert.ok(cases.wantsServer.length > 5);
  for (const c of cases.wantsServer) {
    assert.strictEqual(wantsServer(c.text, c.verb, c.missing), c.wants, c.text);
    const turn = EarCore.createAnswerTurn({ decisive: decisive(c.verb), needsServer: c.missing });
    turn.level(0.3);
    const r = turn.result(c.text);
    if (heardWords(c.text, c.verb) === null) assert.strictEqual(r, null, c.text);
    else assert.deepStrictEqual(r, c.wants ? { audio: true } : { text: c.text }, c.text);
  }
});

test('a yes next to a word not made out asks for the server only when a voice was heard; a no word decides it here', () => {
  const quiet = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: false });
  assert.deepStrictEqual(quiet.result('yes [unk]'), { text: 'yes [unk]' }, 'no voice, no server');
  const t = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: false });
  t.level(0.3);
  assert.deepStrictEqual(t.result('yes [unk]'), { audio: true });
  assert.deepStrictEqual(t.result('no [unk]'), { text: 'no [unk]' });
  assert.deepStrictEqual(t.result('yes'), { text: 'yes' });
  assert.deepStrictEqual(t.timeUp('haan [unk]'), { audio: true });
});

test('with a model an undecided answer ends on quiet after the voice, not at 8 s; 8 s of nothing is no with no server', () => {
  const timing = () => VoiceTiming.createVoiceTiming({ quietMs: 1500, nothingMs: 8000, maxMs: 10000 });
  const a = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: true, timing: timing() });
  let ended = null;
  for (let ms = 100; ms <= 1000 && !ended; ms += 100) if (a.feed(0.3, ms) !== 'listen') ended = ms;
  assert.strictEqual(ended, null, 'talking goes on');
  for (let ms = 1100; ms <= 6000 && !ended; ms += 100) if (a.feed(0, ms) !== 'listen') ended = ms;
  assert.ok(ended && ended <= 2600, `ended at ${ended}, long before 8000`);
  assert.deepStrictEqual(a.timeUp('[unk]'), { audio: true });
  const b = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: true, timing: timing() });
  let at = null;
  for (let ms = 100; ms <= 9000 && !at; ms += 100) if (b.feed(0, ms) !== 'listen') at = ms;
  assert.strictEqual(at, 8000);
  assert.deepStrictEqual(b.timeUp(''), { text: '' }, 'nothing said: no, and nothing to the server');
});

test('in a quiet room, a soft 0.03 answer sets voice with VoiceTiming and goes to the server; without timing it does not', () => {
  const timing = VoiceTiming.createVoiceTiming({ quietMs: 1500, nothingMs: 8000, maxMs: 10000 });
  const withTiming = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: true, timing });
  for (let ms = 100; ms <= 1000; ms += 100) withTiming.feed(0.003, ms);
  assert.strictEqual(withTiming.feed(0.03, 1100), 'listen');
  assert.deepStrictEqual(withTiming.timeUp('[unk]'), { audio: true });

  const noTiming = EarCore.createAnswerTurn({ decisive: decisive('send'), needsServer: true });
  noTiming.feed(0.03, 1100);
  assert.deepStrictEqual(noTiming.timeUp('[unk]'), { text: '[unk]' });
});

// ---- the wake turn ("Hey <name>") ----

test('the wake turn decides as wakeFrom does, for every case Android is checked with', () => {
  const cases = require('../android/app/src/test/resources/voice-cases.json').wake;
  assert.ok(cases.from.length > 3);
  assert.strictEqual(EarCore.WAKE_LEADING_UNK, cases.leadingUnk.max, 'the copy of the breath allowance');
  assert.strictEqual(EarCore.WAKE_LEADING_UNK_SEC, cases.leadingUnk.maxSec);
  assert.ok(cases.from.some((c) => c.wake && c.said.result[0].word === '[unk]'), 'a case with a breath first that wakes');
  for (const c of cases.from) {
    const turn = EarCore.createWakeTurn({ phrases: c.phrases, floor: cases.floor });
    const got = turn.result(c.said, 0);
    if (c.wake === null) assert.strictEqual(got, null, JSON.stringify(c.said));
    else {
      assert.strictEqual(got.follows, c.wake.follows, JSON.stringify(c.said));
      assert.strictEqual(got.fromSample, Math.round(c.wake.endSec * 16000), JSON.stringify(c.said));
      assert.strictEqual(got.phraseStartSec, c.wake.startSec);
    }
    // the page's own copy of wakeFrom gives the very same answer as shared/voice-words.js
    assert.deepStrictEqual(EarCore.wakeFrom(c.said, c.phrases, cases.floor), c.wake, JSON.stringify(c.said));
  }
});

test('the wake turn says where the request begins: after the phrase, counted in samples from the keeper\'s start', () => {
  const turn = EarCore.createWakeTurn({ phrases: ['rahul', 'hey rahul'], floor: 0.6 });
  const said = { result: [{ word: 'hey', conf: 0.9, start: 1, end: 1.2 }, { word: 'rahul', conf: 0.8, start: 1.2, end: 1.6 }, { word: 'call', conf: 0.9, start: 1.7, end: 2 }] };
  assert.deepStrictEqual(turn.result(said, 32000), { follows: true, fromSample: 32000 + 25600, spokenToSample: 32000 + 32000, phraseStartSec: 1, phraseEndSec: 1.6, phrase: { from: 46400, to: 59200 } });
  assert.strictEqual(turn.result({ result: [] }, 0), null);
  assert.strictEqual(turn.result(null, 0), null);
});

test('the wake turn spokenToSample uses the last word end, falls back to nowSample, and is never before fromSample', () => {
  const turn = EarCore.createWakeTurn({ phrases: ['hey rahul'], floor: 0.6 });
  const missingEnd = { result: [{ word: 'hey', conf: 0.9, start: 1, end: 1.2 }, { word: 'rahul', conf: 0.8, start: 1.2, end: 1.6 }, { word: 'call', conf: 0.9, start: 1.7 }] };
  assert.strictEqual(turn.result(missingEnd, 1000, 50000).spokenToSample, 50000);
  const nanEnd = { result: [{ word: 'hey', conf: 0.9, start: 1, end: 1.2 }, { word: 'rahul', conf: 0.8, start: 1.2, end: 1.6 }, { word: 'call', conf: 0.9, start: 1.7, end: Number.NaN }] };
  assert.strictEqual(turn.result(nanEnd, 1000, 50000).spokenToSample, 50000);
  const earlierEnd = { result: [{ word: 'hey', conf: 0.9, start: 1, end: 1.2 }, { word: 'rahul', conf: 0.8, start: 1.2, end: 1.6 }, { word: 'call', conf: 0.9, start: 1.0, end: 1.1 }] };
  const gotEarlier = turn.result(earlierEnd, 1000, 50000);
  assert.strictEqual(gotEarlier.spokenToSample, gotEarlier.fromSample);
  const gotEarlyNow = turn.result(missingEnd, 1000, 1000);
  assert.strictEqual(gotEarlyNow.spokenToSample, gotEarlyNow.fromSample);
});

test('levelsOf computes RMS levels for full windows and a last part window of at least 160 samples', () => {
  assert.deepStrictEqual(EarCore.levelsOf(new Int16Array(0)), []);
  assert.deepStrictEqual(EarCore.levelsOf(new Int16Array(3200)), [0, 0]);
  const square = new Int16Array(1600);
  for (let i = 0; i < square.length; i++) square[i] = i % 2 === 0 ? 32767 : -32768;
  const [sqLevel] = EarCore.levelsOf(square);
  assert.ok(Math.abs(sqLevel - 1) < 1e-4, `expected ~1, got ${sqLevel}`);

  assert.strictEqual(EarCore.levelsOf(new Int16Array(159)).length, 0);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(160)).length, 1);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(1600)).length, 1);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(1759)).length, 1);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(1760)).length, 2);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(3200)).length, 2);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(1000), 400).length, 3);
  assert.strictEqual(EarCore.levelsOf(new Int16Array(900), 400).length, 2);
});

test('the page keeps copies of the shared phrase numbers and cut', () => {
  const { MY_VOICE, phraseSpan } = require('../shared/my-voice');
  assert.deepStrictEqual(EarCore.MY_VOICE_COPY, { padMs: MY_VOICE.padMs, minPhraseMs: MY_VOICE.minPhraseMs, maxPhraseMs: MY_VOICE.maxPhraseMs });
  for (const [a, b] of [[1, 1.6], [0.05, 0.6], [0, 5], [1, 1.3], [1, 1], [NaN, 1]]) {
    assert.deepStrictEqual(EarCore.phraseSpan(a, b), phraseSpan(a, b), `${a}-${b}`);
  }
});

test('a phrase under 350 ms has no clip, and the wake still counts', () => {
  const turn = EarCore.createWakeTurn({ phrases: ['hey rahul', 'hey buddy'], floor: 0.6 });
  const said = { result: [{ word: 'hey', conf: 0.9, start: 1, end: 1.1 }, { word: 'rahul', conf: 0.8, start: 1.1, end: 1.3 }] };
  const got = turn.result(said, 0);
  assert.ok(got);
  assert.strictEqual(got.phrase, null);
});

test('pcmBase64 is little-endian PCM16 with no header', () => {
  assert.strictEqual(EarCore.pcmBase64(Int16Array.from([1, -2])), Buffer.from([1, 0, 254, 255]).toString('base64'));
});

// The microphone: every caller owns its handle and closes only that one.
function fakeMics() {
  const opened = [];
  const open = async (deliver, lost) => {
    const raw = { deliver, lost, stopped: false, release() { raw.stopped = true; } };
    opened.push(raw);
    return raw;
  };
  return { opened, pool: EarCore.createMicPool(open) };
}

test('mic pool: closing one handle stops only its own stream', async () => {
  const { opened, pool } = fakeMics();
  const a = await pool.acquire();
  const b = await pool.acquire();
  assert.strictEqual(pool.size(), 2);
  a.close();
  assert.deepStrictEqual(opened.map((o) => o.stopped), [true, false]);
  assert.strictEqual(pool.size(), 1);
  a.close(); // twice is harmless
  b.close();
  assert.deepStrictEqual(opened.map((o) => o.stopped), [true, true]);
  assert.strictEqual(pool.size(), 0, 'no stream is left open');
});

test('mic pool: each handle gets only its own chunks, none after close', async () => {
  const { opened, pool } = fakeMics();
  const a = await pool.acquire();
  const b = await pool.acquire();
  const got = { a: [], b: [] };
  a.onChunk = (c) => got.a.push(c);
  b.onChunk = (c) => got.b.push(c);
  opened[0].deliver(1);
  opened[1].deliver(2);
  a.close();
  opened[0].deliver(3);
  assert.deepStrictEqual(got, { a: [1], b: [2] });
});

test('finishRequest: a request cut off by a command is sent when a voice was heard, else there is nothing to send', () => {
  const heard = { timing: { heardVoice: () => true } };
  const quiet = { timing: { heardVoice: () => false } };
  assert.strictEqual(EarCore.finishRequest(heard, () => 'AUDIO'), 'AUDIO');
  assert.strictEqual(EarCore.finishRequest(quiet, () => 'AUDIO'), null);
  assert.strictEqual(EarCore.finishRequest(null, () => 'AUDIO'), null);
});

test('mic pool: a microphone that goes away tells its own handle once, and never after close', async () => {
  const { opened, pool } = fakeMics();
  const a = await pool.acquire();
  const b = await pool.acquire();
  const told = { a: 0, b: 0 };
  a.onLost = () => { told.a += 1; };
  b.onLost = () => { told.b += 1; };
  opened[0].lost();
  opened[0].lost(); // the track's 'ended' and a second sign of it: still once
  assert.deepStrictEqual(told, { a: 1, b: 0 });
  assert.strictEqual(a.lost, true);
  b.close();
  opened[1].lost();
  assert.deepStrictEqual(told, { a: 1, b: 0 }, 'a closed handle hears nothing');
});

test('mic pool: a microphone lost before acquire() answers is marked lost on the handle', async () => {
  const pool = EarCore.createMicPool(async (deliver, lost) => { lost(); return { release() {} }; });
  const h = await pool.acquire();
  assert.strictEqual(h.lost, true);
});

test('retryDelay: 1 s, 2 s, 4 s, 8 s, then every 15 s', () => {
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 50].map(EarCore.retryDelay), [1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  assert.strictEqual(EarCore.retryDelay(-1), 1000);
});

// ---- the keyword spotter's turn ----

const MS = 16;
const rules = require('../shared/hearing-rules');

test('the page keeps copies of the hearing numbers and rules (shared/hearing-rules.js)', () => {
  assert.deepStrictEqual(EarCore.HEARING_COPY, {
    followWindowMs: rules.FOLLOW_WINDOW_MS, followAfterMs: rules.FOLLOW_AFTER_MS, followAfterAsrMs: rules.FOLLOW_AFTER_ASR_MS,
  });
  for (const phrase of ['hey buddy', 'Hey  Raju', 'buddy']) assert.strictEqual(EarCore.labelOf(phrase), rules.labelOf(phrase));
  // the same answers for a grid of spots and voice histories
  const phrases = ['hey buddy', 'buddy', 'hey raju'];
  for (const keyword of ['hey_buddy', 'buddy', 'hey_raju', 'hey_max', '']) {
    for (const start of [0, 3000, 20000]) {
      for (const speechAt of [null, start - 100 * MS, start - 600 * MS, start + 50]) {
        const mine = EarCore.createVadHistory(160000);
        const theirs = rules.createVadHistory(160000);
        if (speechAt !== null) for (const h of [mine, theirs]) h.add({ from: Math.max(0, speechAt), to: Math.max(0, speechAt) + 512, speech: true });
        const spot = { keyword, startSample: start, endSample: start + 9000, ...(speechAt === null ? {} : { via: 'asr' }) };
        assert.deepStrictEqual(
          EarCore.wakeFromSpot(spot, phrases),
          rules.wakeFromSpot(spot, phrases),
          JSON.stringify({ keyword, start, speechAt }),
        );
      }
    }
  }
  for (const since of [0, 5000, 10000, 20000, 40000]) {
    for (const speechAt of [null, 0, 6000, 12000, 30000]) {
      const mine = EarCore.createVadHistory(160000);
      const theirs = rules.createVadHistory(160000);
      for (const h of [mine, theirs]) for (let t = 0; t < 50000; t += 512) h.add({ from: t, to: t + 512, speech: speechAt !== null && t >= speechAt && t < speechAt + 3000 });
      assert.strictEqual(mine.speechOnsetSince(since), theirs.speechOnsetSince(since), `${since} ${speechAt}`);
    }
  }
  for (const speechAtMs of [null, 0, 100, 299, 301, 650, 699, 701]) {
    for (const nowMs of [100, 500, 699, 700, 900]) {
      const mine = EarCore.createVadHistory(160000);
      const theirs = rules.createVadHistory(160000);
      if (speechAtMs !== null) for (const h of [mine, theirs]) h.add({ from: 10000 + speechAtMs * MS, to: 10000 + speechAtMs * MS + 512, speech: true });
      assert.strictEqual(EarCore.followDecision(mine, 10000, 10000 + nowMs * MS), rules.followDecision(theirs, 10000, 10000 + nowMs * MS), `${speechAtMs} ${nowMs}`);
    }
  }
});

/** A page's turn with a worker that says: voice flags for [from, to) in 512 windows, and a spot. */
function spotTurn(phrases = ['hey buddy']) {
  const turn = EarCore.createSpotTurn({ phrases });
  const voice = (fromMs, toMs, speech) => {
    const flags = [];
    for (let t = fromMs * MS; t < toMs * MS; t += 512) flags.push(speech ? 1 : 0);
    turn.vad({ type: 'vad', from: fromMs * MS, window: 512, flags });
  };
  return { turn, voice };
}

test('a spot waits for the voice history: quiet for 700 ms is "Yes?", talking on is the request in the same breath', () => {
  const asked = spotTurn();
  asked.voice(0, 500, true);
  assert.strictEqual(asked.turn.spot({ keyword: 'hey_buddy', startSample: 100 * MS, endSample: 500 * MS }), true);
  assert.strictEqual(asked.turn.decide(), 'wait');
  asked.voice(500, 900, false);
  assert.strictEqual(asked.turn.decide(), 'wait', 'the window is not over yet');
  asked.voice(900, 1300, false);
  const d = asked.turn.decide();
  assert.strictEqual(d.follows, false);
  assert.strictEqual(d.phrase, 'hey buddy');
  assert.strictEqual(d.fromSample, 500 * MS);
  assert.deepStrictEqual(d.span, { from: 0, to: 600 * MS }, 'the phrase with its padding, for Only my voice');
  assert.strictEqual(asked.turn.decide(), null, 'decided once');

  const follows = spotTurn();
  follows.voice(0, 500, true);
  follows.turn.spot({ keyword: 'hey_buddy', startSample: 100 * MS, endSample: 500 * MS });
  follows.voice(500, 1000, true);
  assert.strictEqual(follows.turn.decide().follows, true);
});

test('a spot of another phrase, or a one-word phrase after talk, is no wake; a second spot while one waits is ignored', () => {
  const t = spotTurn(['hey buddy', 'buddy']);
  t.voice(0, 1000, true);
  assert.strictEqual(t.turn.spot({ keyword: 'hey_max', startSample: 5000, endSample: 9000 }), false);
  assert.strictEqual(t.turn.spot({ keyword: 'buddy', startSample: 800 * MS, endSample: 1000 * MS }), false, 'talk came right before it');
  assert.strictEqual(t.turn.decide(), null);
  assert.strictEqual(t.turn.spot({ keyword: 'hey_buddy', startSample: 800 * MS, endSample: 1000 * MS }), true);
  assert.strictEqual(t.turn.spot({ keyword: 'hey_buddy', startSample: 900 * MS, endSample: 1100 * MS }), false);
  t.turn.cancel();
  assert.strictEqual(t.turn.waiting(), false);
});

test('decide(true) does not wait for a voice history that stopped coming: no voice means "Yes?"', () => {
  const t = spotTurn();
  t.voice(0, 300, true);
  t.turn.spot({ keyword: 'hey_buddy', startSample: 100 * MS, endSample: 300 * MS });
  assert.strictEqual(t.turn.decide(), 'wait');
  assert.strictEqual(t.turn.decide(true).follows, false);
});

test('a phrase too short to check has no span, and the wake still counts', () => {
  const t = spotTurn();
  t.voice(0, 1500, false);
  t.turn.spot({ keyword: 'hey_buddy', startSample: 1000, endSample: 1000 + 100 * MS });
  const d = t.turn.decide();
  assert.strictEqual(d.span, null);
  assert.strictEqual(d.follows, false);
});

test('vad messages with bad shapes are ignored', () => {
  const { turn } = spotTurn();
  turn.vad(null);
  turn.vad({ from: 'x', flags: [1] });
  turn.vad({ from: 0, flags: 'no' });
  assert.strictEqual(turn.history.size(), 0);
  assert.strictEqual(turn.spot({ keyword: 'hey_buddy', startSample: 'x', endSample: 5 }), false);
});

test('vadFeeds: the voice history after a sample as 1 and 0, and where it got to', () => {
  const h = EarCore.createVadHistory(160000);
  h.add({ from: 0, to: 512, speech: false });
  h.add({ from: 512, to: 1024, speech: true });
  h.add({ from: 1024, to: 1536, speech: false });
  assert.deepStrictEqual(EarCore.vadFeeds(h, 512), { items: [{ to: 1024, level: 1 }, { to: 1536, level: 0 }], fedTo: 1536 });
  assert.deepStrictEqual(EarCore.vadFeeds(h, 1536), { items: [], fedTo: 1536 });
});

test('VoiceTiming takes the voice history\'s 1 and 0: a request ends 1.5 s after the last voice, and is heard only with a voice', () => {
  const timing = VoiceTiming.createVoiceTiming({ quietMs: 1500, nothingMs: 8000, maxMs: 60000 });
  let ms = 0;
  const feed = (level) => { ms += 32; return timing.feed(level, ms); };
  for (let i = 0; i < 20; i++) assert.strictEqual(feed(1), 'listen');
  assert.strictEqual(timing.heardVoice(), true);
  for (let i = 0; i < 40; i++) assert.strictEqual(feed(0), 'listen');
  let end = 'listen';
  for (let i = 0; i < 20 && end === 'listen'; i++) end = feed(0);
  assert.strictEqual(end, 'done');
});

// ---- ending a request sooner when it is plainly finished ----

test('looksComplete: a finished sentence ends in . ? or !, has two words at least, and does not trail off', () => {
  for (const said of ['Open YouTube on Chrome.', 'What is the time?', 'Call mom!', 'Turn it down.”', 'Volume down.', 'Thanks.', 'Stop.', 'Yes!']) assert.strictEqual(EarCore.looksComplete(said), true, said);
  for (const said of ['Open YouTube on', 'Open YouTube and...', 'and then…', 'Hmm.', '', null, 'Can you tell me', 'I want to,']) assert.strictEqual(EarCore.looksComplete(said), false, String(said));
});

test('quietEnd: ends a request early only when its early words are back, complete, and the quiet is long enough', () => {
  const gate = EarCore.createQuietEnd({ quietMs: 1000 });
  gate.level(true, 500);
  assert.strictEqual(gate.ready(1400, 'Open chrome.'), false, '900 ms of quiet is not enough');
  assert.strictEqual(gate.ready(1500, 'Open chrome.'), true);
  assert.strictEqual(gate.ready(1500, 'Open chrome and'), false, 'not finished');
  assert.strictEqual(gate.ready(1500, null), false, 'no early words yet');
  gate.level(true, 1450);
  assert.strictEqual(gate.ready(1500, 'Open chrome.'), false, 'they spoke again');
  assert.strictEqual(EarCore.createQuietEnd({ quietMs: 0 }).ready(5000, 'Open chrome.'), false, 'off when no time is given');
});

test('the same phrase heard by the spotter and the recognizer is one wake', () => {
  const t = spotTurn(['hey max', 'max']);
  t.voice(0, 1000, true);
  assert.strictEqual(t.turn.spot({ keyword: 'hey_max', startSample: 100 * MS, endSample: 600 * MS }), true);
  assert.strictEqual(t.turn.spot({ keyword: 'max', startSample: 300 * MS, endSample: 640 * MS, via: 'asr' }), false, 'a moment later, the same words');
  t.voice(1000, 1700, false);
  assert.ok(t.turn.decide());
  t.voice(1700, 9000, false);
  assert.strictEqual(t.turn.spot({ keyword: 'max', startSample: 9500 * MS, endSample: 9800 * MS, via: 'asr' }), true, 'a new call, seconds later');
});

test('a decision for a wake that follows tells where the phrase began, so the request can be taken from there', () => {
  const t = spotTurn(['hey max']);
  t.voice(0, 1500, true);
  assert.strictEqual(t.turn.spot({ keyword: 'hey_max', startSample: 100 * MS, endSample: 500 * MS }), true);
  const d = t.turn.decide();
  assert.strictEqual(d.follows, true);
  assert.strictEqual(d.phraseFrom, 100 * MS);
  assert.strictEqual(d.fromSample, 500 * MS);
});

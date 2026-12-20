'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createEarlyGate, createEarly, endOf, resolveWords, PAUSE_MS, MIN_SPEECH_MS, MAX_RUNS, WAIT_MS } = require('../src/renderer/panel/voice-early.js');

const LOUD = 0.2; // a voice
const SOFT = 0.009; // a quiet last word: under the voice bar, over the room
const ROOM = 0.002; // the room

/** Feeds the gate a level every 100 ms from `from` to `to` (both included): `level(ms)`. Answers what each feed said, by ms. */
function run(gate, from, to, level) {
  const out = new Map();
  for (let ms = from; ms <= to; ms += 100) out.set(ms, gate.feed(typeof level === 'function' ? level(ms) : level, ms));
  return out;
}

const startsOf = (out) => [...out].filter(([, v]) => v === 'start').map(([ms]) => ms);

test('the numbers are the ones agreed: a pause of about 400 ms, a voice of at least 300 ms, one run at most', () => {
  assert.strictEqual(PAUSE_MS, 400);
  assert.strictEqual(MIN_SPEECH_MS, 300);
  assert.strictEqual(MAX_RUNS, 1);
  assert.ok(WAIT_MS >= 2000 && WAIT_MS <= 6000);
});

test('the gate starts once, after the voice has been quiet for the pause', () => {
  const gate = createEarlyGate();
  const out = run(gate, 100, 3000, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ROOM));
  assert.deepStrictEqual(startsOf(out), [1900]); // last loud at 1500, 400 ms of quiet at 1900
  assert.strictEqual(gate.valid(), true);
});

test('nothing starts before a voice has been heard, or for a click', () => {
  const quiet = createEarlyGate();
  assert.deepStrictEqual(startsOf(run(quiet, 100, 4000, ROOM)), []);
  const click = createEarlyGate();
  assert.deepStrictEqual(startsOf(run(click, 100, 4000, (ms) => (ms === 500 ? LOUD : ROOM))), [], 'a click is not a request');
});

test('talking again drops the early run: a voice, and also a soft last word the voice bar would miss', () => {
  for (const [again, level] of [['a voice', LOUD], ['a soft word', SOFT]]) {
    const gate = createEarlyGate();
    const out = run(gate, 100, 2200, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ms === 2100 ? level : ROOM));
    assert.deepStrictEqual(startsOf(out), [1900], again);
    assert.strictEqual(out.get(2100), 'again', again);
    assert.strictEqual(gate.valid(), false, again);
  }
});

test('a sound just under the voice bar does not count as voice, but ends a run: the rule is stricter than speech', () => {
  const gate = createEarlyGate();
  // Only soft sound after the quiet: it is never "voice" (no extra run for it by itself) ...
  const out = run(gate, 100, 1500, (ms) => (ms > 500 && ms <= 1000 ? LOUD : ms > 1000 ? SOFT : ROOM));
  assert.deepStrictEqual(startsOf(out), [], 'soft sound all along: no quiet to start on');
  assert.strictEqual(gate.valid(), false);
});

test('one early run per listening: after it was dropped, a later pause starts no second (each is a call that cost something)', () => {
  const gate = createEarlyGate();
  const out = run(gate, 100, 9000, (ms) => ((ms > 500 && ms <= 1500) || (ms > 2600 && ms <= 3600) ? LOUD : ROOM));
  assert.deepStrictEqual(startsOf(out), [1900]);
  assert.strictEqual(gate.valid(), false);
});

test('the room is learned: a hum that was there before the voice is quiet, and a noisy start does not block it', () => {
  const gate = createEarlyGate();
  const out = run(gate, 100, 3000, (ms) => (ms > 800 && ms <= 1600 ? LOUD : 0.004));
  assert.deepStrictEqual(startsOf(out), [2000]);
});

test('the gate never starts from a level that is not a number, and ignores them', () => {
  const gate = createEarlyGate();
  const out = run(gate, 100, 3000, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ms === 1700 ? NaN : ROOM));
  assert.deepStrictEqual(startsOf(out), [1900]);
});

// ---- the whole: the gate, the audio taken, the writing down ----

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
}

/** An early run with fakes: `calls` collects what was written down; `answers` is what each call says. */
function make({ answers = [], snapshot = async () => ({ audio: 'A', mime: 'audio/webm' }), waitMs = 50 } = {}) {
  const calls = [];
  const transcribe = (audio, mime) => {
    calls.push({ audio, mime });
    const next = answers[calls.length - 1];
    return typeof next === 'function' ? next() : Promise.resolve(next ?? { ok: true, text: 'open chrome' });
  };
  return { early: createEarly({ transcribe, snapshot, waitMs }), calls };
}

const speak = (early, to, from = 100) => { for (let ms = from; ms <= to; ms += 100) early.feed(LOUD, ms); };
const hush = (early, from, to) => { for (let ms = from; ms <= to; ms += 100) early.feed(ROOM, ms); };
const later = () => new Promise((r) => setTimeout(r, 0)); // the recording is taken and sent between two levels

test('a pause starts one early writing down; quiet to the end makes its words the answer, once', async () => {
  const { early, calls } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  await new Promise((r) => setTimeout(r, 0));
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0], { audio: 'A', mime: 'audio/webm' });
  assert.deepStrictEqual(await early.take(), { text: 'open chrome' });
  assert.strictEqual(await early.take(), null, 'the words are handed over once');
  assert.strictEqual(calls.length, 1, 'no second request');
});

test('talking again means no early words: the whole recording is written down instead', async () => {
  const { early, calls } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2100);
  await later();
  speak(early, 2400, 2200); // they went on
  assert.strictEqual(await early.take(), null);
  assert.strictEqual(calls.length, 1, 'the early request was made, and thrown away');
  const quick = make(); // dropped before the recording was even taken: no request at all
  speak(quick.early, 1500, 600);
  hush(quick.early, 1600, 2100);
  speak(quick.early, 2400, 2200);
  assert.strictEqual(await quick.early.take(), null);
  assert.strictEqual(quick.calls.length, 0);
});

test('an early run that failed, or came back with nothing, is no answer: the caller writes the whole recording down', async () => {
  for (const answer of [{ ok: false, error: { message: 'x' } }, { ok: true, text: '  ' }, { ok: true }]) {
    const { early } = make({ answers: [answer] });
    speak(early, 1500, 600);
    hush(early, 1600, 2400);
    assert.strictEqual(await early.take(), null);
  }
  const { early } = make({ answers: [() => Promise.reject(new Error('net'))] });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  assert.strictEqual(await early.take(), null, 'a rejection too, and it is not an unhandled one');
});

test('an early run still on its way when listening ends is waited for, but not for ever', async () => {
  const slow = deferred();
  const { early } = make({ answers: [() => slow.promise], waitMs: 30 });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  const t0 = Date.now();
  assert.strictEqual(await early.take(), null, 'too slow: the whole recording is written down instead');
  assert.ok(Date.now() - t0 < 500);
  slow.resolve({ ok: true, text: 'late' }); // coming back later changes nothing
  await new Promise((r) => setTimeout(r, 0));
  const fast = deferred();
  const m = make({ answers: [() => fast.promise], waitMs: 1000 });
  speak(m.early, 1500, 600);
  hush(m.early, 1600, 2400);
  const taking = m.early.take();
  fast.resolve({ ok: true, text: 'on time' });
  assert.deepStrictEqual(await taking, { text: 'on time' });
});

test('words that come back after the run was dropped (they spoke again meanwhile) are never used', async () => {
  const slow = deferred();
  const { early } = make({ answers: [() => slow.promise], waitMs: 1000 });
  speak(early, 1500, 600);
  hush(early, 1600, 2100);
  await later();
  speak(early, 2300, 2200);
  slow.resolve({ ok: true, text: 'only the first half' });
  assert.strictEqual(await early.take(), null);
});

test('cancel throws the early words away: a cancelled recording sends nothing', async () => {
  const { early } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  early.cancel();
  assert.strictEqual(await early.take(), null);
});

test('no audio to take (the recorder is gone): no request is made', async () => {
  const { early, calls } = make({ snapshot: async () => null });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  assert.strictEqual(await early.take(), null);
  assert.strictEqual(calls.length, 0);
});

test('a snapshot that throws is no answer, and no request is made', async () => {
  const { early, calls } = make({ snapshot: async () => { throw new Error('recorder'); } });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  assert.strictEqual(await early.take(), null);
  assert.strictEqual(calls.length, 0);
});

test('a last look at the end: a word said after the final level is measured drops the early words', async () => {
  const { early } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  early.feed(LOUD, 2450); // the level taken as listening stops
  assert.strictEqual(await early.take(), null);
});

// ---- what happens to a listening that ends ----

test('endOf: what to do for each way a listening ends', () => {
  // by itself: sent when a voice was heard, a quiet end otherwise
  assert.deepStrictEqual(endOf('done', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('too-long', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('nothing', { heardVoice: false }), { send: false, say: null });
  // 🎤 tapped, or the key let go: that is the person saying they are done, so it is sent; with no voice it says so, never silently
  assert.deepStrictEqual(endOf('tap', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('release', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('tap', { heardVoice: false, heardAny: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('tap', { heardVoice: false, heardAny: false }), { send: false, say: 'nothing' });
  assert.deepStrictEqual(endOf('release', { heardVoice: false, heardAny: false }), { send: false, say: 'nothing' });
  // the microphone went away: what was said still goes; with nothing heard, it says so
  assert.deepStrictEqual(endOf('mic-lost', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('mic-lost', { heardVoice: false }), { send: false, say: 'mic' });
  // the panel went away under the listening: what was said is still sent when a voice was heard
  assert.deepStrictEqual(endOf('hidden', { heardVoice: true }), { send: true, say: null });
  assert.deepStrictEqual(endOf('hidden', { heardVoice: false }), { send: false, say: null });
  // only the person's own cancel drops words: Esc, ✕, typing, ↩, settings, the panel opened again, Claude mode
  for (const why of ['cancel', 'typing', 'close', 'settings', 'reopened', 'claude']) assert.deepStrictEqual(endOf(why, { heardVoice: true }), { send: false, say: null }, why);
  // an unknown reason is never a silent drop of a voice
  assert.deepStrictEqual(endOf('who-knows', { heardVoice: true }), { send: true, say: null });
});

test('peek: where the early words stand without taking them', async () => {
  const slow = deferred();
  const { early } = make({ answers: [() => slow.promise], waitMs: 1000 });
  assert.strictEqual(early.peek(), 'none', 'nothing yet');
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  assert.strictEqual(early.peek(), 'pending');
  slow.resolve({ ok: true, text: 'open chrome' });
  await later();
  await later();
  assert.strictEqual(early.peek(), 'ready');
  assert.strictEqual(early.peek(), 'ready', 'peeking takes nothing');
  early.feed(LOUD, 2500);
  assert.strictEqual(early.peek(), 'none', 'they went on');
  const failed = make({ answers: [{ ok: false }] });
  speak(failed.early, 1500, 600);
  hush(failed.early, 1600, 2400);
  await later();
  await later();
  assert.strictEqual(failed.early.peek(), 'none');
});

test('MAX_RUNS 1: after the run was dropped no second starts, so the whole recording decides', async () => {
  const { early, calls } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2100);
  await later();
  speak(early, 3000, 2200);
  hush(early, 3100, 4000);
  assert.strictEqual(await early.take(), null);
  assert.strictEqual(calls.length, 1);
});

// ---- the words of a listening: early, whole, or whichever is good first ----

test('resolveWords: early words that are back are used, and the whole recording is never written down', async () => {
  const { early } = make();
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  await later();
  await later();
  let full = 0;
  assert.deepStrictEqual(await resolveWords(early, async () => { full += 1; return { ok: true, text: 'whole' }; }), { ok: true, text: 'open chrome' });
  assert.strictEqual(full, 0);
});

test('resolveWords: no early run, or a dropped one: the whole recording', async () => {
  const none = make().early;
  assert.deepStrictEqual(await resolveWords(none, async () => ({ ok: true, text: 'whole' })), { ok: true, text: 'whole' });
  const dropped = make().early;
  speak(dropped, 1500, 600);
  hush(dropped, 1600, 2400);
  dropped.feed(LOUD, 2500);
  assert.deepStrictEqual(await resolveWords(dropped, async () => ({ ok: true, text: 'whole' })), { ok: true, text: 'whole' });
});

test('resolveWords: an early run still on its way does not hold the whole recording back: both are asked at once, the first good one wins', async () => {
  const slow = deferred();
  const { early } = make({ answers: [() => slow.promise], waitMs: 5000 });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  let started = 0;
  const words = resolveWords(early, async () => { started += 1; return { ok: true, text: 'whole recording' }; });
  assert.strictEqual(started, 1, 'the whole recording started at once, not after the early wait');
  assert.deepStrictEqual(await words, { ok: true, text: 'whole recording' });
  slow.resolve({ ok: true, text: 'late' });
});

test('resolveWords: the early words coming back first are used', async () => {
  const slowWhole = deferred();
  const fastEarly = deferred();
  const { early } = make({ answers: [() => fastEarly.promise], waitMs: 5000 });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  const words = resolveWords(early, () => slowWhole.promise);
  fastEarly.resolve({ ok: true, text: 'early' });
  assert.deepStrictEqual(await words, { ok: true, text: 'early' });
});

test('resolveWords: a failed whole recording waits for the early words; both failing gives the whole recording\'s answer', async () => {
  const early1 = deferred();
  const a = make({ answers: [() => early1.promise], waitMs: 5000 });
  speak(a.early, 1500, 600);
  hush(a.early, 1600, 2400);
  const words = resolveWords(a.early, async () => ({ ok: false, error: { message: 'busy' } }));
  early1.resolve({ ok: true, text: 'early saved it' });
  assert.deepStrictEqual(await words, { ok: true, text: 'early saved it' });
  const early2 = deferred();
  const b = make({ answers: [() => early2.promise], waitMs: 5000 });
  speak(b.early, 1500, 600);
  hush(b.early, 1600, 2400);
  const both = resolveWords(b.early, async () => ({ ok: false, error: { message: 'busy' } }));
  early2.resolve({ ok: false });
  assert.deepStrictEqual(await both, { ok: false, error: { message: 'busy' } });
});

test('resolveWords: they spoke again while the early run was out: only the whole recording counts', async () => {
  const slow = deferred();
  const { early } = make({ answers: [() => slow.promise], waitMs: 5000 });
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  await later();
  early.feed(LOUD, 2500);
  const words = resolveWords(early, async () => ({ ok: true, text: 'whole' }));
  slow.resolve({ ok: true, text: 'only the first half' });
  assert.deepStrictEqual(await words, { ok: true, text: 'whole' });
});

test('peekText: the early words when they are back and still good, else null; nothing is taken', async () => {
  const { early } = make({ answers: [{ ok: true, text: ' Open Chrome. ' }] });
  assert.strictEqual(early.peekText(), null, 'nothing yet');
  speak(early, 1500, 600);
  hush(early, 1600, 2400);
  await later();
  await later();
  assert.strictEqual(early.peekText(), 'Open Chrome.');
  assert.strictEqual(early.peekText(), 'Open Chrome.');
  early.feed(LOUD, 2500);
  assert.strictEqual(early.peekText(), null, 'they went on');
});

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const rules = require('../shared/hearing-rules');

const { wakeFromSpot, createVadHistory, followDecision, labelOf, phraseOfLabel } = rules;
const MS = 16; // samples per millisecond at 16 kHz

test('the tuned numbers are the measured ones', () => {
  assert.deepStrictEqual(rules.WAKE_KWS, { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 });
  assert.strictEqual(rules.WAKE_QUIET_BEFORE_MS, 500);
  assert.strictEqual(rules.FOLLOW_WINDOW_MS, 700);
  assert.deepStrictEqual(rules.VAD, { threshold: 0.5, minSilence: 0.25, minSpeech: 0.1, window: 512 });
});

test('a phrase and its label map both ways', () => {
  assert.strictEqual(labelOf('hey buddy'), 'hey_buddy');
  assert.strictEqual(labelOf('Hey  Raju'), 'hey_raju');
  assert.strictEqual(phraseOfLabel('hey_buddy', ['buddy', 'hey buddy']), 'hey buddy');
  assert.strictEqual(phraseOfLabel('hey_max', ['buddy', 'hey buddy']), null);
});

test('a spot of a two-word phrase wakes, wherever the speech was before it', () => {
  const spot = { keyword: 'hey_buddy', startSample: 20000, endSample: 30000 };
  const talkedBefore = () => true;
  assert.deepStrictEqual(wakeFromSpot(spot, ['hey buddy', 'buddy'], talkedBefore), {
    phrase: 'hey buddy', fromSample: 30000, phraseFrom: 20000, phraseTo: 30000,
  });
});

test('a spot of an unknown label is ignored', () => {
  assert.strictEqual(wakeFromSpot({ keyword: 'hey_max', startSample: 0, endSample: 1 }, ['hey buddy'], () => false), null);
  assert.strictEqual(wakeFromSpot({ keyword: '', startSample: 0, endSample: 1 }, ['hey buddy'], () => false), null);
});

test('a one-word phrase counts only after quiet: it asks about the 500 ms before its start', () => {
  const asked = [];
  const quiet = (from, to) => { asked.push([from, to]); return false; };
  const spot = { keyword: 'buddy', startSample: 40000, endSample: 46000 };
  const got = wakeFromSpot(spot, ['buddy'], quiet);
  assert.strictEqual(got.phrase, 'buddy');
  assert.deepStrictEqual(asked, [[40000 - 500 * MS, 40000]]);
  assert.strictEqual(wakeFromSpot(spot, ['buddy'], () => true), null, 'speech came before it: "hello everybody"');
});

test('the quiet check does not look before the start of the audio', () => {
  const asked = [];
  wakeFromSpot({ keyword: 'buddy', startSample: 3000, endSample: 9000 }, ['buddy'], (from, to) => { asked.push([from, to]); return false; });
  assert.deepStrictEqual(asked, [[0, 3000]]);
});

test('the vad history answers speech in a range and since a sample', () => {
  const h = createVadHistory(16000);
  h.add({ from: 0, to: 512, speech: false });
  h.add({ from: 512, to: 1024, speech: true });
  h.add({ from: 1024, to: 1536, speech: false });
  assert.strictEqual(h.speechIn(0, 512), false);
  assert.strictEqual(h.speechIn(0, 513), true, 'a window that overlaps counts');
  assert.strictEqual(h.speechIn(1024, 2000), false);
  assert.strictEqual(h.speechSince(0), true);
  assert.strictEqual(h.speechSince(1024), false);
  assert.strictEqual(h.end(), 1536);
});

test('the vad history drops windows older than maxSamples behind the newest', () => {
  const h = createVadHistory(2048);
  for (let i = 0; i < 20; i++) h.add({ from: i * 512, to: (i + 1) * 512, speech: i === 0 });
  assert.strictEqual(h.speechSince(0), false, 'the speech window was dropped');
  assert.ok(h.size() <= 5, `kept ${h.size()}`);
  assert.strictEqual(h.end(), 20 * 512);
});

test('follow: speech inside the window after the phrase means the request follows', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 300 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  h.add({ from: from + 300 * MS, to: from + 300 * MS + 512, speech: true });
  assert.strictEqual(followDecision(h, from, from + 400 * MS), 'follows');
});

test('follow: a quiet window of 700 ms means Buddy asks "Yes?"', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 800 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  assert.strictEqual(followDecision(h, from, from + 800 * MS), 'asks');
});

test('follow: quiet so far but the window is not over: wait', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 300 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  assert.strictEqual(followDecision(h, from, from + 300 * MS), 'wait');
});

test('follow: speech before the phrase ended does not count', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  h.add({ from: from - 1024, to: from - 512, speech: true });
  for (let t = from; t < from + 800 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  assert.strictEqual(followDecision(h, from, from + 800 * MS), 'asks');
});

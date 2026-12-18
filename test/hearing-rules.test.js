'use strict';

const test = require('node:test');
const assert = require('node:assert');
const rules = require('../shared/hearing-rules');

const { wakeFromSpot, createVadHistory, followDecision, labelOf, phraseOfLabel, spotSpan } = rules;
const MS = 16; // samples per millisecond at 16 kHz

test('the tuned numbers are the measured ones', () => {
  assert.deepStrictEqual(rules.WAKE_KWS, { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 });
  assert.strictEqual(rules.WAKE_QUIET_BEFORE_MS, 500);
  assert.strictEqual(rules.WAKE_ONE_WORD_RUN_MS, 500);
  assert.deepStrictEqual(rules.WAKE_ONE_WORD, { boost: 0.7, threshold: 0.3 });
  assert.strictEqual(rules.FOLLOW_WINDOW_MS, 700);
  assert.deepStrictEqual(rules.VAD, { threshold: 0.5, minSilence: 0.064, minSpeech: 0.1, window: 512 });
  assert.strictEqual(rules.FOLLOW_AFTER_MS, 300);
});

test('a phrase and its label map both ways', () => {
  assert.strictEqual(labelOf('hey buddy'), 'hey_buddy');
  assert.strictEqual(labelOf('Hey  Raju'), 'hey_raju');
  assert.strictEqual(phraseOfLabel('hey_buddy', ['buddy', 'hey buddy']), 'hey buddy');
  assert.strictEqual(phraseOfLabel('hey_max', ['buddy', 'hey buddy']), null);
});

test('a spot of a two-word phrase wakes, wherever the speech was before it', () => {
  const spot = { keyword: 'hey_buddy', startSample: 20000, endSample: 30000 };
  const talkedBefore = () => 5000;
  assert.deepStrictEqual(wakeFromSpot(spot, ['hey buddy', 'buddy'], talkedBefore), {
    phrase: 'hey buddy', fromSample: 30000, phraseFrom: 20000, phraseTo: 30000,
  });
});

test('a spot of an unknown label is ignored', () => {
  assert.strictEqual(wakeFromSpot({ keyword: 'hey_max', startSample: 0, endSample: 1 }, ['hey buddy'], () => null), null);
  assert.strictEqual(wakeFromSpot({ keyword: '', startSample: 0, endSample: 1 }, ['hey buddy'], () => null), null);
});

test('a one-word phrase counts only when its voice run is about one word long', () => {
  const asked = [];
  const run = (endSample, bridgeMs) => { asked.push([endSample, bridgeMs]); return 350; };
  const spot = { keyword: 'max', startSample: 40000, endSample: 46000 };
  const got = wakeFromSpot(spot, ['max'], run);
  assert.strictEqual(got.phrase, 'max');
  assert.deepStrictEqual(asked, [[46000, rules.WAKE_QUIET_BEFORE_MS]]);
  assert.strictEqual(wakeFromSpot(spot, ['max'], () => 500).phrase, 'max', 'exactly the limit still counts');
  assert.strictEqual(wakeFromSpot(spot, ['max'], () => 501), null, '"I am at max level": the word was said in a stretch of talk');
  assert.strictEqual(wakeFromSpot(spot, ['max'], () => 1200), null, '"hello everybody"');
});

test('a one-word phrase with no voice seen near it counts (nothing was said before it)', () => {
  assert.strictEqual(wakeFromSpot({ keyword: 'max', startSample: 100, endSample: 900 }, ['max'], () => null).phrase, 'max');
});

test('the vad history gives the length of the voice run that ends at a sample, bridging short gaps', () => {
  const h = createVadHistory(160000);
  const add = (fromMs, toMs, speech) => { for (let t = fromMs; t < toMs; t += 32) h.add({ from: t * MS, to: (t + 32) * MS, speech }); };
  add(0, 500, false);
  add(500, 900, true); // "I'm at"
  add(900, 1000, false); // a short gap
  add(1000, 1350, true); // "max"
  add(1350, 2000, false);
  assert.strictEqual(h.runMsAt(1350 * MS, 500), 850, 'bridged: the run began at 500 ms');
  assert.strictEqual(h.runMsAt(1350 * MS, 50), 350, 'a 50 ms bridge does not join the two words');
  assert.strictEqual(h.runMsAt(1400 * MS, 500), 900, 'a spot a little after the last voice still belongs to it');
  assert.strictEqual(h.runMsAt(450 * MS, 500), null, 'no voice before it in the last second');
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
  assert.deepStrictEqual(h.windowsSince(512), [{ from: 512, to: 1024, speech: true }, { from: 1024, to: 1536, speech: false }]);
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
  for (let t = from; t < from + 400 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  h.add({ from: from + 400 * MS, to: from + 400 * MS + 512, speech: true });
  assert.strictEqual(followDecision(h, from, from + 500 * MS), 'follows');
});

test('follow: the phrase\'s own tail (voice in the first 300 ms) is not a request', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 200 * MS; t += 512) h.add({ from: t, to: t + 512, speech: true });
  for (let t = from + 200 * MS; t < from + 800 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  assert.strictEqual(followDecision(h, from, from + 800 * MS), 'asks');
});

test('follow: talking on past the first 300 ms is a request in the same breath', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 500 * MS; t += 512) h.add({ from: t, to: t + 512, speech: true });
  assert.strictEqual(followDecision(h, from, from + 500 * MS), 'follows');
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

test('spotSpan: the end is the sample of the answer less the lag; the start the phrase\'s length and a lead before it', () => {
  const span = spotSpan(24000, [0.64, 0.76, 0.96, 1.08, 1.12, 1.16]);
  assert.strictEqual(span.endSample, 24000 - 250 * MS);
  assert.strictEqual(span.startSample, Math.round(span.endSample - 0.52 * 16000 - 150 * MS));
});

test('spotSpan: never before the start of the audio; no token times is a phrase of no length', () => {
  assert.deepStrictEqual(spotSpan(1000, [0.1, 5]), { startSample: 0, endSample: 0 });
  const span = spotSpan(48000, undefined);
  assert.strictEqual(span.endSample - span.startSample, 150 * MS);
});

test('wakeSpotPhrases: "hey <name>" and the bare name, "hey buddy" and "buddy"; a bare name only for a one-word name', () => {
  const { wakeSpotPhrases } = rules;
  assert.deepStrictEqual(wakeSpotPhrases('Max'), ['hey max', 'max', 'hey buddy', 'buddy']);
  assert.deepStrictEqual(wakeSpotPhrases('Buddy'), ['hey buddy', 'buddy']);
  assert.deepStrictEqual(wakeSpotPhrases('Zoë María'), ['hey zoe maria', 'hey buddy', 'buddy'], 'two words: no bare name, it would wake in a sentence');
  assert.deepStrictEqual(wakeSpotPhrases('Hey Max'), ['hey max', 'max', 'hey buddy', 'buddy']);
  assert.deepStrictEqual(wakeSpotPhrases(''), ['hey buddy', 'buddy']);
});

// ---- conversation mode ("Keep listening after I answer") ----

test('the follow-up numbers: 2 minutes, 2 s of quiet mid-sentence, the first 1.5 s checked for Only my voice', () => {
  assert.deepStrictEqual(rules.FOLLOW, {
    windowMs: 120000, quietMs: 2000, nothingMs: 1500, maxMs: 30000, voiceClipMs: 1500, preRollMs: 300, wakeWithinMs: 1800, settleMs: 1200,
  });
});

test('isStopPhrase: the whole utterance is a goodbye (the name and filler words do not matter)', () => {
  const { isStopPhrase } = rules;
  for (const said of ['bas', 'Bas karo', 'stop', 'Stop.', "that's all", 'That is all', 'thank you', 'Thank you!', 'thanks', 'ok bye', 'okay, bye', 'rehne do', 'thanks Max', 'thank you so much', 'bas karo Buddy', 'OK thanks']) {
    assert.strictEqual(isStopPhrase(said, 'Max'), true, said);
  }
  for (const said of ['', 'stop the music', 'open youtube', 'thanks for the weather, what about tomorrow', 'bas ek minute', 'what is max speed', 'stop it please play something']) {
    assert.strictEqual(isStopPhrase(said, 'Max'), false, said);
  }
});

test('the vad history gives where voice began after a sample (not the voice that was already there)', () => {
  const h = createVadHistory(160000);
  const add = (fromMs, toMs, speech) => { for (let t = fromMs; t < toMs; t += 32) h.add({ from: t * MS, to: (t + 32) * MS, speech }); };
  add(0, 300, true);
  add(300, 800, false);
  add(800, 1000, true);
  assert.strictEqual(h.speechOnsetSince(0), 0);
  assert.strictEqual(h.speechOnsetSince(400 * MS), 800 * MS);
  assert.strictEqual(h.speechOnsetSince(900 * MS), 900 * MS, 'voice that goes on past the sample starts at the sample');
  assert.strictEqual(h.speechOnsetSince(1100 * MS), null);
});

test('stripWake: a wake phrase said again at the start of the request is not part of it', () => {
  const { stripWake } = rules;
  assert.strictEqual(stripWake('Hey Max, open YouTube', 'Max'), 'open YouTube');
  assert.strictEqual(stripWake('hey max', 'Max'), '');
  assert.strictEqual(stripWake('Max.', 'Max'), '');
  assert.strictEqual(stripWake('ok max open chrome', 'Max'), 'open chrome');
  assert.strictEqual(stripWake('Hey buddy, what is the time', 'Max'), 'what is the time');
  assert.strictEqual(stripWake('hey', 'Max'), '', 'a lone "hey"');
  assert.strictEqual(stripWake('max speed of a car', 'Max'), 'max speed of a car', 'only when it ends there or a comma/pause follows... a plain word after is kept');
  assert.strictEqual(stripWake('open youtube', 'Max'), 'open youtube');
  assert.strictEqual(stripWake('  ', 'Max'), '');
});

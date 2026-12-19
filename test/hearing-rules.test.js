'use strict';

const test = require('node:test');
const assert = require('node:assert');
const rules = require('../shared/hearing-rules');

const { wakeFromSpot, createVadHistory, followDecision, labelOf, phraseOfLabel, spotSpan } = rules;
const MS = 16; // samples per millisecond at 16 kHz

test('the tuned numbers are the measured ones', () => {
  assert.deepStrictEqual(rules.WAKE_KWS, { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 });
  assert.strictEqual(rules.WAKE_QUIET_BEFORE_MS, 500);
  assert.strictEqual(rules.NAME_CONFIRM_MS, 128);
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
    phrase: 'hey buddy', fromSample: 30000, phraseFrom: 20000, phraseTo: 30000, afterMs: 300,
  });
});

test('a spot of an unknown label is ignored', () => {
  assert.strictEqual(wakeFromSpot({ keyword: 'hey_max', startSample: 0, endSample: 1 }, ['hey buddy'], () => null), null);
  assert.strictEqual(wakeFromSpot({ keyword: '', startSample: 0, endSample: 1 }, ['hey buddy'], () => null), null);
});

test('a one-word phrase is a wake only when the recognizer heard it (via asr); the spotter alone never wakes on one', () => {
  const spot = { keyword: 'max', startSample: 40000, endSample: 46000 };
  assert.strictEqual(wakeFromSpot(spot, ['max']), null);
  assert.strictEqual(wakeFromSpot({ ...spot, via: 'kws' }, ['max']), null);
  assert.deepStrictEqual(wakeFromSpot({ ...spot, via: 'asr' }, ['max', 'hey max']), { phrase: 'max', fromSample: 46000, phraseFrom: 40000, phraseTo: 46000, afterMs: 500 });
  assert.strictEqual(wakeFromSpot({ keyword: 'hey_max', startSample: 1, endSample: 9 }, ['max', 'hey max']).phrase, 'hey max', 'a two-word phrase needs no help');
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
    windowMs: 120000, quietMs: 2000, nothingMs: 1500, maxMs: 30000, voiceClipMs: 1500, preRollMs: 300, wakeWithinMs: 1800, settleMs: 1200, completeQuietMs: 1000, minSpeechMs: 600, shortMinMs: 200, startPadMs: 150,
  });
});

test('isStopPhrase: the whole utterance is a goodbye (the name and filler words do not matter)', () => {
  const { isStopPhrase } = rules;
  for (const said of ['bas', 'Bas karo', 'stop', 'Stop.', "that's all", 'That is all', 'thank you', 'Thank you!', 'thanks', 'ok bye', 'okay, bye', 'rehne do', 'thanks Max', 'thank you so much', 'nothing', 'Nothing.', 'never mind', 'Never mind.', 'nevermind', 'kuch nahi', 'Kuch nahin', 'bas karo Buddy', 'OK thanks']) {
    assert.strictEqual(isStopPhrase(said, 'Max'), true, said);
  }
  for (const said of ['', 'stop the music', 'open youtube', 'thanks for the weather, what about tomorrow', 'bas ek minute', 'nothing much happened today', 'never mind the weather', 'what is max speed', 'stop it please play something']) {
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

test('follow: for a name the recognizer heard the tail of the word is given 500 ms, not 300 (its end is a guess too)', () => {
  const h = createVadHistory(160000);
  const from = 30000;
  for (let t = from; t < from + 400 * MS; t += 512) h.add({ from: t, to: t + 512, speech: true });
  for (let t = from + 400 * MS; t < from + 900 * MS; t += 512) h.add({ from: t, to: t + 512, speech: false });
  assert.strictEqual(followDecision(h, from, from + 900 * MS), 'follows', 'with the 300 ms of a spotted phrase');
  assert.strictEqual(followDecision(h, from, from + 900 * MS, rules.FOLLOW_AFTER_ASR_MS), 'asks');
});

test('stripWake: what is left of the name when the recording began inside it ("X,", "ax,", "uddy,") goes too', () => {
  const { stripWake } = rules;
  assert.strictEqual(stripWake('X, volume down.', 'Max'), 'volume down.');
  assert.strictEqual(stripWake('Ax, volume down', 'Max'), 'volume down');
  assert.strictEqual(stripWake('Mex, open chrome.', 'Max'), 'open chrome.');
  assert.strictEqual(stripWake('uddy, what is the time', 'Max'), 'what is the time');
  assert.strictEqual(stripWake('Hey Max, volume down.', 'Max'), 'volume down.');
  assert.strictEqual(stripWake('X.', 'Max'), '', 'only what was left of the name: name-only');
  assert.strictEqual(stripWake('Y,', 'Max'), '');
  assert.strictEqual(stripWake('X volume down', 'Max'), 'X volume down', 'no stop after it: it may be a word');
  for (const keep of ['Open, volume down', 'Yes, please', 'Play, pause', 'No, stop', 'Well, hello', 'Mom, call me']) assert.strictEqual(stripWake(keep, 'Max'), keep, keep);
});

test('stripWake: "Hey Max" as Whisper misheard it in a live test ("Emax,", "B-Mex,", "Heymax.", "Hemax,") goes too', () => {
  const { stripWake } = rules;
  assert.strictEqual(stripWake('Emax, volume down.', 'Max'), 'volume down.');
  assert.strictEqual(stripWake('B-Mex, Aaj Kya Dhe Thay.', 'Max'), 'Aaj Kya Dhe Thay.');
  assert.strictEqual(stripWake('Heymax. Open YouTube.', 'Max'), 'Open YouTube.');
  assert.strictEqual(stripWake('Hemax, what time is it?', 'Max'), 'what time is it?');
  assert.strictEqual(stripWake('Hey Buddie, open chrome', 'Max'), 'open chrome');
  for (const keep of ['Make a note', 'Mix it', 'Maybe, later', 'Hello, world', 'Remix, please', 'Mom, call dad']) assert.strictEqual(stripWake(keep, 'Max'), keep, keep);
});

test('hasLetters: text with no letter in it (".", "...", "-") is nothing', () => {
  assert.strictEqual(rules.hasLetters('.'), false);
  assert.strictEqual(rules.hasLetters(' ... '), false);
  assert.strictEqual(rules.hasLetters('12'), false);
  assert.strictEqual(rules.hasLetters('Hi.'), true);
  assert.strictEqual(rules.hasLetters('नमस्ते'), true);
});

test('isHallucination: what Whisper writes for near-silence, for follow-ups only', () => {
  const { isHallucination } = rules;
  for (const said of ['you', 'You.', 'Thank you for watching', 'Thanks for watching!', 'Bye.', 'Indeed.', 'Indeed, hi.', 'Hmm...', 'uh', 'Um,', 'Okay.', 'ok']) assert.strictEqual(isHallucination(said), true, said);
  for (const said of ['open youtube', 'what is the time', 'okay open youtube', 'you are right', 'call mom', 'hi max how are you', 'bye bye max see you']) assert.strictEqual(isHallucination(said), false, said);
});

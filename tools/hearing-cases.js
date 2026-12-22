'use strict';

/**
 * The cases the Kotlin port of Buddy's sharper ears (android/.../voice/WakeTokens.kt, HearingRules.kt, PromptEcho.kt) is
 * checked against: every input is plain data, and every answer is what the JavaScript in shared/ makes of it, so the Kotlin
 * must answer the same. tools/sync-android-shared.js writes them to android/.../wake-tokens-cases.json,
 * hearing-rules-cases.json and prompt-echo-cases.json. The inputs are the ones test/wake-tokens.test.js,
 * test/hearing-rules.test.js and test/prompt-echo.test.js use, and a few more at the edges.
 */

const rules = require('../shared/hearing-rules');
const tokens = require('../shared/wake-tokens');
const echo = require('../shared/prompt-echo');
const fixture = require('../test/fixtures/wake-pieces.json');

const MS = 16;

// ---- wake-tokens.js: names -> the word pieces of a keywords file ----

const EXTRA_PHRASES = ['  hey   Buddy ', 'héllo', 'hey ☃', '   ', '', 'hey Zoe Maria', 'Rahul', 'hey rahul', 'R2D2', "o'brien", 'hey-max', 'ÉMILIE'];

function buildTokenCases() {
  const phrases = [...Object.keys(fixture.cases), ...EXTRA_PHRASES];
  const tunes = [{}, { boost: 2, threshold: 0.08 }, { boost: 2 }, { threshold: 0.08 }, { boost: 0, threshold: 0 }];
  const lists = [
    ['hey buddy'], ['hey buddy', 'buddy'], ['hey buddy', 'buddy', 'hey ☃'], ['hey max', 'max'], ['hey ☃'], [], ['hey buddy', 'hey rahul', 'rahul', 'zzzé'],
    ['hey max', 'max', 'hey buddy', 'buddy'],
  ];
  const tuneFor = [undefined, { one: { boost: 2, threshold: 0.08 } }, { many: { threshold: 0.1 } }, { one: { boost: 1.5 }, many: { boost: 0.5, threshold: 0.2 } }];
  return {
    note: 'Made by tools/sync-android-shared.js from shared/wake-tokens.js. Do not edit: run npm run sync:android.',
    pieces: phrases.map((text) => ({ text, pieces: tokens.piecesOf(text) })),
    lines: ['hey buddy', 'Buddy', 'max', 'hey ☃', 'hey rahul', ''].flatMap((phrase) => tunes.map((tune) => ({ phrase, tune, line: tokens.keywordLine(phrase, undefined, tune) }))),
    texts: lists.flatMap((list) => tuneFor.map((tune) => ({ phrases: list, tune: tune || null, ...tokens.keywordsText(list, undefined, tune || {}) }))),
    labels: ['hey buddy', 'Hey  Raju', ' Max ', 'hey zoe maria', ''].map((phrase) => ({ phrase, label: tokens.labelOf(phrase) })),
  };
}

// ---- hearing-rules.js ----

/** Windows of 32 ms from `fromMs` to `toMs`, all speech or all quiet, as { from, to, speech } in samples. */
const run = (fromMs, toMs, speech, step = 32) => {
  const out = [];
  for (let t = fromMs; t < toMs; t += step) out.push({ from: t * MS, to: (t + step) * MS, speech });
  return out;
};
const rawRun = (from, to, speech, step = 512) => {
  const out = [];
  for (let t = from; t < to; t += step) out.push({ from: t, to: t + step, speech });
  return out;
};

const FROM = 30000;
const FOLLOW_HISTORIES = [
  ['speech 400 ms after the phrase', [...rawRun(FROM, FROM + 400 * MS, false), { from: FROM + 400 * MS, to: FROM + 400 * MS + 512, speech: true }], FROM + 500 * MS],
  ['only the phrase tail (200 ms of voice), then quiet', [...rawRun(FROM, FROM + 200 * MS, true), ...rawRun(FROM + 200 * MS, FROM + 800 * MS, false)], FROM + 800 * MS],
  ['talking on for 500 ms', rawRun(FROM, FROM + 500 * MS, true), FROM + 500 * MS],
  ['quiet for 800 ms', rawRun(FROM, FROM + 800 * MS, false), FROM + 800 * MS],
  ['quiet so far, the window is not over', rawRun(FROM, FROM + 300 * MS, false), FROM + 300 * MS],
  ['voice before the phrase ended does not count', [{ from: FROM - 1024, to: FROM - 512, speech: true }, ...rawRun(FROM, FROM + 800 * MS, false)], FROM + 800 * MS],
  ['a name: the tail of the word, 400 ms of voice then quiet', [...rawRun(FROM, FROM + 400 * MS, true), ...rawRun(FROM + 400 * MS, FROM + 900 * MS, false)], FROM + 900 * MS],
  ['a voice at 600 ms', [...rawRun(FROM, FROM + 600 * MS, false), { from: FROM + 600 * MS, to: FROM + 600 * MS + 512, speech: true }], FROM + 700 * MS],
  ['the same, asked when the window just ended', rawRun(FROM, FROM + 700 * MS, false), FROM + 700 * MS],
  ['nothing at all heard yet', [], FROM],
];

function buildFollowCases() {
  return FOLLOW_HISTORIES.flatMap(([label, windows, now]) => [undefined, rules.FOLLOW_AFTER_ASR_MS, 100].map((afterMs) => {
    const h = rules.createVadHistory(160000);
    windows.forEach((w) => h.add(w));
    return { label, windows, fromSample: FROM, nowSample: now, afterMs: afterMs ?? null, answer: afterMs === undefined ? rules.followDecision(h, FROM, now) : rules.followDecision(h, FROM, now, afterMs) };
  }));
}

/** A history, built from windows, and everything it answers about the given samples. */
function historyCase(label, maxSamples, windows, probes) {
  const h = rules.createVadHistory(maxSamples);
  windows.forEach((w) => h.add(w));
  return {
    label, maxSamples, windows,
    end: h.end(),
    size: h.size(),
    speechIn: probes.ranges.map(([from, to]) => ({ from, to, answer: h.speechIn(from, to) })),
    speechSince: probes.samples.map((sample) => ({ sample, answer: h.speechSince(sample) })),
    onset: probes.samples.map((sample) => ({ sample, answer: h.speechOnsetSince(sample) })),
    windowsSince: probes.samples.map((sample) => ({ sample, answer: h.windowsSince(sample) })),
  };
}

function buildHistoryCases() {
  const small = [{ from: 0, to: 512, speech: false }, { from: 512, to: 1024, speech: true }, { from: 1024, to: 1536, speech: false }];
  const aged = Array.from({ length: 20 }, (_, i) => ({ from: i * 512, to: (i + 1) * 512, speech: i === 0 }));
  const talk = [...run(0, 300, true), ...run(300, 800, false), ...run(800, 1000, true)];
  return [
    historyCase('three windows', 16000, small, { ranges: [[0, 512], [0, 513], [1024, 2000], [0, 100000], [1536, 1600]], samples: [0, 512, 1024, 1536, 5000] }),
    historyCase('old windows are dropped', 2048, aged, { ranges: [[0, 512], [0, 20000], [9000, 10240]], samples: [0, 4096, 9000, 10000] }),
    historyCase('where voice begins', 160000, talk, { ranges: [[0, 100], [300 * MS, 800 * MS]], samples: [0, 400 * MS, 900 * MS, 1100 * MS, 300 * MS] }),
    historyCase('nothing added', 16000, [], { ranges: [[0, 100]], samples: [0] }),
  ];
}

const SPOTS = [
  [{ keyword: 'hey_buddy', startSample: 20000, endSample: 30000 }, ['hey buddy', 'buddy']],
  [{ keyword: 'hey_max', startSample: 0, endSample: 1 }, ['hey buddy']],
  [{ keyword: '', startSample: 0, endSample: 1 }, ['hey buddy']],
  [{ keyword: 'max', startSample: 40000, endSample: 46000 }, ['max']],
  [{ keyword: 'max', startSample: 40000, endSample: 46000, via: 'kws' }, ['max']],
  [{ keyword: 'max', startSample: 40000, endSample: 46000, via: 'asr' }, ['max', 'hey max']],
  [{ keyword: 'hey_max', startSample: 1, endSample: 9 }, ['max', 'hey max']],
  [{ keyword: 'hey_buddy', startSample: 5, endSample: 9, via: 'asr' }, ['hey buddy']],
  [{ keyword: 'hey_zoe_maria', startSample: 5, endSample: 9 }, ['hey Zoe Maria', 'hey buddy']],
  [{ keyword: 'buddy', startSample: 100, endSample: 900, via: 'asr' }, ['hey buddy', 'buddy']],
  [null, ['hey buddy']],
  [{ keyword: 'hey_buddy', startSample: 1, endSample: 2 }, []],
];

const SPAN_CASES = [
  [24000, [0.64, 0.76, 0.96, 1.08, 1.12, 1.16]], [1000, [0.1, 5]], [48000, undefined], [48000, []], [48000, [1.0]], [48000, [1, 1.5]], [100000, [3, 3.4, 3.5, 3.9]],
  [0, [0, 1]], [16000, [0.5, 0.1]], [64000, [0.1, NaN, 0.9]], [30000, [1.234567, 1.987654]],
].map(([fed, timestamps]) => ({ fed, timestamps: timestamps ?? null, answer: rules.spotSpan(fed, timestamps) }));

const NAMES = ['Max', 'Buddy', 'Zoë María', 'Hey Max', '', 'Rahul', 'Hey Hey Max', 'R2D2', 'Aarav Priya', '  Mr.  Rahul  Kumar Singh ', 'Xyzzy', 'Hey', 'Hey Buddy', '123', 'Anaya Devi Rao Singh'];

const STOP_SAID = ['bas', 'Bas karo', 'stop', 'Stop.', "that's all", 'That is all', 'thank you', 'Thank you!', 'thanks', 'ok bye', 'okay, bye', 'rehne do', 'thanks Max', 'thank you so much', 'nothing', 'Nothing.',
  'never mind', 'Never mind.', 'nevermind', 'kuch nahi', 'Kuch nahin', 'bas karo Buddy', 'OK thanks', '', 'stop the music', 'open youtube', 'thanks for the weather, what about tomorrow', 'bas ek minute',
  'nothing much happened today', 'never mind the weather', 'what is max speed', 'stop it please play something', 'that’s all', 'thats all', 'bye bye', 'thanks a lot ji', 'hey buddy thanks', 'ok', 'that', 'thank you very much for everything'];

const STRIP_SAID = ['Hey Max, open YouTube', 'hey max', 'Max.', 'ok max open chrome', 'Hey buddy, what is the time', 'hey', 'max speed of a car', 'open youtube', '  ',
  'X, volume down.', 'Ax, volume down', 'Mex, open chrome.', 'uddy, what is the time', 'Hey Max, volume down.', 'X.', 'Y,', 'X volume down', 'Open, volume down', 'Yes, please', 'Play, pause', 'No, stop', 'Well, hello', 'Mom, call me',
  'Emax, volume down.', 'B-Mex, Aaj Kya Dhe Thay.', 'Heymax. Open YouTube.', 'Hemax, what time is it?', 'Hey Buddie, open chrome', 'Make a note', 'Mix it', 'Maybe, later', 'Hello, world', 'Remix, please', 'Mom, call dad',
  'Hello Max, play music', 'hi buddy: set a timer', 'okay max... open maps', 'Buddy, call mom', 'Max', 'max, ', 'hey max   ', '', 'Hey Maxwell, what is up', 'Hi.', 'Hello!', 'hey, max volume up', 'Hey Mix, volume up',
  'Max Power, open chrome', 'maxi, open chrome', 'Hey there, how are you', 'Hey Bodhi, call mom', 'Hey Buddy', 'heybuddy, hello', 'Heybuddy hello', 'Hey Maxx, open chrome', ' Hey Max, open YouTube', 'Hey Max, open YouTube'];

const REMNANT_SAID = ['X, volume down.', 'Emax, volume down.', 'B-Mex, hi', 'ab-cd, hello', 'Hey, hello', 'yes, ok', 'Hemax. open', 'M, volume', 'dy, hello', 'buddy: hi', 'Heybuddy. hi', 'a-b, hi', 'abcdefghi, hello', 'x', '', 'Maxy, open'];

const HALLUCINATIONS = ['you', 'You.', 'Thank you for watching', 'Thanks for watching!', 'Bye.', 'Indeed.', 'Indeed, hi.', 'Hmm...', 'uh', 'Um,', 'Okay.', 'ok', 'open youtube', 'what is the time',
  'okay open youtube', 'you are right', 'call mom', 'hi max how are you', 'bye bye max see you', '', '...', 'hm hm', 'You’re', 'thank you', 'thanks for watching everyone'];

const LETTERS = ['.', ' ... ', '-', '12', 'Hi.', 'नमस्ते', '', ' ', 'é', '!?1'];

function buildHearingCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/hearing-rules.js. Do not edit: run npm run sync:android.',
    numbers: {
      wakeKws: rules.WAKE_KWS, wakeQuietBeforeMs: rules.WAKE_QUIET_BEFORE_MS, nameConfirmMs: rules.NAME_CONFIRM_MS, followWindowMs: rules.FOLLOW_WINDOW_MS,
      followAfterMs: rules.FOLLOW_AFTER_MS, followAfterAsrMs: rules.FOLLOW_AFTER_ASR_MS, vad: rules.VAD, samplesPerMs: rules.SAMPLES_PER_MS,
      spotLagMs: rules.SPOT_LAG_MS, spotLeadMs: rules.SPOT_LEAD_MS, follow: rules.FOLLOW,
    },
    spotPhrases: NAMES.map((name) => ({ name, phrases: rules.wakeSpotPhrases(name) })),
    wakeFromSpot: SPOTS.map(([spot, phrases]) => ({ spot, phrases, answer: rules.wakeFromSpot(spot, phrases) })),
    labels: [['hey buddy', ['buddy', 'hey buddy']], ['hey_buddy', ['buddy', 'hey buddy']], ['hey_max', ['buddy', 'hey buddy']], ['buddy', ['Buddy']], ['', ['hey buddy']]]
      .map(([label, phrases]) => ({ label, phrases, answer: rules.phraseOfLabel(label, phrases) })),
    histories: buildHistoryCases(),
    follow: buildFollowCases(),
    spotSpan: SPAN_CASES,
    stop: STOP_SAID.flatMap((text) => ['Max', ''].map((name) => ({ text, name, answer: rules.isStopPhrase(text, name) }))),
    strip: STRIP_SAID.flatMap((text) => ['Max', 'Buddy', '', 'Zoë María', 'Rahul Kumar'].map((name) => ({ text, name, answer: rules.stripWake(text, name) }))),
    remnant: REMNANT_SAID.flatMap((text) => ['Max', ''].map((name) => ({ text, name, answer: rules.dropNameRemnant(text, name) }))),
    hasLetters: LETTERS.map((text) => ({ text, answer: rules.hasLetters(text) })),
    hallucination: HALLUCINATIONS.map((text) => ({ text, answer: rules.isHallucination(text) })),
  };
}

// ---- prompt-echo.js ----

const ECHO_SAID = [
  echo.PROMPT, 'Buddy, Chrome, YouTube, Spotify, WhatsApp.', 'arijit singh gaane chalao', '', 'Chrome', 'volume',
  'Buddy, Cri-Tube, Sotify, WhatsApp, Arijit Singh, gaane, chahiye.', 'Chrome YouTube Spotify WhatsApp Arijit Singh gaane chalao kholo', 'Buddy, Chrome, Youtub, Spotify, Whatsap, Arijit Singh, gane, chalao.',
  'Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, volume, kal',
  'Arijit Singh ke gaane chalao', 'Buddy, open WhatsApp', 'open Chrome and play Arijit Singh', 'Spotify pe Arijit Singh ke gaane chalao', 'volume kam karo', 'mujhe kal ka weather chahiye', 'open YouTube',
  'Chrome kholo aur YouTube pe Arijit Singh ke gaane chalao', 'what time is it', 'Hey Buddy, volume down', 'play Arijit Singh gaane on Spotify and open WhatsApp',
  'chahiye mujhe kal namaste volume kholo chalao gaane singh arijit whatsapp spotify youtube chrome buddy',
  'Buddy Chrome YouTube Spotify WhatsApp Arijit Singh and then I went to the market yesterday evening',
  'buddy chrome youtube', 'kholo volume namaste', 'Chrome, YouTube, Spotify', '   ', '...', 'Buddy, Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, chalao, kholo, volume, namaste, kal, mujhe, chahiye',
  'BUDDY CHROME YOUTUBE SPOTIFY WHATSAPP ARIJIT SINGH', 'mujhe chahiye', 'Buddy, Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, chalao, kholo, volume, namaste, kal, mujhe, chahiye, thank you',
  'न्यूज़', 'don’t', "Buddy's Chrome YouTube",
];

function buildEchoCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/prompt-echo.js. Do not edit: run npm run sync:android.',
    prompt: echo.PROMPT,
    cases: ECHO_SAID.map((text) => ({ text, answer: echo.echoesPrompt(text) })),
  };
}

module.exports = { buildTokenCases, buildHearingCases, buildEchoCases };

'use strict';

/**
 * The Android app (android/) cannot run shared/'s JavaScript, so it reads what shared/ decides from one JSON file:
 * every system prompt as the app would build it, the limits, the refusals' words, each AI's label, key starts and
 * fallback models, what Buddy may remember (memoryRules: cleanFact's limits and patterns) and how its memory is kept
 * with the person's account (memorySync: shared/memory-sync.js's limits). This writes that file, and the test cases the Kotlin ports are checked against (including quick-cases.json: the instant-command parser's). `npm test` fails while it is out of date (test/android-shared.test.js).
 *
 *   npm run sync:android
 */

const fs = require('node:fs');
const path = require('node:path');
const prompts = require('../shared/prompts');
const { PROVIDERS, PROVIDER_IDS } = require('../shared/providers');
const memoryRules = require('../shared/memory-rules');
const memorySync = require('../shared/memory-sync');
const { pickChat, pickLine, PICK_CASES } = require('../shared/message-pick');
const { contactLine, appLine, LINE_CASES } = require('../shared/pick-lines');

const ROOT = path.join(__dirname, '..');
const TO = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'shared.json');
// Not shipped: what shared/prompts.js answers for some chat inputs, which the Kotlin port's tests must answer the same.
const CASES_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'chat-cases.json');
const PICK_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'pick-cases.json');
const LINES_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'line-cases.json');
const VOICE_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'voice-cases.json');
const MY_VOICE_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'my-voice-cases.json');
const AGENT_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'agent-cases.json');
const EARLY_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'early-cases.json');
const { buildTokenCases, buildHearingCases, buildEchoCases } = require('./hearing-cases');
const WAKE_VOCAB_FROM = path.join(ROOT, 'shared', 'wake-vocab.json');
const WAKE_VOCAB_TO = path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'wake-vocab.json');
const WAKE_TOKENS_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'wake-tokens-cases.json');
const HEARING_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'hearing-rules-cases.json');
const ECHO_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'prompt-echo-cases.json');
const earlyJs = require('../src/renderer/panel/voice-early');
const timingJs = require('../src/renderer/panel/voice-timing');
const QUESTION_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'question-cases.json');
const FOLLOW_SHORT_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'follow-short-cases.json');
const { shortFollowAllowed } = require('../shared/follow-short');
const INSTINCT_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'instinct-cases.json');
const QUICK_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'quick-cases.json');
const quickParse = require('../shared/quick-parse');
const { CASES: QUICK_CASES, CHAINS: QUICK_CHAINS } = require('../shared/quick-cases');
const myVoice = require('../shared/my-voice');
const { parseInstinct, parseInstinctMode } = require('../shared/instinct-parse');
const { looksUnderWay, spokenReply } = require('../src/main/instinct-messages');
const { CLOSING } = require('../src/main/instinct');
const instinctCases = require('../shared/instinct-cases');
const { TTS_MODEL, TTS_VOICES, DEFAULT_TTS_VOICE } = require('../shared/tts-model');
const ttsChunks = require('../shared/tts-chunks');
const { FIXED_LINES } = require('../src/main/fixed-lines');
const TTS_TO = path.join(ROOT, 'android', 'app', 'src', 'test', 'resources', 'tts-cases.json');
const VoiceEarly = earlyJs;
const { SYSTEM_AGENT, AGENT_LIMITS, SETTINGS_PAGES, agentMaxTokens } = require('../shared/agent/prompt');
const { ABILITIES, BATCH_ENDERS, STEP_LIMITS, MAX_BATCH } = require('../shared/agent/actions');
const { LOOP_LINES, FEEDBACK, WHY_DROPPED, LOOP_NUMBERS, CHANGE_CHECKED, NEEDS_PICTURE } = require('../shared/agent/loop');
const { RANKS, ACTIONS_PER_STEP } = require('../shared/agent/limits');
const { SAFETY_DATA } = require('../shared/agent/safety');
const { RUNNER_LINES } = require('../shared/agent/runner-lines');
const { buildAgentCases } = require('./agent-cases');
const voice = require('../shared/voice-words');
const HEARD = [['yes', 'send'], ['Haan.', 'call'], ['ok send it', 'send'], ['send', 'call'], ['call', 'call'], ['no, send it', 'send'],
  ['Don’t', 'call'], ['nahin', 'send'], ['[unk] [unk]', 'send'], ['', 'call'], ['maybe later', 'send'],
  ...['[unk] bhejo', '[unk] send it', 'yes [unk]', 'haan [unk]', '[unk]', '<unk> yes', 'bhej do'].map((t) => [t, 'send']), ['yes no', 'call'],
  ...['do not send it', 'do not call', 'Okay, not now', 'not okay', 'haan mat bhejo', 'nope, send', 'wait, send it', 'never mind okay', 'not yet',
    'haan nahi', 'no problem', "okay don't", 'abhi nahi'].map((t) => [t, 'send']), ['yes send it', 'send'], ['haan', 'send'], ['haan ji', 'send'],
  ['okay send it please', 'send'], ['yes call now', 'call'], ['please', 'send'],
  ...['haan bhej do', 'bhej do', 'haan ji bhejo', 'bhejdo', 'bhejna', 'bhejiye', 'mat bhejo', 'bhej mat', 'nahi bhejo', 'abhi mat bhejo'].map((t) => [t, 'send']),
  ...['haan bhej do', 'bhej do', 'bhejo', 'call karo', 'haan call kar do', 'kar do', 'haan kar do'].map((t) => [t, 'call']),
  ...['ha', 'ha ha', 'ha ha ha', 'ha send it', 'haan ha'].map((t) => [t, 'send'])];
// [text, verb, a word of the card's grammar is missing from the model]: should the server hear it (wantsServer).
const WANTS = [['yes [unk]', 'send', false], ['haan <unk>', 'send', false], ['[unk] send', 'send', false], ['[unk] call', 'call', false],
  ['[unk] call', 'send', false], ['no [unk]', 'send', true], ['yes no [unk]', 'send', false], ['[unk]', 'send', true], ['[unk] it', 'send', false],
  ['[unk] it', 'send', true], ['yes', 'send', true], ['', 'send', true], ['yes banana', 'send', false], ['yes [unk]', 'call', true],
  ['haan [unk] ji', 'send', false], ['[unk] please', 'call', true]];
const QUESTIONS = [{ kind: 'message', name: 'Priya Sharma', text: "I'm running late" }, { kind: 'message', name: 'Priya', text: 'Kahan ho? ' }, { kind: 'message', name: 'Priya', text: ' ' },
  { kind: 'call', name: 'Prince Narasimhan', how: 'phone' }, { kind: 'call', name: 'Prince', how: 'whatsapp' }, { kind: 'call', name: 'Prince', how: 'whatsapp_video' }];
const LINE_ITEMS = [[{ type: 'buddy', say: 'Okay!', text: 'x' }, { type: 'buddy', say: '', text: 'Which Priya: A or B? Tell me the full name.' },
  { type: 'buddy', say: '', text: 'y'.repeat(241) }, { type: 'event', text: '✅ Opened YouTube' }, { type: 'event', text: '📝 Remembered: x' },
  { type: 'error', text: 'x', code: 'network' }, { type: 'error', text: 'Sign in to use Buddy.', code: 'signed_out' }, { type: 'question', text: 'q' }]];
const ASKS = ['Who should I call?', 'I found lots of apps called a. Tell me the full name.', "I couldn't find YouTube on this phone.", ''];
const BUBBLE_LINES = ['Paris.', '  two\n  lines  ', '', 'word '.repeat(40), 'x'.repeat(200), `${'a'.repeat(100)} ${'b'.repeat(60)}`,
  'Hello, world. '.repeat(15), 'Kahan ho? '.repeat(20)];
const BUBBLE_ITEMS = [...LINE_ITEMS, [{ type: 'buddy', say: 'Sure!', text: 'Here it is.' }], [{ type: 'buddy', say: '', text: 'y '.repeat(200) }],
  [{ type: 'error', text: 'x', code: 'timeout' }], []];
const WAKE_NAMES = ['Rahul', 'Anaya', 'R2D2', 'Aarav Priya', '  Mr.  Rahul  Kumar Singh ', 'Zoë', '123', '', 'Xyzzy', 'Aarav', 'Buddy', 'Max Power', 'Hey', 'Hey Buddy', 'Hey Rahul'];
const wk = (word, conf, start, end) => ({ word, conf, start, end });
const wsaid = (...words) => ({ text: words.map((x) => x.word).join(' '), result: words });
const WAKE_SAID = [wsaid(wk('hey', 0.9, 1, 1.2), wk('rahul', 0.8, 1.2, 1.6)), wsaid(wk('hey', 0.9, 1, 1.2), wk('rahul', 0.8, 1.2, 1.6), wk('[unk]', 1, 1.7, 2.5)),
  wsaid(wk('[unk]', 1, 0, 1), wk('hey', 0.9, 1, 1.2), wk('rahul', 0.9, 1.2, 1.6)), wsaid(wk('rahul', 0.9, 0, 0.4)), wsaid(wk('hey', 0.5, 1, 1.2), wk('rahul', 0.9, 1.2, 1.6)),
  wsaid(wk('hey', 0.6, 1, 1.2), wk('rahul', 0.6, 1.2, 1.6)), { text: '', result: [] },
  wsaid(wk('hey', 0.9, 1, 1.2), wk('rahul', 0.9, 1.2, 1.6), wk('call', 0.9, 1.7, 2), wk('mom', 0.9, 2, 2.3)),
  wsaid(wk('hey', 0.9, 1, 1.2), wk('buddy', 0.9, 1.2, 1.5), wk('what', 0.9, 1.6, 1.8)), wsaid(wk('buddy', 0.9, 0, 0.4)),
  wsaid(wk('rahul', 0.9, 0, 0.4), wk('call', 0.9, 0.5, 0.8)), wsaid(wk('buddy', 0.5, 0, 0.4)), wsaid(wk('[unk]', 1, 0, 1), wk('buddy', 0.9, 1, 1.4)),
  // a breath or noise before the phrase: a short [unk] or two is let by; three, a long one, a real word or a low word is not
  wsaid(wk('[unk]', 1, 0.1, 0.4), wk('hey', 0.9, 0.6, 0.8), wk('rahul', 0.9, 0.8, 1.1)),
  wsaid(wk('[unk]', 1, 0, 0.2), wk('[unk]', 1, 0.2, 0.4), wk('hey', 0.9, 0.5, 0.7), wk('buddy', 0.9, 0.7, 1), wk('open', 0.9, 1.1, 1.3)),
  wsaid(wk('[unk]', 1, 0, 0.2), wk('[unk]', 1, 0.2, 0.4), wk('[unk]', 1, 0.4, 0.6), wk('hey', 0.9, 0.6, 0.8), wk('buddy', 0.9, 0.8, 1.1)),
  wsaid(wk('[unk]', 1, 0, 1.5), wk('hey', 0.9, 1.5, 1.7), wk('buddy', 0.9, 1.7, 2)),
  wsaid(wk('[unk]', 1, 0.1, 0.4), wk('hey', 0.5, 0.6, 0.8), wk('rahul', 0.9, 0.8, 1.1)), wsaid(wk('[unk]', 1, 0, 0.3))];
const WAKE_LIST = ['hey rahul', 'hey buddy'];
const WAKE_UNSORTED = ['hey buddy', 'hey rahul']; // the order does not matter
const KNOWN = [null, ['yes', 'okay', 'send', 'no', 'cancel', 'stop']];

function buildVoiceCases() {
  return {
    voiceModel: require('../shared/voice-model').VOICE_MODEL,
    note: 'Made by tools/sync-android-shared.js from shared/voice-words.js. Do not edit: run npm run sync:android.',
    heard: HEARD.map(([text, verb]) => ({ text, verb, words: voice.heardWords(text, verb), answer: voice.heardAnswer(text, verb) })),
    wantsServer: WANTS.map(([text, verb, missing]) => ({ text, verb, missing, wants: voice.wantsServer(text, verb, missing) })),
    grammar: KNOWN.flatMap((known) => voice.VERBS.map((verb) => ({ verb, known, ...voice.answerGrammar(verb, known && new Set(known)) }))),
    questions: QUESTIONS.map((card) => ({ card, said: voice.spokenQuestion(card) })),
    lines: LINE_ITEMS.map((items) => ({ items, said: voice.spokenLines(items) })),
    asksBack: ASKS.map((line) => ({ line, asks: voice.asksBack(line) })),
    bubble: {
      max: voice.BUBBLE_MAX,
      hideMs: voice.BUBBLE_HIDE_MS,
      didntCatch: voice.VOICE_LINES.didntCatch,
      lines: BUBBLE_LINES.map((text) => ({ text, shown: voice.bubbleLine(text) })),
      texts: BUBBLE_ITEMS.map((items) => ({ items, shown: voice.bubbleText(items) })),
    },
    wake: {
      phrases: WAKE_NAMES.map((name) => ({
        name, phrase: voice.wakePhrase(name), missing: voice.wakeMissing(name, ['aarav', 'priya']),
        all: voice.wakePhrases(name, ['aarav', 'priya']), nameHeard: voice.wakeNameHeard(name, ['aarav', 'priya']),
      })),
      lacks: ['aarav', 'priya'],
      floor: voice.WAKE_FLOOR,
      leadingUnk: { max: voice.WAKE_LEADING_UNK, maxSec: voice.WAKE_LEADING_UNK_SEC },
      request: voice.REQUEST,
      from: [...WAKE_SAID.map((said) => ({ said, phrases: WAKE_LIST })), { said: WAKE_SAID[7], phrases: WAKE_UNSORTED }]
        .map((c) => ({ ...c, wake: voice.wakeFrom(c.said, c.phrases, voice.WAKE_FLOOR) })),
      lines: { name: ' Rahul ', ...Object.fromEntries(Object.entries(voice.WAKE_LINES).map(([k, v]) => [k, typeof v === 'function' ? v(' Rahul ', true) : v])) },
      unheard: Object.fromEntries(Object.entries(voice.WAKE_LINES).filter(([, v]) => typeof v === 'function').map(([k, v]) => [k, v(' Aarav ', false)])),
    },
    unlock: [['phone', 'message'], ['phone', 'call'], ['Mac', 'message'], ['Mac', 'call']]
      .map(([device, kind]) => ({ device, kind, name: 'Priya Sharma', said: voice.unlockLine(device, kind, 'Priya Sharma') })),
  };
}

/** The message buildPrompt refuses `input` with. */
function refusal(action, input) {
  try {
    prompts.buildPrompt(action, input);
  } catch (err) {
    return err.message;
  }
  throw new Error(`buildPrompt(${action}) did not refuse`);
}

/** The lists and limits the parser reads, as JSON (JavaScript patterns, as with memoryRules.patterns). */
function quickConstants() {
  return {
    sites: quickParse.SITES,
    keys: { names: [...quickParse.KEY_NAMES], modifiers: quickParse.KEY_MODIFIERS },
    multiSplit: { source: quickParse.MULTI_SPLIT_RE.source, flags: quickParse.MULTI_SPLIT_RE.flags },
    notInAChain: [...quickParse.NOT_IN_A_CHAIN],
    maxChain: quickParse.MAX_CHAIN,
    againMs: quickParse.AGAIN_MS,
  };
}

// ---- The agent for the phone (spec 2026-12-18 §4.5) ----

/**
 * What AgentPrompt.kt, Actions.kt, Limits.kt, Safety.kt and AgentLoop.kt read from shared.json: the phone's prompts
 * whole (the AI is told exactly this), and every number, list and line the JavaScript loop and checks use.
 */
function buildAgentBlock() {
  const noChangeWhat = '{what}';
  return {
    system: { pixels: SYSTEM_AGENT('android', { format: 2, coords: 'pixels' }), grid: SYSTEM_AGENT('android', { format: 2, coords: 'grid' }) },
    maxTokens: agentMaxTokens(2),
    limits: AGENT_LIMITS,
    stepLimits: { ...STEP_LIMITS, maxBatch: MAX_BATCH },
    ranks: RANKS,
    actionsPerStep: ACTIONS_PER_STEP,
    abilities: ABILITIES.android,
    batchEnders: BATCH_ENDERS,
    changeChecked: CHANGE_CHECKED,
    needsPicture: NEEDS_PICTURE,
    loopLines: LOOP_LINES,
    loopNumbers: LOOP_NUMBERS,
    feedback: {
      stale: FEEDBACK.stale,
      noChange: FEEDBACK.noChange(noChangeWhat),
      stillNoChange: FEEDBACK.stillNoChange(noChangeWhat),
      doneNoChange: FEEDBACK.doneNoChange,
      doneAfterActs: FEEDBACK.doneAfterActs,
    },
    whyDropped: WHY_DROPPED,
    runnerLines: RUNNER_LINES.android,
    settingsPages: SETTINGS_PAGES.android,
    safety: SAFETY_DATA,
  };
}

// ---- Early writing down (shared in src/renderer/panel/voice-early.js): what VoiceEarly.kt is checked against ----

const level = (kind) => ({ voice: 0.2, sound: 0.01, quiet: 0.001 })[kind];
/** [kind, ms] steps as the [level, ms] feeds the gate gets: every 100 ms. */
const feedsOf = (kinds, start = 100) => kinds.map((kind, i) => [level(kind), start + i * 100]);
const GATE_CASES = [
  ['silence is never a start', {}, feedsOf(Array(12).fill('quiet'))],
  ['a voice then a pause starts an early run once', {}, feedsOf([...Array(5).fill('voice'), ...Array(8).fill('quiet')])],
  ['a click or a cough is not a voice', {}, feedsOf(['voice', ...Array(8).fill('quiet')])],
  ['talking again after the start drops it', {}, feedsOf([...Array(5).fill('voice'), ...Array(6).fill('quiet'), 'voice', 'quiet', 'quiet'])],
  ['a soft last word after the start also drops it', {}, feedsOf([...Array(5).fill('voice'), ...Array(6).fill('quiet'), 'sound', 'quiet'])],
  ['a soft sound before any voice is just the room', {}, feedsOf(['sound', 'sound', 'quiet', ...Array(5).fill('voice'), ...Array(6).fill('quiet')])],
  ['one run only: after it is dropped no other starts', {}, feedsOf([...Array(5).fill('voice'), ...Array(6).fill('quiet'), 'voice', ...Array(8).fill('quiet')])],
  ['two runs when two are allowed', { maxRuns: 2 }, feedsOf([...Array(5).fill('voice'), ...Array(6).fill('quiet'), 'voice', ...Array(3).fill('voice'), ...Array(8).fill('quiet')])],
  ['a shorter pause and a shorter voice', { pauseMs: 100, minSpeechMs: 100 }, feedsOf(['voice', 'voice', 'quiet', 'quiet', 'quiet'])],
  ['a level that is not a number is ignored', {}, [[Number.NaN, 100], [0.2, Number.NaN], [0.2, 100], [0.2, 200], [0.2, 300], [0.2, 400], [0.001, 500], [0.001, 900], [0.001, 1000]]],
  ['a gap in the levels counts for at most 250 ms of voice', {}, [[0.2, 100], [0.2, 5000], [0.001, 5100], [0.001, 5600], [0.001, 5700]]],
  ['a noisy room: the bar is higher, a voice still counts', {}, [...Array(8).fill(0).map((_, i) => [0.02, 100 + i * 100]), ...Array(6).fill(0).map((_, i) => [0.2, 900 + i * 100]), ...Array(8).fill(0).map((_, i) => [0.02, 1500 + i * 100])]],
].map(([name, options, feeds]) => {
  const gate = VoiceEarly.createEarlyGate(options);
  return { name, options, feeds, expect: feeds.map(([l, ms]) => { const event = gate.feed(l, ms); return { event, valid: gate.valid() }; }) };
});

const END_WHYS = ['done', 'too-long', 'nothing', 'tap', 'release', 'hidden', 'mic-lost', 'cancel', 'typing', 'close', 'settings', 'reopened', 'claude', 'unknown', 'who-knows'];
const END_CASES = END_WHYS.flatMap((why) => [[false, false], [true, false], [false, true], [true, true]]
  .map(([heardVoice, heardAny]) => ({ why, heardVoice, heardAny, expect: VoiceEarly.endOf(why, { heardVoice, heardAny }) })));

/**
 * `resolveWords(early, full)`: `peek` is what the early run says ('none', 'ready', 'pending'), `take` what taking it gives (after
 * it is let go in `resolve` order), `full` what the whole recording gives. `order` is who answers first, one step at a time.
 */
const WORDS = [
  ['no early run: the whole recording', 'none', { text: 'early words' }, { ok: true, text: 'whole recording' }, ['full']],
  ['an early run that is back: its words, and the whole recording is never asked for', 'ready', { text: 'early words' }, { ok: true, text: 'whole recording' }, ['early']],
  ['an early run that is back but is no good any more: the whole recording', 'ready', null, { ok: true, text: 'whole recording' }, ['full']],
  ['still on its way, and it comes first: the early words', 'pending', { text: 'early words' }, { ok: true, text: 'whole recording' }, ['early', 'full']],
  ['still on its way, the whole recording comes first: the whole recording', 'pending', { text: 'early words' }, { ok: true, text: 'whole recording' }, ['full', 'early']],
  ['still on its way, gives up, then the whole recording: the whole recording', 'pending', null, { ok: true, text: 'whole recording' }, ['early', 'full']],
  ['still on its way, the whole recording answers first and gives up: the early words', 'pending', { text: 'early words' }, { ok: false, error: 'network' }, ['full', 'early']],
  ['still on its way, both give up: the whole recording\'s failure', 'pending', null, { ok: false, error: 'network' }, ['full', 'early']],
  ['still on its way, gives up after the whole recording failed: the failure', 'pending', null, { ok: false, error: 'network' }, ['early', 'full']],
];

const tick = () => new Promise((resolve) => { setImmediate(resolve); });

async function resolveWordsCase([name, peek, take, full, order]) {
  const calls = { take: 0, full: 0 };
  let giveEarly;
  let giveFull;
  const early = {
    peek: () => peek,
    take: () => {
      calls.take += 1;
      return peek === 'pending' ? new Promise((resolve) => { giveEarly = () => resolve(take); }) : Promise.resolve(take);
    },
  };
  const fullRun = () => { calls.full += 1; return new Promise((resolve) => { giveFull = () => resolve(full); }); };
  const settled = [];
  const promise = VoiceEarly.resolveWords(early, fullRun).then((answer) => { settled.push(answer); return answer; });
  await tick();
  for (const who of order) {
    if (who === 'full') giveFull?.();
    else giveEarly?.();
    await tick();
  }
  const answer = await Promise.race([promise, tick().then(() => 'never')]);
  return { name, peek, take, full, order, expect: { answer, tookEarly: calls.take > 0, askedFull: calls.full > 0 } };
}

async function buildEarlyCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from src/renderer/panel/voice-early.js. Do not edit: run npm run sync:android.',
    constants: { pauseMs: VoiceEarly.PAUSE_MS, minSpeechMs: VoiceEarly.MIN_SPEECH_MS, maxRuns: VoiceEarly.MAX_RUNS, waitMs: VoiceEarly.WAIT_MS },
    gate: GATE_CASES,
    // Runs of levels fed every 100 ms (from, to, level), with what the gate said at each feed (the Kotlin test feeds the same sounds).
    // JSON has no NaN: a level that is not a number is written null, and the Kotlin test reads it as NaN.
    runs: EARLY_RUNS.map(([name, from, to, level]) => {
      const gate = earlyJs.createEarlyGate();
      const feeds = [];
      for (let ms = from; ms <= to; ms += 100) {
        const l = level(ms);
        feeds.push({ level: Number.isFinite(l) ? l : null, ms, event: gate.feed(l, ms), valid: gate.valid() });
      }
      return { name, feeds };
    }),
    // When a listening ends (voice-timing.js, with its adaptive room floor): what the timing said at each feed.
    timing: TIMING_RUNS.map(([name, options, from, to, step, level]) => {
      const t = timingJs.createVoiceTiming(options);
      const feeds = [];
      for (let ms = from; ms <= to; ms += step) {
        const l = level(ms);
        feeds.push({ level: Number.isFinite(l) ? l : null, ms, end: t.feed(l, ms), heardVoice: t.heardVoice(), heardAny: t.heardAny(), bar: t.level() });
      }
      return { name, options, feeds };
    }),
    timingNumbers: {
      speechLevel: timingJs.SPEECH_LEVEL, minLevel: timingJs.MIN_LEVEL, floorStart: timingJs.FLOOR_START, floorTimes: timingJs.FLOOR_TIMES,
      floorRiseMs: timingJs.FLOOR_RISE_MS, quietMs: timingJs.QUIET_MS, minSpeechMs: timingJs.MIN_SPEECH_MS, someSpeechMs: timingJs.SOME_SPEECH_MS,
      nothingMs: timingJs.NOTHING_MS, maxMs: timingJs.MAX_MS,
    },
    endOf: END_CASES,
    resolveWords: await Promise.all(WORDS.map(resolveWordsCase)),
  };
}

function buildShared() {
  const write = {};
  for (const tone of Object.keys(prompts.TONES)) write[tone] = prompts.buildPrompt('write', { instruction: 'x', tone }).system;
  const asked = prompts.buildPrompt('check', { image: 'x', instruction: 'Q' }).user;
  const { LIMITS } = prompts;
  return {
    voiceModel: require('../shared/voice-model').VOICE_MODEL,
    speakerModel: myVoice.SPEAKER_MODEL,
    // Buddy's sharper ears (shared/hearing-model.js): the one .tar.gz Android downloads when the wake switch is on.
    hearingModel: require('../shared/hearing-model').HEARING_MODEL,
    // The natural voice (shared/tts-model.js): the model Android downloads when it is switched on, and the voices to choose from.
    ttsModel: TTS_MODEL,
    ttsVoices: TTS_VOICES,
    defaultTtsVoice: DEFAULT_TTS_VOICE,
    ttsFixedLines: FIXED_LINES,
    note: 'Made by tools/sync-android-shared.js from shared/. Do not edit: run npm run sync:android.',
    maxTokens: prompts.MAX_TOKENS,
    limits: LIMITS,
    tones: Object.keys(prompts.TONES),
    defaultTone: 'formal',
    system: {
      write,
      fix: prompts.buildPrompt('fix', { text: 'x' }).system,
      check: prompts.buildPrompt('check', { image: 'x' }).system,
    },
    check: {
      defaultQuestion: prompts.buildPrompt('check', { image: 'x' }).user,
      questionPrefix: asked.slice(0, -1),
    },
    messages: {
      writeEmpty: refusal('write', {}),
      fixEmpty: refusal('fix', {}),
      checkEmpty: refusal('check', {}),
      checkTooBig: refusal('check', { image: 'x'.repeat(LIMITS.imageChars + 1) }),
      tooLongInstruction: refusal('write', { instruction: 'x'.repeat(LIMITS.instruction + 1) }),
      tooLongText: refusal('fix', { text: 'x'.repeat(LIMITS.text + 1) }),
    },
    // Buddy where you type (shared/tag.js): the app builds the user turn itself, as buildPrompt('tag') does.
    tag: {
      system: prompts.buildPrompt('tag', { text: 'x' }).system,
      userExample: prompts.buildPrompt('tag', { text: 'x', instruction: 'formal' }).user,
      empty: refusal('tag', {}),
    },
    // The panel's one request (the chat panel design §3): the app builds its user turn itself (ChatPrompt.kt), and
    // test/android-shared.test.js with chat-cases.json keeps it to what chatPrompt and parseChat do.
    chat: {
      system: prompts.buildPrompt('chat', { message: 'x' }).system,
      kinds: prompts.KINDS,
      limits: prompts.CHAT_LIMITS,
      messages: {
        empty: refusal('chat', {}),
        tooLongMessage: refusal('chat', { message: 'x'.repeat(LIMITS.instruction + 1) }),
        tooLongText: refusal('chat', { message: 'x', selection: 'x'.repeat(LIMITS.text + 1) }),
        imageTooBig: refusal('chat', { message: 'x', step: 2, image: 'x'.repeat(LIMITS.imageChars + 1) }),
        secondStepOnly: refusal('chat', { message: 'x', box: 'x' }),
      },
    },
    providers: PROVIDER_IDS.map((id) => {
      const p = PROVIDERS[id];
      return { id, label: p.label, keyUrl: p.keyUrl, keyPrefixes: p.keyPrefixes, fallbackModels: p.fallbackModels };
    }),
    memoryRules: {
      maxFacts: memoryRules.MAX_FACTS,
      maxFactChars: memoryRules.MAX_FACT_CHARS,
      nearChars: memoryRules.NEAR_CHARS,
      maxPhoneDigits: memoryRules.MAX_PHONE_DIGITS,
      // JavaScript patterns: the app reads \d as 0-9 and \b by ASCII letters and digits, as JavaScript does.
      patterns: Object.fromEntries(Object.entries(memoryRules.PATTERNS).map(([name, re]) => [name, { source: re.source, flags: re.flags }])),
    },
    // What the instant-command parser reads (shared/quick-parse.js): QuickParse.kt starts from these lists, and quick-cases.json checks it.
    quick: quickConstants(),
    // The fast agent on the phone (agent/*.kt): its prompts, limits, lists and words.
    agent: buildAgentBlock(),
    // What Buddy knows, kept with the account (shared/memory-sync.js): the app's MemorySync.kt follows its rules.
    memorySync: { maxOps: memorySync.MAX_OPS, maxGone: memorySync.MAX_GONE },
  };
}

const SPACES = ' \u00a0\u2003\ufeff\t'; // JavaScript's trim and \s know these; Kotlin's own trim does not know them all

/** Chat inputs (only the kinds of values the Kotlin AskInput can hold) and what chatPrompt makes of them. */
const CHAT_INPUTS = [
  { message: '  boss ko mail, kal chutti chahiye  ' },
  { message: `${SPACES}hi${SPACES}` },
  { message: '' },
  { message: '   ' },
  { message: 'a'.repeat(1000) },
  { message: 'a'.repeat(1001) },
  {
    message: 'fix this',
    selection: '  i am go to office  ',
    box: 'Dear sir, i will not come tomorow.',
    history: [{ from: 'you', text: 'hi' }, { from: 'buddy', text: 'Hi Akshat! What should we do?' }],
    facts: ['Your boss is Mr. Sharma.', 'You work at Infosys.'],
    appName: 'Gmail',
    userName: 'Akshat',
    step: 2,
  },
  { message: 'what does this mean?', image: 'IMG', appName: 'Chrome', step: 2 },
  { message: 'what is this?', image: 'IMG', step: 1 },
  { message: 'what is this?', image: 'IMG' },
  { message: 'fix my English', box: 'i am go' },
  { message: 'fix my English', box: 'i am go', step: 3 },
  { message: 'hi', box: '   ', image: '', step: 1 },
  { message: 'fix', selection: 'a'.repeat(8000), box: 'b'.repeat(8000), step: 2 },
  { message: 'fix', selection: 'a'.repeat(8001) },
  { message: 'fix', box: 'a'.repeat(8001), step: 2 },
  { message: 'fix', selection: '   ' },
  { message: 'hi', step: 1 },
  {
    message: 'hi',
    history: [
      { from: 'you', text: 'one' }, { from: 'buddy', text: 'two' }, { from: 'someone', text: 'four' },
      { from: 'you', text: '   ' }, { from: 'buddy', text: 'five' }, { from: 'you', text: ' six ' },
      { from: 'buddy', text: 'seven' }, { from: 'you', text: 'eight' }, { from: 'buddy', text: `nine ${'x'.repeat(3000)}` },
    ],
  },
  { message: 'hi', history: [{ from: 'x', text: 'y' }] },
  { message: 'hi', facts: [...Array.from({ length: 60 }, (_, i) => `Fact ${i}.`), '  ', `Long\n${'y'.repeat(300)}`, `a${SPACES}b`] },
  { message: 'hi', appName: `Google\nChrome ${'c'.repeat(200)}`, userName: ` ${'n'.repeat(150)} ` },
  { message: 'hi', appName: '  ', userName: '' },
  { message: 'hi', appName: `Notes${SPACES}`, userName: `\u00a0Akshat\u2003Gupta ` },
  // The Android app can message on WhatsApp, and says so.
  { message: 'message priya on whatsapp im late', canMessage: true, facts: ['You work at Infosys.'], history: [{ from: 'you', text: 'hi' }] },
  { message: 'fix my English', box: 'i am go', canMessage: true, step: 2 },
  { message: 'hi', canMessage: false },
  // The Android app can call, open apps, see calls and read notifications too; the Mac calls and opens apps.
  { message: 'call prince', canMessage: true, canCall: true, canOpen: true, canSeeCalls: true, canReadNotifs: true },
  { message: 'open youtube', canOpen: true, canCall: false, canSeeCalls: 'true', canReadNotifs: false },
  // Words heard without "Hey <name>" (the AI may say "ignore"), and a plain question asked again for its answer.
  { message: 'thanks for the food', heardWithoutName: true },
  { message: 'hi', heardWithoutName: 'true' },
  { message: 'what time is it', answerOnly: true },
  { message: 'what time is it', answerOnly: true, now: 'Friday 19 December 2026 at 16:35' },
  { message: 'what time is it', answerOnly: true, now: `  Friday\n${'x'.repeat(100)}  ` },
  { message: 'hi', answerOnly: false, now: 'Friday', heardWithoutName: false },
];

/** Model answers, and what parseChat reads in them. */
const fields = (f) => JSON.stringify({ kind: 'write', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false, ...f });
const CHAT_REPLIES = [
  ...['write', 'fix', 'answer', 'box', 'screen', 'send', 'code', 'message', 'call', 'open', 'calls', 'notifs', 'do', 'ignore'].map((kind) => fields({ kind, say: 'Here you go.', text: 'Some text', notes: ['n'], doIt: true, send: true, remember: ['A'], again: true })),
  JSON.stringify({ kind: 'fix', say: 'Theek kar diya!', text: 'I am going.', notes: ['"go" should be "going".'], doIt: true, send: true, remember: ['You work in an office.'], again: true }),
  `\`\`\`json\n${fields({ kind: 'fix', text: 'x', doIt: true })}\n\`\`\``,
  `\`\`\`\n${fields({ kind: 'answer', text: 'y' })}\n\`\`\``,
  '  Dear Sir,\nI will be on leave tomorrow.  ',
  fields({ kind: 'dance', text: 'x' }),
  '[1, 2]', '"just a string"', '42', 'null', '{"say": "no kind"}', '{"kind": "toString"}', '', '{', '```',
  '{"kind": "write", "text": "\\u12"}', '{"kind":"write"} {"kind":"fix"}',
  fields({ kind: 'write', say: 'Ye lo.', text: 'Dear Sir,\nI need leave.', doIt: true }).replace('\\n', '\n'),
  `Here is my answer:\n${fields({ kind: 'write', text: 'Hi' })}\nHope it helps!`,
  JSON.stringify({ kind: 'answer', say: 'Kal ka matlab tomorrow hai.' }),
  JSON.stringify({ kind: 'write', say: 'Hmm.' }),
  '{"kind": "box"}',
  JSON.stringify({ kind: 'fix', say: 7, text: ['no'], notes: ['1', 2, '  ', '3', '4', '5', '6', '7'], doIt: 'yes', send: 1, remember: ['A', null, 'B', 'C', 'D', 'E', 'F', 'z'.repeat(201), ' '], again: 'yes' }),
  JSON.stringify({ kind: 'write', remember: ['z'.repeat(201), 'z'.repeat(200)] }),
  '{"kind": "send", "notes": "not a list", "remember": {"a": 1}}',
  ...['answer', 'box', 'screen', 'send'].map((kind) => fields({ kind, text: 'x', again: true })),
  ...['true', 1, 'yes', null, {}, [true]].map((again) => fields({ kind: 'write', text: 'x', again })),
  fields({ kind: 'code', say: 'On it!', text: 'Fix the bug.', doIt: true, send: true, notes: ['x'], again: true }),
  JSON.stringify({ kind: 'message', app: 'whatsapp', to: 'Priya', say: 'Okay!', text: "I'm late", notes: ['x'], doIt: true, send: true, remember: [], again: true }),
  JSON.stringify({ kind: 'message', app: 'telegram', to: 'Priya', say: '', text: 'hi', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'message', app: '', to: '', say: '', text: 'hi', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'message', app: 'whatsapp', to: 'Priya', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'call', to: 'Prince', how: 'WhatsApp_Video', say: 'Calling!', text: 'x', notes: ['n'], doIt: true, send: true, remember: ['A'], again: true }),
  JSON.stringify({ kind: 'call', to: 'Prince', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'call', to: 'Prince', how: 'facetime', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'call', to: ' ', how: 'phone', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'open', app: ' YouTube ', say: 'Opening!', text: 'x', notes: [], doIt: true, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'open', app: '', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'calls', what: 'Missed', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'calls', what: 'today', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'notifs', app: ' Instagram ', say: 'Let me see.', text: 'x', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'notifs', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  JSON.stringify({ kind: 'do', say: 'Theek hai!', text: 'Turn on dark mode.', notes: ['x'], doIt: true, send: true, remember: [], again: true }),
  JSON.stringify({ kind: 'do', say: '', text: '', notes: [], doIt: false, send: false, remember: [], again: false }),
  fields({ kind: 'write', say: `${SPACES}hey${SPACES}`, text: `\u00a0x\u2003` }),
];

function buildChatCases() {
  return {
    voiceModel: require('../shared/voice-model').VOICE_MODEL,
    note: 'Made by tools/sync-android-shared.js from shared/prompts.js. Do not edit: run npm run sync:android.',
    prompts: CHAT_INPUTS.map((input) => {
      try {
        const { user, image } = prompts.buildPrompt('chat', input);
        return { input, user, image };
      } catch (err) {
        return { input, error: { code: err.code, message: err.message } };
      }
    }),
    replies: CHAT_REPLIES.map((raw) => ({ raw, reply: prompts.parseChat(raw) })),
  };
}

function buildPickCases() {
  return PICK_CASES.map(([asked, names]) => {
    const pick = pickChat(asked, names);
    return { asked, names, pick, line: pickLine(asked, pick) };
  });
}

function buildLineCases() {
  return LINE_CASES.map(([asked, names, where]) => {
    const pick = pickChat(asked, names);
    return { asked, names, where, pick, contact: contactLine(asked, pick), app: appLine(asked, pick, where) };
  });
}

const deg = (d) => [Math.cos((d * Math.PI) / 180), Math.sin((d * Math.PI) / 180)];
const SETUPS = [[0, null, 4, -4, 2, -2], [0, 4, -4, 2, 120, 1], [0, 4, -4, 2, 120, -120, 150, -150, 3]];

function buildMyVoiceCases() {
  const one = Array.from({ length: myVoice.SPEAKER_MODEL.dim }, (_, i) => (i === 0 ? 1 : 0));
  const base = myVoice.profileJson(one, '2026-10-16T00:00:00.000Z');
  return {
    note: 'Made by tools/sync-android-shared.js from shared/my-voice.js. Do not edit: run npm run sync:android.',
    model: myVoice.SPEAKER_MODEL,
    numbers: myVoice.MY_VOICE,
    isMe: [[0, 60], [0, 61], [0, 0], [0, 180]].map(([a, b]) => ({ profile: deg(a), embedding: deg(b), cosine: myVoice.cosine(deg(a), deg(b)), me: myVoice.isMe(deg(a), deg(b)) })),
    spans: [[1, 1.6], [0.05, 0.6], [0, 5], [1, 1.3], [1, 1]].map(([s, e]) => ({ startSec: s, endSec: e, span: myVoice.phraseSpan(s, e) })),
    setups: SETUPS.map((takes) => {
      const s = myVoice.createSetup();
      return { takes: takes.map((d) => (d === null ? null : deg(d))), steps: takes.map((d) => s.add(d === null ? null : deg(d))) };
    }),
    profiles: [base, { ...base, model: 'x' }, { ...base, v: 2 }, { ...base, dim: 191, profile: one.slice(1) }, null]
      .map((json) => ({ json, ok: myVoice.readProfile(json) !== null })),
    phrases: [['Rahul', []], ['Priya', ['priya']], ['', []]].map(([name, missing]) => ({ name, missing, phrase: myVoice.setupPhrase(name, missing) })),
    lines: {
      label: myVoice.MY_VOICE_LINES.label, about: myVoice.MY_VOICE_LINES.about, gettingModel: myVoice.MY_VOICE_LINES.gettingModel,
      modelFailed: myVoice.MY_VOICE_LINES.modelFailed, start: myVoice.MY_VOICE_LINES.start('Rahul'), got: myVoice.MY_VOICE_LINES.got(2),
      again: myVoice.MY_VOICE_LINES.again('Rahul'), odd: myVoice.MY_VOICE_LINES.odd('Rahul'), done: myVoice.MY_VOICE_LINES.done,
      failed: myVoice.MY_VOICE_LINES.failed, timedOut: myVoice.MY_VOICE_LINES.timedOut, on: myVoice.MY_VOICE_LINES.on,
      setUpAgain: myVoice.MY_VOICE_LINES.setUpAgain, notYou: myVoice.MY_VOICE_LINES.notYou, redo: myVoice.MY_VOICE_LINES.redo,
    },
  };
}

// The early writing down's gate (src/renderer/panel/voice-early.js), as the Kotlin port (voice/VoiceEarly.kt) must answer it: each case is a
// run of levels fed every 100 ms (from, to, level) with what the gate said at each feed, so the two are checked on the same sounds.
const LOUD = 0.2;
const SOFT = 0.009;
const ROOM = 0.002;
const EARLY_RUNS = [
  ['one voice, then quiet', 100, 3000, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ROOM)],
  ['never a voice', 100, 4000, () => ROOM],
  ['a click is not a request', 100, 4000, (ms) => (ms === 500 ? LOUD : ROOM)],
  ['talking again drops the run', 100, 2200, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ms === 2100 ? LOUD : ROOM)],
  ['a soft last word drops the run too', 100, 2200, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ms === 2100 ? SOFT : ROOM)],
  ['soft sound all along: no quiet to start on', 100, 1500, (ms) => (ms > 500 && ms <= 1000 ? LOUD : ms > 1000 ? SOFT : ROOM)],
  ['one run per listening', 100, 9000, (ms) => ((ms > 500 && ms <= 1500) || (ms > 2600 && ms <= 3600) ? LOUD : ROOM)],
  ['a hum that was there before the voice is the room', 100, 3000, (ms) => (ms > 800 && ms <= 1600 ? LOUD : 0.004)],
  ['a level that is not a number is ignored', 100, 3000, (ms) => (ms > 500 && ms <= 1500 ? LOUD : ms === 1700 ? NaN : ROOM)],
  ['a voice that is only just long enough', 100, 3000, (ms) => (ms > 500 && ms <= 800 ? LOUD : ROOM)],
  ['a voice just short of long enough', 100, 3000, (ms) => (ms > 500 && ms <= 700 ? LOUD : ROOM)],
  ['a noisy start', 100, 4000, (ms) => (ms > 1500 && ms <= 2500 ? LOUD : 0.02)],
  ['the room rises slowly under a voice', 100, 6000, (ms) => (ms <= 1000 ? 0.005 : ms <= 2000 ? LOUD : ms <= 3000 ? 0.012 : 0.003)],
];

// When a listening ends (src/renderer/panel/voice-timing.js, with its adaptive room floor), as the Kotlin port (voice/SpeechEnd.kt) must answer
// it: [name, options, from, to, step, level(ms), every?] and what the timing said at each feed.
const TIMING_RUNS = [
  ['a voice, then 1.5 s of quiet', {}, 100, 5000, 100, (ms) => (ms > 500 && ms <= 1500 ? 0.2 : 0.002)],
  ['a soft voice in a quiet room counts', {}, 100, 6000, 100, (ms) => (ms > 500 && ms <= 1500 ? 0.03 : 0.002)],
  ['a soft voice in a very quiet room counts', {}, 100, 6000, 100, (ms) => (ms > 500 && ms <= 1500 ? 0.016 : 0.001)],
  ['a sound under the bar is no voice', {}, 100, 9000, 100, (ms) => (ms > 500 && ms <= 1500 ? 0.012 : 0.002)],
  ['a sound over the bar from the very start stays a voice (the room is learned from quiet only)', {}, 100, 12000, 100, () => 0.04],
  ['a fan just under the bar becomes the room, and the voice over it counts', {}, 100, 12000, 100, (ms) => (ms > 6000 && ms <= 7000 ? 0.2 : 0.025)],
  ['a noisy room, then a voice over it, then the noise', {}, 100, 16000, 100, (ms) => (ms > 6000 && ms <= 7000 ? 0.2 : 0.035)],
  ['a loud room never ends on quiet and never hears a voice', {}, 100, 9000, 100, () => 0.03],
  ['a click is not a voice', {}, 100, 9000, 100, (ms) => (ms === 1000 ? 0.2 : 0.002)],
  ['short sounds add up to a voice', {}, 100, 4000, 100, (ms) => (ms === 1000 || ms === 1200 || ms === 1400 ? 0.2 : 0.002)],
  ['nothing said ends at 8 s', {}, 100, 9000, 100, () => 0.002],
  ['a word begun just before 8 s is heard out', {}, 100, 12000, 100, (ms) => (ms >= 7900 && ms <= 8300 ? 0.2 : 0.002)],
  ['60 s of talking is too long', {}, 100, 61000, 100, () => 0.2],
  ['the quiet and the longest are options', { quietMs: 1200, nothingMs: 8000, maxMs: 20000 }, 100, 5000, 100, (ms) => (ms <= 1000 ? 0.2 : 0.002)],
  ['a level that is not a number is quiet', {}, 100, 2000, 100, () => NaN],
  ['a long gap with no levels is not that much speech', {}, 3000, 3200, 100, () => 0.2],
  ['the room is learned from quiet only: a hum that rises slowly', {}, 100, 8000, 100, (ms) => 0.002 + ms * 0.000004],
];

/**
 * What the Kotlin port of the instant-command parser (shared/quick-parse.js) is checked against: every case (what the
 * words are, the buddy's names, and what the parser makes of them: null when it must not match), and the data the
 * parser reads (the sites, the key names, how a chain of asks is split), so the port can start from the same lists.
 */
function buildQuickCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/quick-cases.js and shared/quick-parse.js. Do not edit: run npm run sync:android.',
    cases: QUICK_CASES.map(({ family, text, names, expected }) => ({ family, text, names, expected })),
    // parseCommands: the commands of a whole request in order (a chain of two to four), or null when it is for the AI.
    chains: QUICK_CHAINS.map(({ text, names, expected }) => ({ text, names, expected })),
    ...quickConstants(),
  };
}

/**
 * What the Kotlin port of "ask Instinct" (shared/instinct-parse.js, and looksUnderWay and spokenReply of
 * src/main/instinct-messages.js) is checked against: the words of shared/instinct-cases.js, each with what the JavaScript
 * answers. A parse answer is { kind: 'instinct', text } or null; a mode answer is 'on', 'off' or null.
 */
function buildInstinctCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/instinct-cases.js, shared/instinct-parse.js and src/main/instinct-messages.js. Do not edit: run npm run sync:android.',
    maxLength: instinctCases.MAX,
    parse: instinctCases.PARSE.map(({ text, names }) => ({ text, names, expected: parseInstinct(text, names) })),
    mode: instinctCases.MODE.map(({ text, names }) => ({ text, names, expected: parseInstinctMode(text, names) })),
    underWay: instinctCases.UNDER_WAY.map((text) => ({ text, expected: looksUnderWay(text) })),
    spoken: instinctCases.SPOKEN.map((text) => ({ text, expected: spokenReply(text) })),
    closing: instinctCases.CLOSING.map((text) => ({ text, expected: CLOSING.test(text.trim()) })),
  };
}

// What a follow-up of little voice may say (shared/follow-short.js): a goodbye or an instant command is acted on, the rest is dropped.
const FOLLOW_SHORT_SAID = ['thanks', 'Thank you.', 'bas', 'stop', 'thanks Max', 'Thanks, Max.', 'bye', 'never mind', 'pause', 'next', 'mute', 'unmute', 'volume up',
  'louder', 'quieter', 'softer', 'turn it up', 'a bit louder', 'open youtube', 'Max, pause', 'hey Max next', 'roko', 'yeah', 'what', 'hmm', 'you', 'ok', 'the', 'Max', '', '   ',
  'Thank you for watching', 'what is the weather', 'the music is louder than before'];

function buildFollowShortCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/follow-short.js. Do not edit: run npm run sync:android.',
    cases: FOLLOW_SHORT_SAID.flatMap((words) => [['Max'], []].map((names) => ({ words, names, allowed: shortFollowAllowed(words, names) }))),
  };
}

/** What isPlainQuestion (shared/question-rules.js) says of each text: the Kotlin port (ai/QuestionRules.kt) must say the same. */
const QUESTION_TEXTS = [
  // test/question-rules.test.js
  'what time is it', "What's the capital of France?", 'who is the prime minister of India', 'when is Diwali this year',
  'where is Goa', 'why is the sky blue', 'kya time hua hai', 'kaun hai India ka PM', 'kab hai Holi', 'kaise ho', 'kitne baje hain',
  'tell me a joke', 'tell me what time it is', 'batao 5 ka table', 'how many days are in a leap year',
  'how do I close a window', 'how to open a PDF in Word', 'youtube kaise kholte hain', 'is it going to rain today', 'does Mumbai have a beach?',
  'open YouTube', 'search YouTube for lofi music', 'click the blue button', 'type hello', 'send it to Priya', 'play some music',
  'go to amazon.in', 'scroll down', 'close this window', 'fill the form', 'apply to this job', 'write a reply to this mail',
  'what time is it, then open Clock', 'what is on my screen', 'what does this page say?', 'who sent this mail in my app',
  'can you open youtube', 'kya tum youtube khol sakte ho', 'youtube kholo', 'dark mode on karo', 'turn up the volume',
  'make a folder Trip on my Desktop', 'what is the time and send it to Rahul', '',
  // more edges: greetings and fillers before the question, case, spaces, "how do I ... and then ...", words that only look like actions
  'Hey buddy, what time is it', 'hey, please tell me the date', 'ok so who is the PM', 'can you tell me what a noun is', 'could you tell me who won',
  'do you know when Holi is', 'zara batao kitne baje hain', 'ek baat batao, kya hai AI', 'WHAT IS THE DATE TODAY', '  who is the PM  ',
  'how do I open a file and then close it', 'how do I open a file then send it', 'how can I save a file', 'what does serendipity mean',
  'what does this mean', 'why do cats purr', 'why are we here', 'is the app open', 'what is a window', 'what is the best phone to buy',
  'what should I make for dinner', 'what is 2 plus 2', 'who made this app', 'kya hai ye file', 'kaise karte hain mail', 'kyun ho raha hai ye',
  'whose phone is this', 'which is bigger, the sun or the moon', 'was Gandhi born in Gujarat', 'are cats mammals', 'did India win',
  'tell me', 'tell', 'hey', 'what', 'who', 'is', 'whatever', 'whom do I ask', 'where is my inbox', 'what is in my folder', 'which tab is this',
  'what is the next step', 'who is calling me', 'when does the page load', 'kaun sa gaana chal raha hai', 'konsa app kholun', 'kitna paisa hai',
  'what time is it. open youtube', 'what is the time, call Priya', 'what is the time and then open the clock', 'what is a stop sign',
  'show me the time', 'what is the date and set a reminder',
];

function buildQuestionCases() {
  const { isPlainQuestion } = require('../shared/question-rules');
  return {
    note: 'Made by tools/sync-android-shared.js from shared/question-rules.js. Do not edit: run npm run sync:android.',
    cases: [...QUESTION_TEXTS, null, 5].map((text) => ({ text, plain: isPlainQuestion(text) })),
  };
}

const sentence = (n, label) => `${Array.from({ length: n }, (_, i) => `${label}${i}`).join(' ')}.`;
const longBody = Array.from({ length: 70 }, (_, i) => `w${i}`);
longBody[19] += ',';
/** Texts the natural voice may be given: markdown, links, emoji, odd spaces, Hindi, long runs, and the lines Buddy says most. */
const TTS_TEXTS = [
  'Yes?', 'Done. Your volume is down to thirty percent.', '**Done!** I opened `Chrome` for you \u{1F389}', 'See [the docs](https://example.com/a) now',
  'Go to https://example.com/x?y=1 please', 'Also www.example.com/path and HTTP://X.IO', 'Before\n```js\nconst a = 1;\n```\nAfter', 'Before\n```js\nnever closed',
  '# Title\n- one\n- two', '1. first\n2) second\n   * third', '> quoted line\n> another', '  too   many\t spaces  ', `${SPACES}hi${SPACES}`, '', '   \n ', '\u{1F389}\u{1F389}', '\u{1F389} ***',
  '... ?!', 'Hi ❤️ there \u{1F468}‍\u{1F469} ok 1️⃣', '~~gone~~ _soft_ __bold__ snake_case a*b*c',
  "Sure! I've opened YouTube in Chrome for you. Anything else?", 'Well, since you asked me to look at the weather for tomorrow in Pune, it will rain.',
  'Because you asked me earlier today, I looked at the weather for tomorrow in Pune and it will rain.',
  'one two three four five six seven eight nine ten eleven twelve.', 'Sure! Opening it now.', 'Okay. Done.', 'Hello.', 'Sure!',
  [sentence(5, 'a'), sentence(10, 'b'), sentence(9, 'c'), sentence(12, 'd'), sentence(20, 'e'), sentence(6, 'f')].join(' '),
  `Hello there. ${longBody.join(' ')}.`, `${longBody.join(' ')}`, 'It costs 3.5 dollars. Mr. Rao paid. e.g. cash.', 'He said "stop." Then left.', 'He said (stop.) Then left. “Why?” she asked.',
  'Theek hai, main kar deta hoon। Ho gaya\nAur kuch?', 'Wait… what? Really?! Yes.', 'Dr. Mehta, Prof. Rao and St. Mary met Mrs. Das vs. Mr. Lal etc. today.',
  'No. 5 is here. approx. ten. Inc. Ltd. Jr.', 'a;b: c–d — e, f g h i j k l m n o p q r s t u v w x y z, aa bb cc dd.',
  'First line\nSecond line without a stop\nThird line.', 'It is half past three, and the weather in Pune is warm, with a light breeze from the west.',
  'The quick brown fox jumps over the lazy dog near the old river bank today.', // a 14-word line
  Array.from({ length: 400 }, (_, i) => `Sentence number ${i} is here.`).join(' '), 'x'.repeat(2500), `${'word '.repeat(450)}end`,
  'Hi, I’m Buddy. This is how I sound.', 'Couldn’t reach it. Try again?', 'Okay!', 'One moment', 'Yes? Yes? Yes?',
];

/** What the Kotlin port of shared/tts-chunks.js is checked against: the text, how it is spoken, and how it is cut. */
function buildTtsCases() {
  return {
    note: 'Made by tools/sync-android-shared.js from shared/tts-chunks.js. Do not edit: run npm run sync:android.',
    firstMaxWords: ttsChunks.FIRST_MAX_WORDS,
    limits: ttsChunks.LIMITS,
    cases: TTS_TEXTS.map((text) => ({ text, speakable: ttsChunks.speakable(text), chunks: ttsChunks.chunkText(text) })),
    // Not strings: speakable() and chunkText() read them with String(text ?? '').
    others: [null, 42, undefined].map((value) => ({ kind: String(value), speakable: ttsChunks.speakable(value), chunks: ttsChunks.chunkText(value) })),
  };
}

async function main() {
  const agentCases = await buildAgentCases();
  const earlyCases = await buildEarlyCases();
  for (const [to, made] of [[TO, buildShared()], [CASES_TO, buildChatCases()], [PICK_TO, buildPickCases()], [LINES_TO, buildLineCases()], [VOICE_TO, buildVoiceCases()], [MY_VOICE_TO, buildMyVoiceCases()], [QUICK_TO, buildQuickCases()], [INSTINCT_TO, buildInstinctCases()], [FOLLOW_SHORT_TO, buildFollowShortCases()], [QUESTION_TO, buildQuestionCases()], [AGENT_TO, agentCases], [EARLY_TO, earlyCases],
    [WAKE_TOKENS_TO, buildTokenCases()], [HEARING_TO, buildHearingCases()], [ECHO_TO, buildEchoCases()], [TTS_TO, buildTtsCases()]]) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, `${JSON.stringify(made, null, 2)}\n`);
    console.log(`wrote ${path.relative(ROOT, to)}`);
  }
  // The word pieces of the keyword model, as the app reads them (WakeTokens.kt), byte for byte.
  fs.copyFileSync(WAKE_VOCAB_FROM, WAKE_VOCAB_TO);
  console.log(`wrote ${path.relative(ROOT, WAKE_VOCAB_TO)}`);
}

if (require.main === module) {
  main().catch((err) => { console.error(err); process.exitCode = 1; });
}

module.exports = { buildShared, buildChatCases, buildPickCases, buildLineCases, TO, CASES_TO, PICK_TO, LINES_TO, VOICE_TO, buildVoiceCases, MY_VOICE_TO, buildMyVoiceCases, QUICK_TO, buildQuickCases, INSTINCT_TO, buildInstinctCases, FOLLOW_SHORT_TO, buildFollowShortCases, QUESTION_TO, buildQuestionCases, AGENT_TO, EARLY_TO, WAKE_VOCAB_FROM, WAKE_VOCAB_TO, WAKE_TOKENS_TO, HEARING_TO, ECHO_TO, TTS_TO, buildTtsCases, buildAgentBlock, buildAgentCases, buildEarlyCases };

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const prompts = require('../shared/prompts');
const { PROVIDER_IDS } = require('../shared/providers');
const memoryRules = require('../shared/memory-rules');
const memorySync = require('../shared/memory-sync');
const { buildShared, buildChatCases, buildPickCases, buildLineCases, TO, CASES_TO, PICK_TO, LINES_TO, buildVoiceCases, VOICE_TO, buildMyVoiceCases, MY_VOICE_TO, buildQuickCases, QUICK_TO, buildInstinctCases, INSTINCT_TO, buildFollowShortCases, FOLLOW_SHORT_TO, WAKE_VOCAB_FROM, WAKE_VOCAB_TO, WAKE_TOKENS_TO, HEARING_TO, ECHO_TO, buildQuestionCases, QUESTION_TO , TTS_TO, buildTtsCases } = require('../tools/sync-android-shared');
const { buildTokenCases, buildHearingCases, buildEchoCases } = require('../tools/hearing-cases');
const { parseQuick, parseCommands } = require('../shared/quick-parse');
const { parseInstinct, parseInstinctMode } = require('../shared/instinct-parse');
const { looksUnderWay, spokenReply } = require('../src/main/instinct-messages');
const { CLOSING } = require('../src/main/instinct');
const { pickChat, pickLine } = require('../shared/message-pick');
const { contactLine, appLine } = require('../shared/pick-lines');

test('android shared.json is up to date with shared/ (run `npm run sync:android` after changing shared/)', () => {
  assert.equal(fs.readFileSync(TO, 'utf8'), `${JSON.stringify(buildShared(), null, 2)}\n`);
});

test('shared.json holds every tone, the three system prompts and the refusals, as the app builds them', () => {
  const s = buildShared();
  assert.deepEqual(s.tones, Object.keys(prompts.TONES));
  for (const tone of s.tones) assert.equal(s.system.write[tone], prompts.buildPrompt('write', { instruction: 'x', tone }).system);
  assert.equal(s.system.fix, prompts.buildPrompt('fix', { text: 'x' }).system);
  assert.equal(s.check.defaultQuestion, 'Is my text okay?');
  assert.equal(`${s.check.questionPrefix}Q`, prompts.buildPrompt('check', { image: 'x', instruction: 'Q' }).user);
  assert.equal(s.messages.writeEmpty, 'Tell me what to write first.');
  assert.match(s.messages.tooLongText, /over 8000 characters/);
  assert.deepEqual(s.providers.map((p) => p.id), PROVIDER_IDS);
});

test('shared.json holds what the parser reads, for the Kotlin port: the sites, the key names, how a chain is split', () => {
  const { quick } = buildShared();
  assert.deepEqual(quick.sites, require('../shared/quick-parse').SITES);
  assert.deepEqual(quick.keys.names, [...require('../shared/keys').KEY_NAMES]);
  assert.deepEqual(quick.keys.modifiers, require('../shared/keys').KEY_MODIFIERS);
  const split = new RegExp(quick.multiSplit.source, quick.multiSplit.flags);
  assert.deepEqual('open a and b, then c'.split(split), 'open a and b, then c'.split(require('../shared/quick-parse').MULTI_SPLIT_RE));
  assert.deepEqual(quick.notInAChain, ['ui', 'again', 'now']);
  assert.equal(quick.maxChain, 4);
  assert.equal(quick.againMs, 15000);
});

test('shared.json holds the chat: its system prompt, kinds, limits and refusals, as buildPrompt makes them', () => {
  const { chat } = buildShared();
  assert.equal(chat.system, prompts.buildPrompt('chat', { message: 'x' }).system);
  assert.deepEqual(chat.kinds, prompts.KINDS);
  assert.deepEqual(chat.limits, prompts.CHAT_LIMITS);
  assert.equal(chat.messages.empty, 'Tell me what to do first.');
  assert.equal(chat.messages.secondStepOnly, 'That can only come with the second step.');
  assert.match(chat.messages.tooLongMessage, /over 1000 characters/);
});

test('the chat cases the Kotlin port is checked against are up to date, and are what shared/prompts.js answers', () => {
  assert.equal(fs.readFileSync(CASES_TO, 'utf8'), `${JSON.stringify(buildChatCases(), null, 2)}\n`);
  const { prompts: asked, replies } = buildChatCases();
  assert.ok(asked.length >= 10 && replies.length >= 10);
  for (const c of asked) {
    if (c.error) assert.throws(() => prompts.buildPrompt('chat', c.input), { message: c.error.message });
    else assert.deepEqual(prompts.buildPrompt('chat', c.input), { system: prompts.buildPrompt('chat', { message: 'x' }).system, user: c.user, image: c.image });
  }
  for (const c of replies) assert.deepEqual(prompts.parseChat(c.raw), c.reply);
});

test('shared.json holds the memory rules: the limits and every pattern cleanFact uses, with its flags', () => {
  const { memoryRules: m } = buildShared();
  assert.equal(m.maxFacts, memoryRules.MAX_FACTS);
  assert.equal(m.maxFactChars, memoryRules.MAX_FACT_CHARS);
  assert.equal(m.nearChars, 30);
  assert.equal(m.maxPhoneDigits, 15);
  const { PATTERNS } = memoryRules;
  assert.deepEqual(Object.keys(m.patterns).sort(), Object.keys(PATTERNS).sort());
  for (const [name, re] of Object.entries(PATTERNS)) assert.deepEqual(m.patterns[name], { source: re.source, flags: re.flags }, name);
  // Each pattern, rebuilt from shared.json, refuses and keeps as the original does.
  const secret = new RegExp(m.patterns.secretWords.source, m.patterns.secretWords.flags);
  assert.ok(secret.test('Your ATM PIN is 1234.'));
  assert.ok(!secret.test('Your PIN code is 110001.'));
});

test('shared.json holds the limits of the memory kept with the account (shared/memory-sync.js)', () => {
  assert.deepEqual(buildShared().memorySync, { maxOps: memorySync.MAX_OPS, maxGone: memorySync.MAX_GONE });
});

test('the pick cases the Kotlin port is checked against are up to date (run `npm run sync:android`)', () => {
  assert.equal(fs.readFileSync(PICK_TO, 'utf8'), `${JSON.stringify(buildPickCases(), null, 2)}\n`);
  const cases = buildPickCases();
  assert.ok(cases.length >= 3);
  for (const { asked, names, pick, line } of cases) {
    assert.deepEqual(pickChat(asked, names), pick);
    assert.deepEqual(pickLine(asked, pick), line);
  }
});

test('the line cases the Kotlin port is checked against are up to date (run `npm run sync:android`)', () => {
  assert.equal(fs.readFileSync(LINES_TO, 'utf8'), `${JSON.stringify(buildLineCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(LINES_TO, 'utf8'));
  assert.ok(cases.length >= 6);
  for (const { asked, names, where, pick, contact, app } of cases) {
    assert.deepEqual(pickChat(asked, names), pick);
    assert.deepEqual(contactLine(asked, pick), contact);
    assert.deepEqual(appLine(asked, pick, where), app);
  }
});

test('voice-cases.json is up to date, and covers yes, no, nothing, questions and lines', () => {
  assert.equal(fs.readFileSync(VOICE_TO, 'utf8'), `${JSON.stringify(buildVoiceCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(VOICE_TO, 'utf8'));
  for (const answer of ['yes', 'no', null]) assert.ok(cases.heard.some((c) => c.words === answer), String(answer));
  assert.ok(cases.questions.length >= 4 && cases.lines.length >= 1 && cases.asksBack.length >= 3 && cases.grammar.length >= 2);
});

test('quick-cases.json is up to date, and holds every case the parser must answer, and what the Kotlin port needs to answer them', () => {
  assert.equal(fs.readFileSync(QUICK_TO, 'utf8'), `${JSON.stringify(buildQuickCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(QUICK_TO, 'utf8'));
  assert.equal(cases.cases.length, require('../shared/quick-cases').CASES.length);
  for (const { text, names, expected } of cases.cases) assert.deepEqual(parseQuick(text, names), expected, text); // what was written down is what the parser says
  assert.ok(cases.chains.length >= 30 && cases.chains.some((c) => c.expected?.length === 4) && cases.chains.some((c) => c.expected === null));
  for (const { text, names, expected } of cases.chains) assert.deepEqual(parseCommands(text, names), expected, text);
  assert.ok(cases.cases.some((c) => c.expected === null) && cases.cases.some((c) => c.names.length) && cases.cases.some((c) => c.expected?.kind === 'ui'));
  assert.deepEqual(Object.keys(cases).sort(), ['againMs', 'cases', 'chains', 'keys', 'maxChain', 'multiSplit', 'notInAChain', 'note', 'sites']);
  assert.equal(cases.sites.instagram.url, 'https://www.instagram.com');
  assert.ok(cases.keys.names.includes('enter') && cases.keys.modifiers.includes('cmd'));
});

test('instinct-cases.json is up to date', () => {
  assert.equal(fs.readFileSync(INSTINCT_TO, 'utf8'), `${JSON.stringify(buildInstinctCases(), null, 2)}\n`);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(INSTINCT_TO, 'utf8'))).sort(), ['closing', 'maxLength', 'mode', 'note', 'parse', 'spoken', 'underWay']);
});

test('the instinct cases are what shared/instinct-parse.js answers', () => {
  const cases = JSON.parse(fs.readFileSync(INSTINCT_TO, 'utf8'));
  assert.equal(cases.maxLength, 2000);
  assert.ok(cases.parse.length >= 60, `${cases.parse.length} parse cases`);
  for (const { text, names, expected } of cases.parse) assert.deepEqual(parseInstinct(text, names), expected, JSON.stringify(text));
  for (const { text, names, expected } of cases.mode) assert.equal(parseInstinctMode(text, names), expected, JSON.stringify(text));
  for (const { text, expected } of cases.underWay) assert.equal(looksUnderWay(text), expected, JSON.stringify(text));
  for (const { text, expected } of cases.spoken) assert.equal(spokenReply(text), expected, JSON.stringify(text));
  for (const { text, expected } of cases.closing) assert.equal(CLOSING.test(text.trim()), expected, JSON.stringify(text));
  assert.ok(cases.closing.some((c) => c.expected) && cases.closing.some((c) => !c.expected) && cases.closing.length >= 30);
  // the words cover what the port must get right
  assert.ok(cases.parse.some((c) => c.expected?.kind === 'instinct') && cases.parse.some((c) => c.expected === null));
  assert.ok(cases.parse.some((c) => c.expected?.text === '') && cases.parse.some((c) => c.names.length > 0 && c.expected !== null));
  assert.ok(cases.parse.some((c) => c.text === null) && cases.parse.some((c) => typeof c.text === 'string' && c.text.length === 2000));
  assert.ok(cases.mode.some((c) => c.expected === 'on') && cases.mode.some((c) => c.expected === 'off') && cases.mode.some((c) => c.expected === null));
  assert.ok(cases.underWay.some((c) => c.expected) && cases.underWay.some((c) => !c.expected));
  assert.ok(cases.underWay.length >= 30 && cases.spoken.length >= 30);
  assert.ok(cases.spoken.some((c) => c.expected.endsWith('The rest is in the chat.')));
});

test('my-voice-cases.json is up to date, and covers every setup step', () => {
  assert.equal(fs.readFileSync(MY_VOICE_TO, 'utf8'), `${JSON.stringify(buildMyVoiceCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(MY_VOICE_TO, 'utf8'));
  const steps = new Set(cases.setups.flatMap((s) => s.steps.map((x) => x.step)));
  for (const step of ['more', 'again', 'odd', 'done', 'failed']) assert.ok(steps.has(step), step);
  assert.ok(cases.isMe.length >= 4 && cases.spans.length >= 5 && cases.profiles.length >= 4);
});

// ---- The agent (spec 2026-12-18 §4.5): the shared.json block, agent-cases.json, early-cases.json ----

const { buildAgentCases, AGENT_TO, buildEarlyCases, EARLY_TO, buildAgentBlock } = require('../tools/sync-android-shared');
const { SYSTEM_AGENT, agentPrompt, SETTINGS_PAGES, AGENT_LIMITS, agentMaxTokens } = require('../shared/agent/prompt');
const { ABILITIES, BATCH_ENDERS, STEP_LIMITS, MAX_BATCH, parseSteps, createStepReader } = require('../shared/agent/actions');
const { LOOP_LINES, FEEDBACK, WHY_DROPPED, LOOP_NUMBERS, CHANGE_CHECKED, NEEDS_PICTURE } = require('../shared/agent/loop');
const { RANKS, ACTIONS_PER_STEP, rankOf } = require('../shared/agent/limits');
const { riskOf } = require('../shared/agent/safety');
const { gridToPixels } = require('../shared/agent/grid');
const { RUNNER_LINES } = require('../shared/agent/runner-lines');
const VoiceEarly = require('../src/renderer/panel/voice-early');

test('shared.json holds the agent: the phone prompts whole, the limits, the lists, the words', () => {
  const { agent } = JSON.parse(fs.readFileSync(TO, 'utf8'));
  assert.deepEqual(agent, JSON.parse(JSON.stringify(buildAgentBlock())));
  assert.equal(agent.system.pixels, SYSTEM_AGENT('android', { format: 2, coords: 'pixels' }));
  assert.equal(agent.system.grid, SYSTEM_AGENT('android', { format: 2, coords: 'grid' }));
  assert.notEqual(agent.system.pixels, agent.system.grid);
  assert.equal(agent.maxTokens, agentMaxTokens(2));
  assert.deepEqual(agent.limits, AGENT_LIMITS);
  assert.deepEqual(agent.stepLimits, { ...STEP_LIMITS, maxBatch: MAX_BATCH });
  assert.deepEqual(agent.ranks, RANKS);
  assert.equal(agent.actionsPerStep, ACTIONS_PER_STEP);
  assert.deepEqual(agent.abilities, ABILITIES.android);
  assert.deepEqual(agent.batchEnders, BATCH_ENDERS);
  assert.deepEqual(agent.changeChecked, CHANGE_CHECKED);
  assert.deepEqual(agent.needsPicture, NEEDS_PICTURE);
  assert.deepEqual(agent.loopLines, LOOP_LINES);
  assert.deepEqual(agent.loopNumbers, LOOP_NUMBERS);
  assert.deepEqual(agent.whyDropped, WHY_DROPPED);
  assert.deepEqual(agent.settingsPages, SETTINGS_PAGES.android);
  assert.deepEqual(agent.runnerLines, RUNNER_LINES.android);
  // The words with a hole in them are templates: {what} is the step in a few words.
  assert.equal(agent.feedback.noChange, FEEDBACK.noChange('{what}'));
  assert.equal(agent.feedback.stillNoChange, FEEDBACK.stillNoChange('{what}'));
  assert.equal(agent.feedback.stale, FEEDBACK.stale);
  assert.match(agent.feedback.noChange, /\{what\}/);
  // What riskOf reads: its lists for the phone, as data.
  assert.ok(agent.safety.riskWords.includes('delete') && agent.safety.android.payApps.includes('net.one97.paytm'));
  assert.deepEqual(agent.safety.android.settingsApps, ['com.android.settings', 'com.google.android.permissioncontroller', 'com.android.systemui']);
  assert.match(agent.system.pixels, /uses an Android phone/);
  for (const t of agent.abilities) assert.match(agent.system.pixels, new RegExp(`^- ${t}: `, 'm'));
});

test('agent-cases.json is up to date, and every answer in it is what the JavaScript says', async () => {
  const built = await buildAgentCases();
  assert.equal(fs.readFileSync(AGENT_TO, 'utf8'), `${JSON.stringify(built, null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(AGENT_TO, 'utf8'));
  assert.deepEqual(Object.keys(cases), ['note', 'abilities', 'parseSteps', 'stepReader', 'riskOf', 'formatScreen', 'agentUser', 'limits', 'grid', 'loop']);
  assert.deepEqual(cases.abilities, ABILITIES.android);
  for (const c of cases.parseSteps) assert.deepEqual(parseSteps(c.text, { abilities: ABILITIES.android, grid: c.grid }), c.expect, c.name);
  for (const c of cases.stepReader) {
    const reader = createStepReader({ abilities: ABILITIES.android, grid: c.grid });
    assert.deepEqual([...c.chunks.flatMap((chunk) => reader.push(chunk)), ...reader.end()], c.expect, c.name);
  }
  for (const c of cases.riskOf) assert.deepEqual(riskOf(c.action, c.ctx), c.expect, c.action.type);
  for (const c of cases.agentUser) if (!c.expect.error) assert.equal(agentPrompt(c.input).user, c.expect.user, c.name);
  for (const c of cases.limits.rankOf) assert.equal(rankOf(c.provider, c.model), c.rank);
  for (const c of cases.grid.actions) assert.deepEqual(gridToPixels(c.action, cases.grid.size), c.pixels);
});

test('agent-cases.json covers every kind of step, risk, screen, error and way a job ends', () => {
  const cases = JSON.parse(fs.readFileSync(AGENT_TO, 'utf8'));
  const seen = new Set(cases.parseSteps.flatMap((c) => c.expect.steps.map((s) => s.action.type)));
  for (const type of ['swipe', 'long_press', 'back', 'home', 'recents', 'notifications_shade', 'quick_settings', 'click_at', 'zoom', 'type', 'toggle', 'pick', 'done', 'stuck', 'ask_user', 'handover', 'open_settings', 'open_url', 'wait', 'look', 'scroll', 'click']) {
    assert.ok(seen.has(type), type);
  }
  assert.ok(cases.parseSteps.some((c) => c.expect.dropped > 0) && cases.parseSteps.some((c) => c.expect.error) && cases.parseSteps.some((c) => c.grid && c.expect.error));
  assert.ok(cases.stepReader.some((c) => c.expect.some((e) => e.dropped)) && cases.stepReader.some((c) => c.expect.some((e) => e.bad)) && cases.stepReader.some((c) => c.expect.some((e) => e.step)));
  for (const risk of ['safe', 'ask', 'never']) assert.ok(cases.riskOf.filter((c) => c.expect.risk === risk).length >= 10, risk);
  assert.ok(cases.riskOf.every((c) => c.ctx.platform === 'android'));
  assert.ok(cases.riskOf.some((c) => c.expect.question === 'Tap in Paytm? It may pay.'));
  assert.ok(cases.formatScreen.some((c) => c.coords === 'grid' && /@\d+,\d+/.test(c.expect)) && cases.formatScreen.some((c) => c.maxChars < 1000 && c.expect.length <= c.maxChars));
  assert.ok(cases.agentUser.some((c) => c.expect.error) && cases.agentUser.some((c) => c.expect.image === 'IMG'));
  assert.ok(cases.limits.rankOf.length >= 20 && cases.limits.limitsFor.length === 12 && cases.limits.warningFor.some((c) => c.warning === null));
  assert.deepEqual(cases.grid.pixelsToGrid[1].grid, { x: 500, y: 500 });
  const ends = new Set(cases.loop.map((c) => c.expect.end));
  assert.deepEqual([...ends].sort(), ['done', 'error', 'limit', 'stopped', 'stuck']);
  assert.ok(cases.loop.length >= 30);
  for (const c of cases.loop) assert.ok(c.name && c.brain.length && c.observations.length && c.expect.end, c.name);
});

test('early-cases.json is up to date, and covers the gate, every way a listening ends and who wins the words', async () => {
  const built = await buildEarlyCases();
  assert.equal(fs.readFileSync(EARLY_TO, 'utf8'), `${JSON.stringify(built, null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(EARLY_TO, 'utf8'));
  assert.deepEqual(cases.constants, { pauseMs: VoiceEarly.PAUSE_MS, minSpeechMs: VoiceEarly.MIN_SPEECH_MS, maxRuns: VoiceEarly.MAX_RUNS, waitMs: VoiceEarly.WAIT_MS });
  for (const c of cases.gate) {
    const gate = VoiceEarly.createEarlyGate(c.options);
    const answers = c.feeds.map(([level, ms]) => { const event = gate.feed(level, ms); return { event, valid: gate.valid() }; });
    assert.deepEqual(answers, c.expect, c.name);
  }
  const gateEvents = new Set(cases.gate.flatMap((c) => c.expect.map((e) => e.event)));
  assert.deepEqual([...gateEvents].sort((a, b) => String(a).localeCompare(String(b))), ['again', null, 'start']);
  for (const c of cases.endOf) assert.deepEqual(VoiceEarly.endOf(c.why, { heardVoice: c.heardVoice, heardAny: c.heardAny }), c.expect);
  for (const why of ['done', 'too-long', 'nothing', 'tap', 'release', 'hidden', 'mic-lost', 'cancel', 'typing', 'close', 'settings', 'reopened', 'claude']) assert.ok(cases.endOf.some((c) => c.why === why), why);
  assert.ok(cases.endOf.some((c) => c.expect.say === 'nothing') && cases.endOf.some((c) => c.expect.say === 'mic') && cases.endOf.some((c) => c.expect.send === true));
  assert.ok(cases.resolveWords.length >= 8);
  for (const c of cases.resolveWords) assert.ok(c.name && c.expect.answer !== undefined, c.name);
  assert.ok(cases.resolveWords.some((c) => c.expect.answer?.text === 'early words') && cases.resolveWords.some((c) => c.expect.answer?.text === 'whole recording'));
  // The runs every 100 ms: a start, a drop, a click; the timing traces: every way a listening ends by itself.
  const runEvents = new Set(cases.runs.flatMap((r) => r.feeds.map((f) => f.event)));
  assert.ok(runEvents.has('start') && runEvents.has('again'));
  assert.ok(cases.runs.some((r) => r.feeds.every((f) => f.event === null)));
  assert.ok(cases.timing.length >= 15 && cases.timing.some((r) => r.feeds.some((f) => f.end === 'done')) && cases.timing.some((r) => r.feeds.some((f) => f.end === 'too-long')));
});

test('question-cases.json is up to date, and has both answers', () => {
  assert.equal(fs.readFileSync(QUESTION_TO, 'utf8'), `${JSON.stringify(buildQuestionCases(), null, 2)}\n`);
  const { cases } = JSON.parse(fs.readFileSync(QUESTION_TO, 'utf8'));
  assert.ok(cases.length >= 100 && cases.filter((c) => c.plain).length > 30 && cases.filter((c) => !c.plain).length > 30);
});

test('shared.json holds the hearing model the app downloads (shared/hearing-model.js), and the word pieces are the app\'s asset', () => {
  const { hearingModel } = buildShared();
  assert.deepEqual(hearingModel, require('../shared/hearing-model').HEARING_MODEL);
  assert.match(hearingModel.sha256, /^[0-9a-f]{64}$/);
  assert.ok(hearingModel.bytes > 1000000 && hearingModel.url.endsWith('.tar.gz'));
  assert.deepEqual(Object.keys(hearingModel.files).sort(), ['decoder', 'encoder', 'joiner', 'tokens', 'vad']);
  assert.ok(fs.readFileSync(WAKE_VOCAB_FROM).equals(fs.readFileSync(WAKE_VOCAB_TO)), 'wake-vocab.json is copied byte for byte (run `npm run sync:android`)');
});

test('wake-tokens-cases.json is up to date, and holds every phrase of the official-sentencepiece fixture', () => {
  assert.equal(fs.readFileSync(WAKE_TOKENS_TO, 'utf8'), `${JSON.stringify(buildTokenCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(WAKE_TOKENS_TO, 'utf8'));
  assert.ok(cases.pieces.length >= 370 && cases.pieces.some((c) => c.pieces === null) && cases.texts.some((c) => c.kept.length === 0));
  assert.ok(cases.lines.some((c) => c.line === null) && cases.lines.some((c) => /:2 #0.08/.test(c.line)));
});

test('hearing-rules-cases.json is up to date, and covers spots, the voice history, the follow decision, goodbyes and the name at the start of a request', () => {
  assert.equal(fs.readFileSync(HEARING_TO, 'utf8'), `${JSON.stringify(buildHearingCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(HEARING_TO, 'utf8'));
  assert.deepEqual(['asks', 'follows', 'wait'], [...new Set(cases.follow.map((c) => c.answer))].sort());
  assert.ok(cases.wakeFromSpot.some((c) => c.answer === null) && cases.wakeFromSpot.some((c) => c.answer?.afterMs === 500) && cases.wakeFromSpot.some((c) => c.answer?.afterMs === 300));
  assert.ok(cases.stop.some((c) => c.answer) && cases.stop.some((c) => !c.answer) && cases.strip.length >= 200 && cases.remnant.length >= 20);
  assert.ok(cases.histories.length >= 4 && cases.spotSpan.length >= 8 && cases.hallucination.some((c) => c.answer) && cases.hasLetters.some((c) => !c.answer));
});

test('follow-short-cases.json is up to date, and holds goodbyes, commands and filler', () => {
  assert.equal(fs.readFileSync(FOLLOW_SHORT_TO, 'utf8'), `${JSON.stringify(buildFollowShortCases(), null, 2)}\n`);
  const { cases } = JSON.parse(fs.readFileSync(FOLLOW_SHORT_TO, 'utf8'));
  for (const said of ['thanks', 'pause', 'next', 'mute', 'louder']) assert.ok(cases.some((c) => c.words === said && c.allowed), said);
  for (const said of ['yeah', 'what', 'hmm', 'you']) assert.ok(cases.some((c) => c.words === said && !c.allowed), said);
});

test('prompt-echo-cases.json is up to date, and holds echoes and real requests', () => {
  assert.equal(fs.readFileSync(ECHO_TO, 'utf8'), `${JSON.stringify(buildEchoCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(ECHO_TO, 'utf8'));
  assert.ok(cases.cases.some((c) => c.answer) && cases.cases.some((c) => !c.answer) && cases.cases.length >= 30);
});

test('shared.json holds the natural voice: its model, the voices to choose from and the default one', () => {
  const s = buildShared();
  const { TTS_MODEL, TTS_VOICES, DEFAULT_TTS_VOICE } = require('../shared/tts-model');
  assert.deepEqual(s.ttsModel.url.startsWith('https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/'), true);
  assert.equal(s.ttsModel.sha256.length, 64);
  assert.ok(s.ttsModel.bytes > 100e6);
  assert.deepEqual(s.ttsVoices, TTS_VOICES);
  assert.equal(s.defaultTtsVoice, DEFAULT_TTS_VOICE);
  assert.ok(s.ttsModel.keep.includes('model.onnx') && s.ttsModel.keep.includes('voices.bin'));
  assert.ok(TTS_MODEL.name.length > 0);
});

test('tts-cases.json is up to date, and is what shared/tts-chunks.js answers', () => {
  assert.equal(fs.readFileSync(TTS_TO, 'utf8'), `${JSON.stringify(buildTtsCases(), null, 2)}\n`);
  const { speakable, chunkText } = require('../shared/tts-chunks');
  const cases = JSON.parse(fs.readFileSync(TTS_TO, 'utf8'));
  assert.ok(cases.cases.length >= 40);
  for (const c of cases.cases) {
    assert.equal(speakable(c.text), c.speakable, c.text);
    assert.deepEqual(chunkText(c.text), c.chunks, c.text);
  }
  assert.ok(cases.cases.some((c) => c.chunks.length === 0) && cases.cases.some((c) => c.chunks.length >= 4));
});

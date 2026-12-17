'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const prompts = require('../shared/prompts');
const { PROVIDER_IDS } = require('../shared/providers');
const memoryRules = require('../shared/memory-rules');
const memorySync = require('../shared/memory-sync');
const { buildShared, buildChatCases, buildPickCases, buildLineCases, TO, CASES_TO, PICK_TO, LINES_TO, buildVoiceCases, VOICE_TO, buildMyVoiceCases, MY_VOICE_TO, buildQuickCases, QUICK_TO } = require('../tools/sync-android-shared');
const { parseQuick, parseCommands } = require('../shared/quick-parse');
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
  assert.deepEqual(quick.notInAChain, ['ui', 'again']);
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

test('my-voice-cases.json is up to date, and covers every setup step', () => {
  assert.equal(fs.readFileSync(MY_VOICE_TO, 'utf8'), `${JSON.stringify(buildMyVoiceCases(), null, 2)}\n`);
  const cases = JSON.parse(fs.readFileSync(MY_VOICE_TO, 'utf8'));
  const steps = new Set(cases.setups.flatMap((s) => s.steps.map((x) => x.step)));
  for (const step of ['more', 'again', 'odd', 'done', 'failed']) assert.ok(steps.has(step), step);
  assert.ok(cases.isMe.length >= 4 && cases.spans.length >= 5 && cases.profiles.length >= 4);
});

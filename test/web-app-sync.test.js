'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { syncWebApp, buildApp, listMade, TO } = require('../tools/sync-web-app');

test('web/public/app has exactly what it reuses, as it is now (run `npm run sync:web-app` after changing it)', () => {
  const files = buildApp();
  assert.ok(files['shared/memory-rules.js'] && files['vendor/three/build/three.module.js'] && files['buddies/buddies.json'], 'the plan finds its files');
  assert.deepStrictEqual(listMade(TO), Object.keys(files).sort(), 'the same files');
  for (const [file, bytes] of Object.entries(files)) {
    assert.ok(fs.readFileSync(path.join(TO, file)).equals(bytes), `${file} is the same`);
  }
});

test('the Node modules made into ES modules answer as they do in Node', async () => {
  const url = (file) => pathToFileURL(path.join(TO, 'shared', file)).href;
  const rules = await import(url('memory-rules.js'));
  const node = require('../shared/memory-rules');
  for (const fact of ['  Your boss is\nMr. Sharma. ', 'My password is x', 'PIN code 411001', '4111 1111 1111 1111']) {
    assert.strictEqual(rules.cleanFact(fact), node.cleanFact(fact), fact);
  }
  assert.strictEqual(rules.MAX_FACTS, node.MAX_FACTS);
  const prompts = await import(url('prompts.js'));
  assert.deepStrictEqual(prompts.LIMITS, require('../shared/prompts').LIMITS);
  assert.throws(() => prompts.buildPrompt('chat', {}), (err) => err.name === 'BuddyError' && err.code === 'bad_request');
  const sleep = await import(url('sleep.js'));
  assert.deepStrictEqual([sleep.DROWSY_MS, sleep.ASLEEP_MS], [60_000, 120_000]);
  const { default: VoiceTiming } = await import(url('voice-timing.js'));
  assert.strictEqual(VoiceTiming.recordingMime('audio/mp4;codecs=mp4a.40.2'), 'audio/mp4');
  const { default: ClaudeCli } = await import(url('claude-cli.js'));
  const cli = require('../src/renderer/panel/claude-cli');
  assert.strictEqual(ClaudeCli.tokenCount(12_300), cli.tokenCount(12_300));
  assert.deepStrictEqual(ClaudeCli.rows([{ id: 1, kind: 'tool', text: '$ npm test' }]), cli.rows([{ id: 1, kind: 'tool', text: '$ npm test' }]));
  const { buddyLevel } = await import(url('feelings.js'));
  assert.strictEqual(buddyLevel(0.1), 0.5);
  const { aiSection } = await import(url('free-state.js'));
  const free = { freeOn: true, limitMode: 'daily', limit: 30, usedToday: 4, allowOwnKey: true, blocked: false };
  assert.deepStrictEqual(aiSection(free), require('../src/main/free-state').aiSection(free));
});

test('the instant-command parser, made into an ES module, answers every case as it does in Node', async () => {
  const quick = await import(pathToFileURL(path.join(TO, 'shared', 'quick-parse.js')).href);
  const { CASES } = require('../shared/quick-cases');
  const node = require('../shared/quick-parse');
  assert.deepStrictEqual(Object.keys(quick).sort(), Object.keys(node).sort());
  assert.ok(CASES.length > 500);
  for (const { text, names, expected } of CASES) assert.deepStrictEqual(quick.parseQuick(text, names), expected, text);
  assert.deepStrictEqual(quick.KEY_NAMES, node.KEY_NAMES);
});

test('the voice words, early gate and voice ranking, made into ES modules, answer as they do in Node', async () => {
  const url = (file) => pathToFileURL(path.join(TO, 'shared', file)).href;
  const words = await import(url('voice-words.js'));
  const nodeWords = require('../shared/voice-words');
  assert.deepStrictEqual(Object.keys(words).sort(), Object.keys(nodeWords).sort());
  for (const [text, verb] of [['yes send it', 'send'], ['haan bhej do', 'send'], ['no, send it', 'send'], ['call karo', 'call'], ['[unk]', 'call']]) {
    assert.strictEqual(words.heardWords(text, verb), nodeWords.heardWords(text, verb), text);
  }
  assert.deepStrictEqual(words.spokenLines([{ type: 'buddy', say: 'Okay!', text: 'x' }]), nodeWords.spokenLines([{ type: 'buddy', say: 'Okay!', text: 'x' }]));
  assert.deepStrictEqual((await import(url('voice-model.js'))).VOICE_MODEL, require('../shared/voice-model').VOICE_MODEL);
  const { default: VoiceEarly } = await import(url('voice-early.js'));
  const early = require('../src/renderer/panel/voice-early');
  assert.deepStrictEqual(Object.keys(VoiceEarly).sort(), Object.keys(early).sort());
  assert.strictEqual(VoiceEarly.PAUSE_MS, early.PAUSE_MS);
  assert.strictEqual(typeof VoiceEarly.createEarlyGate({}).feed, 'function');
  const voices = await import(url('voices.js'));
  const nodeVoices = require('../src/main/voices');
  const list = [{ name: 'Daniel', lang: 'en-GB' }, { name: 'Rishi', lang: 'en-IN' }, { name: 'Zarvox', lang: 'en-US' }, { name: 'Samantha', lang: 'en-US' }];
  assert.deepStrictEqual(voices.rankVoices(list), nodeVoices.rankVoices(list));
  assert.deepStrictEqual(voices.bestVoice(list), nodeVoices.bestVoice(list));
});

test('the AI providers, made into ES modules, are the same four, and talk to the provider as in Node', async () => {
  const providers = await import(pathToFileURL(path.join(TO, 'shared', 'providers', 'index.js')).href);
  const node = require('../shared/providers');
  assert.deepStrictEqual(providers.PROVIDER_IDS, node.PROVIDER_IDS);
  const facts = (p) => ({ label: p.label, keyUrl: p.keyUrl, keyPrefixes: p.keyPrefixes, fallbackModels: p.fallbackModels });
  for (const id of node.PROVIDER_IDS) assert.deepStrictEqual(facts(providers.getProvider(id)), facts(node.PROVIDERS[id]), id);
  assert.strictEqual(providers.providerForKey('sk-ant-x'), 'anthropic');
  assert.strictEqual(providers.providerForKey('gsk_x'), 'groq');
  assert.throws(() => providers.getProvider('constructor'), (err) => err.name === 'BuddyError' && err.code === 'bad_request');
  // A refused key is the shared errors' BuddyError, in the shared words (http.js, through '../errors').
  const fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{}' });
  const warn = console.warn;
  console.warn = () => {};
  try {
    await assert.rejects(
      providers.getProvider('groq').complete({ apiKey: 'k', model: 'm', system: 's', user: 'u', maxTokens: 10, fetchImpl }),
      (err) => err.name === 'BuddyError' && err.code === 'bad_key' && err.message === 'Your Groq key was rejected. Check it in Settings.',
    );
  } finally {
    console.warn = warn;
  }
});

test('the sync makes only its own folders: stale files in them go, the hand-written files stay', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-app-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shared', 'stale.js'), 'old');
  fs.writeFileSync(path.join(dir, 'app.js'), 'mine');
  syncWebApp({ to: dir });
  assert.ok(!fs.existsSync(path.join(dir, 'shared', 'stale.js')));
  assert.strictEqual(fs.readFileSync(path.join(dir, 'app.js'), 'utf8'), 'mine');
  assert.deepStrictEqual(listMade(dir), Object.keys(buildApp()).sort());
});

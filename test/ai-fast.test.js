'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createAi } = require('../src/main/ai');
const { BuddyError } = require('../shared/errors');

const FREE_OFF = { freeOn: false, limitMode: 'daily', limit: 30, usedToday: 0, allowOwnKey: false, blocked: false, isAdmin: false };
const CLAUDE_IN = { installed: true, loggedIn: true, email: 'a@b.com', plan: 'max' };
const CHAT = { message: 'what time is it' };
const JOB = { goal: 'open notes', log: [], step: 1, maxSteps: 20, jobId: 'a'.repeat(16), platform: 'mac', format: 2, coords: 'grid', screen: 'Screen' };

/**
 * createAi with Claude Code picked ("fast answers"): `keys` are the API keys saved (provider ids), `fast` how each quick
 * provider answers (a function of its request: it may stream through opts.onText, throw, or wait on opts.signal).
 */
function setup({ keys = ['gemini'], fastBrain, models = {}, fast = {}, claudeAnswer = 'Claude answer', picked = 'claude-code', fastFirstTokenMs = 8000 } = {}) {
  const calls = [];
  const runs = [];
  const logs = [];
  const settings = { provider: picked, models: { 'claude-code': 'opus', ...models }, ...(fastBrain ? { fastBrain } : {}) };
  const provider = (id) => ({
    label: id,
    fallbackModels: id === 'gemini' ? ['gemini-flash-latest', 'gemini-pro-latest'] : id === 'anthropic' ? ['claude-haiku-4-5', 'claude-sonnet-5-5'] : ['gpt-4.1-mini', 'gpt-4.1'],
    isVisionModel: (m) => !/text-only/.test(m),
    async complete(opts) { calls.push({ id, whole: true, ...opts }); return { text: `${id} whole`, model: opts.model, usage: {} }; },
    async stream(opts) {
      calls.push({ id, ...opts });
      if (fast[id]) return fast[id](opts);
      opts.onText(`${id} `);
      opts.onText('fast');
      return { text: `${id} fast`, model: opts.model, usage: {} };
    },
  });
  const all = Object.fromEntries(['gemini', 'anthropic', 'openai', 'groq'].map((id) => [id, provider(id)]));
  const run = {
    async runPrompt(opts) {
      runs.push(opts);
      if (claudeAnswer instanceof Error) throw claudeAnswer;
      if (typeof opts.onText === 'function') opts.onText('claude');
      return { text: claudeAnswer, model: opts.model, usage: {} };
    },
  };
  const ai = createAi({
    store: { get: (k) => settings[k] },
    secrets: { get: (p) => (keys.includes(p) ? `key-${p}` : null), has: (p) => keys.includes(p) },
    providers: { getProvider: (id) => all[id] },
    account: { isSignedIn: () => true },
    cloud: { settings: async () => FREE_OFF, ask: async () => { throw new Error('not free'); } },
    find: { status: async () => CLAUDE_IN },
    run,
    log: (l) => logs.push(l),
    fastFirstTokenMs,
  });
  return { ai, calls, runs, logs, settings };
}

// Never settles until its request is aborted, as a provider that has not answered.
const hang = (opts) => new Promise((_, reject) => {
  opts.signal.addEventListener('abort', () => reject(new BuddyError('cancelled', 'cancelled')), { once: true });
});

test('Claude Code picked with a Gemini key: a chat goes to Gemini flash-lite (the fastest in the measurements), not to Claude Code', async () => {
  const s = setup({ models: { gemini: 'gemini-pro-latest' } });
  const out = await s.ai.ask('chat', CHAT);
  assert.strictEqual(out.text, 'gemini fast');
  assert.deepStrictEqual([s.calls.length, s.calls[0].apiKey, s.calls[0].model, s.runs.length], [1, 'key-gemini', 'gemini-flash-lite-latest', 0]);
});

test('a job step uses the saved Gemini model (none saved: gemini-flash-latest), with the least thinking; Claude Code and an own key are asked as before', async () => {
  const s = setup();
  await s.ai.ask('agent', JOB);
  assert.strictEqual(s.calls[0].model, 'gemini-flash-latest');
  assert.strictEqual(s.calls[0].thinking, 'min');
  const saved = setup({ models: { gemini: 'gemini-pro-latest' } });
  await saved.ai.ask('agent', JOB);
  assert.strictEqual(saved.calls[0].model, 'gemini-pro-latest');
  const own = setup({ picked: 'gemini' });
  await own.ai.ask('chat', CHAT);
  assert.strictEqual(own.calls[0].thinking, undefined);
  const claude = setup({ fastBrain: 'off' });
  await claude.ai.ask('chat', CHAT);
  assert.strictEqual(claude.runs[0].thinking, undefined);
});

test('the caller still gets the text as it is written', async () => {
  const s = setup();
  const seen = [];
  await s.ai.ask('chat', CHAT, { onText: (c) => seen.push(c) });
  assert.deepStrictEqual(seen, ['gemini ', 'fast']);
});

test('a computer-agent step goes to the quick AI too', async () => {
  const s = setup();
  const out = await s.ai.ask('agent', { goal: 'open notes', log: [], step: 1, maxSteps: 20, jobId: 'a'.repeat(16), platform: 'mac', format: 2, coords: 'grid', screen: 'Screen' });
  assert.strictEqual(out.text, 'gemini fast');
  assert.strictEqual(s.runs.length, 0);
});

test('no Gemini key: Claude API (its quick model), then OpenAI; no key at all: Claude Code', async () => {
  const claudeApi = setup({ keys: ['openai', 'anthropic'] });
  await claudeApi.ai.ask('chat', CHAT);
  assert.deepStrictEqual([claudeApi.calls[0].id, claudeApi.calls[0].model], ['anthropic', 'claude-haiku-4-5']);
  const openai = setup({ keys: ['openai'] });
  await openai.ai.ask('chat', CHAT);
  assert.deepStrictEqual([openai.calls[0].id, openai.calls[0].model], ['openai', 'gpt-4.1-mini']);
  const none = setup({ keys: [] });
  assert.strictEqual((await none.ai.ask('chat', CHAT)).text, 'Claude answer');
  assert.strictEqual(none.runs.length, 1);
  const groqOnly = setup({ keys: ['groq'] });
  assert.strictEqual((await groqOnly.ai.ask('chat', CHAT)).text, 'Claude answer');
});

test('Fast answers off: Claude Code answers', async () => {
  const s = setup({ fastBrain: 'off' });
  assert.strictEqual((await s.ai.ask('chat', CHAT)).text, 'Claude answer');
  assert.deepStrictEqual([s.calls.length, s.runs.length], [0, 1]);
  const on = setup({ fastBrain: 'auto' });
  assert.strictEqual((await on.ai.ask('chat', CHAT)).text, 'gemini fast');
});

test('Fix where I type and Check stay on Claude Code', async () => {
  const s = setup();
  await s.ai.ask('tag', { text: 'me go home', instruction: 'fix' });
  await s.ai.ask('fix', { text: 'me go home' });
  assert.deepStrictEqual([s.calls.length, s.runs.length], [0, 2]);
});

test('another AI picked: nothing changes, that AI answers with its own key', async () => {
  const s = setup({ picked: 'gemini', models: { gemini: 'gemini-pro-latest' } });
  const out = await s.ai.ask('chat', CHAT);
  assert.deepStrictEqual([out.text, s.calls[0].model, s.runs.length], ['gemini whole', 'gemini-pro-latest', 0]);
});

test('a picture goes to the quick AI only when its model reads pictures', async () => {
  const shot = { ...JOB, image: 'AAAA', imageSize: { width: 10, height: 10 } };
  const blind = setup({ models: { gemini: 'text-only' } }); // a job uses the saved model
  assert.strictEqual((await blind.ai.ask('agent', shot)).text, 'Claude answer');
  const sighted = setup();
  assert.strictEqual((await sighted.ai.ask('agent', shot)).text, 'gemini fast');
  assert.strictEqual((await sighted.ai.ask('chat', { ...CHAT, image: 'AAAA', step: 2 })).text, 'gemini fast');
});

test('an error before any text: Claude Code answers the same request, once', async () => {
  const s = setup({ fast: { gemini: () => { throw new BuddyError('network', 'down'); } } });
  const out = await s.ai.ask('chat', CHAT);
  assert.strictEqual(out.text, 'Claude answer');
  assert.deepStrictEqual([s.calls.length, s.runs.length], [1, 1]);
  // Claude Code failing too is the request's failure: it is not tried again.
  const both = setup({ fast: { gemini: () => { throw new BuddyError('network', 'down'); } }, claudeAnswer: new BuddyError('claude_limit', 'limit') });
  await assert.rejects(both.ai.ask('chat', CHAT), { code: 'claude_limit' });
  assert.deepStrictEqual([both.calls.length, both.runs.length], [1, 1]);
});

test('no first text in time: the quick request is dropped and Claude Code answers', async () => {
  const s = setup({ fast: { gemini: hang }, fastFirstTokenMs: 30 });
  const t = Date.now();
  const out = await s.ai.ask('chat', CHAT);
  assert.strictEqual(out.text, 'Claude answer');
  assert.ok(Date.now() - t < 1000);
  assert.strictEqual(s.calls[0].signal.aborted, true);
});

test('an error after text has been handed over is the request\'s: no second answer starts', async () => {
  const s = setup({ fast: { gemini: (opts) => { opts.onText('{"step"'); throw new BuddyError('network', 'cut'); } } });
  await assert.rejects(s.ai.ask('agent', { goal: 'x', log: [], step: 1, maxSteps: 5, jobId: 'a'.repeat(16), platform: 'mac', format: 2, coords: 'grid', screen: 'S' }, { onText: () => {} }), { code: 'network' });
  assert.strictEqual(s.runs.length, 0);
});

test('the caller stopping the request is not a failure to fall back from', async () => {
  const stop = new AbortController();
  const s = setup({ fast: { gemini: hang } });
  const p = s.ai.ask('chat', CHAT, { signal: stop.signal });
  setTimeout(() => stop.abort(), 10);
  await assert.rejects(p);
  assert.strictEqual(s.runs.length, 0);
});

test('one log line a request: the route and the first text\'s time, never the words', async () => {
  const s = setup();
  await s.ai.ask('chat', { message: 'my secret words' });
  assert.strictEqual(s.logs.length, 1);
  assert.match(s.logs[0], /^\[buddy\] ai: action=chat route=gemini-fast firstTokenMs=\d+ totalMs=\d+$/);
  assert.ok(!/secret|fast/.test(s.logs[0].replace('route=gemini-fast', '')));
  const claude = setup({ fastBrain: 'off' });
  await claude.ai.ask('chat', CHAT, { onText: () => {} });
  assert.match(claude.logs[0], /^\[buddy\] ai: action=chat route=claude-code firstTokenMs=\d+ totalMs=\d+$/);
  const slowOne = setup({ fast: { gemini: hang }, fastFirstTokenMs: 20 });
  await slowOne.ai.ask('chat', CHAT);
  assert.deepStrictEqual(slowOne.logs.map((l) => /route=([^ ]+)/.exec(l)[1]), ['gemini-fast-failed(slow)', 'claude-code']);
  const fell = setup({ fast: { gemini: () => { throw new BuddyError('network', 'down'); } } });
  await fell.ai.ask('chat', CHAT);
  assert.deepStrictEqual(fell.logs.map((l) => /route=([^ ]+)/.exec(l)[1]), ['gemini-fast-failed(network)', 'claude-code']);
});

test('a job picks the quick AI once, up front: Gemini, ok rank, grid clicks; off: Claude Code', async () => {
  const s = setup({ models: { gemini: 'gemini-flash-latest' } });
  assert.deepStrictEqual(await s.ai.brainInfo(), { route: 'own', provider: 'gemini', model: 'gemini-flash-latest', label: 'gemini', rank: 'ok', vision: true });
  const off = setup({ fastBrain: 'off' });
  const info = await off.ai.brainInfo();
  assert.deepStrictEqual([info.route, info.provider, info.model, info.rank], ['claude-code', 'claude-code', 'opus', 'hard']);
});

test('the waiting Claude Code process is not started for a chat the quick AI answers', async () => {
  const warmed = [];
  const s = setup();
  const ai = createAi({
    store: { get: (k) => ({ provider: 'claude-code', models: {} })[k] },
    secrets: { get: () => 'k', has: (p) => p === 'gemini' },
    providers: { getProvider: () => ({ fallbackModels: ['m'], isVisionModel: () => true }) },
    account: { isSignedIn: () => true }, cloud: { settings: async () => FREE_OFF },
    find: { status: async () => CLAUDE_IN }, run: { warm: (o) => warmed.push(o), runPrompt: async () => ({ text: '' }) },
  });
  ai.warm();
  assert.strictEqual(warmed.length, 0);
  s.ai.warm();
});

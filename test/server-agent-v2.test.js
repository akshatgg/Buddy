'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { config, ask, handle } = require('../web/lib/handlers');
const { SYSTEM_AGENT } = require('../web/shared/agent/prompt');
const { fakeDb } = require('./helpers/fake-db');

const NOW = new Date('2026-10-07T06:30:00Z');
const USER = { uid: 'u1', email: 'rahul@gmail.com', name: 'Rahul', emailVerified: true };
const AGENT = { action: 'agent', goal: 'Dark mode on', screen: 'App: Finder', step: 1, maxSteps: 30, jobId: 'job-12345678', platform: 'mac' };
const freeOn = (provider, model) => ({ enabled: true, provider, model, limitMode: 'daily', dailyRequests: 30 });

function setup(stored) {
  const completes = [];
  const provider = {
    isVisionModel: () => true,
    async complete(opts) { completes.push(opts); return { text: '{"action":{"type":"look"}}', model: opts.model, usage: { inputTokens: 1, outputTokens: 1 } }; },
  };
  const deps = {
    async verifyToken() { return USER; },
    db: fakeDb({ config: stored }),
    providers: { getProvider: () => provider },
    adminKeys: { anthropic: 'k', gemini: 'k' },
    adminEmail: 'admin@example.com',
    now: () => NOW,
  };
  const run = (handler, method, body) => handle(handler, { method, headers: { authorization: 'Bearer t' }, body }, deps);
  return { completes, run };
}

test('format 2 builds the version 2 prompt with 800 tokens; no format builds the old one with 600', async () => {
  const s = setup(freeOn('anthropic', 'claude-sonnet-5-5'));
  await s.run(ask, 'POST', AGENT);
  assert.strictEqual(s.completes[0].maxTokens, 600);
  assert.strictEqual(s.completes[0].system, SYSTEM_AGENT('mac'));
  await s.run(ask, 'POST', { ...AGENT, step: 2, format: 2 });
  assert.strictEqual(s.completes[1].maxTokens, 800);
  assert.strictEqual(s.completes[1].system, SYSTEM_AGENT('mac', { format: 2 }));
  assert.match(s.completes[1].system, /1 to 5 lines/);
});

test('coords grid reaches the prompt', async () => {
  const s = setup(freeOn('gemini', 'gemini-pro-latest'));
  await s.run(ask, 'POST', { ...AGENT, format: 2, coords: 'grid' });
  assert.match(s.completes[0].system, /0-1000 grid/);
});

test('config says agentGrid only when the free AI is Gemini', async () => {
  const gemini = (await setup(freeOn('gemini', 'gemini-pro-latest')).run(config, 'GET')).body;
  assert.strictEqual(gemini.agentGrid, true);
  const claude = (await setup(freeOn('anthropic', 'claude-sonnet-5-5')).run(config, 'GET')).body;
  assert.ok(!('agentGrid' in claude));
});

'use strict';

/**
 * How fast Buddy answers, by route: five typical spoken requests go through the real chat path (src/main/ai.js, the
 * same prompt actions.js sends), and one step of a screen job (a fixed screenshot, tools/fixtures/screen.jpg; nothing is
 * clicked), on three routes: Gemini flash with the least thinking, Gemini flash-lite, and Claude Code. The first text's
 * time and the whole answer's time are printed. It reads the owner's settings and keys through
 * the app's own code (store.js, secrets.js with Electron's safeStorage); nothing is written, and no key and none of the
 * words are printed. Needs Electron (the keys are decrypted by it):
 *
 *   npx electron tools/measure-ai.js            (BUDDY_DATA=<folder> for another settings folder; RUNS=3 for more rounds, SHOT=<jpeg> for another screenshot)
 */

const { app, safeStorage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setName('Buddy'); // the keychain item the keys were encrypted with is named after the app
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'buddy-measure-'))); // Electron's own scratch files: never the app's folder
app.dock?.hide?.();

const { createStore } = require('../src/main/store');
const { createSecrets } = require('../src/main/secrets');
const { createAi } = require('../src/main/ai');
const { createFind } = require('../src/main/claude/find');

const DATA = process.env.BUDDY_DATA || path.join(os.homedir(), 'Library', 'Application Support', 'Buddy');
const RUNS = Math.max(1, Number(process.env.RUNS) || 1);
// Typical things said to Buddy: a time, a fact, small talk in Hinglish, a joke, and a job for the screen.
const REQUESTS = [
  'what time is it',
  'who is the prime minister of India',
  'kaise ho',
  'tell me a joke',
  'open notes and write a shopping list',
];

const SHOT = fs.readFileSync(process.env.SHOT || path.join(__dirname, 'fixtures', 'screen.jpg')).toString('base64');
const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function main() {
  const store = createStore({ file: path.join(DATA, 'settings.json') }); // read only: nothing here calls set()
  const secrets = createSecrets({ file: path.join(DATA, 'keys.json'), safeStorage });
  const have = ['gemini', 'anthropic', 'openai'].filter((id) => secrets.has(id));
  console.log(`settings: provider=${store.get('provider')} models=${JSON.stringify(store.get('models'))} fastBrain=${store.get('fastBrain')} keys=[${have.join(',')}]`);
  if (store.get('provider') !== 'claude-code' || !have.length) console.log('(the owner is not on Claude Code with a quick key: the two routes below will be alike)');

  const find = createFind();
  const status = await find.status();
  if (!status.loggedIn) console.log('Claude Code is not signed in here: its rows will fail.');

  // Gemini flash (the quick route: the least thinking it takes), Gemini flash-lite, Claude Code (Fast answers off).
  const ROUTES = [
    ['flash-min', 'auto', 'gemini-flash-latest'],
    ['flash-lite', 'auto', 'gemini-flash-lite-latest'],
    ['claude-code', 'off', null],
  ].filter(([name]) => name === 'claude-code' || secrets.has('gemini'));
  const routes = {};
  for (const [name, fastBrain, geminiModel] of ROUTES) {
    const lines = [];
    const models = { ...(store.get('models') || {}), ...(geminiModel ? { gemini: geminiModel } : {}) };
    const settings = { get: (key) => (key === 'provider' ? 'claude-code' : key === 'fastBrain' ? fastBrain : key === 'models' ? models : store.get(key)) };
    routes[name] = {
      lines,
      ai: createAi({
        store: settings, secrets, find, dataDir: app.getPath('userData'),
        account: { isSignedIn: () => true }, cloud: { settings: async () => null },
        log: (line) => lines.push(line),
      }),
    };
  }

  const rows = [];
  for (let round = 0; round < RUNS; round += 1) {
    for (const message of REQUESTS) {
      for (const [name, { ai, lines }] of Object.entries(routes)) {
        const input = {
          message, history: [], facts: [], appName: 'Notes', userName: '', canOpen: true, canCall: true, canMessage: true, canDo: true, step: 1,
        };
        const started = Date.now();
        let first = null;
        let kind = '-';
        let failure = '';
        const before = lines.length;
        try {
          const out = await ai.ask('chat', input, { signal: AbortSignal.timeout(60_000), onText: () => { if (first === null) first = Date.now() - started; } });
          kind = out.chat?.kind || '-';
        } catch (err) {
          failure = err?.code || 'error';
        }
        const route = (lines.slice(before).map((l) => /route=(\S+)/.exec(l)?.[1]).filter(Boolean)).join(' > ');
        rows.push({ n: REQUESTS.indexOf(message) + 1, name, first, total: Date.now() - started, kind, route, failure });
      }
    }
  }

  // One step of a screen job (the computer agent: a short list of what is on screen and a fixed screenshot, nothing is clicked), on each route.
  for (let round = 0; round < RUNS; round += 1) {
    for (const [name, { ai, lines }] of Object.entries(routes)) {
      const coords = name === 'claude-code' ? 'pixels' : 'grid';
      const input = {
        image: SHOT, imageSize: { width: 1440, height: 900 },
        goal: 'Open Notes and write a shopping list.', log: [], step: 1, maxSteps: 20, jobId: 'measure0123456789', platform: 'mac', format: 2, coords,
        screen: 'App: Finder\nWindow: Desktop\nElements:\n[1] button "Close" @10,10\n[2] menu item "File" @60,10\n[3] menu item "Edit" @100,10',
      };
      const started = Date.now();
      let first = null;
      let failure = '';
      const before = lines.length;
      try {
        await ai.ask('agent', input, { signal: AbortSignal.timeout(60_000), onText: () => { if (first === null) first = Date.now() - started; } });
      } catch (err) {
        failure = err?.code || 'error';
      }
      const route = (lines.slice(before).map((l) => /route=(\S+)/.exec(l)?.[1]).filter(Boolean)).join(' > ');
      rows.push({ n: 'agent', name, first, total: Date.now() - started, kind: 'step', route, failure });
    }
  }

  console.log('\nrequest  route         answered by              first-token ms  total ms  kind');
  for (const r of rows) {
    console.log(`${String(r.n).padEnd(8)} ${r.name.padEnd(13)} ${(r.route || '-').padEnd(34)} ${String(r.first ?? '-').padStart(14)}  ${String(r.total).padStart(8)}  ${r.failure ? `failed (${r.failure})` : r.kind}`);
  }
  for (const name of Object.keys(routes)) {
    const mine = rows.filter((r) => r.name === name && !r.failure && r.n !== 'agent');
    if (!mine.length) continue;
    const firsts = mine.map((r) => r.first).filter((v) => v !== null);
    console.log(`median ${name.padEnd(12)} chat first-token ${firsts.length ? median(firsts) : '-'} ms, total ${median(mine.map((r) => r.total))} ms (${mine.length} ok, ${mine.filter((r) => r.route.includes('failed')).length} fell back)`);
  }
  for (const name of Object.keys(routes)) {
    const steps = rows.filter((r) => r.name === name && r.n === 'agent' && !r.failure);
    if (steps.length) console.log(`median ${name.padEnd(12)} agent step first-token ${median(steps.map((r) => r.first ?? r.total))} ms, total ${median(steps.map((r) => r.total))} ms (${steps.length} ok, ${steps.filter((r) => r.route.includes('failed')).length} fell back)`);
  }
}

app.whenReady().then(main).catch((err) => { console.error('measure failed:', err?.code || err?.message); process.exitCode = 1; }).finally(() => app.quit());

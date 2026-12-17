'use strict';

/**
 * Scripted agent jobs (docs/superpowers/specs/2026-12-18-all-platforms-design.md §4.5). Each case is plain data: what the
 * AI says on each turn, what the screen is, what each act answers and what the person answers. `runScript` runs the real
 * loop (shared/agent/loop.js, version 2, the phone's abilities) against fakes made from that data and records what
 * happened. The Android app's `AgentLoopTest` replays the same data with its own fakes and must record the same.
 * tools/sync-android-shared.js writes the cases with their recordings to android/.../agent-cases.json.
 *
 * The fakes (a Kotlin test builds the same):
 *  - observation k is served while k acts have been done (one that failed counts; one the risk check refused does not),
 *    and the last one repeats. `screenshot: true` adds `screen` (the case's `picture`).
 *  - an act is first judged by `riskOf` for the case's platform (never: refused; ask: needs the exact question approved);
 *    then act k answers `acts[k]` (default `{ ok: true }`).
 *  - `brain[n]` is the reply of turn n: a string; an object (sent as JSON); `{ chunks: [...] }` (a streamed reply); or
 *    `{ fail: 'network' }` (the AI call fails with that code). After the last one the AI says it is stuck.
 *  - `gate`: `ask` ('yes' / 'no'; none left: no), `askUser` (text; none left: null), `handover` (true / false; none left: false).
 *  - `pauseAfterAct: n`: the person takes over once the nth act is done.
 *  - the clock is a counter, so no case depends on time.
 */

const { createAgentJob } = require('../shared/agent/loop');
const { riskOf } = require('../shared/agent/safety');
const { ABILITIES } = require('../shared/agent/actions');

const DEFAULT_LIMITS = { maxSteps: 10, maxMs: 600_000, maxShots: 5 };
const DEFAULT_PICTURE = { width: 1080, height: 2400, origin: { x: 0, y: 0 }, pointsPerPixel: 1 };

const el = (id, role, name, extra = {}) => ({ id, role, name, depth: 0, ...extra });
const say = (text, action, extra = {}) => ({ say: text, action, ...extra });
const lines = (...steps) => steps.map((s) => JSON.stringify(s)).join('\n');
const done = (summary = 'Done.') => say('', { type: 'done', summary });

const SETTINGS_APP = { name: 'Settings', id: 'com.android.settings' };
// Five named controls: a tree good enough that no screenshot is taken unless the AI asks for one.
const SETTINGS = {
  app: SETTINGS_APP, title: 'Settings', focused: null,
  elements: [el('e1', 'searchfield', 'Search settings'), el('e2', 'button', 'Display'), el('e3', 'button', 'Sound'), el('e4', 'button', 'Battery'), el('e5', 'button', 'Network'), el('e6', 'text', 'Settings')],
};
// A plain page in a browser: nothing on it is a setting, a payment or a message.
const PAGE = {
  app: { name: 'Chrome', id: 'com.android.chrome' }, title: 'Search', focused: null,
  elements: [el('e1', 'searchfield', 'Search'), el('e2', 'button', 'Images'), el('e3', 'button', 'Videos'), el('e4', 'button', 'News'), el('e5', 'button', 'Maps'), el('e6', 'text', 'Results')],
};
const DISPLAY = {
  app: SETTINGS_APP, title: 'Display', focused: null,
  elements: [el('e1', 'switch', 'Dark mode', { state: 'off' }), el('e2', 'switch', 'Adaptive brightness', { state: 'on' }), el('e3', 'button', 'Font size'), el('e4', 'button', 'Screen timeout'), el('e5', 'button', 'Back'), el('e6', 'text', 'Display')],
};
const HOME = {
  app: { name: 'Launcher', id: 'com.google.android.apps.nexuslauncher' }, title: 'Home', focused: null,
  elements: [el('e1', 'button', 'Phone'), el('e2', 'button', 'Messages'), el('e3', 'button', 'Chrome'), el('e4', 'button', 'Camera'), el('e5', 'button', 'WhatsApp'), el('e6', 'text', 'Home')],
};
const ACCOUNT = {
  app: SETTINGS_APP, title: 'Account', focused: null,
  elements: [el('e1', 'button', 'Sign out'), el('e2', 'button', 'Delete account'), el('e3', 'button', 'Back'), el('e4', 'button', 'Help'), el('e5', 'text', 'Account'), el('e6', 'text', 'Signed in')],
};
// A thin tree (fewer than five named controls): the loop takes a screenshot of it.
const CANVAS = { app: { name: 'Maps', id: 'com.google.android.apps.maps' }, title: 'Map', focused: null, elements: [el('e1', 'button', 'Search')] };
const PAYTM = {
  app: { name: 'Paytm', id: 'net.one97.paytm' }, title: 'Paytm', focused: null,
  elements: [el('e1', 'button', 'Scan'), el('e2', 'button', 'Pay'), el('e3', 'button', 'History'), el('e4', 'button', 'Balance'), el('e5', 'text', 'Welcome'), el('e6', 'text', 'Home')],
};
const BITWARDEN = { app: { name: 'Bitwarden', id: 'com.x8bit.bitwarden' }, title: 'Vault', focused: null, elements: [el('e1', 'button', 'Unlock')] };

const SCRIPTS = [
  {
    name: 'a reply of three steps is acted in order on the screen the AI saw, and one AI call serves them',
    goal: 'Search for dark theme',
    observations: [PAGE],
    brain: [lines(say('Typing…', { type: 'type', text: 'dark', id: 'e1' }), say('Opening…', { type: 'click', id: 'e2' }), say('', { type: 'scroll', dir: 'down' })), lines(done('Searched.'))],
  },
  {
    name: 'open_app ends the batch: the steps after it are dropped and said once',
    observations: [PAGE, HOME],
    brain: [lines(say('Opening WhatsApp…', { type: 'open_app', name: 'WhatsApp' }), say('', { type: 'click', id: 'e2' }), say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'the global actions end the batch too',
    observations: [PAGE, HOME],
    brain: [lines(say('Going back…', { type: 'back' }), say('', { type: 'scroll', dir: 'down' })), lines(say('Home…', { type: 'home' }), say('', { type: 'scroll', dir: 'up' })), lines(done())],
  },
  {
    name: 'a stale element ends the batch and the AI is told to read the new screen',
    observations: [PAGE, PAGE],
    acts: [{ ok: false, code: 'stale_id', note: 'the element moved' }],
    brain: [lines(say('', { type: 'click', id: 'e2' }), say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'an element that is not on the screen fails without acting',
    observations: [PAGE],
    brain: [lines(say('', { type: 'click', id: 'e99' }), say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'no change twice on the same element: the first is told, the second fails, and the AI gets a fresh picture',
    observations: [PAGE],
    acts: [{ ok: true, changed: false }, { ok: true, changed: false }],
    brain: [lines(say('Tapping…', { type: 'click', id: 'e2' })), lines(say('Tapping again…', { type: 'click', id: 'e2' })), lines(done('Opened.'))],
  },
  {
    name: 'done right after a step that changed nothing is refused once',
    observations: [PAGE],
    acts: [{ ok: true, changed: false }],
    brain: [lines(say('Tapping…', { type: 'click', id: 'e2' })), lines(done('Opened.')), lines(done('Opened.'))],
  },
  {
    name: 'done first ends the job; done after acts is looked at first',
    observations: [PAGE],
    brain: [lines(done('Nothing to do.'))],
  },
  {
    name: 'done in the same reply as acts is not believed until the screen is seen',
    observations: [PAGE],
    brain: [lines(say('Scrolling…', { type: 'scroll', dir: 'down' }), done('Scrolled.')), lines(done('Scrolled.'))],
  },
  {
    name: 'a risky step is asked about, and a yes lets it run',
    observations: [ACCOUNT, ACCOUNT],
    gate: { ask: ['yes'] },
    brain: [lines(say('Deleting…', { type: 'click', id: 'e2' }), say('', { type: 'scroll', dir: 'down' })), lines(done('Deleted.'))],
  },
  {
    name: 'a risky step the person says no to is not done, and the AI is told',
    observations: [ACCOUNT],
    gate: { ask: ['no'] },
    brain: [lines(say('Deleting…', { type: 'click', id: 'e2' })), lines(say('', { type: 'stuck', reason: 'The person said no.' }))],
  },
  {
    name: 'the AI calling a step risky makes a safe one ask',
    observations: [PAGE, PAGE],
    gate: { ask: ['yes'] },
    brain: [lines(say('Opening…', { type: 'click', id: 'e2' }, { risky: true }), say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'a long press on a risky name asks like a click',
    observations: [ACCOUNT, ACCOUNT],
    gate: { ask: ['yes'] },
    brain: [lines(say('Holding…', { type: 'long_press', id: 'e2' })), lines(done())],
  },
  {
    name: 'any other change in Settings asks',
    observations: [SETTINGS, DISPLAY],
    gate: { ask: ['yes'] },
    brain: [lines(say('Opening Display…', { type: 'click', id: 'e2' })), lines(done())],
  },
  {
    name: 'a pay app asks for every tap',
    observations: [PAYTM, PAYTM],
    gate: { ask: ['yes'] },
    brain: [lines(say('Tapping…', { type: 'click', id: 'e3' }), say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'a bad line in the middle ends the batch there, and the AI is told what was wrong',
    observations: [PAGE],
    brain: [`${JSON.stringify(say('', { type: 'scroll', dir: 'down' }))}\n${JSON.stringify(say('', { type: 'run', command: 'ls' }))}\n${JSON.stringify(say('', { type: 'scroll', dir: 'up' }))}`, lines(done())],
  },
  {
    name: 'a reply with nothing usable twice in a row ends the job',
    observations: [PAGE],
    brain: ['I think I should open Settings.', 'Let me try again.'],
  },
  {
    name: 'fences, a list marker and a thinking span in front of the steps are read past',
    observations: [PAGE],
    brain: [`<think>I need to scroll.</think>\n\`\`\`json\n${JSON.stringify(say('Scrolling…', { type: 'scroll', dir: 'down' }))}\n\`\`\`\n- ${JSON.stringify(say('', { type: 'scroll', dir: 'up' }))}`, lines(done())],
  },
  {
    name: 'more than five steps: the sixth is dropped',
    observations: [PAGE],
    brain: [lines(...['down', 'up', 'down', 'up', 'down', 'up'].map((dir) => say('', { type: 'scroll', dir }))), lines(done())],
  },
  {
    name: 'the step limit ends the job and says how far it got',
    limits: { maxSteps: 2, maxMs: 600_000, maxShots: 5 },
    observations: [PAGE],
    brain: [lines(say('Looking around…', { type: 'scroll', dir: 'down' })), lines(say('Looking more…', { type: 'scroll', dir: 'up' })), lines(say('', { type: 'scroll', dir: 'down' }))],
  },
  {
    name: 'the act limit ends the job in the middle of a reply',
    limits: { maxSteps: 10, maxMs: 600_000, maxShots: 5, maxActions: 2 },
    observations: [PAGE],
    brain: [lines(...['down', 'up', 'down', 'up'].map((dir) => say(`Scrolling ${dir}…`, { type: 'scroll', dir })))],
  },
  {
    name: 'three steps in a row that fail end the job',
    observations: [PAGE],
    acts: [{ ok: false, note: 'it did not work' }, { ok: false, note: 'it did not work' }, { ok: false, note: 'it did not work' }],
    brain: [lines(say('', { type: 'click', id: 'e2' })), lines(say('', { type: 'click', id: 'e3' })), lines(say('', { type: 'click', id: 'e4' })), lines(done())],
  },
  {
    name: 'the same step on the same screen three times ends the job',
    observations: [PAGE],
    brain: [lines(say('', { type: 'scroll', dir: 'down' })), lines(say('', { type: 'scroll', dir: 'down' })), lines(say('', { type: 'scroll', dir: 'down' })), lines(done())],
  },
  {
    name: 'the person takes over: the job waits, and goes on when told',
    observations: [PAGE],
    pauseAfterAct: 1,
    gate: { handover: [true] },
    brain: [lines(say('Scrolling…', { type: 'scroll', dir: 'down' }), say('', { type: 'scroll', dir: 'up' })), lines(done('Finished.'))],
  },
  {
    name: 'the person takes over and does not go on: the job stops',
    observations: [PAGE],
    pauseAfterAct: 1,
    gate: { handover: [false] },
    brain: [lines(say('Scrolling…', { type: 'scroll', dir: 'down' }), say('', { type: 'scroll', dir: 'up' })), lines(done())],
  },
  {
    name: 'a password app stops the job before the AI sees it',
    observations: [BITWARDEN],
    brain: [lines(done())],
  },
  {
    name: 'a password app that opens in the middle of the job stops it',
    observations: [PAGE, BITWARDEN],
    brain: [lines(say('Opening…', { type: 'open_app', name: 'Bitwarden' })), lines(done())],
  },
  {
    name: 'ask_user and handover wait for the person',
    observations: [PAGE],
    gate: { askUser: ['the second one'], handover: [true] },
    brain: [lines(say('', { type: 'ask_user', question: 'Which network?' })), lines(say('', { type: 'handover', why: 'Please type the Wi-Fi password yourself.' })), lines(done())],
  },
  {
    name: 'a swipe needs a picture: the first try fails, the AI looks, then it swipes',
    observations: [PAGE],
    brain: [lines(say('Swiping…', { type: 'swipe', from: { x: 540, y: 1600 }, to: { x: 540, y: 600 } })), lines(say('Swiping…', { type: 'swipe', from: { x: 540, y: 1600 }, to: { x: 540, y: 600 } })), lines(done())],
  },
  {
    name: 'a thin tree gets a screenshot, and a point outside it is refused',
    observations: [CANVAS],
    brain: [lines(say('', { type: 'click_at', x: 5000, y: 5 })), lines(say('Tapping…', { type: 'click_at', x: 540, y: 1200 }), say('', { type: 'swipe', from: { x: 100, y: 100 }, to: { x: 900, y: 100 } })), lines(done())],
  },
  {
    name: 'a grid AI writes points on 0-1000 and the hands get the picture\'s pixels; an off-grid point is a bad line',
    coords: 'grid',
    observations: [CANVAS],
    brain: [lines(say('', { type: 'click_at', x: 2000, y: 5 })), lines(say('Tapping…', { type: 'click_at', x: 500, y: 500, double: true }), say('', { type: 'swipe', from: { x: 500, y: 800 }, to: { x: 500, y: 300 } })), lines(done())],
  },
  {
    name: 'a streamed reply: the steps are read as the pieces arrive, and a batch ender drops the rest',
    observations: [PAGE, DISPLAY],
    brain: [{ chunks: [`${JSON.stringify(say('Opening…', { type: 'click', id: 'e2' })).slice(0, 30)}`, `${JSON.stringify(say('Opening…', { type: 'click', id: 'e2' })).slice(30)}\n${JSON.stringify(say('', { type: 'open_settings', page: 'sound' }))}\n`, `${JSON.stringify(say('', { type: 'scroll', dir: 'down' }))}\n`] }, lines(done())],
  },
  {
    name: 'a failed AI call ends the job with a fixed line and the error code',
    observations: [PAGE],
    brain: [{ fail: 'network' }],
  },
  {
    name: 'a comfort toggle in Settings is not asked about; the screen changed a lot, so the batch ends and the AI looks again',
    observations: [DISPLAY, SETTINGS],
    brain: [lines(say('Turning it on…', { type: 'toggle', id: 'e1', on: true }), say('', { type: 'scroll', dir: 'down' })), lines(done('Dark mode is on.'))],
  },
].map((c) => ({ goal: 'Turn on dark mode', platform: 'android', vision: true, coords: 'pixels', limits: DEFAULT_LIMITS, picture: DEFAULT_PICTURE, acts: [], gate: {}, ...c }));

const treeQuality = (elements) => (elements.filter((e) => e.name).length >= 5 ? 'good' : elements.length ? 'poor' : 'none');

/** Runs one case with the real loop and fakes made from its data; answers what happened (no timings). */
async function runScript(script) {
  const { goal, platform, vision, coords, limits, picture, observations, acts: actAnswers, brain: replies, gate: gateAnswers } = script;
  let acted = 0; // acts done: the screen served is observation[acted]
  let performed = 0;
  let job = null;
  const recorded = { acted: [], asked: [], userAsked: [], handovers: [], shown: [], turns: [] };
  const ask = [...(gateAnswers.ask || [])];
  const askUser = [...(gateAnswers.askUser || [])];
  const handover = [...(gateAnswers.handover || [])];
  const queue = [...replies];

  const hands = {
    async observe({ screenshot = false } = {}) {
      const o = observations[Math.min(acted, observations.length - 1)];
      return {
        app: o.app, window: { title: o.title }, focused: o.focused || null, secureFocused: o.secureFocused === true, elements: o.elements,
        treeQuality: treeQuality(o.elements), dialog: o.dialog || '', ...(screenshot ? { screen: { image: 'IMG', ...picture } } : {}),
      };
    },
    async canonical(action) { return action; },
    async riskContext(action, observation, { risky = false } = {}) {
      const e = action.id ? (observation.elements || []).find((x) => x.id === action.id) : null;
      return {
        platform, app: observation.app, title: observation.window?.title || '', target: e ? { role: e.role, name: e.name || '' } : null,
        dialog: observation.dialog || '', secure: observation.secureFocused === true, risky: risky === true, exists: false,
      };
    },
    async act(action, observation, options = {}) {
      const r = riskOf(await this.canonical(action), await this.riskContext(action, observation, options));
      if (r.risk === 'never') return { ok: false, code: 'refused', note: `I won't do that: ${r.reason}.` };
      if (r.risk === 'ask' && options.approved !== r.question) return { ok: false, code: 'needs_approval', note: 'I need a yes first.', question: r.question };
      recorded.acted.push(action);
      const answer = actAnswers[performed] || { ok: true };
      performed += 1;
      acted += 1;
      if (script.pauseAfterAct === performed) job.pause();
      return answer;
    },
  };

  const brain = {
    async step(input, { signal, onText } = {}) {
      recorded.turns.push({
        step: input.step, log: input.log, note: input.note, lastOutput: input.lastOutput, shot: Boolean(input.observation.screen),
        ...(input.format ? { format: input.format } : {}), ...(input.coords ? { coords: input.coords } : {}),
      });
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
      const next = queue.length ? queue.shift() : say('', { type: 'stuck', reason: 'No more replies.' });
      if (typeof next === 'object' && next.fail) throw Object.assign(new Error('the AI call failed'), { code: next.fail });
      if (typeof next === 'object' && next.chunks) {
        for (const chunk of next.chunks) onText?.(chunk);
        return next.chunks.join('');
      }
      return typeof next === 'string' ? next : JSON.stringify(next);
    },
  };

  const gate = {
    async ask(question) { recorded.asked.push(question); return ask.length ? ask.shift() : 'no'; },
    async askUser(question) { recorded.userAsked.push(question); return askUser.length ? askUser.shift() : null; },
    async handover(text, options = {}) { recorded.handovers.push({ text, tookOver: options.tookOver === true }); return handover.length ? handover.shift() : false; },
  };

  let tick = 0;
  const counter = () => { tick += 1; return tick; };
  job = createAgentJob({
    goal, brain, hands, gate, show: (e) => recorded.shown.push(e), limits, vision, abilities: ABILITIES.android, format: 2, coords, now: counter, clock: counter, sleep: async () => {},
  });
  const result = await job.run();
  return {
    turns: recorded.turns, acted: recorded.acted, asked: recorded.asked, userAsked: recorded.userAsked, handovers: recorded.handovers, shown: recorded.shown,
    steps: result.steps, end: result.end, line: result.line,
  };
}

/** Every case with what the loop did with it, as JSON data. */
async function recordScripts() {
  const out = [];
  for (const script of SCRIPTS) out.push({ ...script, expect: JSON.parse(JSON.stringify(await runScript(script))) });
  return out;
}

module.exports = { SCRIPTS, runScript, recordScripts, DEFAULT_LIMITS, DEFAULT_PICTURE };

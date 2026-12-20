'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createAgentRunner, RUNNER_WAITS } = require('../src/main/agent/runner');
const { el, fakeHands } = require('./helpers/agent-fakes');

const SCREEN = { files: { elements: [el('e1', 'row', 'a.pdf'), el('e2', 'row', 'b'), el('e3', 'row', 'c'), el('e4', 'row', 'd'), el('e5', 'row', 'e')] } };
const TRASH = { say: '', action: { type: 'files', op: 'trash', path: '/a/a.pdf' } };
const DONE = { say: '', action: { type: 'done', summary: 'ok' } };
const lastToken = (s) => s.log.filter((l) => l[0] === 'speech').pop()[3];
const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((r) => { setImmediate(r); }); };

function setup({
  replies = [], info = { route: 'own', provider: 'anthropic', model: 'claude-sonnet-5-5', label: 'Claude', rank: 'best', vision: true },
  settings = { agentOn: true, agentAgreed: true }, perms = { accessibility: true, screenRecording: true }, heard = [], talk = true,
  locked = false, lock = null, waits = null, onAsk = () => {}, myVoice = null, hearSilent = 0, onPerms = () => {}, listened = [], failWatchOn = 0,
  extra = {}, askOpts = [],
} = {}) {
  const log = [];
  let tokens = 0;
  const store = { get: (k) => settings[k], set: (patch) => { Object.assign(settings, patch); log.push(['store', patch]); } };
  const hands = fakeHands({ screens: SCREEN, start: 'files' });
  const queue = [...replies];
  const ai = {
    brainInfo: async () => { log.push(['brainInfo']); return info; },
    ask: async (action, input, opts = {}) => {
      log.push(['signal', opts.signal instanceof AbortSignal]);
      log.push(['ask', action, { step: input.step, jobId: input.jobId, platform: input.platform, screen: input.screen.split('\n')[0] }]);
      onAsk(input);
      askOpts.push(opts);
      const next = queue.shift() || { say: '', action: { type: 'stuck', reason: 'none' } };
      return { text: JSON.stringify(next), model: 'm' };
    },
  };
  let watchOns = 0;
  const helper = Object.assign(new (require('node:events').EventEmitter)(), { call: async (cmd, args) => { log.push(['helper', cmd, args]); if (cmd === 'permissions') onPerms(); if (cmd === 'watchStop' && args.on) { watchOns += 1; if (failWatchOn && watchOns >= failWatchOn) throw new Error('down'); } return cmd === 'permissions' ? perms : { ok: true }; } });
  const talkBack = talk ? {
    say: async (t) => { log.push(['say', t]); },
    hear: async (verb, opts = {}) => {
      log.push(['hear', verb]);
      if (opts.silence) { if (hearSilent > 0) { hearSilent -= 1; return null; } return heard.length ? heard.shift() : null; }
      return heard.length ? heard.shift() : 'no';
    },
    listen: async () => (listened.length ? listened.shift() : null),
    stop: () => log.push(['stopVoice']),
  } : null;
  const ui = { speech: (t, b, token) => log.push(['speech', t, b, token]), mood: (m) => log.push(['mood', m]) };
  const runner = createAgentRunner({
    ai, hands, helper, talkBack, ui, store,
    lock: lock || { locked: () => locked, onLocked: () => () => {} },
    memory: { facts: () => [] }, userName: () => 'Akshat', randomId: () => 'job-12345678', newToken: () => { tokens += 1; return `tok-${tokens}`; }, myVoice,
    ...(waits ? { waits: { ...RUNNER_WAITS, ...waits } } : {}),
    ...extra,
  });
  return { runner, log, hands, settings, helper };
}

test('a job runs: thinking face, Esc watch on and off, each step shown with Stop, the AI asked with the job id', async () => {
  const s = setup({ replies: [{ say: 'Looking…', action: { type: 'scroll', dir: 'down' } }, { say: '', action: { type: 'done', summary: 'All done.' } }] });
  const r = await s.runner.start({ goal: 'Scroll down', spoken: false });
  assert.deepStrictEqual([r.end, r.line], ['done', 'All done.']);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'helper').map((l) => [l[1], l[2]]), [['permissions', undefined], ['watchStop', { on: true }], ['watchStop', { on: false }]]);
  assert.ok(s.log.some((l) => l[0] === 'mood' && l[1] === 'thinking'));
  assert.ok(s.log.some((l) => l[0] === 'speech' && l[1] === 'Looking…' && l[2].join() === 'stop'));
  assert.deepStrictEqual(s.log.find((l) => l[0] === 'ask')[2], { step: 1, jobId: 'job-12345678', platform: 'mac', screen: 'App: Finder' });
  assert.strictEqual(s.runner.running(), false);
});

test('switched off: no job; no Accessibility: an error with the Settings code', async () => {
  const off = setup({ settings: { agentOn: false, agentAgreed: true } });
  assert.deepStrictEqual(await off.runner.start({ goal: 'x' }), { end: 'off', line: 'Using your Mac is off. Turn it on in Settings → Permissions.', steps: [] });
  await assert.rejects(setup({ perms: { accessibility: false, screenRecording: false } }).runner.start({ goal: 'x' }), { code: 'no_accessibility' });
});

test('the first job asks once, heard with the "do" words; yes is remembered; no declines', async () => {
  const yes = setup({ settings: { agentOn: true, agentAgreed: false }, heard: ['yes'], replies: [DONE] });
  await yes.runner.start({ goal: 'x', spoken: true });
  assert.strictEqual(yes.settings.agentAgreed, true);
  assert.match(yes.log.find((l) => l[0] === 'say')[1], /I will click and type in your apps for you/);
  assert.deepStrictEqual(yes.log.filter((l) => l[0] === 'hear').map((l) => l[1]), ['do']);
  const no = setup({ settings: { agentOn: true, agentAgreed: false }, heard: ['no'] });
  assert.strictEqual((await no.runner.start({ goal: 'x', spoken: true })).end, 'declined');
});

test('a weak AI is warned about first; a weak free AI with no other way cannot run jobs', async () => {
  const weak = setup({ info: { route: 'own', provider: 'groq', model: 'llama', label: 'Groq', rank: 'weak', vision: true }, heard: ['no'] });
  assert.strictEqual((await weak.runner.start({ goal: 'x', spoken: true })).end, 'declined');
  assert.match(weak.log.find((l) => l[0] === 'say')[1], /^Your AI is Groq\./);
  await assert.rejects(setup({ info: { route: 'free', rank: 'weak', label: "Buddy's free AI", vision: true } }).runner.start({ goal: 'x' }), { code: 'free_no_agent' });
});

test('a risky step is asked in the bubble with Yes / No; a press of Yes acts', async () => {
  const s = setup({ replies: [{ ...TRASH, say: 'Deleting…' }, { say: '', action: { type: 'done', summary: 'Gone.' } }] });
  const running = s.runner.start({ goal: 'delete a.pdf', spoken: false });
  await settle();
  assert.ok(s.log.some((l) => l[0] === 'speech' && l[1] === 'Move "a.pdf" in a to the Trash?' && l[2].join() === 'yes,no'));
  s.runner.button('yes', lastToken(s));
  const r = await running;
  assert.strictEqual(r.end, 'done');
  assert.deepStrictEqual(s.hands.acts, [{ type: 'files', op: 'trash', path: '/a/a.pdf' }]);
});

test('a spoken job asks out loud and hears the answer with the "do" words', async () => {
  const s = setup({ heard: ['yes'], replies: [TRASH, { say: '', action: { type: 'done', summary: 'Gone.' } }] });
  const r = await s.runner.start({ goal: 'delete a.pdf', spoken: true });
  assert.strictEqual(r.end, 'done');
  assert.ok(s.log.some((l) => l[0] === 'say' && l[1] === 'Move "a.pdf" in a to the Trash?'));
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'hear').map((l) => l[1]), ['do']);
  assert.strictEqual(s.hands.acts.length, 1);
});

test('a typed job: the AI\'s question waits for the answer typed in the chat; a typed yes answers a risky step', async () => {
  const s = setup({ replies: [{ say: '', action: { type: 'ask_user', question: 'Which file?' } }, TRASH, DONE] });
  const running = s.runner.start({ goal: 'delete the file', spoken: false });
  await settle();
  assert.ok(s.log.some((l) => l[0] === 'speech' && l[1] === 'Which file? Click here to type your answer.' && l[2].join() === 'stop'));
  assert.strictEqual(s.runner.reply('the PDF'), true);
  await settle();
  assert.ok(s.log.some((l) => l[0] === 'speech' && l[1] === 'Move "a.pdf" in a to the Trash?'));
  assert.strictEqual(s.runner.reply('haan kar do'), true);
  const r = await running;
  assert.strictEqual(r.end, 'done');
  assert.deepStrictEqual(s.hands.acts, [{ type: 'files', op: 'trash', path: '/a/a.pdf' }]);
  assert.strictEqual(s.runner.reply('hello'), false, 'nothing waits now');
  assert.ok(!s.log.some((l) => l[0] === 'say'), 'a typed job says nothing out loud');
});

test('Stop (button, Esc or voice) ends the job; the question waiting is a no', async () => {
  const s = setup({ replies: [TRASH] });
  const running = s.runner.start({ goal: 'x', spoken: false });
  await settle();
  assert.strictEqual(s.runner.running(), true);
  s.runner.button('stop');
  const r = await running;
  assert.deepStrictEqual([r.end, r.line], ['stopped', 'Stopped.']);
  assert.strictEqual(s.hands.acts.length, 0);
});

test('one job at a time', async () => {
  const s = setup({ replies: [TRASH] });
  const first = s.runner.start({ goal: 'x' });
  await settle();
  await assert.rejects(s.runner.start({ goal: 'y' }), /I'm busy with a job/);
  s.runner.stop('person');
  await first;
});

test('a locked screen at the start: the job stops before it acts', async () => {
  const s = setup({ locked: true, replies: [{ say: '', action: { type: 'scroll', dir: 'down' } }] });
  const r = await s.runner.start({ goal: 'x' });
  assert.deepStrictEqual([r.end, r.line], ['stopped', 'The screen locked, so I stopped.']);
  assert.strictEqual(s.hands.acts.length, 0);
});

test('the screen locking during a job stops it at once; the runner stops listening after', async () => {
  let onLock = null;
  const lock = { locked: () => false, onLocked: (fn) => { onLock = fn; return () => { onLock = null; }; } };
  const s = setup({ lock, replies: [TRASH] });
  const running = s.runner.start({ goal: 'x' });
  await settle();
  onLock(); // powerMonitor 'lock-screen' while the question waits
  const r = await running;
  assert.deepStrictEqual([r.end, r.line], ['stopped', 'The screen locked, so I stopped.']);
  assert.strictEqual(s.hands.acts.length, 0);
  assert.strictEqual(onLock, null);
});

test('took over: ignored while Buddy asks something', async () => {
  const s = setup({ replies: [TRASH, TRASH] });
  const running = s.runner.start({ goal: 'x' });
  await settle();
  s.runner.tookOver(); // a question is open: the person is answering it
  s.runner.button('no', lastToken(s)); // the first question: no; the second one waits
  await settle();
  s.runner.stop('person');
  const r = await running;
  assert.strictEqual(r.end, 'stopped');
  assert.ok(!s.log.some((l) => l[0] === 'speech' && /You took over/.test(l[1])));
});

test('took over: the job waits while the person uses the computer, and carries on by itself once they are still for 3 s', async () => {
  assert.strictEqual(RUNNER_WAITS.stillFor, 3000);
  assert.strictEqual(RUNNER_WAITS.tookOver, 120_000);
  assert.strictEqual(RUNNER_WAITS.handover, 120_000);
  const s = setup({
    waits: { stillFor: 5 },
    onAsk: (input) => { if (input.step === 1) s.runner.tookOver(); },
    replies: [{ say: 'A…', action: { type: 'scroll', dir: 'down' } }, DONE],
  });
  const r = await s.runner.start({ goal: 'x', spoken: true });
  assert.strictEqual(r.end, 'done');
  assert.ok(s.log.some((l) => l[0] === 'speech' && l[1] === "You're using your Mac, so I'm waiting. I'll carry on when you stop." && l[2].join() === 'go-on,stop'));
  assert.ok(!s.log.some((l) => l[0] === 'speech' && /You took over/.test(l[1])), 'nobody is asked to say "go on"');
  assert.ok(!s.log.some((l) => l[0] === 'say' && /using your Mac/.test(l[1])), 'the wait is only shown, never said out loud');
  assert.strictEqual(s.log.filter((l) => l[0] === 'ask').length, 2, 'the next step ran after the person was still');
});

test('took over: each new key or click while it waits starts the 3 s again; still at it after 2 minutes, the job stops', async () => {
  const s = setup({
    waits: { stillFor: 20, tookOver: 60 },
    onAsk: (input) => { if (input.step === 1) s.runner.tookOver(); },
    replies: [{ say: 'A…', action: { type: 'scroll', dir: 'down' } }, DONE],
  });
  const typing = setInterval(() => s.runner.tookOver(), 5); // the person keeps typing
  const r = await s.runner.start({ goal: 'x', spoken: false });
  clearInterval(typing);
  assert.strictEqual(r.end, 'stopped');
  assert.strictEqual(s.log.filter((l) => l[0] === 'ask').length, 1, 'no step ran while they kept using it');
});

test('took over: Go on carries on at once, Stop ends the job', async () => {
  const go = setup({
    waits: { stillFor: 60_000 },
    onAsk: (input) => { if (input.step === 1) go.runner.tookOver(); },
    replies: [{ say: 'A…', action: { type: 'scroll', dir: 'down' } }, DONE],
  });
  const running = go.runner.start({ goal: 'x', spoken: false });
  for (let i = 0; i < 20 && !go.log.some((l) => l[0] === 'speech' && /using your Mac/.test(l[1])); i += 1) await settle();
  go.runner.button('go-on', lastToken(go));
  assert.strictEqual((await running).end, 'done');
  const st = setup({
    waits: { stillFor: 60_000 },
    onAsk: (input) => { if (input.step === 1) st.runner.tookOver(); },
    replies: [{ say: 'A…', action: { type: 'scroll', dir: 'down' } }, DONE],
  });
  const stopping = st.runner.start({ goal: 'x', spoken: false });
  for (let i = 0; i < 20 && !st.log.some((l) => l[0] === 'speech' && /using your Mac/.test(l[1])); i += 1) await settle();
  st.runner.button('stop', lastToken(st));
  assert.strictEqual((await stopping).end, 'stopped');
});

test('no AI route: a plain line for each reason, no job starts', async () => {
  for (const reason of ['signed_out', 'blocked', 'network', 'no_key']) {
    const s = setup({ info: { route: null, reason } });
    await assert.rejects(s.runner.start({ goal: 'x' }), (err) => err.code === reason && err.message.length > 10 && !/undefined/.test(err.message));
    assert.strictEqual(s.runner.running(), false);
    assert.ok(!s.log.some((l) => l[0] === 'ask'));
  }
});

test('the AI is chosen once for the whole job, and each step gets a signal', async () => {
  const s = setup({ replies: [{ say: '', action: { type: 'scroll', dir: 'down' } }, { say: '', action: { type: 'scroll', dir: 'up' } }, DONE] });
  const r = await s.runner.start({ goal: 'x' });
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.log.filter((l) => l[0] === 'brainInfo').length, 1);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'signal').map((l) => l[1]), [true, true, true]);
});

test('button presses and typed words with nothing waiting are dropped', async () => {
  const s = setup({ replies: [DONE] });
  s.runner.button('yes');
  s.runner.button('go-on');
  assert.strictEqual(s.runner.reply('yes'), false);
  const r = await s.runner.start({ goal: 'x' });
  assert.strictEqual(r.end, 'done');
  s.runner.button('yes');
  assert.strictEqual(s.runner.running(), false);
});

test('reassert puts a pending question back after another line took the bubble', async () => {
  const s = setup({ replies: [TRASH] });
  const running = s.runner.start({ goal: 'x', spoken: false });
  await settle();
  const before = s.log.filter((l) => l[0] === 'speech').length;
  s.runner.reassert();
  const last = s.log.filter((l) => l[0] === 'speech').pop();
  assert.strictEqual(s.log.filter((l) => l[0] === 'speech').length, before + 1);
  assert.deepStrictEqual([last[1], last[2].join()], ['Move "a.pdf" in a to the Trash?', 'yes,no']);
  s.runner.stop('person');
  await running;
  const n = s.log.length;
  s.runner.reassert();
  assert.strictEqual(s.log.length, n, 'nothing waits: nothing shown');
});

test('a press with an old or missing token is dropped; the current question\'s token is taken', async () => {
  const s = setup({ replies: [TRASH, TRASH, DONE] });
  const running = s.runner.start({ goal: 'x', spoken: false });
  await settle();
  const first = lastToken(s);
  s.runner.button('yes'); // no token
  s.runner.button('yes', 'tok-other');
  await settle();
  assert.strictEqual(s.hands.acts.length, 0, 'still waiting');
  s.runner.button('no', first);
  await settle();
  const second = lastToken(s);
  assert.notStrictEqual(second, first);
  s.runner.button('yes', first); // the old bubble's press arrives late
  await settle();
  assert.strictEqual(s.hands.acts.length, 0, 'the old press did not answer the new question');
  s.runner.button('yes', second);
  await settle();
  s.runner.stop('person');
  await running;
  assert.strictEqual(s.hands.acts.length, 1);
});

test('reassert shows the same token again', async () => {
  const s = setup({ replies: [TRASH] });
  const running = s.runner.start({ goal: 'x' });
  await settle();
  const token = lastToken(s);
  s.runner.reassert();
  assert.strictEqual(lastToken(s), token);
  s.runner.stop('person');
  await running;
});

test('a stop while the first-job question waits shows nothing more: no warning question, no job', async () => {
  const s = setup({ settings: { agentOn: true, agentAgreed: false }, info: { route: 'own', provider: 'groq', model: 'llama', label: 'Groq', rank: 'weak', vision: true } });
  const running = s.runner.start({ goal: 'x' });
  await settle();
  s.runner.button('stop');
  const r = await running;
  assert.strictEqual(r.end, 'stopped');
  assert.strictEqual(s.log.filter((l) => l[0] === 'speech').length, 1, 'only the consent question was shown');
  assert.ok(!s.log.some((l) => l[0] === 'ask'));
});

test('a screen that locks while permissions are checked: no question, no job', async () => {
  let isLocked = false;
  const s = setup({ lock: { locked: () => isLocked, onLocked: () => () => {} }, settings: { agentOn: true, agentAgreed: false }, onPerms: () => { isLocked = true; } });
  const r = await s.runner.start({ goal: 'x' });
  assert.deepStrictEqual([r.end, r.line], ['stopped', 'The screen locked, so I stopped.']);
  assert.ok(!s.log.some((l) => l[0] === 'speech'));
  assert.ok(s.log.some((l) => l[0] === 'stopVoice'), 'halted() found the lock and stopped the job for real (voice, waits)');
});

test('a spoken job: silence is not a no, it keeps waiting; a later spoken yes acts', async () => {
  const s = setup({ hearSilent: 2, heard: ['yes'], replies: [TRASH, DONE], waits: { ask: 60_000 } });
  const r = await s.runner.start({ goal: 'delete', spoken: true });
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.hands.acts.length, 1);
  assert.ok(s.log.filter((l) => l[0] === 'hear').length >= 3);
});

test('a spoken job: a heard no ends the question early', async () => {
  const s = setup({ heard: ['no'], replies: [TRASH, DONE] });
  const r = await s.runner.start({ goal: 'delete', spoken: true });
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.hands.acts.length, 0);
});

test('a spoken job with nothing heard: the window ends it as a no', async () => {
  const s = setup({ hearSilent: 1000, replies: [TRASH, DONE], waits: { ask: 30 } });
  const r = await s.runner.start({ goal: 'delete', spoken: true });
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.hands.acts.length, 0);
});

test('Only my voice on: a spoken yes to a risky step is not taken; a press is; the line says so', async () => {
  const s = setup({ myVoice: { on: () => true }, heard: ['yes'], replies: [TRASH, DONE] });
  const running = s.runner.start({ goal: 'delete', spoken: true });
  await settle();
  assert.ok(s.log.some((l) => l[0] === 'say' && /Tap Yes to confirm\.$/.test(l[1])));
  assert.ok(s.log.some((l) => l[0] === 'speech' && /Tap Yes to confirm\.$/.test(l[1])));
  assert.ok(!s.log.some((l) => l[0] === 'hear'), 'the voice is not listened to');
  s.runner.button('yes', lastToken(s));
  const r = await running;
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.hands.acts.length, 1);
});

test('Only my voice off or not asked about a risky step: voice yes as before', async () => {
  const s = setup({ myVoice: { on: () => false }, heard: ['yes'], replies: [TRASH, DONE] });
  await s.runner.start({ goal: 'delete', spoken: true });
  assert.strictEqual(s.hands.acts.length, 1);
});

test('"stop" typed in the chat ends the job, whatever it waits on; "stop the music" is not a stop', async () => {
  const s = setup({ replies: [TRASH] });
  const running = s.runner.start({ goal: 'x', spoken: false });
  await settle();
  assert.strictEqual(s.runner.reply('stop the music'), true, 'taken as the no it is');
  await settle();
  const again = setup({ replies: [TRASH] });
  const second = again.runner.start({ goal: 'x', spoken: false });
  await settle();
  assert.strictEqual(again.runner.reply('Stop.'), true);
  const r = await second;
  assert.deepStrictEqual([r.end, r.line], ['stopped', 'Stopped.']);
  assert.strictEqual(again.hands.acts.length, 0);
  await running;
  const hindi = setup({ replies: [{ say: '', action: { type: 'ask_user', question: 'Which?' } }] });
  const third = hindi.runner.start({ goal: 'x', spoken: false });
  await settle();
  assert.strictEqual(hindi.runner.reply('ruko'), true);
  assert.strictEqual((await third).end, 'stopped');
});

test('"stop" heard in a spoken yes/no, in the AI\'s question and in a hand-over ends the job', async () => {
  const yn = setup({ heard: ['stop'], replies: [TRASH, DONE] });
  assert.strictEqual((await yn.runner.start({ goal: 'x', spoken: true })).end, 'stopped');
  assert.strictEqual(yn.hands.acts.length, 0);
  const au = setup({ listened: ['band karo'], replies: [{ say: '', action: { type: 'ask_user', question: 'Which?' } }, DONE] });
  assert.strictEqual((await au.runner.start({ goal: 'x', spoken: true })).end, 'stopped');
  const ho = setup({ listened: ['रुको'], replies: [{ say: '', action: { type: 'handover', why: 'Log in please.' } }, DONE] });
  assert.strictEqual((await ho.runner.start({ goal: 'x', spoken: true })).end, 'stopped');
});

test('the first-job question with Only my voice on: a spoken yes is not taken, only a press', async () => {
  const s = setup({ settings: { agentOn: true }, myVoice: { on: () => true }, heard: ['yes'], replies: [DONE] });
  const running = s.runner.start({ goal: 'x', spoken: true });
  await settle();
  assert.ok(!s.log.some((l) => l[0] === 'hear'), 'the voice is not listened to');
  assert.ok(s.log.some((l) => l[0] === 'say' && /Tap Yes to confirm\.$/.test(l[1])));
  s.runner.button('yes', lastToken(s));
  assert.strictEqual((await running).end, 'done');
});

test('a helper that restarts mid-job is told to watch for Esc again; if it cannot be, the job stops', async () => {
  const s = setup({ replies: [TRASH, DONE] });
  const running = s.runner.start({ goal: 'x', spoken: false });
  await settle();
  s.helper.emit('started');
  await settle();
  assert.strictEqual(s.log.filter((l) => l[0] === 'helper' && l[1] === 'watchStop' && l[2].on).length, 2);
  s.runner.button('stop');
  await running;
  assert.strictEqual(s.helper.listenerCount('started'), 0, 'the listener is gone after the job');
  const bad = setup({ replies: [TRASH, DONE], failWatchOn: 2 });
  const second = bad.runner.start({ goal: 'x', spoken: false });
  await settle();
  bad.helper.emit('started');
  assert.strictEqual((await second).end, 'stopped');
});

test('after Yes or No the greyed row is replaced by a bubble with just Stop', async () => {
  const s = setup({ replies: [TRASH, DONE] });
  const running = s.runner.start({ goal: 'delete a.pdf', spoken: false });
  await settle();
  const asked = s.log.filter((l) => l[0] === 'speech').length;
  s.runner.button('yes', lastToken(s));
  await running;
  const after = s.log.filter((l) => l[0] === 'speech').slice(asked);
  assert.deepStrictEqual([after[0][1], after[0][2]], ['Move "a.pdf" in a to the Trash?', ['stop']]);
});

// ---- the fast agent: format and coords, the timing line, the first look (spec §6, §8, §11, §14) ----

const GEMINI_OWN = { route: 'own', provider: 'gemini', model: 'gemini-2.5-pro', label: 'Gemini', rank: 'best', vision: true };
const FREE = { route: 'free', provider: 'free', model: '', label: "Buddy's free AI", rank: 'best', vision: true };

async function coordsOf(info, extra = {}) {
  const seen = [];
  const s = setup({ info, replies: [DONE], onAsk: (i) => seen.push(i), extra });
  await s.runner.start({ goal: 'x' });
  return seen[0];
}

test('jobs use format 2; Gemini on its own key points on the grid, the free route only when the server says agentGrid, the rest in pixels', async () => {
  const own = await coordsOf(GEMINI_OWN);
  assert.deepStrictEqual([own.format, own.coords], [2, 'grid']);
  assert.deepStrictEqual([(await coordsOf(FREE, { freeGrid: () => true })).coords], ['grid']);
  assert.deepStrictEqual([(await coordsOf(FREE, { freeGrid: () => false })).coords], ['pixels']);
  assert.deepStrictEqual([(await coordsOf(FREE)).coords], ['pixels']);
  const claude = await coordsOf({ route: 'claude-code', provider: 'claude-code', model: 'sonnet', label: 'Claude Code', rank: 'best', vision: true });
  assert.deepStrictEqual([claude.format, claude.coords], [2, 'pixels']);
  const anthropic = await coordsOf({ route: 'own', provider: 'anthropic', model: 'm', label: 'Claude', rank: 'best', vision: true });
  assert.strictEqual(anthropic.coords, 'pixels');
  assert.strictEqual((await coordsOf({ ...GEMINI_OWN, route: 'own', provider: 'anthropic' }, { freeGrid: () => true })).coords, 'pixels', 'the free flag counts only on the free route');
});

test('the screen sent is the version 2 list', async () => {
  const seen = [];
  const s = setup({ info: GEMINI_OWN, replies: [DONE], onAsk: (i) => seen.push(i) });
  await s.runner.start({ goal: 'x' });
  assert.match(seen[0].screen, /^App: Finder\nWindow: .*\nFocused: .*\nDialog: \(none\)\nControls:/);
});

test('the AI is asked with onText, so a streaming route can hand over the reply as it comes', async () => {
  const opts = [];
  const s = setup({ replies: [DONE], askOpts: opts });
  await s.runner.start({ goal: 'x' });
  assert.strictEqual(typeof opts[0].onText, 'function');
});

test('a job ends with one timing line: route, rank, counts and times, nothing from the job or the screen', async () => {
  const lines = [];
  const s = setup({ replies: [{ say: 'Secret goal words', action: { type: 'scroll', dir: 'down' } }, DONE], extra: { log: (l) => lines.push(l) } });
  await s.runner.start({ goal: 'Pay Priya 5000 for the SECRET thing' });
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^\[buddy\] agent job: route=own provider=\S+ rank=best end=done turns=2 acts=1 dropped=0 totalMs=\d+ firstLineMs=\[\d+,\d+\] replyMs=\[\d+,\d+\] actMs=\d+ settleMs=\d+$/);
  assert.ok(!/SECRET|Priya|Secret|a\.pdf|Finder/.test(lines[0]));
});

test('a job that ends in an error still writes its line; one that never started writes none', async () => {
  const lines = [];
  const s = setup({ replies: [DONE], extra: { log: (l) => lines.push(l) } });
  s.hands.observe = async () => { throw new Error('boom'); };
  await assert.rejects(s.runner.start({ goal: 'x' }));
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /end=error/);
  const off = [];
  await setup({ settings: { agentOn: false }, extra: { log: (l) => off.push(l) } }).runner.start({ goal: 'x' });
  assert.deepStrictEqual(off, []);
});

function firstLookOf(app = { name: 'Finder', id: 'com.apple.finder', pid: 7 }, ageMs = 1000) {
  return { observation: { app, window: { title: 'Early' }, focused: null, elements: ['early.pdf', 'x', 'y', 'z', 'w'].map((n, i) => el(`e${i + 1}`, 'row', n)), treeQuality: 'good', dialog: '' }, at: 10_000 - ageMs };
}

test('first look: its elements reach the AI; a stale one, another app in front and a password app are not used', async () => {
  const texts = async (look, { front = { pid: 7 } } = {}) => {
    const got = [];
    const s = setup({ replies: [DONE], onAsk: (i) => got.push(i.screen), extra: { now: () => 10_000 } });
    s.helper.lastApp = front;
    await s.runner.start({ goal: 'x', firstLook: look });
    return { screen: got[0], reads: s.hands.looks.length };
  };
  const used = await texts(firstLookOf());
  assert.match(used.screen, /early\.pdf/);
  assert.strictEqual(used.reads, 0, 'the screen was not read again');
  for (const [name, look, opts] of [
    ['too old', firstLookOf(undefined, 5000), {}],
    ['another app', firstLookOf(), { front: { pid: 99 } }],
    ['password app', firstLookOf({ name: '1Password', id: 'com.1password.1password', pid: 7 }), {}],
  ]) {
    const r = await texts(look, opts);
    assert.ok(!/early\.pdf/.test(r.screen), name);
    assert.ok(r.reads >= 1, `${name}: the screen was read`);
  }
});

test('a first look is used once: a second job reads the screen', async () => {
  const s = setup({ replies: [DONE, DONE], extra: { now: () => 10_000 } });
  await s.runner.start({ goal: 'x', firstLook: firstLookOf() });
  const reads = s.hands.looks.length;
  await s.runner.start({ goal: 'x' });
  assert.ok(s.hands.looks.length > reads);
});

// ---- Windows (all-platforms spec §5.5): the same runner, with the PC's hands ----

test('Windows: the platform comes from the hands; the AI is asked as "windows", the lines say PC, and menu is not an ability', async () => {
  const off = setup({ settings: { agentOn: false, agentAgreed: true }, extra: { platform: 'windows' } });
  assert.deepStrictEqual(await off.runner.start({ goal: 'x' }), { end: 'off', line: 'Using your PC is off. Turn it on in Settings.', steps: [] });
  const win = setup({ replies: [{ say: '', action: { type: 'menu', path: ['File'] } }, DONE], extra: { platform: 'windows' } });
  await win.runner.start({ goal: 'x' });
  assert.strictEqual(win.log.find((l) => l[0] === 'ask')[2].platform, 'windows');
  assert.deepStrictEqual(win.hands.acts, [], 'menu is not on the PC: the step is dropped, never acted');
  const mac = setup({ replies: [DONE] });
  await mac.runner.start({ goal: 'x' });
  assert.strictEqual(mac.log.find((l) => l[0] === 'ask')[2].platform, 'mac');
});

test('Windows: the hands\' own platform is used when none is given', async () => {
  const hands = Object.assign(fakeHands({ screens: SCREEN, start: 'files' }), { platform: 'windows' });
  const s = setup({ settings: { agentOn: false, agentAgreed: true }, extra: { hands } });
  assert.match((await s.runner.start({ goal: 'x' })).line, /^Using your PC is off/);
});

test('Windows: no "accessibility" means the secure desktop is up (UAC, the lock screen): the job ends with its line', async () => {
  const s = setup({ perms: { accessibility: false, screenRecording: false }, extra: { platform: 'windows' } });
  await assert.rejects(s.runner.start({ goal: 'x' }), { code: 'secure_desktop', message: 'Windows is asking for permission. Answer it yourself, then ask me again.' });
  assert.strictEqual(s.runner.running(), false);
});

test('Windows: Buddy\'s windows are shielded from pictures for the job and not after it (also after an error)', async () => {
  const shield = [];
  const ui = { speech: () => {}, mood: () => {}, shield: (on) => shield.push(on) };
  const s = setup({ replies: [DONE], extra: { platform: 'windows', ui } });
  await s.runner.start({ goal: 'x' });
  assert.deepStrictEqual(shield, [true, false]);
  const bad = setup({ replies: [DONE], extra: { platform: 'windows', ui: { ...ui, shield: (on) => shield.push(`again ${on}`) } } });
  bad.hands.observe = async () => { throw Object.assign(new Error('x'), { code: 'elevated' }); };
  await assert.rejects(bad.runner.start({ goal: 'x' }), { code: 'elevated' });
  assert.deepStrictEqual(shield.slice(2), ['again true', 'again false']);
});

test('no shield on a Mac (it has none): nothing breaks', async () => {
  const s = setup({ replies: [DONE] });
  assert.strictEqual((await s.runner.start({ goal: 'x' })).end, 'done');
});

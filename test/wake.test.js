'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createWake, shouldListen, shownName } = require('../src/main/wake');
const { WAKE_LINES, WAKE_FLOOR, REQUEST } = require('../shared/voice-words');
const MAC_REQUEST = { ...REQUEST, quietMs: 1500, completeQuietMs: 1000 };

const RAHUL = ['hey rahul', 'hey buddy'];
const ALL = {
  wakeOn: true, buddyOn: true, signedIn: true, voiceOn: true, mic: 'granted', modelReady: true,
  locked: false, asleep: false, panelListening: false, turn: false,
};

test('shouldListen: only when every rule holds', () => {
  assert.strictEqual(shouldListen(ALL), true);
  for (const [key, bad] of Object.entries({
    wakeOn: false, buddyOn: false, signedIn: false, voiceOn: false, mic: 'denied', modelReady: false,
    locked: true, asleep: true, panelListening: true, turn: true,
  })) assert.strictEqual(shouldListen({ ...ALL, [key]: bad }), false, key);
  assert.strictEqual(shouldListen({ ...ALL, mic: 'not-determined' }), false);
});

function setup(t, { name = 'Rahul', wakeOn = true, mic = 'granted', modelReady = true, missing = [], locked = false, signedIn = true, ensure = () => Promise.resolve(), voiceResult = {}, myVoice = null, listenResult = { audio: 'AAAA' }, agent = null, hearing = null, hearingModel = null, extraData = {}, duck = true } = {}) {
  if (!t.mock.timers._on) { t.mock.timers.enable({ apis: ['setTimeout'] }); t.mock.timers._on = true; }
  const data = { buddyName: name, wakeOn, ...extraData };
  const store = { get: (k) => data[k], set: (p) => Object.assign(data, p) };
  const log = [];
  const handlers = {};
  const ear = {
    keep: (on) => log.push(['keep', on]),
    follow: (on) => log.push(['follow', on]),
    wake: (args) => log.push(['wake', args]),
    close: () => log.push(['close']),
    on: (event, fn) => { handlers[event] = fn; },
    call: async (cmd, args) => { log.push(['call', cmd, args]); talk.onCall?.(); return typeof listenResult === 'function' ? listenResult() : listenResult; },
  };
  const talk = { said: null };
  const state = { mic, locked, signedIn, buddyOn: true, busy: false, asleepNow: false };
  const changes = [];
  const powerMonitor = new EventEmitter();
  const actions = { transcribe: async () => ({ text: 'call mom' }), voice: async (words, options) => { log.push(['voice', words]); if (options) log.push(['voice-options', options]); return typeof voiceResult === 'function' ? voiceResult(words, options) : voiceResult; } };
  const model = { ready: () => modelReady, missing: () => new Set(missing), ensure };
  const lock = { locked: () => state.locked };
  const mv = myVoice;
  const said = [];
  talk.said = said;
  const wake = createWake({
    store, ear, model, lock,
    myVoice: mv ? { on: () => mv.on, allows: async (p) => mv.allow(p), warm: () => log.push(['warm']) } : null,
    microphone: { status: () => state.mic },
    power: { isOn: () => state.buddyOn },
    account: { isSignedIn: () => state.signedIn },
    cloud: { last: () => ({ voiceOn: true, blocked: false }) },
    powerMonitor, actions, talkBack: { say: async (line) => { said.push(line); log.push(['say', line]); await talk.hold; talk.onSay?.(); return talk.sayResult; } },
    busy: () => state.busy,
    agent, hearing, hearingModel,
    duck: duck ? { lower: async () => { log.push(['duck', 'lower']); }, restore: async () => { log.push(['duck', 'restore']); } } : null,
    feel: { listening: (on) => log.push(['listening', on]), mood: (name) => log.push(['mood', name]), bubble: (text) => log.push(['bubble', text]) },
    onChange: (st) => changes.push(st),
    testMs: 10000,
  });
  const last = (kind) => log.filter((l) => l[0] === kind).at(-1);
  return { wake, log, handlers, powerMonitor, state, data, last, actions, changes, talk };
}

test('refresh starts the loop with the phrase and keeps the ear window; switched off it stops and lets go', (t) => {
  const s = setup(t);
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake'), ['wake', { phrases: RAHUL, floor: WAKE_FLOOR, request: MAC_REQUEST, testOnly: false }]);
  assert.deepStrictEqual(s.last('keep'), ['keep', true]);
  s.data.wakeOn = false;
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake'), ['wake', null]);
  assert.deepStrictEqual(s.last('keep'), ['keep', false]);
});

test('off by default: nothing starts', (t) => {
  const s = setup(t, { wakeOn: null });
  s.wake.refresh();
  assert.strictEqual(s.last('wake'), undefined);
  assert.deepStrictEqual(s.wake.state().on, false);
});

test('a rename sends a new wake with the new phrase', (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.data.buddyName = 'Anaya';
  s.wake.refresh();
  assert.strictEqual(s.last('wake')[1].phrases[0], 'hey anaya');
});

test('lock-screen and suspend stop the loop; unlock-screen and resume start it again', (t) => {
  const s = setup(t);
  s.wake.refresh();
  for (const [off, on] of [['lock-screen', 'unlock-screen'], ['suspend', 'resume']]) {
    s.powerMonitor.emit(off);
    assert.strictEqual(s.last('wake')[1], null, off);
    s.powerMonitor.emit(on);
    assert.strictEqual(s.last('wake')[1].phrases[0], 'hey rahul', on);
  }
});

test('the panel listening pauses it; done, it resumes', (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.wake.panelListening(true);
  assert.strictEqual(s.last('wake')[1], null);
  s.wake.panelListening(false);
  assert.strictEqual(s.last('wake')[1].phrases[0], 'hey rahul');
});

test('a turn running pauses it until the turn ends', (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.wake.turn(true);
  assert.strictEqual(s.last('wake')[1], null);
  s.wake.turn(false);
  assert.strictEqual(s.last('wake')[1].phrases[0], 'hey rahul');
});

test('a name the model lacks still listens, for the Buddy phrases, with a hint', (t) => {
  const s = setup(t, { name: 'Aarav', missing: ['aarav'] });
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake')[1].phrases, ['hey buddy']);
  assert.deepStrictEqual(s.last('keep'), ['keep', true]);
  assert.deepStrictEqual(s.wake.state(), { on: true, line: WAKE_LINES.listening('Aarav', false), hint: WAKE_LINES.cantListen('Aarav') });
});

test('a name the model hears: no hint; the name Buddy: no hint either', (t) => {
  const a = setup(t);
  a.wake.refresh();
  assert.strictEqual(a.wake.state().hint, undefined);
  const b = setup(t, { name: 'Buddy' });
  b.wake.refresh();
  assert.deepStrictEqual(b.last('wake')[1].phrases, ['hey buddy']);
  assert.deepStrictEqual(b.wake.state(), { on: true, line: WAKE_LINES.listening('Buddy', false) });
});

test('signed out, or the microphone refused: a line, nothing listens', (t) => {
  const a = setup(t, { signedIn: false });
  a.wake.refresh();
  assert.strictEqual(a.wake.state().line, WAKE_LINES.signIn);
  assert.strictEqual(a.last('wake'), undefined);
  const b = setup(t, { mic: 'denied' });
  b.wake.refresh();
  assert.strictEqual(b.wake.state().line, 'Allow the microphone in Settings.');
});

test('listening: the state says so', (t) => {
  const s = setup(t);
  s.wake.refresh();
  assert.deepStrictEqual(s.wake.state(), { on: true, line: WAKE_LINES.listening('Rahul', true) });
});

test('a request with words calls actions.voice once; an empty one stays silent', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'call mom']]);
  s.actions.transcribe = async () => ({ text: '  ' });
  await s.handlers.request({ audio: 'AAAA' });
  await s.handlers.request({ audio: null });
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 1);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'say'), []);
});

test('no internet while writing it down: the internet line, and nothing is sent', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => { const e = new Error('x'); e.code = 'network'; throw e; };
  await s.handlers.request({ audio: 'AAAA' });
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 0);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'say').map((l) => l[1]), ["I can't reach the internet right now."]);
});

test('a wake heard while off does nothing', async (t) => {
  const s = setup(t, { wakeOn: false });
  await s.handlers.request({ audio: 'AAAA' });
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 0);
});

test('test() counts the wakes heard in 10 s, then goes back to the normal loop', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  const p = s.wake.test();
  assert.deepStrictEqual(s.last('wake')[1], { phrases: RAHUL, floor: WAKE_FLOOR, request: MAC_REQUEST, testOnly: true });
  s.handlers.woke();
  s.handlers.woke();
  s.handlers.request({ audio: 'AAAA' }); // never acted on in a test
  t.mock.timers.tick(10000);
  assert.strictEqual(await p, 2);
  assert.strictEqual(s.last('wake')[1].testOnly, false);
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 0);
});

test('test(onHeard) tells each wake as it is heard', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  const heard = [];
  const p = s.wake.test((n) => heard.push(n));
  s.handlers.woke();
  s.handlers.woke();
  t.mock.timers.tick(10000);
  await p;
  assert.deepStrictEqual(heard, [1, 2]);
});

const BUSY_LINE = "I'm still on the last one. Ask me again in a moment.";
const says = (s) => s.log.filter((l) => l[0] === 'say').map((l) => l[1]);

test('busy chat: a request is not transcribed and not dropped silently, Buddy says so', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  s.state.busy = true;
  await s.handlers.request({ audio: 'AAAA' });
  assert.strictEqual(transcribed, 0);
  assert.deepStrictEqual(says(s), [BUSY_LINE]);
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 0);
});

test('a spoken turn running: a request gets the busy line too', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.wake.turn(true);
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(says(s), [BUSY_LINE]);
});

test('the chat got busy while the words were written down: the busy line, not silence', async (t) => {
  const s = setup(t, { voiceResult: { busy: true } });
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(says(s), [BUSY_LINE]);
});

test('a failed model download: the switch goes off, the ears-failed line shows, toggling retries', async (t) => {
  let fail = true;
  const s = setup(t, { modelReady: false, ensure: () => (fail ? Promise.reject(new Error('x')) : Promise.resolve()) });
  s.wake.refresh();
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(s.data.wakeOn, false);
  assert.deepStrictEqual(s.wake.state(), { on: false, line: WAKE_LINES.earsFailed });
  assert.ok(s.changes.length > 0, 'Settings is told');
  // retry: the person turns it on again
  fail = false;
  s.data.wakeOn = true;
  s.wake.refresh();
  assert.strictEqual(s.wake.state().line, WAKE_LINES.gettingEars);
});

test('download progress and finish are pushed to Settings', async (t) => {
  let report;
  let done;
  const s = setup(t, {
    modelReady: false,
    ensure: ({ onProgress } = {}) => { report = onProgress; return new Promise((r) => { done = r; }); },
  });
  s.wake.refresh();
  report(40);
  assert.strictEqual(s.changes.at(-1).percent, 40);
  assert.strictEqual(s.wake.state().percent, 40);
  const before = s.changes.length;
  done();
  await new Promise((r) => setImmediate(r));
  assert.ok(s.changes.length > before);
});

test('asleep with the switch on: the ear window is kept (no 37 MB re-send on waking)', (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.powerMonitor.emit('suspend');
  assert.deepStrictEqual(s.last('keep'), ['keep', true]);
  assert.strictEqual(s.log.some((l) => l[0] === 'close'), false);
  assert.strictEqual(s.last('wake')[1], null);
  s.powerMonitor.emit('resume');
  assert.strictEqual(s.last('wake')[1].phrases[0], 'hey rahul');
});

test('shownName: three words at most, the same as are listened for', () => {
  assert.strictEqual(shownName('Rahul'), 'Rahul');
  assert.strictEqual(shownName('Mary Anne Smith'), 'Mary Anne Smith');
  assert.strictEqual(shownName('Sir Reginald Of Wessex'), 'Sir Reginald Of');
  assert.strictEqual(shownName('Mary-Anne Smith Jones'), 'Mary Anne Smith');
});

// ---- Only my voice ----

test('only my voice: someone else gets silence, and nothing is written down', async (t) => {
  const { handlers, log, actions, talk } = setup(t, { myVoice: { on: true, allow: () => false } });
  let transcribed = 0;
  actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  await handlers.request({ audio: 'UklGRg==', phrase: 'AAAA' });
  assert.strictEqual(transcribed, 0);
  assert.ok(!log.some(([k]) => k === 'voice'));
  assert.strictEqual(talk.said.length, 0, 'not even the busy line');
});

test('only my voice: the refusal comes before the busy line', async (t) => {
  const s = setup(t, { myVoice: { on: true, allow: () => false } });
  s.state.busy = true;
  await s.handlers.request({ audio: 'UklGRg==', phrase: 'AAAA' });
  assert.strictEqual(s.talk.said.length, 0);
});

test('only my voice: the owner goes through as before, and the check sees the phrase', async (t) => {
  const seen = [];
  const { handlers, log } = setup(t, { myVoice: { on: true, allow: (p) => { seen.push(p); return true; } } });
  await handlers.request({ audio: 'UklGRg==', phrase: 'AAAA' });
  assert.deepStrictEqual(seen, ['AAAA']);
  assert.ok(log.some(([k, w]) => k === 'voice' && w === 'call mom'));
});

test('only my voice off: no check at all', async (t) => {
  let asked = 0;
  const { handlers, log } = setup(t, { myVoice: { on: false, allow: () => { asked += 1; return false; } } });
  await handlers.request({ audio: 'UklGRg==', phrase: null });
  assert.strictEqual(asked, 0);
  assert.ok(log.some(([k]) => k === 'voice'));
});

test('only my voice on: the check process is warmed when the loop starts listening', (t) => {
  const s = setup(t, { myVoice: { on: true, allow: () => true } });
  s.wake.refresh();
  assert.strictEqual(s.log.filter(([k]) => k === 'warm').length, 1);
});

test('clips: the ear listens for the one phrase in test mode and hands each clip over', async (t) => {
  const { wake, handlers, log } = setup(t, {});
  const got = [];
  const stop = wake.clips('hey rahul', (p) => got.push(p));
  assert.deepStrictEqual(log.filter(([k]) => k === 'wake').pop()[1].phrases, ['hey rahul']);
  assert.strictEqual(log.filter(([k]) => k === 'wake').pop()[1].testOnly, true);
  handlers.woke({ phrase: 'AAAA' });
  assert.deepStrictEqual(got, ['AAAA']);
  stop();
  assert.deepStrictEqual(log.filter(([k]) => k === 'wake').pop()[1].phrases, RAHUL);
  assert.strictEqual(log.filter(([k]) => k === 'wake').pop()[1].testOnly, false);
});

test('clips: Test it answers 0 at once, a request is ignored, and a wake is not counted as a test', async (t) => {
  const s = setup(t, {});
  const stop = s.wake.clips('hey rahul', () => {});
  assert.strictEqual(await s.wake.test(), 0);
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.strictEqual(s.log.filter(([k]) => k === 'voice').length, 0);
  assert.deepStrictEqual(s.talk.said, []);
  stop();
});

test('test it with only my voice on: an allowed wake counts, a refused one is "not you"', async (t) => {
  const s = setup(t, { myVoice: { on: true, allow: (p) => p === 'ME' } });
  s.wake.refresh();
  const heard = [];
  let notYou = 0;
  const p = s.wake.test((n) => heard.push(n), () => { notYou += 1; });
  await s.handlers.woke({ phrase: 'ME' });
  await s.handlers.woke({ phrase: 'THEM' });
  await s.handlers.woke({ phrase: null });
  t.mock.timers.tick(10000);
  assert.strictEqual(await p, 1);
  assert.deepStrictEqual(heard, [1]);
  assert.strictEqual(notYou, 2);
});

test('test it with only my voice on: a refusal that comes after the test ended is not reported', async (t) => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = setup(t, { myVoice: { on: true, allow: () => gate.then(() => false) } });
  s.wake.refresh();
  let notYou = 0;
  const p = s.wake.test(() => {}, () => { notYou += 1; });
  const woke = s.handlers.woke({ phrase: 'X' });
  t.mock.timers.tick(10000);
  await p;
  release();
  await woke;
  assert.strictEqual(notYou, 0);
});

const ASK = { phrase: 'AAAA', asks: true };
const order = (s) => s.log.filter((l) => ['say', 'call', 'voice'].includes(l[0])).map((l) => (l[0] === 'call' ? `call ${l[1]}` : l[0] === 'say' ? `say ${l[1]}` : l[0]));

test('"Hey Buddy" with nothing after it: says Yes?, then listens with the request timing, then sends what was said', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen', 'voice']);
  assert.deepStrictEqual(s.log.find((l) => l[0] === 'call')[2], { ...MAC_REQUEST, settleMs: 120, early: true });
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'call mom']]);
});

test('"Hey Buddy" with words after it: no Yes?, the request goes as before', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'AAAA', asks: false });
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(order(s), ['voice']);
});

test('Yes? then a goodbye ("thanks", "nothing", "never mind", "kuch nahi", "bas", "rehne do", "that\'s all", "ok bye"): nothing is sent, Buddy says nothing more', async (t) => {
  for (const said of ['thanks', 'Thank you.', 'nothing', 'Never mind.', 'kuch nahi', 'bas', 'Rehne do', "that's all", 'OK bye']) {
    const s = setup(t, { listenResult: { text: said } });
    s.wake.refresh();
    await s.handlers.woke(ASK);
    assert.deepStrictEqual(order(s), ['say Yes?', 'call listen'], said);
    assert.strictEqual(s.log.filter((l) => l[0] === 'bubble').length, 0, said);
  }
  // A recording that is written down at the end, not early: the same.
  const late = setup(t);
  late.actions.transcribe = async () => ({ text: 'thanks' });
  late.wake.refresh();
  await late.handlers.woke(ASK);
  assert.deepStrictEqual(order(late), ['say Yes?', 'call listen']);
  // Words that only start like one are a request.
  const real = setup(t, { listenResult: { text: 'thanks for the weather what about tomorrow' } });
  real.wake.refresh();
  await real.handlers.woke(ASK);
  assert.deepStrictEqual(order(real), ['say Yes?', 'call listen', 'voice']);
});

test('Yes? then an empty request: silent', async (t) => {
  const s = setup(t, { listenResult: {} });
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen']);
});

test('Only my voice, not the owner: no Yes?, nothing listened to, nothing sent', async (t) => {
  const s = setup(t, { myVoice: { on: true, allow: (p) => p === 'ME' } });
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'THEM', asks: true });
  assert.deepStrictEqual(order(s), []);
  await s.handlers.woke({ phrase: 'ME', asks: true });
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen', 'voice']);
});

test('busy: the busy line only, no Yes?', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.state.busy = true;
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), [`say ${BUSY_LINE}`]);
  s.state.busy = false;
  s.wake.turn(true);
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), [`say ${BUSY_LINE}`, `say ${BUSY_LINE}`]);
});

test('Test it and Only my voice setup never say Yes?', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  const p = s.wake.test();
  await s.handlers.woke(ASK);
  t.mock.timers.tick(10000);
  await p;
  assert.deepStrictEqual(order(s), []);
  const stop = s.wake.clips('hey buddy', () => {});
  await s.handlers.woke(ASK);
  stop();
  assert.deepStrictEqual(order(s), []);
});

test('Wake switched off while Yes? is said: nothing is listened to or sent', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.talk.onSay = () => { s.data.wakeOn = false; };
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?']);
});

test('Wake switched off while listening: the audio is not written down', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.talk.onCall = () => { s.data.wakeOn = false; };
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen']);
  assert.strictEqual(transcribed, 0);
});

test('Yes? said while the page is gone: not listened to', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.talk.sayResult = { gone: true };
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?']);
});

test('a second wake during the Yes? flow starts no second flow', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  let release;
  s.talk.hold = new Promise((r) => { release = r; });
  const first = s.handlers.woke(ASK);
  await s.handlers.woke(ASK); // while "Yes?" is being said
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' }); // nor a request on the side
  release();
  await first;
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen', 'voice']);
  assert.strictEqual(transcribed, 1);
});

const felt = (s) => s.log.filter((l) => ['listening', 'mood', 'bubble'].includes(l[0])).map((l) => `${l[0]} ${l[1]}`);

test('"Hey Buddy" alone: the listening face comes with Yes? and stays until the request is in; then thinking', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(felt(s), ['listening true', 'listening false', 'mood thinking']);
  const at = (kind) => s.log.findIndex((l) => l[0] === kind);
  assert.ok(at('listening') < at('say'), 'the face before Yes?');
  assert.ok(s.log.findIndex((l) => l[0] === 'listening' && l[1] === false) > at('call'), 'until the listening is over');
});

test('"Hey Buddy, call Mom" in one go: thinking while it is written down', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(felt(s), ['mood thinking']);
});

test('nothing made out: idle again, and "I didn\'t catch that." in the bubble, not said', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: '  ' });
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(felt(s), ['mood thinking', 'mood idle', "bubble I didn't catch that."]);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'say'), []);
});

test('Yes? and then nothing said: the face ends, nothing shown', async (t) => {
  const s = setup(t, { listenResult: {} });
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(felt(s), ['listening true', 'listening false']);
});

test('no internet: sad, and the line in the bubble as well as said', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => { const e = new Error('x'); e.code = 'network'; throw e; };
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(felt(s), ['mood thinking', 'mood sad', "bubble I can't reach the internet right now."]);
});

test('busy: the busy line in the bubble, no face', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.state.busy = true;
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(felt(s), ["bubble I'm still on the last one. Ask me again in a moment."]);
});

test('Only my voice, not the owner: no face at all', async (t) => {
  const s = setup(t, { myVoice: { on: true, allow: (p) => p === 'ME' } });
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'THEM', asks: true });
  await s.handlers.request({ audio: 'AAAA', phrase: 'THEM' });
  assert.deepStrictEqual(felt(s), []);
});

test('the chat got busy while the words were written down: the busy line, and the face is left as it is', async (t) => {
  const s = setup(t, { voiceResult: { busy: true } });
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(felt(s), ['mood thinking', "bubble I'm still on the last one. Ask me again in a moment."]);
});

test('an error of ours from the chat: sad, and its message in the bubble', async (t) => {
  const { BuddyError } = require('../shared/errors');
  const s = setup(t);
  s.wake.refresh();
  s.actions.voice = async () => { throw new BuddyError('bad_request', 'That message is too long.'); };
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(felt(s), ['mood thinking', 'mood sad', 'bubble That message is too long.']);
});

test('a wake while a job runs stops the job; nothing is written down and no busy line', async (t) => {
  const stops = [];
  const s = setup(t, { agent: { running: () => true, stop: (reason) => stops.push(reason) } });
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'stop' }; };
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(stops, ['voice']);
  assert.strictEqual(transcribed, 0);
  assert.deepStrictEqual(s.talk.said, []);
});

test('a wake while a job runs stops it even when Only my voice would not know the voice', async (t) => {
  const stops = [];
  const s = setup(t, { myVoice: { on: true, allow: () => false }, agent: { running: () => true, stop: (reason) => stops.push(reason) } });
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA', phrase: 'x' });
  assert.deepStrictEqual(stops, ['voice']);
});

test('a wake with no job running goes on as before', async (t) => {
  const stops = [];
  const s = setup(t, { agent: { running: () => false, stop: (reason) => stops.push(reason) } });
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA' });
  assert.deepStrictEqual(stops, []);
  assert.ok(s.log.some((l) => l[0] === 'voice'));
});

// ---- early writing down ----

test('a request the page had written down early is sent as those words, and nothing is written down a second time', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'something else' }; };
  await s.handlers.request({ audio: null, phrase: 'AAAA', text: 'open chrome' });
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'open chrome']]);
  assert.strictEqual(transcribed, 0);
  await s.handlers.request({ audio: null, text: null });
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 1, 'neither audio nor words: silent');
});

test('"Hey Buddy" alone: the request listened to after Yes? may come back as words, and they are sent once', async (t) => {
  const s = setup(t, { listenResult: { text: 'play arijit singh' } });
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'x' }; };
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'play arijit singh']]);
  assert.strictEqual(transcribed, 0);
});

test('early: a request being spoken is written down only when it would be accepted at the end', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  const written = [];
  s.actions.transcribe = async (audio, mime) => { written.push([audio, mime]); return { text: ' open chrome ' }; };
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG', phrase: 'AAAA' }), { ok: true, text: ' open chrome ' });
  assert.deepStrictEqual(written, [['UklG', 'audio/wav']]);
  assert.deepStrictEqual(await s.handlers.early({ audio: '' }), { ok: false });
  assert.deepStrictEqual(await s.handlers.early(null), { ok: false });
  s.state.busy = true;
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false }, 'the chat is busy: nothing is sent');
  s.state.busy = false;
  s.wake.turn(true);
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false }, 'a spoken turn runs');
  s.wake.turn(false);
  s.data.wakeOn = false;
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false }, 'switched off');
  assert.strictEqual(written.length, 1);
  assert.deepStrictEqual(s.talk.said, [], 'an early check says nothing, not even the busy line');
});

test('early: a job running is not stopped by it, and nothing is written down', async (t) => {
  const stopped = [];
  const s = setup(t, { agent: { running: () => true, stop: (why) => stopped.push(why) } });
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'x' }; };
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG', phrase: 'AAAA' }), { ok: false });
  assert.deepStrictEqual(stopped, []);
  assert.strictEqual(transcribed, 0);
});

test('early with only my voice: someone else is never written down, and the owner is checked once for both the early run and the request', async (t) => {
  const seen = [];
  const s = setup(t, { myVoice: { on: true, allow: (p) => { seen.push(p); return p === 'ME'; } } });
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG', phrase: 'THEM' }), { ok: false });
  assert.strictEqual(transcribed, 0);
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG', phrase: 'ME' }), { ok: true, text: 'call mom' });
  await s.handlers.request({ audio: null, phrase: 'ME', text: 'call mom' });
  assert.deepStrictEqual(seen, ['THEM', 'ME'], 'the voice was checked once per phrase');
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'call mom']]);
  await s.handlers.request({ audio: null, phrase: 'THEM', text: 'call mom' });
  assert.strictEqual(s.log.filter((l) => l[0] === 'voice').length, 1, 'words written down early for someone else are not sent');
});

test('early: a failed writing down is no answer, not an error', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => { throw new Error('network'); };
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false });
});

test('early: in the Yes? flow the request is written down early without a second voice check', async (t) => {
  const seen = [];
  const s = setup(t, { myVoice: { on: true, allow: (p) => { seen.push(p); return true; } } });
  s.wake.refresh();
  s.talk.onCall = () => { s.early = s.handlers.early({ audio: 'UklG' }); }; // the page asks while the request is listened to
  s.actions.transcribe = async () => ({ text: 'call mom' });
  await s.handlers.woke({ phrase: 'ME', asks: true });
  assert.deepStrictEqual(await s.early, { ok: true, text: 'call mom' });
  assert.deepStrictEqual(seen, ['ME']);
});

test('a request (or a Yes? flow) that arrives after Buddy went off, the screen locked or the Mac slept is dropped, and nothing is written down', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'call mom' }; };
  s.state.buddyOn = false;
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  await s.handlers.request({ audio: null, phrase: 'AAAA', text: 'call mom' });
  await s.handlers.woke(ASK);
  s.state.buddyOn = true;
  s.state.locked = true;
  await s.handlers.request({ audio: 'AAAA' });
  await s.handlers.request({ audio: null, text: 'call mom' });
  s.state.locked = false;
  s.powerMonitor.emit('suspend');
  await s.handlers.request({ audio: 'AAAA' });
  s.powerMonitor.emit('resume');
  assert.strictEqual(transcribed, 0);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), []);
  assert.deepStrictEqual(s.talk.said, [], 'not even a busy line or a Yes?');
  await s.handlers.request({ audio: null, text: 'call mom' });
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice'), [['voice', 'call mom']], 'awake and on again: as usual');
});

test('early: nothing is written down while Buddy is off, the screen is locked or the Mac sleeps', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  let transcribed = 0;
  s.actions.transcribe = async () => { transcribed += 1; return { text: 'x' }; };
  s.state.buddyOn = false;
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false });
  s.state.buddyOn = true;
  s.state.locked = true;
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG' }), { ok: false });
  assert.strictEqual(transcribed, 0);
});


// ---- "Hey Buddy" heard by the keyword spotter (hearing.js), with Vosk as the fallback ----

const { keywordsText } = require('../shared/wake-tokens');
const tuned = (phrases) => keywordsText(phrases.filter((p) => p.includes(' '))).text; // the keywords the spotter is given: the one-word names are the recognizer's

function fakeHearing({ available = true, startOk = true } = {}) {
  const h = { available: () => h.on, on: available, started: [], stopped: 0, fail: [] };
  h.start = (text, names) => { h.started.push(text); h.names = names; return startOk; };
  h.stop = () => { h.stopped += 1; };
  h.onFail = (fn) => h.fail.push(fn);
  return h;
}

test('with the hearing worker: the keyword spotter listens, for every name, even before the Vosk model is there', (t) => {
  const hearing = fakeHearing();
  let ensured = 0;
  const s = setup(t, { name: 'Aarav', missing: ['aarav'], modelReady: false, hearing, ensure: () => { ensured += 1; return Promise.reject(new Error('offline')); } });
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake')[1].phrases, ['hey aarav', 'hey buddy', 'aarav', 'buddy'], 'a name Vosk cannot hear is heard now, bare too');
  assert.deepStrictEqual(hearing.started, [tuned(['hey aarav', 'hey buddy'])]);
  assert.deepStrictEqual(s.last('keep'), ['keep', true]);
  assert.deepStrictEqual(s.wake.state(), { on: true, line: WAKE_LINES.listening('Aarav', true) }, 'no "cannot hear that name" hint');
  assert.strictEqual(ensured, 1, 'the Vosk model is still fetched, for the yes/no answers');
  assert.strictEqual(s.data.wakeOn, true, 'and its failure does not switch Wake off');
});

test('the one-word names ("max", "buddy") go to the worker for the recognizer, the two-word phrases to the spotter; the page listens for all four', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { name: 'Max', hearing });
  s.wake.refresh();
  assert.deepStrictEqual(hearing.names, ['max', 'buddy']);
  assert.strictEqual(hearing.started.at(-1), keywordsText(['hey max', 'hey buddy']).text);
  assert.deepStrictEqual(s.last('wake')[1].phrases, ['hey max', 'hey buddy', 'max', 'buddy']);
});

test('the worker stays up through a spoken turn and the panel\'s listening (loading it takes a second); it goes with the switch, the lock, sleep and sign-out', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { hearing });
  s.wake.refresh();
  assert.strictEqual(hearing.stopped, 0);
  s.wake.turn(true);
  assert.strictEqual(s.last('wake')[1], null, 'the page is told to pause');
  s.wake.panelListening(true);
  s.wake.turn(false);
  s.wake.panelListening(false);
  assert.strictEqual(hearing.stopped, 0, 'but the worker was never stopped');
  assert.strictEqual(s.last('wake')[1].phrases[0], 'hey rahul');
  s.powerMonitor.emit('lock-screen');
  assert.strictEqual(hearing.stopped, 1);
  s.powerMonitor.emit('unlock-screen');
  assert.strictEqual(hearing.started.at(-1), tuned(['hey rahul', 'hey buddy']));
  s.powerMonitor.emit('suspend');
  assert.strictEqual(hearing.stopped, 2);
  s.powerMonitor.emit('resume');
  s.state.signedIn = false;
  s.wake.refresh();
  assert.strictEqual(hearing.stopped, 3);
  s.state.signedIn = true;
  s.wake.refresh();
  s.data.wakeOn = false;
  s.wake.refresh();
  assert.strictEqual(hearing.stopped, 4);
});

test('with the spotter, nameHeard is true only when the name\'s phrase made it into the keywords (any letters can; Buddy itself is no extra name)', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { name: 'Zo\u00eb Mar\u00eda', missing: ['zoe'], hearing });
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake')[1].phrases, ['hey zoe maria', 'hey buddy', 'buddy']);
  assert.strictEqual(s.wake.nameHeard(), true);
  assert.strictEqual(s.wake.state().hint, undefined);
  assert.strictEqual(s.wake.nameHeard('Buddy'), false);
  assert.strictEqual(s.wake.nameHeard('Rahul'), true);
  hearing.on = false;
  assert.strictEqual(s.wake.nameHeard('Zoe'), false, 'Vosk lacks the word again');
});

test('the same phrases again do not send the page a new wake', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { hearing });
  s.wake.refresh();
  s.wake.refresh();
  assert.strictEqual(s.log.filter((l) => l[0] === 'wake').length, 1);
});

test('the setup of Only my voice listens for its one phrase with the spotter, in test mode', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { hearing });
  s.wake.refresh();
  s.wake.clips('hey buddy', () => {});
  assert.deepStrictEqual(hearing.started.at(-1), keywordsText(['hey buddy']).text);
  assert.deepStrictEqual(s.last('wake')[1], { phrases: ['hey buddy'], floor: WAKE_FLOOR, request: MAC_REQUEST, testOnly: true });
});

test('the worker given up, or one that cannot start: Vosk listens as it always did, and the model it needs is fetched', async (t) => {
  const hearing = fakeHearing();
  let ensured = 0;
  const s = setup(t, { name: 'Aarav', missing: ['aarav'], modelReady: false, hearing, ensure: () => { ensured += 1; return Promise.resolve(); } });
  s.wake.refresh();
  assert.deepStrictEqual(s.last('wake')[1].phrases, ['hey aarav', 'hey buddy', 'aarav', 'buddy']);
  hearing.on = false; // two crashes in a minute
  hearing.fail[0]();
  assert.deepStrictEqual(s.last('wake')[1], null, 'the Vosk model is not there: nothing listens until it is');
  assert.ok(ensured >= 1);
  const bad = setup(t, { name: 'Aarav', missing: ['aarav'], hearing: fakeHearing({ startOk: false }) });
  bad.wake.refresh();
  assert.deepStrictEqual(bad.last('wake')[1].phrases, ['hey buddy'], 'Vosk\'s rules again: the name it cannot hear is left out');
  assert.strictEqual(bad.wake.state().on, true);
});

test('with Vosk ready and the worker given up, the loop goes on with Vosk at once', (t) => {
  const hearing = fakeHearing();
  const s = setup(t, { hearing });
  s.wake.refresh();
  hearing.on = false;
  hearing.fail[0]();
  assert.deepStrictEqual(s.last('wake')[1].phrases, RAHUL);
  assert.strictEqual(hearing.stopped >= 1, true);
});

test('the hearing model is fetched once when it is missing; "not published" and other failures change nothing', async (t) => {
  const hearing = fakeHearing({ available: false });
  let fetched = 0;
  const hearingModel = { ready: () => false, ensure: () => { fetched += 1; return Promise.reject(Object.assign(new Error('x'), { code: 'not_published' })); } };
  const s = setup(t, { hearing, hearingModel });
  s.wake.refresh();
  await Promise.resolve();
  s.wake.refresh();
  assert.strictEqual(fetched, 1);
  assert.deepStrictEqual(s.last('wake')[1].phrases, RAHUL, 'Vosk listens meanwhile');
  assert.strictEqual(hearing.started.length, 0);
});

test('when the hearing model arrives the loop moves to the spotter', async (t) => {
  const hearing = fakeHearing({ available: false });
  const hearingModel = { ready: () => false, ensure: async () => { await null; hearing.on = true; } };
  const s = setup(t, { hearing, hearingModel });
  s.wake.refresh();
  assert.strictEqual(hearing.started.length, 0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(hearing.started.length, 1);
});


// ---- conversation mode: "Keep listening after I answer" ----

const { FOLLOW } = require('../shared/hearing-rules');
const follows = (s) => s.log.filter((l) => l[0] === 'follow').map((l) => l[1]);
const faces = (s) => s.log.filter((l) => l[0] === 'listening').map((l) => l[1]);
const answered = (s) => s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' }); // "Hey Buddy, call mom" in one go
const voices = (s) => s.log.filter((l) => l[0] === 'voice').map((l) => l[1]);
const FOLLOW_REQ = { audio: 'BBBB', phrase: 'CLIP', follow: true };

test('conversation: after an answer with nothing spoken, the window opens after the settle time and the face listens', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  assert.deepStrictEqual(follows(s), [], 'not at once: the answer may be about to be spoken');
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true]);
  assert.deepStrictEqual(faces(s).at(-1), true);
  assert.deepStrictEqual(s.last('wake')[1].followCfg, FOLLOW, 'the page has the numbers');
});

test('conversation: an answer that is spoken opens the window when the speaking is over, not before', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  s.wake.turn(true); // the answer is spoken
  t.mock.timers.tick(FOLLOW.settleMs + 1000);
  assert.deepStrictEqual(follows(s), [], 'still speaking');
  s.wake.turn(false);
  assert.deepStrictEqual(follows(s), [true]);
});

test('conversation: a second turn while it speaks pauses the window; it opens again after', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.wake.turn(true);
  assert.deepStrictEqual(follows(s), [true, false]);
  s.wake.turn(false);
  assert.deepStrictEqual(follows(s), [true, false, true]);
});

test('conversation: 2 minutes without a voice end it; Buddy goes back to waiting for the phrase', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  t.mock.timers.tick(FOLLOW.windowMs - 1);
  assert.deepStrictEqual(follows(s), [true]);
  t.mock.timers.tick(1);
  assert.deepStrictEqual(follows(s), [true, false]);
  assert.deepStrictEqual(faces(s).at(-1), false);
  t.mock.timers.tick(FOLLOW.windowMs);
  assert.deepStrictEqual(follows(s), [true, false], 'it does not open again by itself');
});

test('conversation: a follow-up request is answered, and the 2 minutes start again after that answer', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  t.mock.timers.tick(FOLLOW.windowMs - 5000); // 5 s from the end
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(voices(s), ['call mom', 'call mom']);
  assert.deepStrictEqual(follows(s), [true, false], 'paused while it is answered');
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true]);
  t.mock.timers.tick(FOLLOW.windowMs - 1);
  assert.deepStrictEqual(follows(s), [true, false, true], 'a full new window');
  t.mock.timers.tick(1);
  assert.deepStrictEqual(follows(s), [true, false, true, false]);
});

test('conversation: a stop phrase ends it, and Buddy says nothing', async (t) => {
  for (const said of ['thanks', 'Bas karo', "that's all", 'ok bye']) {
    const s = setup(t, { hearing: fakeHearing() });
    s.wake.refresh();
    await answered(s);
    t.mock.timers.tick(FOLLOW.settleMs);
    s.actions.transcribe = async () => ({ text: said });
    await s.handlers.request(FOLLOW_REQ);
    assert.deepStrictEqual(voices(s), ['call mom'], `${said}: nothing was sent to the chat`);
    assert.deepStrictEqual(s.talk.said, [], `${said}: nothing said`);
    assert.deepStrictEqual(follows(s), [true, false]);
    t.mock.timers.tick(FOLLOW.settleMs + FOLLOW.windowMs);
    assert.deepStrictEqual(follows(s), [true, false], `${said}: it stays over`);
    assert.deepStrictEqual(faces(s).at(-1), false);
  }
});

test('conversation: a follow-up is marked as heard without the wake word; a request after the wake word is not', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice-options'), [], 'a request after the wake word: no mark');
  t.mock.timers.tick(FOLLOW.settleMs);
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'voice-options'), [['voice-options', { follow: true }]]);
});

test('conversation: a short follow-up (little voice) that is a goodbye ends it; an instant command is sent; anything else is dropped and the window goes on', async (t) => {
  const SHORT_REQ = { ...FOLLOW_REQ, short: true };
  for (const [said, outcome] of [['thanks', 'ends'], ['pause', 'sent'], ['next', 'sent'], ['open youtube', 'sent'], ['yeah', 'dropped'], ['what', 'dropped'], ['hmm', 'dropped'], ['you', 'dropped']]) {
    const s = setup(t, { hearing: fakeHearing() });
    s.wake.refresh();
    await answered(s);
    t.mock.timers.tick(FOLLOW.settleMs);
    s.actions.transcribe = async () => ({ text: said });
    await s.handlers.request(SHORT_REQ);
    assert.deepStrictEqual(voices(s), outcome === 'sent' ? ['call mom', said] : ['call mom'], `${said}: ${outcome}`);
    assert.deepStrictEqual(s.talk.said, [], `${said}: nothing said`);
    t.mock.timers.tick(FOLLOW.settleMs + FOLLOW.windowMs);
    if (outcome === 'ends') assert.deepStrictEqual(follows(s), [true, false], `${said}: it stays over`);
    else assert.strictEqual(follows(s).at(-1), true, `${said}: the conversation is not over`);
  }
});

test('conversation: the same words with enough voice (not short) are a normal follow-up: sent to the chat', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.actions.transcribe = async () => ({ text: 'what' });
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(voices(s), ['call mom', 'what']);
});

test('conversation: a follow-up the chat ignores (side talk) leaves no sound, no face, and the listening window as it was', async (t) => {
  const s = setup(t, { hearing: fakeHearing(), voiceResult: (words, options) => (options?.follow ? { ignored: true } : {}) });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(s.talk.said, []);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'bubble'), []);
  assert.strictEqual(s.log.filter((l) => l[0] === 'mood').at(-1)[1], 'idle');
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true], 'the window opens again: the conversation is not over');
  // The next follow-up is still a request.
  await s.handlers.request(FOLLOW_REQ);
  assert.strictEqual(voices(s).length, 3);
});

test('conversation: nothing made out in a follow-up request is silent, no "I didn\'t catch that", and the window goes on', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.actions.transcribe = async () => ({ text: '  ' });
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'bubble'), []);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true]);
});

test('conversation: the switch is off, or no worker (Vosk listens): no window', async (t) => {
  const off = setup(t, { hearing: fakeHearing(), extraData: { wakeFollowOn: false } });
  off.wake.refresh();
  await answered(off);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(off), []);
  assert.strictEqual(off.last('wake')[1].followCfg, undefined);
  const vosk = setup(t);
  vosk.wake.refresh();
  await answered(vosk);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(vosk), []);
});

test('conversation: a request that comes when no window is open (it closed meanwhile) is dropped', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(voices(s), []);
});

test('conversation: Only my voice: someone else in the quiet gets silence, and the quiet goes on', async (t) => {
  const s = setup(t, { hearing: fakeHearing(), myVoice: { on: true, allow: (p) => p === 'ME' || p === 'CLIP-ME' } });
  s.wake.refresh();
  await s.handlers.request({ audio: 'AAAA', phrase: 'ME' });
  t.mock.timers.tick(FOLLOW.settleMs);
  await s.handlers.request({ ...FOLLOW_REQ, phrase: 'CLIP-THEM' });
  assert.deepStrictEqual(voices(s), ['call mom'], 'not sent');
  assert.deepStrictEqual(s.talk.said, [], 'not even a word');
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true]);
  await s.handlers.request({ ...FOLLOW_REQ, phrase: 'CLIP-ME' });
  assert.deepStrictEqual(voices(s), ['call mom', 'call mom']);
});

test('conversation: a busy chat or a running job: the follow-up request is ignored, and no job is stopped by it', async (t) => {
  const stopped = [];
  let running = false;
  const s = setup(t, { hearing: fakeHearing(), agent: { running: () => running, stop: (why) => stopped.push(why) } });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.state.busy = true;
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(s.talk.said, [], 'no busy line for a voice nobody called');
  s.state.busy = false;
  running = true;
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(stopped, []);
  assert.deepStrictEqual(voices(s), ['call mom']);
});

test('conversation: no window opens while a job runs; a wake that stops the job ends the conversation', async (t) => {
  let running = true;
  const stopped = [];
  const s = setup(t, { hearing: fakeHearing(), agent: { running: () => running, stop: (why) => { stopped.push(why); running = false; } } });
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'AAAA', asks: true });
  assert.deepStrictEqual(stopped, ['voice']);
  t.mock.timers.tick(FOLLOW.settleMs + FOLLOW.windowMs);
  assert.deepStrictEqual(follows(s), []);
});

test('conversation: a lock, sleep, Buddy off or the switch off ends it; it does not come back', async (t) => {
  for (const [off, on] of [['lock-screen', 'unlock-screen'], ['suspend', 'resume']]) {
    const s = setup(t, { hearing: fakeHearing() });
    s.wake.refresh();
    await answered(s);
    t.mock.timers.tick(FOLLOW.settleMs);
    s.powerMonitor.emit(off);
    assert.deepStrictEqual(follows(s), [true, false], off);
    s.powerMonitor.emit(on);
    t.mock.timers.tick(FOLLOW.settleMs + FOLLOW.windowMs);
    assert.deepStrictEqual(follows(s), [true, false], `${on}: Buddy waits for the phrase`);
  }
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.state.buddyOn = false;
  s.wake.refresh();
  s.state.buddyOn = true;
  s.wake.refresh();
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false]);
});

test('conversation: turning the setting off in the middle of it ends it', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.data.wakeFollowOn = false;
  s.wake.refresh();
  assert.deepStrictEqual(follows(s), [true, false]);
});

test('conversation: the panel listening pauses it; done, it opens again', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.wake.panelListening(true);
  assert.deepStrictEqual(follows(s), [true, false]);
  s.wake.panelListening(false);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true]);
});

test('conversation: "Hey Buddy" in the quiet works as always: Yes?, the request, and the quiet comes again after', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s).slice(-3), ['say Yes?', 'call listen', 'voice']);
  assert.deepStrictEqual(follows(s), [true, false]);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true]);
});

test('conversation: early writing down works in the quiet (the same checks as any request)', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(await s.handlers.early({ audio: 'UklG', phrase: 'CLIP' }), { ok: true, text: 'call mom' });
});

test('a wake that was not a conversation (the request failed to be heard) opens no window', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: '' });
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), []);
});


// ---- the name said again instead of a request ----

test('the name said again in the request ("Hey Max, open YouTube") is not part of the request', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: 'Hey Rahul, open YouTube' });
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(s), ['open YouTube']);
});

test('"Hey Buddy" then "Hey Buddy" again for the request: it listens once more, without a second Yes?, and takes the real request', async (t) => {
  const heard = [{ text: 'hey rahul' }, { text: 'play arijit singh' }];
  const s = setup(t, { listenResult: () => heard.shift() });
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen', 'call listen', 'voice']);
  assert.deepStrictEqual(voices(s), ['play arijit singh']);
});

test('the name said again twice: it gives up quietly, no request, no line', async (t) => {
  const s = setup(t, { listenResult: () => ({ text: 'Rahul' }) });
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(order(s), ['say Yes?', 'call listen', 'call listen']);
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'bubble'), []);
});


// ---- the timing lines ----

test('timing: one line per step, with numbers only (never words)', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (...a) => lines.push(a.join(' ')));
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: 'a secret sentence' });
  await s.handlers.woke(ASK);
  const timed = lines.filter((l) => l.startsWith('[buddy] wake-timing:'));
  assert.deepStrictEqual(timed.map((l) => l.replace(/\d+ms$/, 'Nms')), [
    '[buddy] wake-timing: wake -> "Yes?" asked for Nms',
    '[buddy] wake-timing: request -> words Nms',
    '[buddy] wake-timing: words -> answer Nms',
  ]);
  assert.ok(!lines.some((l) => l.includes('secret') || l.includes('call mom')));
});


// ---- words that are not a request ----

test('a request written down as "X, volume down." (the recording began inside the name) is "volume down."', async (t) => {
  const s = setup(t, { name: 'Max' });
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: 'X, volume down.' });
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(s), ['volume down.']);
  s.actions.transcribe = async () => ({ text: 'Hey Max, volume up.' });
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(s), ['volume down.', 'volume up.']);
});

test('text with no letter in it ("." from near-silence) is nothing: no AI; a follow-up shows nothing either', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.actions.transcribe = async () => ({ text: '.' });
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(voices(s), ['call mom'], 'only the first request');
  assert.deepStrictEqual(s.log.filter((l) => l[0] === 'bubble'), []);
  t.mock.timers.tick(FOLLOW.settleMs);
  assert.deepStrictEqual(follows(s), [true, false, true], 'the window goes on');
  await s.handlers.request({ audio: 'x', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(s), ['call mom'], 'a wake request with only a full stop is not sent either');
});

test("the prompt written back by Whisper (garbled, from an older server too) is never a request: no AI, no line, after the wake word or not", async (t) => {
  const echo = 'Buddy, Cri-Tube, Sotify, WhatsApp, Arijit Singh, gaane, chahiye.';
  const a = setup(t, { hearing: fakeHearing() });
  a.wake.refresh();
  a.actions.transcribe = async () => ({ text: echo });
  await a.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(a), []);
  const b = setup(t, { listenResult: { text: echo } }); // after "Yes?", written down early
  b.wake.refresh();
  await b.handlers.woke(ASK);
  assert.deepStrictEqual(voices(b), []);
  const c = setup(t, { hearing: fakeHearing() });
  c.wake.refresh();
  await answered(c);
  t.mock.timers.tick(FOLLOW.settleMs);
  c.actions.transcribe = async () => ({ text: echo });
  await c.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(voices(c), ['call mom']);
});

test('Whisper\'s words for near-silence are ignored in a follow-up, and the window goes on; "thanks" still ends it', async (t) => {
  for (const said of ['Indeed, hi.', 'you', 'Thank you for watching', 'Hmm.', 'Uh.']) {
    const s = setup(t, { name: 'Max', hearing: fakeHearing() });
    s.wake.refresh();
    await answered(s);
    t.mock.timers.tick(FOLLOW.settleMs);
    s.actions.transcribe = async () => ({ text: said });
    await s.handlers.request(FOLLOW_REQ);
    assert.deepStrictEqual(voices(s), ['call mom'], said);
    t.mock.timers.tick(FOLLOW.settleMs);
    assert.deepStrictEqual(follows(s), [true, false, true], `${said}: the window goes on`);
  }
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.actions.transcribe = async () => ({ text: 'Thank you.' });
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(follows(s), [true, false], 'a goodbye ends it');
});

test('the same words after "Hey <name>" are a request as ever (only a follow-up is doubted)', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  s.actions.transcribe = async () => ({ text: 'Indeed.' });
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(voices(s), ['Indeed.']);
});

// ---- lowering other sound while Buddy listens (duck.js) ----

const ducks = (s) => s.log.filter((l) => l[0] === 'duck').map((l) => l[1]);
const seq = (s) => s.log.filter((l) => ['duck', 'say', 'call', 'voice'].includes(l[0])).map((l) => (l[0] === 'duck' ? `duck ${l[1]}` : l[0] === 'say' ? `say ${l[1]}` : l[0] === 'call' ? `call ${l[1]}` : l[0]));

test('duck: "Hey <name>" then the request in one go lowers the sound at the wake and puts it back when the request is in, before it is answered', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'AAAA', asks: false });
  assert.deepStrictEqual(ducks(s), ['lower']);
  await s.handlers.request({ audio: 'AAAA', phrase: 'AAAA' });
  assert.deepStrictEqual(seq(s), ['duck lower', 'duck restore', 'voice']);
});

test('duck: after "Yes?" (never while Buddy speaks): Buddy says it at the old volume, the sound is lowered for the listening and back before the answer', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(seq(s), ['say Yes?', 'duck lower', 'call listen', 'duck restore', 'voice']);
});

test('duck: a listening that fails or comes to nothing still puts the sound back', async (t) => {
  const s = setup(t, { listenResult: () => { throw new Error('the page went'); } });
  s.wake.refresh();
  await s.handlers.woke(ASK);
  assert.deepStrictEqual(ducks(s), ['lower', 'restore']);
  const empty = setup(t, { listenResult: {} });
  empty.wake.refresh();
  await empty.handlers.woke(ASK);
  assert.deepStrictEqual(ducks(empty), ['lower', 'restore']);
});

test('duck: a follow-up request lowers the sound when a voice begins it, and puts it back when it ends', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await answered(s);
  t.mock.timers.tick(FOLLOW.settleMs);
  s.log.length = 0;
  await s.handlers.started();
  assert.deepStrictEqual(ducks(s), ['lower']);
  await s.handlers.request(FOLLOW_REQ);
  assert.deepStrictEqual(seq(s), ['duck lower', 'duck restore', 'voice']);
});

test('duck: a started with no conversation window open (a stray event) lowers nothing', async (t) => {
  const s = setup(t, { hearing: fakeHearing() });
  s.wake.refresh();
  await s.handlers.started();
  assert.deepStrictEqual(ducks(s), []);
});

test('duck: the sound comes back whenever listening ends: Buddy turned off, a stop phrase, the ear page gone, a line Buddy says', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  await s.handlers.woke({ phrase: 'AAAA', asks: false });
  await s.handlers.gone();
  assert.deepStrictEqual(ducks(s), ['lower', 'restore'], 'the page went');
  const off = setup(t);
  off.wake.refresh();
  await off.handlers.woke({ phrase: 'AAAA', asks: false });
  off.data.wakeOn = false;
  off.wake.refresh();
  assert.deepStrictEqual(ducks(off), ['lower', 'restore'], 'switched off');
  const busy = setup(t);
  busy.wake.refresh();
  busy.state.busy = true;
  await busy.handlers.woke(ASK);
  assert.ok(ducks(busy).every((d) => d !== 'lower') || ducks(busy).at(-1) === 'restore', 'a busy line is not said over lowered sound');
});

test('duck: a test of Hey <name> and the Only my voice setup never lower anything; with no duck the loop is as before', async (t) => {
  const s = setup(t);
  s.wake.refresh();
  const p = s.wake.test();
  await s.handlers.woke({ phrase: 'AAAA', asks: false });
  t.mock.timers.tick(10000);
  await p;
  assert.deepStrictEqual(ducks(s), []);
  const plain = setup(t, { duck: false });
  plain.wake.refresh();
  await plain.handlers.woke(ASK);
  assert.deepStrictEqual(order(plain), ['say Yes?', 'call listen', 'voice']);
});

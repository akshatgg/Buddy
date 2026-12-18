'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { createKeyWatch, RETRY_MS } = require('../src/main/key-watch');

const tick = () => new Promise((resolve) => setImmediate(resolve));
const change = (keyCode, flags, t) => ({ kind: 'flags', keyCode, flags, t });
// Right ⌥ and left ⌘ tapped at `t`: down, then up 100 ms later. The flags say the kind of key and its side.
const rightOption = (t) => [change(61, 0x80040, t), change(61, 0, t + 100)];
const leftCommand = (t) => [change(55, 0x100008, t), change(55, 0, t + 100)];

/**
 * A key watch with a fake helper (it records each call; `failing` is the code its watchKeys fails with) and fake timers.
 * `warnings` is what the key watch logged, one [message, code] for each.
 */
function setup(t, { failing = null } = {}) {
  const warnings = [];
  t.mock.method(console, 'warn', (...args) => warnings.push(args));
  const helper = new EventEmitter();
  helper.calls = [];
  helper.failing = failing;
  helper.call = async (cmd, args) => {
    helper.calls.push([cmd, args]);
    if (helper.failing) throw Object.assign(new Error('no'), { code: helper.failing });
    return { watching: args.on };
  };
  const presses = [];
  const timers = new Map();
  let nextTimer = 1;
  const watch = createKeyWatch({
    platform: 'darwin', // the Mac's: Windows has none (the last test)
    helper,
    onPress: () => presses.push('open'),
    later: (fn, ms) => {
      timers.set(nextTimer, { fn, ms });
      return nextTimer++;
    },
    cancelLater: (id) => timers.delete(id),
  });
  const press = (...events) => {
    for (const event of events.flat()) helper.emit('keys', event);
  };
  const told = () => helper.calls.map(([, args]) => args.on);
  /** Fire the one timer that is waiting, as if its time had come. */
  const fireTimer = () => {
    const [[id, timer]] = [...timers];
    timers.delete(id);
    timer.fn();
  };
  return { helper, watch, presses, timers, press, told, fireTimer, warnings };
}

test('the helper listens only while a single-key shortcut is set', async (t) => {
  const s = setup(t);
  await tick();
  assert.deepStrictEqual(s.told(), [], 'nothing to listen for yet');
  assert.strictEqual(s.watch.setShortcut('Tap:RightOption'), true);
  await tick();
  assert.deepStrictEqual(s.helper.calls, [['watchKeys', { on: true }]]);
  assert.strictEqual(s.watch.setShortcut(null), true);
  await tick();
  assert.deepStrictEqual(s.told(), [true, false]);
});

test('a tap of the shortcut opens the panel; another key, or the shortcut with a key, does not', (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  s.press(rightOption(1000));
  assert.deepStrictEqual(s.presses, ['open']);
  s.press(leftCommand(2000));
  s.press([change(61, 0x80040, 3000), { kind: 'other' }, change(61, 0, 3100)]);
  assert.deepStrictEqual(s.presses, ['open'], 'nothing more');
});

test('a shortcut saved with its keys in another order is the same shortcut', (t) => {
  const s = setup(t);
  assert.strictEqual(s.watch.setShortcut('Tap:LeftCommand+LeftShift'), true);
  s.press([change(55, 0x100008, 1000), change(56, 0x12000a, 1050), change(55, 0x20002, 1100), change(56, 0, 1150)]);
  assert.deepStrictEqual(s.presses, ['open']);
});

test('a single-key shortcut that is not well formed is refused, and nothing changes', async (t) => {
  const s = setup(t);
  assert.strictEqual(s.watch.setShortcut('Tap:Bogus'), false);
  await tick();
  assert.deepStrictEqual(s.helper.calls, []);
});

test('while Settings records, every tap goes to Settings and none opens the panel', (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  const heard = [];
  s.watch.startRecording((value) => heard.push(value));
  s.press(rightOption(1000), leftCommand(2000));
  assert.deepStrictEqual(heard, ['Tap:RightOption', 'Tap:LeftCommand']);
  assert.deepStrictEqual(s.presses, []);
  s.watch.stopRecording();
  s.press(rightOption(3000));
  assert.deepStrictEqual(s.presses, ['open'], 'after recording, the shortcut opens the panel again');
});

test('recording has the helper listen even with no single-key shortcut, and stop after', async (t) => {
  const s = setup(t);
  s.watch.startRecording(() => {});
  await tick();
  s.watch.stopRecording();
  await tick();
  assert.deepStrictEqual(s.told(), [true, false]);
  s.watch.stopRecording();
  await tick();
  assert.deepStrictEqual(s.told(), [true, false], 'stopping twice tells it nothing more');
});

test('quick changes leave the helper told the last of them', async (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  s.watch.setShortcut(null);
  s.watch.setShortcut('Tap:Fn');
  await tick();
  await tick();
  assert.strictEqual(s.told().at(-1), true);
  s.press([change(63, 0x800000, 1000), change(63, 0, 1100)]);
  assert.deepStrictEqual(s.presses, ['open']);
});

test('a change made while the helper is being told is told right after', async (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  s.watch.setShortcut(null); // before the helper has answered the first
  await tick();
  await tick();
  assert.deepStrictEqual(s.told(), [true, false]);
});

test("a change made right behind the helper's answer is not lost", async (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  // This runs right after the answer has been taken: after the last time the key watch looked for a change, and before
  // the call is marked as done.
  Promise.resolve().then(() => s.watch.setShortcut(null));
  await tick();
  await tick();
  assert.deepStrictEqual(s.told(), [true, false]);
});

test('a helper that restarts is told again; with nothing to listen for, it is told nothing', async (t) => {
  const s = setup(t);
  s.helper.emit('started');
  await tick();
  assert.deepStrictEqual(s.told(), []);
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  s.helper.emit('started');
  await tick();
  assert.deepStrictEqual(s.told(), [true, true]);
});

test('a helper that lost its tap is told again, and the press it was hearing is forgotten', async (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  s.press([change(61, 0x80040, 1000)]); // Right ⌥ down…
  s.helper.emit('keys', { event: 'keys', kind: 'lost' }); // …and the tap is gone before it is let go
  await tick();
  assert.deepStrictEqual(s.told(), [true, true]);
  s.press([change(61, 0, 1100)]);
  assert.deepStrictEqual(s.presses, [], 'half a press is not a tap');
  s.press(rightOption(2000));
  assert.deepStrictEqual(s.presses, ['open']);
});

test('when the helper cannot listen, it is asked again every 10 seconds until it can', async (t) => {
  const s = setup(t, { failing: 'no_accessibility' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  assert.deepStrictEqual([...s.timers.values()].map((timer) => timer.ms), [RETRY_MS]);
  s.fireTimer(); // 10 seconds later, still no Accessibility
  await tick();
  assert.strictEqual(s.timers.size, 1, 'asked again later');
  s.helper.failing = null; // the permission is given
  s.fireTimer();
  await tick();
  assert.deepStrictEqual(s.told(), [true, true, true]);
  assert.strictEqual(s.timers.size, 0, 'listening: nothing more to ask');
  s.press(rightOption(1000));
  assert.deepStrictEqual(s.presses, ['open']);
});

test('an answer from the helper, before the next time it would be asked, ends the asking', async (t) => {
  const s = setup(t, { failing: 'no_accessibility' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  assert.strictEqual(s.timers.size, 1);
  s.helper.failing = null; // the permission is given
  s.watch.setShortcut('Tap:Fn'); // the shortcut is changed: the helper is told again at once, not in 10 seconds
  await tick();
  assert.deepStrictEqual(s.told(), [true, true]);
  assert.strictEqual(s.timers.size, 0, 'it answered: nothing more to ask');
});

test('a helper that keeps failing is logged once, and again only after it has worked in between', async (t) => {
  const s = setup(t, { failing: 'no_accessibility' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  const logged = ['[buddy] could not listen for the shortcut key:', 'no_accessibility'];
  assert.deepStrictEqual(s.warnings, [logged]);
  s.fireTimer();
  await tick();
  s.fireTimer();
  await tick();
  assert.deepStrictEqual(s.warnings, [logged], 'not again every 10 seconds');
  assert.strictEqual(s.timers.size, 1, 'but it is still asked again');
  s.helper.failing = null; // the permission is given
  s.fireTimer();
  await tick();
  assert.strictEqual(s.timers.size, 0);
  s.helper.failing = 'no_accessibility'; // and taken away again
  s.helper.emit('started');
  await tick();
  assert.deepStrictEqual(s.warnings, [logged, logged], 'it worked in between, so this is news');
  assert.strictEqual(s.timers.size, 1);
});

test('a failure that comes when nothing is wanted any more is not logged, and not asked again', async (t) => {
  const s = setup(t, { failing: 'no_accessibility' });
  s.watch.setShortcut('Tap:RightOption');
  s.watch.setShortcut(null); // before the helper has answered
  await tick();
  await tick();
  assert.deepStrictEqual(s.told(), [true], 'and it is told nothing more');
  assert.deepStrictEqual(s.warnings, []);
  assert.strictEqual(s.timers.size, 0);
});

// A call that ran out of time may still be carried out when the helper catches up (a screenshot, or an app that does not
// answer, can hold its queue for seconds). So after one it is not known whether the helper listens.
test('after a call that timed out it is not known whether the helper listens: it is asked again, with what is wanted by then', async (t) => {
  const s = setup(t, { failing: 'timeout' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  assert.deepStrictEqual([...s.timers.values()].map((timer) => timer.ms), [RETRY_MS], 'asked again later');
  s.watch.setShortcut(null); // before that: the helper is still stuck, so this call runs out of time too
  await tick();
  assert.strictEqual(s.timers.size, 1, 'it is still not known, so it is still asked again, though nothing is wanted');
  s.helper.failing = null; // it has caught up
  s.fireTimer();
  await tick();
  assert.deepStrictEqual(s.told(), [true, false, false], 'on, off (stuck) and, when the retry fires, off again');
  assert.strictEqual(s.timers.size, 0, 'it answered: nothing more to ask');
});

test('after a call that timed out, the next change is told at once, and the helper answering it ends the asking', async (t) => {
  const s = setup(t, { failing: 'timeout' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  s.helper.failing = null; // the helper is back
  s.watch.setShortcut(null);
  await tick();
  assert.deepStrictEqual(s.told(), [true, false], 'it may have carried out the first call, so it is told to stop');
  assert.strictEqual(s.timers.size, 0, 'it answered: nothing more to ask');
});

test('a call that timed out when nothing is wanted any more is not logged, but it is asked again', async (t) => {
  const s = setup(t, { failing: 'timeout' });
  s.watch.setShortcut('Tap:RightOption');
  s.watch.setShortcut(null); // before the helper has answered
  await tick();
  await tick();
  assert.deepStrictEqual(s.warnings, []);
  assert.strictEqual(s.timers.size, 1, 'the helper may still be listening, so it is asked again');
});

test('a call that timed out while a key is wanted is logged once, like any other failure to listen', async (t) => {
  const s = setup(t, { failing: 'timeout' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  const logged = ['[buddy] could not listen for the shortcut key:', 'timeout'];
  assert.deepStrictEqual(s.warnings, [logged]);
  s.fireTimer();
  await tick();
  assert.deepStrictEqual(s.warnings, [logged], 'not again every 10 seconds');
  assert.strictEqual(s.timers.size, 1);
});

test('asking again stops when the shortcut is no longer a single key', async (t) => {
  const s = setup(t, { failing: 'no_accessibility' });
  s.watch.setShortcut('Tap:RightOption');
  await tick();
  assert.strictEqual(s.timers.size, 1);
  s.watch.setShortcut(null);
  assert.strictEqual(s.timers.size, 0);
});

test('on Windows a single-key shortcut is refused, and nothing is asked of the helper while there is no hold: only the Mac hears a tap', async () => {
  const helper = new EventEmitter();
  const calls = [];
  helper.call = async (...args) => { calls.push(args); };
  const presses = [];
  const keyWatch = createKeyWatch({ helper, onPress: () => presses.push(1), platform: 'win32' });
  assert.strictEqual(keyWatch.setShortcut('Tap:RightOption'), false);
  assert.strictEqual(keyWatch.setShortcut(null), true, 'none is fine');
  keyWatch.startRecording(() => presses.push('recorded'));
  keyWatch.stopRecording();
  helper.emit('started');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(presses, []);
});

test('on another system (Linux) there is no key watch at all', async () => {
  const helper = new EventEmitter();
  const keyWatch = createKeyWatch({ helper, onPress() {}, platform: 'linux' });
  assert.strictEqual(keyWatch.setShortcut('Tap:RightOption'), false);
  assert.strictEqual(keyWatch.setHold({ key: 'RightControl', onStart() {}, onEnd() {} }), false);
  assert.strictEqual(helper.listenerCount('keys'), 0);
});

// ---- hold to talk ----

const rightCommand = (t) => [change(54, 0x100010, t), change(54, 0, t + 100)];

function holdWatch(t, key = 'RightOption') {
  const s = setup(t);
  const log = [];
  const ok = s.watch.setHold({ key, onStart: () => log.push('start'), onEnd: (why) => log.push(`end:${why}`) });
  return { ...s, log, ok };
}

test('hold to talk: the helper listens for it even with no tap shortcut, and stops when it is none', async (t) => {
  const s = holdWatch(t);
  assert.strictEqual(s.ok, true);
  await tick();
  assert.deepStrictEqual(s.told(), [true]);
  assert.strictEqual(s.watch.setHold(null), true);
  await tick();
  assert.deepStrictEqual(s.told(), [true, false]);
});

test('hold to talk: a key held on its own starts after the hold time, and is over when it comes up', (t) => {
  const s = holdWatch(t);
  s.press(change(61, 0x80040, 1000));
  assert.deepStrictEqual(s.log, []);
  s.fireTimer();
  assert.deepStrictEqual(s.log, ['start']);
  s.press(change(61, 0, 4000));
  assert.deepStrictEqual(s.log, ['start', 'end:release']);
  assert.deepStrictEqual(s.presses, [], 'a hold is no tap: the panel is not opened by the tap shortcut');
});

test('hold to talk: a quick tap of the key is no hold', (t) => {
  const s = holdWatch(t);
  s.press(rightOption(1000));
  assert.deepStrictEqual(s.log, []);
});

test('hold to talk with another key as the tap shortcut: both work, each by itself', (t) => {
  const s = holdWatch(t);
  s.watch.setShortcut('Tap:RightCommand');
  s.press(rightCommand(1000));
  assert.deepStrictEqual(s.presses, ['open']);
  assert.deepStrictEqual(s.log, []);
  s.press(change(61, 0x80040, 5000));
  s.fireTimer();
  s.press(change(61, 0, 6000));
  assert.deepStrictEqual(s.log, ['start', 'end:release']);
  assert.deepStrictEqual(s.presses, ['open'], 'the hold opened nothing through the tap');
});

test('the hold key is never also the tap shortcut: it is refused, and a tap shortcut taking it switches the hold off', (t) => {
  const s = setup(t);
  s.watch.setShortcut('Tap:RightOption');
  assert.strictEqual(s.watch.holdConflict('RightOption'), true);
  assert.strictEqual(s.watch.holdConflict('RightCommand'), false);
  assert.strictEqual(s.watch.setHold({ key: 'RightOption', onStart() {}, onEnd() {} }), false, 'refused');
  assert.strictEqual(s.watch.setHold({ key: 'RightCommand', onStart() {}, onEnd() {} }), true);
  const log = [];
  const w = setup(t);
  w.watch.setHold({ key: 'RightOption', onStart: () => log.push('start'), onEnd: (why) => log.push(`end:${why}`) });
  w.watch.setShortcut('Tap:RightOption'); // taken by the tap afterwards
  w.press(change(61, 0x80040, 1000));
  assert.deepStrictEqual(w.timers.size, 0, 'no hold timer is even set: the tap shortcut has the key');
  assert.deepStrictEqual(log, []);
});

test('hold to talk: keys that cannot be held to talk are refused', (t) => {
  const s = setup(t);
  for (const key of ['LeftOption', 'Space', 'CapsLock', '', null, undefined]) assert.strictEqual(s.watch.setHold({ key, onStart() {}, onEnd() {} }), false, String(key));
  assert.strictEqual(s.watch.setHold(undefined), false);
});

test('hold to talk: while Settings records a shortcut, no hold starts, and one going ends as lost', (t) => {
  const s = holdWatch(t);
  s.press(change(61, 0x80040, 1000));
  s.fireTimer();
  s.watch.startRecording(() => {});
  assert.deepStrictEqual(s.log, ['start', 'end:lost']);
  s.press(change(61, 0, 1500));
  s.press(change(61, 0x80040, 2000));
  assert.strictEqual(s.timers.size, 0, 'no hold while recording');
  s.watch.stopRecording();
  s.press(change(61, 0, 2500));
  s.press(change(61, 0x80040, 3000));
  s.fireTimer();
  assert.deepStrictEqual(s.log, ['start', 'end:lost', 'start']);
});

test('hold to talk: a new helper, or one that lost its tap, ends a hold that was going as lost', (t) => {
  const s = holdWatch(t);
  s.press(change(61, 0x80040, 1000));
  s.fireTimer();
  s.helper.emit('started');
  assert.deepStrictEqual(s.log, ['start', 'end:lost']);
  s.press(change(61, 0x80040, 2000));
  s.fireTimer();
  s.helper.emit('keys', { kind: 'lost' });
  assert.deepStrictEqual(s.log, ['start', 'end:lost', 'start', 'end:lost']);
});

// The Windows helper sends the Mac's codes and flags (src/native/windows/InputWatch.cs): Ctrl is 62 / 59, Shift 60 / 56, Alt (Option) 61 / 58.
function windowsHold(key = 'RightControl') {
  const helper = new EventEmitter();
  const calls = [];
  helper.call = async (cmd, args) => { calls.push([cmd, args]); return { watching: args.on }; };
  const log = [];
  let fire = null;
  const keyWatch = createKeyWatch({ helper, onPress() {}, platform: 'win32', later: (fn) => { fire = fn; return 1; }, cancelLater: () => { fire = null; } });
  const ok = keyWatch.setHold({ key, onStart: () => log.push('start'), onEnd: (why) => log.push(`end:${why}`), onSpoil: () => log.push('spoil') });
  return { helper, calls, log, ok, keyWatch, fire: () => fire?.() };
}

test('on Windows hold to talk works with Right Ctrl, Right Shift and Right Alt, and asks the helper to listen', async () => {
  for (const [key, code, bit, any] of [['RightControl', 62, 0x2000, 0x40000], ['RightShift', 60, 0x04, 0x20000], ['RightAlt', 61, 0x40, 0x80000]]) {
    const s = windowsHold(key);
    assert.strictEqual(s.ok, true, key);
    await tick();
    assert.deepStrictEqual(s.calls, [['watchKeys', { on: true }]], key);
    s.helper.emit('keys', change(code, bit | any, 1000));
    s.fire();
    s.helper.emit('keys', change(code, 0, 3000));
    assert.deepStrictEqual(s.log, ['start', 'end:release'], key);
  }
});

test('on Windows: Ctrl+C with Right Ctrl held is no hold; a key that is not offered (Right Command, fn) is refused; none is fine', async () => {
  const s = windowsHold('RightControl');
  s.helper.emit('keys', change(62, 0x42000, 1000));
  s.helper.emit('keys', { kind: 'other' });
  s.fire();
  s.helper.emit('keys', change(62, 0, 1200));
  assert.deepStrictEqual(s.log, []);
  assert.strictEqual(s.keyWatch.setHold({ key: 'RightCommand', onStart() {}, onEnd() {} }), false);
  assert.strictEqual(s.keyWatch.setHold({ key: 'Fn', onStart() {}, onEnd() {} }), false);
  assert.strictEqual(s.keyWatch.setHold({ key: 'RightOption', onStart() {}, onEnd() {} }), false, 'Windows calls it Right Alt');
  assert.strictEqual(s.keyWatch.setHold(null), true);
  await tick();
  assert.deepStrictEqual(s.calls.map((c) => c[1].on), [true, false]);
});

test('on Windows a lost helper ends the hold as lost, and a new helper is told to listen again', async () => {
  const s = windowsHold('RightControl');
  await tick();
  s.helper.emit('keys', change(62, 0x42000, 1000));
  s.fire();
  s.helper.emit('keys', { kind: 'lost' });
  assert.deepStrictEqual(s.log, ['start', 'end:lost']);
  await tick();
  s.helper.emit('started');
  await tick();
  assert.strictEqual(s.calls.filter((c) => c[1].on === true).length >= 2, true);
});

test('hold to talk: something else pressed after the hold started is told once; resetHold ends a hold as lost', (t) => {
  const s = setup(t);
  const log = [];
  s.watch.setHold({ key: 'RightOption', onStart: () => log.push('start'), onEnd: (why) => log.push(`end:${why}`), onSpoil: () => log.push('spoil') });
  s.press(change(61, 0x80040, 1000));
  s.fireTimer();
  s.press({ kind: 'other' });
  s.press({ kind: 'other' });
  assert.deepStrictEqual(log, ['start', 'spoil']);
  s.watch.resetHold(); // the Mac is going to sleep, or locks
  assert.deepStrictEqual(log, ['start', 'spoil', 'end:lost']);
});

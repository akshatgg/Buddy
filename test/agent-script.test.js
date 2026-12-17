'use strict';

/**
 * tools/agent-script.js: the scripted jobs the Kotlin loop replays. Every case runs the real loop with fakes made from its
 * data, twice (so it does not depend on anything but its data), and these tests check what the cases are meant to show.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { SCRIPTS, runScript, recordScripts } = require('../tools/agent-script');

const byName = (needle) => {
  const found = SCRIPTS.filter((s) => s.name.includes(needle));
  assert.equal(found.length, 1, `one case named like "${needle}"`);
  return found[0];
};
const run = (needle) => runScript(byName(needle));

test('every case is plain data and runs the same twice', async () => {
  assert.ok(SCRIPTS.length >= 30);
  assert.equal(new Set(SCRIPTS.map((s) => s.name)).size, SCRIPTS.length, 'names are different');
  for (const s of SCRIPTS) assert.deepEqual(JSON.parse(JSON.stringify(s)), s, s.name);
  const first = await recordScripts();
  const second = await recordScripts();
  assert.deepEqual(first, second);
  for (const s of first) assert.deepEqual(JSON.parse(JSON.stringify(s.expect)), s.expect, s.name);
});

test('a batch: three steps, one AI call, in order; a batch ender or a global action drops the rest', async () => {
  const three = await run('a reply of three steps');
  assert.deepEqual(three.acted.map((a) => a.type), ['type', 'click', 'scroll']);
  assert.equal(three.turns.length, 2);
  assert.deepEqual(three.turns[1].log, ['1. type "dark" into e1 → ok', '2. click e2 → ok', '3. scroll down → ok']);
  assert.deepEqual(three.shown.map((e) => e.text), ['Typing…', 'Opening…']);
  const ender = await run('open_app ends the batch');
  assert.deepEqual(ender.acted.map((a) => a.type), ['open_app']);
  assert.equal(ender.turns[1].log.at(-1), '(2 more steps not run: the screen changed)');
  const globals = await run('the global actions end the batch too');
  assert.deepEqual(globals.acted.map((a) => a.type), ['back', 'home']);
  assert.equal(globals.turns.length, 3);
});

test('checks: stale, a missing id, no change, done after acts, done after no change', async () => {
  assert.match((await run('a stale element')).turns[1].log[0], /stale: That element changed/);
  assert.match((await run('not on the screen')).turns[1].log[0], /failed: e99 is not on the screen now/);
  const twice = await run('no change twice');
  assert.match(twice.turns[1].log.at(-1), /^No change on the screen after click e2/);
  assert.match(twice.turns[2].log.at(-1), /failed: still no change after click e2/);
  assert.equal(twice.turns[2].shot, true, 'a failure asks for a picture');
  const afterActs = await run('done in the same reply as acts');
  assert.equal(afterActs.turns.length, 2);
  assert.match(afterActs.turns[1].note, /You said done after acting without seeing the result/);
  const refused = await run('done right after a step that changed nothing');
  assert.equal(refused.turns.length, 3);
  assert.equal(refused.turns[2].note, 'Your last step changed nothing; look again before done.');
  const first = await run('done first');
  assert.deepEqual([first.end, first.line, first.turns.length], ['done', 'Nothing to do.', 1]);
});

test('risk: asked and said yes, said no, the AI calling it risky, a long press, a pay app, a comfort toggle', async () => {
  const yes = await run('a risky step is asked about, and a yes');
  assert.deepEqual(yes.asked, ['Click "Delete account" in Settings?']);
  assert.deepEqual(yes.acted.map((a) => a.type), ['click']);
  const no = await run('says no to');
  assert.equal(no.acted.length, 0);
  assert.equal(no.turns[1].log[0], '1. click e2 → the person said no');
  assert.equal(no.end, 'stuck');
  assert.deepEqual((await run('the AI calling a step risky')).asked, ['This step may be risky. Go ahead?']);
  const press = await run('a long press on a risky name');
  assert.deepEqual([press.asked.length, press.acted[0].type], [1, 'long_press']);
  assert.deepEqual((await run('a pay app asks')).asked, ['Tap in Paytm? It may pay.']);
  const comfort = await run('a comfort toggle in Settings');
  assert.deepEqual([comfort.asked, comfort.acted.map((a) => a.type)], [[], ['toggle']]);
  assert.deepEqual((await run('any other change in Settings')).asked, ['Change "Display" in System Settings?']);
});

test('bad lines: one in the middle, nothing usable twice, fences and a thinking span read past, a sixth step dropped', async () => {
  const middle = await run('a bad line in the middle');
  assert.deepEqual(middle.acted.map((a) => a.type), ['scroll']);
  assert.equal(middle.turns[1].note, 'This device cannot do "run".');
  const nothing = await run('nothing usable twice');
  assert.deepEqual([nothing.end, nothing.line], ['stuck', "I couldn't finish. My AI's answers didn't make sense."]);
  assert.deepEqual((await run('fences, a list marker')).acted.map((a) => a.type), ['scroll', 'scroll']);
  const six = await run('more than five steps');
  assert.equal(six.acted.length, 5);
  assert.equal(six.turns[1].log.at(-1), '(1 more step not run: too many steps in one reply)');
});

test('limits and stops: steps, acts, three fails, the same thing three times, a pause and go on, a stop, an AI error', async () => {
  const steps = await run('the step limit');
  assert.deepEqual([steps.end, steps.line], ['limit', "I couldn't finish in 2 steps. I got as far as: Looking around, Looking more."]);
  const acts = await run('the act limit');
  assert.deepEqual([acts.end, acts.acted.length], ['limit', 2]);
  const fails = await run('three steps in a row that fail');
  assert.deepEqual([fails.end, fails.line, fails.turns.length], ['stuck', "I couldn't finish. Three steps in a row did not work.", 3]);
  const same = await run('the same step on the same screen three times');
  assert.equal(same.line, "I couldn't finish. I keep trying the same thing.");
  const paused = await run('the person takes over: the job waits');
  assert.deepEqual(paused.handovers, [{ text: 'You took over. Say "go on" when you want me to continue, or press Stop.', tookOver: true }]);
  assert.deepEqual([paused.end, paused.acted.length], ['done', 1]);
  assert.equal(paused.turns[1].log.at(-1), '(1 more step not run: the person took over)');
  const stopped = await run('does not go on');
  assert.deepEqual([stopped.end, stopped.line], ['stopped', 'Stopped.']);
  const failed = await run('a failed AI call');
  assert.deepEqual([failed.end, failed.line], ['error', 'Something went wrong (network).']);
});

test('password apps: before the AI sees them, and when one opens in the middle', async () => {
  const first = await run('a password app stops the job before');
  assert.deepEqual([first.end, first.line, first.turns.length], ['stuck', "I don't touch password apps.", 0]);
  const middle = await run('a password app that opens in the middle');
  assert.deepEqual([middle.end, middle.turns.length, middle.acted.map((a) => a.type)], ['stuck', 1, ['open_app']]);
});

test('the person is asked: ask_user and handover', async () => {
  const s = await run('ask_user and handover');
  assert.deepEqual(s.userAsked, ['Which network?']);
  assert.deepEqual(s.handovers, [{ text: 'Please type the Wi-Fi password yourself.', tookOver: false }]);
  assert.match(s.turns[1].log[0], /they said: the second one/);
});

test('pictures: a swipe needs one, a thin tree gets one, a point outside is refused, a grid AI\'s points become pixels', async () => {
  const swipe = await run('a swipe needs a picture');
  assert.match(swipe.turns[1].log[0], /swipe 540,1600 to 540,600 → failed: needs a screenshot first; use look/);
  assert.deepEqual(swipe.turns.map((t) => t.shot), [false, true, true], 'the failure asks for a picture, and a swipe asks for the next one');
  assert.equal(swipe.acted.length, 1);
  const thin = await run('a thin tree gets a screenshot');
  assert.equal(thin.turns[0].shot, true);
  assert.match(thin.turns[1].log[0], /click_at 5000,5 → failed: that is outside the picture/);
  const grid = await run('a grid AI writes points');
  assert.equal(grid.turns[1].note, 'click_at: points must be on the 0-1000 grid.');
  assert.deepEqual(grid.acted, [{ type: 'click_at', x: 540, y: 1200, double: true }, { type: 'swipe', from: { x: 540, y: 1920 }, to: { x: 540, y: 720 } }]);
  assert.equal(grid.turns[0].coords, 'grid');
});

test('a streamed reply is read as it arrives, and a batch ender drops the steps after it', async () => {
  const s = await run('a streamed reply');
  assert.deepEqual(s.acted.map((a) => a.type), ['click']);
  assert.equal(s.turns[1].log.at(-1), '(2 more steps not run: the screen changed)');
});

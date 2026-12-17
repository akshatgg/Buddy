'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createAgentJob } = require('../shared/agent/loop');
const { el, fakeHands, brain, gate, step } = require('./helpers/agent-fakes');

const LIMITS = { maxSteps: 10, maxMs: 60_000, maxShots: 5 };
const lines = (...steps) => steps.map((s) => JSON.stringify(s)).join('\n');
const act = (action, say = '', extra = {}) => step(say, action, extra);
const FORM_ELEMENTS = [el('e1', 'textfield', 'Search'), el('e2', 'button', 'Go'), el('e3', 'button', 'Cancel'), el('e4', 'link', 'Help'), el('e5', 'link', 'About'), el('e6', 'text', 'Hello')];
const FORM = { title: 'Form', focused: 'e1', elements: FORM_ELEMENTS };
const renamed = (n) => FORM_ELEMENTS.map((e, i) => (i < n ? { ...e, name: `${e.name} 2` } : e));

/**
 * A version 2 job on a pretend Mac. `replies` are the AI's replies (lines of steps); `results(action, n)` adds to what
 * the hands answer for the nth act (changed, ms, code…). Every observation gets a gen, so a test can see which one an act got.
 */
function job({
  replies, screens = { form: FORM }, start = 'form', moves = {}, answers, limits = LIMITS, vision = true, format = 2, coords, results, fail, handovers, userAnswers,
  clock, now, abilities,
}) {
  const hands = fakeHands({ screens, start, moves, fail });
  let gen = 0;
  const observe = hands.observe.bind(hands);
  hands.observe = async (o) => ({ ...(await observe(o)), gen: (gen += 1) });
  const acted = [];
  const realAct = hands.act.bind(hands);
  hands.act = async (action, observation, options) => {
    const r = await realAct(action, observation, options);
    acted.push({ action, gen: observation.gen });
    const extra = r.ok && results ? results(action, acted.length - 1) : {};
    return { ...r, ...extra };
  };
  const b = brain(replies);
  const g = gate({ answers, handovers, userAnswers });
  const shown = [];
  const j = createAgentJob({
    goal: 'Search lofi', brain: b, hands, gate: g, show: (e) => shown.push(e), limits, vision, format, coords, clock, now, abilities, sleep: async () => {},
  });
  return { j, hands, b, g, shown, acted };
}
const done = (summary = 'Done.') => act({ type: 'done', summary });

test('a reply of three steps: one AI call, the steps acted in order on the screen the AI saw, each shown', async () => {
  const s = job({
    replies: [lines(act({ type: 'type', text: 'lofi', id: 'e1' }, 'Typing…'), act({ type: 'keys', combo: 'enter' }, 'Searching…'), act({ type: 'click', id: 'e2' }, 'Going…')), done()],
  });
  const r = await s.j.run();
  assert.strictEqual(r.end, 'done');
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['type', 'keys', 'click']);
  assert.strictEqual(s.b.inputs.length, 2, 'two AI calls, not four');
  assert.deepStrictEqual(s.shown.map((e) => e.text), ['Typing…', 'Searching…', 'Going…']);
  assert.deepStrictEqual(s.b.inputs[1].log, ['1. type "lofi" into e1 → ok', '2. keys "enter" → ok', '3. click e2 → ok']);
  const first = s.acted[0].gen;
  assert.strictEqual(s.acted.find((a) => a.action.type === 'click').gen, first, 'an element step gets the observation the AI saw');
  assert.strictEqual(r.timings.turns, 2);
  assert.strictEqual(r.timings.acts, 3);
});

test('the input says format 2; version 1 jobs send neither format nor coords and the brain gets only the signal', async () => {
  const v2 = job({ replies: [lines(done())] });
  await v2.j.run();
  assert.strictEqual(v2.b.inputs[0].format, 2);
  assert.ok(!('coords' in v2.b.inputs[0]));
  const v1 = job({ format: 1, replies: [act({ type: 'scroll', dir: 'down' }), done()] });
  await v1.j.run();
  assert.ok(!('format' in v1.b.inputs[0]) && !('coords' in v1.b.inputs[0]));
});

test('a batch ender ends the batch: the steps after it are dropped, said once, and the AI looks again', async () => {
  for (const ender of [
    { type: 'open_app', name: 'Safari' }, { type: 'open_url', url: 'https://example.com' }, { type: 'open_file', path: '/Users/a/doc.pdf' },
    { type: 'open_settings', page: 'sound' }, { type: 'menu', path: ['File', 'New'] }, { type: 'look' }, { type: 'wait', ms: 1 },
    { type: 'ask_user', question: 'Which one?' }, { type: 'handover', why: 'Please log in.' },
  ]) {
    const s = job({ handovers: [true], replies: [lines(act(ender), act({ type: 'scroll', dir: 'down' }), act({ type: 'scroll', dir: 'up' })), done()] });
    const r = await s.j.run();
    assert.strictEqual(r.end, 'done', ender.type);
    assert.ok(!s.hands.acts.some((a) => a.type === 'scroll'), `${ender.type} ended the batch`);
    assert.strictEqual(s.b.inputs[1].log.at(-1), '(2 more steps not run: the screen changed)', ender.type);
    assert.strictEqual(r.timings.dropped, 2, ender.type);
  }
});

test('zoom ends the batch and needs a picture; it counts as a shot for the next turn', async () => {
  const s = job({ replies: [lines(act({ type: 'look' })), lines(act({ type: 'zoom', x: 10, y: 10, w: 50, h: 20 }), act({ type: 'scroll', dir: 'down' })), done()] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['zoom']);
  assert.deepStrictEqual(s.hands.looks, [false, false, true, false, true], 'the turn after look and the turn after zoom each take a picture');
  const blind = job({ replies: [lines(act({ type: 'zoom', x: 1, y: 1, w: 5, h: 5 })), done()] });
  await blind.j.run();
  assert.strictEqual(blind.hands.acts.length, 0);
  assert.match(blind.b.inputs[1].log[0], /zoom 1,1 5x5 → failed: needs a screenshot first/);
});

test('a risky step is asked about; after it, yes or no, the batch ends', async () => {
  const flagged = job({ answers: ['yes'], replies: [lines(act({ type: 'click', id: 'e2' }, 'Sending…', { risky: true }), act({ type: 'scroll', dir: 'down' })), done()] });
  await flagged.j.run();
  assert.strictEqual(flagged.g.asked.length, 1);
  assert.deepStrictEqual(flagged.hands.acts.map((a) => a.type), ['click']);
  assert.strictEqual(flagged.b.inputs[1].log.at(-1), '(1 more step not run: a step needed a yes)');
  const no = job({ start: 'form', screens: { form: { ...FORM, elements: FORM_ELEMENTS } }, answers: ['no'], replies: [lines(act({ type: 'files', op: 'trash', path: '/Users/a/a.pdf' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await no.j.run();
  assert.strictEqual(no.hands.acts.length, 0);
  assert.deepStrictEqual(no.b.inputs[1].log, ['1. files trash "/Users/a/a.pdf" → the person said no', '(1 more step not run: a step needed a yes)']);
});

test('every step is checked on its own: a risky one in the middle asks, the safe ones before it do not', async () => {
  const s = job({ answers: ['yes'], replies: [lines(act({ type: 'scroll', dir: 'down' }), act({ type: 'files', op: 'trash', path: '/Users/a/a.pdf' }), act({ type: 'scroll', dir: 'up' })), done()] });
  await s.j.run();
  assert.deepStrictEqual(s.g.asked, [['ask', 'Move "a.pdf" in a to the Trash?']]);
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['scroll', 'files']);
});

test('a step that failed, or was refused, ends the batch', async () => {
  const failed = job({ fail: ['form:click:e2'], replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await failed.j.run();
  assert.deepStrictEqual(failed.b.inputs[1].log, ['1. click e2 → failed: it did not work', '(1 more step not run: a step did not work)']);
  const refused = job({ screens: { form: { ...FORM, secureFocused: true, elements: [el('e1', 'password-field', 'Password'), ...FORM_ELEMENTS.slice(1)] } }, replies: [lines(act({ type: 'type', text: 'x' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await refused.j.run();
  assert.match(refused.b.inputs[1].log[0], /not allowed/);
  assert.strictEqual(refused.hands.acts.length, 0);
  const unknownId = job({ replies: [lines(act({ type: 'click', id: 'e99' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await unknownId.j.run();
  assert.strictEqual(unknownId.hands.acts.length, 0);
});

test('a stale element ends the batch and the AI is told to read the new screen', async () => {
  const s = job({
    replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()],
  });
  const real = s.hands.act;
  s.hands.act = async (a, o, opts) => (a.type === 'click' ? { ok: false, code: 'stale_id', note: 'x' } : real(a, o, opts));
  await s.j.run();
  assert.deepStrictEqual(s.b.inputs[1].log, ['1. click e2 → stale: That element changed; here is the screen now.', '(1 more step not run: the screen changed)']);
  assert.strictEqual(s.hands.acts.length, 0);
});

test('no visible change: the step counts as done, the batch ends and the AI is told; done is refused once', async () => {
  const s = job({
    results: (a) => (a.type === 'click' ? { changed: false } : {}),
    replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done(), done()],
  });
  const r = await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['click']);
  assert.deepStrictEqual(s.b.inputs[1].log, [
    '1. click e2 → ok, no change',
    'No change on the screen after click e2. Check the target, or try another control.',
    '(1 more step not run: a step changed nothing)',
  ]);
  assert.strictEqual(s.b.inputs[2].note, 'Your last step changed nothing; look again before done.');
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.b.inputs.length, 3);
});

test('two no-changes in a row on the same element count as a failure; another element does not', async () => {
  const same = job({ results: () => ({ changed: false }), replies: [act({ type: 'click', id: 'e2' }), act({ type: 'click', id: 'e2' }), done()] });
  await same.j.run();
  assert.match(same.b.inputs[2].log.find((l) => l.startsWith('2.')), /^2\. click e2 → failed: still no change/);
  const other = job({ results: () => ({ changed: false }), replies: [act({ type: 'click', id: 'e2' }), act({ type: 'click', id: 'e3' }), done()] });
  await other.j.run();
  assert.match(other.b.inputs[2].log.find((l) => l.startsWith('2.')), /^2\. click e3 → ok, no change/);
});

test('changed missing (unknown) skips the no-change check; typing never asks for one', async () => {
  const s = job({ replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()], results: (a) => (a.type === 'scroll' ? { changed: false } : {}) });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['click', 'scroll']);
  assert.deepStrictEqual(s.b.inputs[1].log, ['1. click e2 → ok', '2. scroll down → ok']);
});

test('a big change ends the batch: another window, another app, a dialog, or over a third of the list', async () => {
  const screens = {
    form: FORM,
    retitled: { ...FORM, title: 'Other page' },
    otherApp: { ...FORM, app: { name: 'Mail', id: 'com.apple.mail' } },
    dialog: { ...FORM, dialog: 'Are you sure?' },
    third: { ...FORM, elements: renamed(3) },
    small: { ...FORM, elements: renamed(2) },
    typed: { ...FORM, elements: FORM_ELEMENTS.map((e) => (e.id === 'e1' ? { ...e, value: 'lofi' } : e)) },
  };
  for (const [to, ends] of [['retitled', true], ['otherApp', true], ['dialog', true], ['third', true], ['small', false], ['typed', false]]) {
    const s = job({ screens, moves: { 'form:click:e2': to }, replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()] });
    await s.j.run();
    assert.strictEqual(s.hands.acts.some((a) => a.type === 'scroll'), !ends, to);
    if (ends) assert.strictEqual(s.b.inputs[1].log.at(-1), '(1 more step not run: the screen changed)', to);
  }
});

test('a dialog that went away is a big change too', async () => {
  const screens = { form: { ...FORM, dialog: 'Save?' }, plain: FORM };
  const s = job({ screens, moves: { 'form:click:e2': 'plain' }, replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await s.j.run();
  assert.ok(!s.hands.acts.some((a) => a.type === 'scroll'));
});

test('only click, click_at, keys, pick and toggle look at the screen after acting; changed:false skips the look', async () => {
  const typing = job({ replies: [lines(act({ type: 'type', text: 'a', id: 'e1' }), act({ type: 'scroll', dir: 'down' }), act({ type: 'focus', id: 'e1' })), done()] });
  await typing.j.run();
  assert.deepStrictEqual(typing.hands.looks, [false, false], 'one look per turn only');
  const stuck = act({ type: 'stuck', reason: 'x' });
  const click = job({ replies: [lines(act({ type: 'click', id: 'e2' })), lines(stuck)] });
  await click.j.run();
  assert.deepStrictEqual(click.hands.looks, [false, false, false], 'a look after the click');
  const quiet = job({ results: () => ({ changed: false }), replies: [lines(act({ type: 'click', id: 'e2' })), lines(stuck)] });
  await quiet.j.run();
  assert.deepStrictEqual(quiet.hands.looks, [false, false]);
});

test('done first in a reply ends the job; done after acts in the same reply is not taken until the screen is seen', async () => {
  const first = job({ replies: [lines(done('All set.'))] });
  assert.strictEqual((await first.j.run()).line, 'All set.');
  const after = job({ replies: [lines(act({ type: 'type', text: 'lofi', id: 'e1' }), done('Searched.')), lines(done('Searched, I see it.'))] });
  const r = await after.j.run();
  assert.strictEqual(r.line, 'Searched, I see it.');
  assert.strictEqual(after.hands.acts.length, 1);
  assert.strictEqual(after.b.inputs.length, 2);
  assert.strictEqual(after.b.inputs[1].note, 'You said done after acting without seeing the result. Here is the screen now: reply done again if it is finished, or go on.');
  assert.deepStrictEqual(after.b.inputs[1].log, ['1. type "lofi" into e1 → ok']);
});

test('a stuck after acts ends the job at once', async () => {
  const s = job({ replies: [lines(act({ type: 'scroll', dir: 'down' }), act({ type: 'stuck', reason: 'No such button.' }))] });
  const r = await s.j.run();
  assert.strictEqual(r.end, 'stuck');
  assert.match(r.line, /No such button/);
});

test('counting: AI calls stop at maxSteps, acts at maxActions (3 times maxSteps by default)', async () => {
  const five = (k) => lines(...Array.from({ length: 5 }, (_, i) => act({ type: 'type', text: `t${k}${i}` })));
  const s = job({ limits: { ...LIMITS, maxSteps: 2 }, replies: [five(1), five(2), five(3)] });
  const r = await s.j.run();
  assert.strictEqual(r.end, 'limit');
  assert.strictEqual(r.line, "I couldn't finish in 2 steps.");
  assert.strictEqual(s.hands.acts.length, 6, '3 x 2 acts');
  const own = job({ limits: { ...LIMITS, maxSteps: 2, maxActions: 3 }, replies: [five(1), five(2)] });
  await own.j.run();
  assert.strictEqual(own.hands.acts.length, 3);
  const turns = job({ limits: { ...LIMITS, maxSteps: 2 }, replies: [lines(act({ type: 'look' })), lines(act({ type: 'look' })), lines(act({ type: 'look' }))] });
  const t = await turns.j.run();
  assert.strictEqual(t.timings.turns, 2);
});

test('the repeat check counts the same act at the same place in the reply on the same screen; a repeated key inside one reply is fine', async () => {
  const down = job({ replies: [lines(act({ type: 'keys', combo: 'down' }), act({ type: 'keys', combo: 'down' }), act({ type: 'keys', combo: 'down' })), done()] });
  assert.strictEqual((await down.j.run()).end, 'done');
  const again = lines(act({ type: 'scroll', dir: 'down' }));
  const loop = job({ replies: [again, again, again, done()] });
  assert.match((await loop.j.run()).line, /I keep trying the same thing/);
});

test('three failed acts in a row still end the job (across replies)', async () => {
  const bad = job({ fail: ['form:click:e2', 'form:click:e3', 'form:click:e4'], replies: [lines(act({ type: 'click', id: 'e2' })), lines(act({ type: 'click', id: 'e3' })), lines(act({ type: 'click', id: 'e4' })), done()] });
  assert.match((await bad.j.run()).line, /Three steps in a row did not work/);
});

test('a bad line ends the batch: the steps before it ran, the AI is told, the job goes on; two empty replies end it', async () => {
  const s = job({ replies: [`${lines(act({ type: 'scroll', dir: 'down' }))}\n{"say": "oops", "action": {"type": "click"\n${lines(act({ type: 'scroll', dir: 'up' }))}`, done()] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['scroll']);
  assert.ok(s.b.inputs[1].note);
  assert.strictEqual(s.b.inputs[1].log.at(-1), '(1 more step not run: your reply had a bad line)');
  const none = job({ replies: ['no json here', 'still none'] });
  const r = await none.j.run();
  assert.strictEqual(r.end, 'stuck');
  assert.match(r.line, /didn't make sense/);
  assert.match(none.b.inputs[1].note, /one JSON object per line/);
});

test('more than five steps in a reply: five run, the rest are dropped', async () => {
  const s = job({ replies: [lines(...Array.from({ length: 7 }, (_, i) => act({ type: 'type', text: `t${i}` }))), done()] });
  const r = await s.j.run();
  assert.strictEqual(s.hands.acts.length, 5);
  assert.strictEqual(r.timings.dropped, 2);
  assert.strictEqual(s.b.inputs[1].log.at(-1), '(2 more steps not run: too many steps in one reply)');
});

test('a step that gives output ends the batch so the AI reads it first', async () => {
  const s = job({ replies: [lines(act({ type: 'run', command: 'ls' }), act({ type: 'scroll', dir: 'down' })), done()] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['run']);
  assert.strictEqual(s.b.inputs[1].lastOutput, 'file1\nfile2');
  assert.strictEqual(s.b.inputs[1].log.at(-1), '(1 more step not run: read the output first)');
});

test('the person taking over ends the batch; a stop in the middle stops at once', async () => {
  let s;
  s = job({ handovers: [true], replies: [lines(act({ type: 'type', text: 'a' }), act({ type: 'type', text: 'b' })), done()] });
  const real = s.hands.act;
  s.hands.act = async (...a) => { s.j.pause(); return real(...a); };
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.text), ['a']);
  assert.strictEqual(s.g.asked[0][0], 'handover');
  s = job({ replies: [lines(act({ type: 'type', text: 'a' }), act({ type: 'type', text: 'b' })), done()] });
  const real2 = s.hands.act;
  s.hands.act = async (...a) => { const r = await real2(...a); s.j.stop('esc'); return r; };
  const r = await s.j.run();
  assert.strictEqual(r.end, 'stopped');
  assert.strictEqual(s.hands.acts.length, 1);
});

test('timings: turns, acts, dropped, times of each turn, and how it ended; no content', async () => {
  let t = 0;
  const s = job({
    clock: () => (t += 10), results: (a) => (a.type === 'click' ? { ms: 7 } : { ms: 3 }),
    replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'type', text: 'secret words' })), done()],
  });
  const r = await s.j.run();
  const { timings } = r;
  assert.deepStrictEqual(Object.keys(timings).sort(), ['acts', 'actMs', 'dropped', 'end', 'firstLineMs', 'replyMs', 'settleMs', 'totalMs', 'turns'].sort());
  assert.strictEqual(timings.turns, 2);
  assert.strictEqual(timings.acts, 2);
  assert.strictEqual(timings.dropped, 0);
  assert.strictEqual(timings.end, 'done');
  assert.strictEqual(timings.firstLineMs.length, 2);
  assert.strictEqual(timings.replyMs.length, 2);
  assert.strictEqual(timings.settleMs, 10);
  assert.ok(timings.totalMs > 0 && timings.actMs >= 0);
  assert.ok(!JSON.stringify(timings).includes('secret'));
  for (const kind of ['limit', 'stopped', 'stuck']) assert.ok('timings' in (await job({ replies: [lines(act({ type: 'stuck', reason: 'x' }))] }).j.run()), kind);
});

test('version 1 results carry timings too', async () => {
  const s = job({ format: 1, replies: [act({ type: 'scroll', dir: 'down' }), done()] });
  const r = await s.j.run();
  assert.strictEqual(r.timings.turns, 2);
  assert.strictEqual(r.timings.acts, 1);
  assert.strictEqual(r.timings.end, 'done');
});

// --- the 0-1000 grid ---

test('grid: points are turned into picture pixels before the risk check and the hands see them; the log keeps what the AI wrote', async () => {
  const s = job({ coords: 'grid', screens: { canvas: { elements: [el('e1', 'webarea', '')] } }, start: 'canvas', replies: [lines(act({ type: 'click_at', x: 500, y: 500 }), act({ type: 'drag', from: { x: 0, y: 0 }, to: { x: 1000, y: 1000 } })), done()] });
  const canonical = [];
  const real = s.hands.canonical.bind(s.hands);
  s.hands.canonical = async (a) => { canonical.push(a); return real(a); };
  await s.j.run();
  assert.strictEqual(s.b.inputs[0].coords, 'grid');
  assert.deepStrictEqual(s.hands.acts[0], { type: 'click_at', x: 50, y: 25 }, 'the fake picture is 100x50');
  assert.deepStrictEqual(canonical[0], { type: 'click_at', x: 50, y: 25 });
  assert.deepStrictEqual(s.hands.acts[1], { type: 'drag', from: { x: 0, y: 0 }, to: { x: 99, y: 49 } });
  assert.strictEqual(s.b.inputs[1].log[0], '1. click_at 500,500 → ok');
});

test('grid: a zoom box is converted too; values outside 0-1000 are a bad line', async () => {
  const s = job({ coords: 'grid', screens: { canvas: { elements: [el('e1', 'webarea', '')] } }, start: 'canvas', replies: [lines(act({ type: 'zoom', x: 100, y: 100, w: 500, h: 500 })), lines(act({ type: 'click_at', x: 1500, y: 5 })), done()] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts, [{ type: 'zoom', x: 10, y: 5, w: 50, h: 25 }]);
  assert.match(s.b.inputs[2].note, /0-1000/);
});

test('grid: with no picture, a point step fails as before; other steps are not touched', async () => {
  const s = job({ coords: 'grid', vision: false, replies: [lines(act({ type: 'click_at', x: 500, y: 500 })), lines(act({ type: 'click', id: 'e2' })), done()] });
  await s.j.run();
  assert.match(s.b.inputs[1].log[0], /click_at 500,500 → failed: needs a screenshot first/);
  assert.deepStrictEqual(s.hands.acts, [{ type: 'click', id: 'e2' }]);
});

// --- streaming ---

const tick = () => new Promise((resolve) => { setImmediate(resolve); });
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });
async function until(cond, what) {
  for (let i = 0; i < 200; i += 1) { if (cond()) return; await tick(); }
  throw new Error(`never happened: ${what}`);
}
/** A brain that streams: each turn is `(opts, input) => text`, and calls opts.onText with the pieces. */
function streamBrain(turns) {
  const inputs = [];
  return { inputs, async step(input, opts) { inputs.push(input); return turns.shift()(opts, input); } };
}
async function pour(opts, chunks) {
  for (const chunk of chunks) {
    await tick();
    if (opts.signal.aborted) throw abortError();
    opts.onText(chunk);
  }
  return chunks.join('');
}
function streamJob(turns, { screens = { form: FORM }, answers } = {}) {
  const hands = fakeHands({ screens, start: 'form' });
  const b = streamBrain(turns);
  const j = createAgentJob({ goal: 'x', brain: b, hands, gate: gate({ answers }), limits: LIMITS, format: 2, sleep: async () => {} });
  return { j, hands, b };
}
const S = (action) => JSON.stringify({ action });
const split = (text, size) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'));

test('streaming: lines split across chunks, and two lines in one chunk, run in order', async () => {
  const text = `${S({ type: 'type', text: 'one' })}\n${S({ type: 'type', text: 'two' })}\n${S({ type: 'type', text: 'three' })}\n`;
  for (const chunks of [split(text, 5), split(text, 1000), [`${S({ type: 'type', text: 'one' })}\n${S({ type: 'type', text: 'two' })}\n${S({ type: 'type', text: 'three' }).slice(0, 12)}`, `${S({ type: 'type', text: 'three' }).slice(12)}\n`]]) {
    const s = streamJob([(opts) => pour(opts, chunks), (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })])]);
    const r = await s.j.run();
    assert.strictEqual(r.end, 'done');
    assert.deepStrictEqual(s.hands.acts.map((a) => a.text), ['one', 'two', 'three']);
  }
});

test('streaming: the first step acts before the reply has ended', async () => {
  let ended = false;
  const s = streamJob([
    async (opts) => {
      opts.onText(`${S({ type: 'type', text: 'early' })}\n`);
      await until(() => s.hands.acts.length === 1, 'the first step to act while the reply is still coming');
      assert.strictEqual(ended, false);
      opts.onText(S({ type: 'type', text: 'late' }));
      ended = true;
      return `${S({ type: 'type', text: 'early' })}\n${S({ type: 'type', text: 'late' })}`;
    },
    (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })]),
  ]);
  const r = await s.j.run();
  assert.strictEqual(r.end, 'done');
  assert.deepStrictEqual(s.hands.acts.map((a) => a.text), ['early', 'late']);
  assert.ok(r.timings.firstLineMs[0] <= r.timings.replyMs[0]);
});

test('streaming: a batch ender aborts the rest of the stream; the dropped steps are counted', async () => {
  let abortedAt = null;
  const chunks = [`${S({ type: 'open_app', name: 'Safari' })}\n`, `${S({ type: 'scroll', dir: 'down' })}\n`, `${S({ type: 'scroll', dir: 'up' })}\n`, `${S({ type: 'scroll', dir: 'down' })}\n`];
  const s = streamJob([
    async (opts) => {
      opts.onText(chunks[0]);
      await until(() => opts.signal.aborted, 'the ender to abort the stream');
      abortedAt = s.hands.acts.length;
      throw abortError();
    },
    (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })]),
  ]);
  const r = await s.j.run();
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(abortedAt, 1, 'aborted once the open_app was done');
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['open_app']);
  assert.strictEqual(s.b.inputs.length, 2);
});

test('streaming: lines that arrive after the ender are dropped and counted, even if the stream was not cut in time', async () => {
  const s = streamJob([
    async (opts) => {
      opts.onText(`${S({ type: 'open_app', name: 'Safari' })}\n${S({ type: 'scroll', dir: 'down' })}\n`);
      opts.onText(`${S({ type: 'scroll', dir: 'up' })}\n`);
      return '';
    },
    (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })]),
  ]);
  const r = await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['open_app']);
  assert.strictEqual(r.timings.dropped, 2);
  assert.strictEqual(s.b.inputs[1].log.at(-1), '(2 more steps not run: the screen changed)');
});

test('streaming: a stop aborts the stream at once', async () => {
  let sawAbort = false;
  const s = streamJob([async (opts) => {
    opts.onText(`${S({ type: 'type', text: 'a' })}\n`);
    await until(() => s.hands.acts.length === 1, 'the step');
    s.j.stop('esc');
    sawAbort = opts.signal.aborted;
    throw abortError();
  }]);
  const r = await s.j.run();
  assert.strictEqual(r.end, 'stopped');
  assert.strictEqual(sawAbort, true);
});

test('streaming: a bad line stops the batch and the stream; a brain that never streams is read from its whole reply', async () => {
  const bad = streamJob([async (opts) => { opts.onText(`${S({ type: 'type', text: 'a' })}\n{"nope": 1}\n`); await until(() => opts.signal.aborted, 'the abort after a bad line'); throw abortError(); }, (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })])]);
  const r = await bad.j.run();
  assert.strictEqual(r.end, 'done');
  assert.deepStrictEqual(bad.hands.acts.map((a) => a.text), ['a']);
  assert.ok(bad.b.inputs[1].note);
  const whole = streamJob([async () => `${S({ type: 'type', text: 'x' })}\n${S({ type: 'type', text: 'y' })}`, async () => S({ type: 'done', summary: 'ok' })]);
  await whole.j.run();
  assert.deepStrictEqual(whole.hands.acts.map((a) => a.text), ['x', 'y']);
});

test('streaming: an AI error mid-reply ends the job as an error, after the step in progress finished', async () => {
  const err = Object.assign(new Error('boom secret'), { code: 'upstream' });
  const s = streamJob([async (opts) => { opts.onText(`${S({ type: 'type', text: 'a' })}\n`); await until(() => s.hands.acts.length === 1, 'the step'); throw err; }]);
  const r = await s.j.run();
  assert.strictEqual(r.end, 'error');
  assert.strictEqual(r.error, err);
  assert.strictEqual(r.line, 'Something went wrong (upstream).');
});

test('streaming: acts run strictly in order even when an earlier one is slow', async () => {
  const order = [];
  const s = streamJob([(opts) => pour(opts, [`${S({ type: 'type', text: 'slow' })}\n${S({ type: 'type', text: 'fast' })}\n`]), (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })])]);
  const real = s.hands.act.bind(s.hands);
  s.hands.act = async (a, o, opts) => { if (a.text === 'slow') { await tick(); await tick(); } order.push(a.text); return real(a, o, opts); };
  await s.j.run();
  assert.deepStrictEqual(order, ['slow', 'fast']);
});

test('a step that lands in a password app ends the batch, and the job stops before the AI sees it', async () => {
  const screens = { form: FORM, vault: { app: { name: '1Password', id: 'com.1password.1password' }, elements: [el('e1', 'button', 'Unlock')] } };
  const s = job({ screens, moves: { 'form:click:e2': 'vault' }, replies: [lines(act({ type: 'click', id: 'e2' }), act({ type: 'scroll', dir: 'down' })), done()] });
  const r = await s.j.run();
  assert.strictEqual(r.end, 'stuck');
  assert.strictEqual(r.line, "I don't touch password apps.");
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['click']);
  assert.strictEqual(s.b.inputs.length, 1);
});

test('grid also works with the one-step reply: converted before the hands, 0-1000 enforced', async () => {
  const canvas = { canvas: { elements: [el('e1', 'webarea', '')] } };
  const s = job({ format: 1, coords: 'grid', screens: canvas, start: 'canvas', replies: [act({ type: 'click_at', x: 500, y: 500 }), act({ type: 'click_at', x: 5000, y: 5 }), act({ type: 'done', summary: 'ok' })] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts, [{ type: 'click_at', x: 50, y: 25 }]);
  assert.match(s.b.inputs[2].note, /0-1000/);
  assert.strictEqual(s.b.inputs[0].coords, 'grid');
  assert.ok(!('format' in s.b.inputs[0]));
});

// --- review fixes ---

test('a step does not start after the person took over', async () => {
  const s = streamJob([
    async (opts) => {
      opts.onText(`${S({ type: 'type', text: 'one' })}\n`);
      await until(() => s.hands.acts.length === 1, 'the first step');
      await tick(); await tick();
      s.j.pause();
      opts.onText(`${S({ type: 'type', text: 'two' })}\n`);
      await tick(); await tick();
      return '';
    },
    (opts) => pour(opts, [S({ type: 'done', summary: 'ok' })]),
  ]);
  const g = { async ask() { return 'no'; }, async askUser() { return null; }, async handover() { return true; } };
  s.j = createAgentJob({ goal: 'x', brain: s.b, hands: s.hands, gate: g, limits: LIMITS, format: 2, sleep: async () => {} });
  const r = await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.text), ['one']);
  assert.strictEqual(r.end, 'done');
  assert.strictEqual(s.b.inputs[1].log.at(-1), '(1 more step not run: the person took over)');
  const early = job({ replies: [() => { early.j.pause(); return lines(act({ type: 'type', text: 'a' })); }, done()], handovers: [true] });
  await early.j.run();
  assert.strictEqual(early.hands.acts.length, 0, 'taken over while the AI wrote: not even the first step starts');
  assert.strictEqual(early.g.asked[0][0], 'handover');
});

test('typing with no id reads the screen again, so a password box reached by an earlier step is refused', async () => {
  const els = [el('e1', 'password-field', 'Password'), el('e2', 'textfield', 'User'), el('e3', 'button', 'Log in'), el('e4', 'link', 'Help'), el('e5', 'link', 'Forgot')];
  const screens = { login: { title: 'Login', focused: 'e2', elements: els }, inPassword: { title: 'Login', focused: 'e1', secureFocused: true, elements: els } };
  const s = job({ screens, start: 'login', moves: { 'login:focus:e1': 'inPassword' }, replies: [lines(act({ type: 'focus', id: 'e1' }), act({ type: 'type', text: 'hunter2' })), done()] });
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.type), ['focus']);
  assert.match(s.b.inputs[1].log[1], /type "hunter2" → not allowed: I don't type into password fields/);
});

test('a look, a wait or a fresh picture clears "no change", so done after it is believed', async () => {
  for (const between of [act({ type: 'look' }), act({ type: 'wait', ms: 1 })]) {
    const s = job({ results: (a) => (a.type === 'click' ? { changed: false } : {}), replies: [lines(act({ type: 'click', id: 'e2' })), lines(between), done()] });
    const r = await s.j.run();
    assert.strictEqual(r.end, 'done', between.action?.type ?? between.type);
    assert.strictEqual(s.b.inputs.length, 3);
    assert.ok(!s.b.inputs[2].note);
  }
  const poor = { poor: { elements: [el('e1', 'button', 'Go')] } }; // a poor tree: a picture comes with every turn
  const s = job({ screens: poor, start: 'poor', results: (a) => (a.type === 'click' ? { changed: false } : {}), replies: [lines(act({ type: 'click', id: 'e1' })), done()] });
  assert.strictEqual((await s.j.run()).end, 'done');
});

test('grid: a picture with no usable size is the same as no picture', async () => {
  for (const screen of [{ image: 'IMG', width: 0, height: 50 }, { image: 'IMG', height: 50 }, { image: 'IMG', width: NaN, height: 50 }]) {
    const s = job({ coords: 'grid', replies: [lines(act({ type: 'click_at', x: 500, y: 500 })), done()] });
    const real = s.hands.observe;
    s.hands.observe = async (o) => ({ ...(await real(o)), screen });
    await s.j.run();
    assert.strictEqual(s.hands.acts.length, 0);
    assert.match(s.b.inputs[1].log[0], /click_at 500,500 → failed: needs a screenshot first/);
  }
});

test('pixels: a point or box outside the last picture is refused, after any grid conversion', async () => {
  const canvas = { canvas: { elements: [el('e1', 'webarea', '')] } }; // the fake picture is 100x50
  const out = [{ type: 'click_at', x: 101, y: 5 }, { type: 'click_at', x: 5, y: -1 }, { type: 'drag', from: { x: 1, y: 1 }, to: { x: 5, y: 51 } }, { type: 'zoom', x: 90, y: 10, w: 20, h: 10 }];
  for (const action of out) {
    const s = job({ screens: canvas, start: 'canvas', replies: [lines(act(action), act({ type: 'type', text: 'x' })), done()] });
    await s.j.run();
    assert.strictEqual(s.hands.acts.length, 0, JSON.stringify(action));
    assert.match(s.b.inputs[1].log[0], /failed: that is outside the picture/);
  }
  const inside = job({ screens: canvas, start: 'canvas', replies: [lines(act({ type: 'click_at', x: 100, y: 50 })), done()] });
  await inside.j.run();
  assert.strictEqual(inside.hands.acts.length, 1, 'the far edge is on the picture');
});

test('streaming: text that comes after the reply ended is ignored; an empty piece is not a stream', async () => {
  let late;
  const s = streamJob([
    async (opts) => { late = opts.onText; opts.onText(`${S({ type: 'type', text: 'a' })}\n`); return S({ type: 'type', text: 'a' }); },
    async () => { late(`${S({ type: 'type', text: 'ghost' })}\n`); return S({ type: 'done', summary: 'ok' }); },
  ]);
  await s.j.run();
  assert.deepStrictEqual(s.hands.acts.map((a) => a.text), ['a']);
  const empty = streamJob([async (opts) => { opts.onText(''); return `${S({ type: 'type', text: 'whole' })}`; }, async () => S({ type: 'done', summary: 'ok' })]);
  await empty.j.run();
  assert.deepStrictEqual(empty.hands.acts.map((a) => a.text), ['whole']);
  const blank = streamJob([async (opts) => { opts.onText('\n'); return `${S({ type: 'type', text: 'whole2' })}`; }, async () => S({ type: 'done', summary: 'ok' })]);
  await blank.j.run();
  assert.deepStrictEqual(blank.hands.acts.map((a) => a.text), ['whole2'], 'nothing came as steps: the whole reply is read');
});

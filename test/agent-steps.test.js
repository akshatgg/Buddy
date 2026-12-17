'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseStep, parseSteps, createStepReader, describe, BATCH_ENDERS, MAX_BATCH } = require('../shared/agent/actions');

const line = (action, extra = {}) => JSON.stringify({ say: 'Doing it…', action, ...extra });
const types = (r) => r.steps.map((s) => s.action.type);

test('zoom is an action: a box of four numbers, above zero in size', () => {
  const step = parseStep(line({ type: 'zoom', x: 10.4, y: '20', w: 300, h: 200 }));
  assert.deepStrictEqual(step.action, { type: 'zoom', x: 10, y: 20, w: 300, h: 200 });
  assert.match(parseStep(line({ type: 'zoom', x: 10, y: 20, w: 0, h: 5 })).error, /zoom/);
  assert.match(parseStep(line({ type: 'zoom', x: -1, y: 20, w: 5, h: 5 })).error, /zoom/);
  assert.match(parseStep(line({ type: 'zoom', x: 1, y: 2 })).error, /"w"/);
  assert.strictEqual(describe({ type: 'zoom', x: 10, y: 20, w: 300, h: 200 }), 'zoom 10,20 300x200');
});

test('batch enders are the actions after which the screen must be looked at again', () => {
  assert.deepStrictEqual([...BATCH_ENDERS].sort(), ['ask_user', 'handover', 'look', 'menu', 'open_app', 'open_file', 'open_settings', 'open_url', 'wait', 'zoom']);
  assert.strictEqual(MAX_BATCH, 5);
});

test('one JSON object (a version 1 reply) is a batch of one, also written over several lines or in a fence', () => {
  const one = line({ type: 'click', id: 'e1' }, { thought: 'x' });
  assert.deepStrictEqual(types(parseSteps(one)), ['click']);
  assert.deepStrictEqual(types(parseSteps(JSON.stringify({ say: 'a', action: { type: 'look' } }, null, 2))), ['look']);
  assert.deepStrictEqual(types(parseSteps(`Sure!\n\`\`\`json\n${one}\n\`\`\``)), ['click']);
  assert.deepStrictEqual(parseSteps(one), { steps: [parseStep(one)], dropped: 0, error: null });
});

test('lines: each JSON line is a step; blanks, fences and prose are skipped', () => {
  const text = [
    'Okay, here is what I will do:', '```', '',
    line({ type: 'click', id: 'e14' }), '',
    'then I type it', line({ type: 'type', text: 'lofi' }),
    line({ type: 'keys', combo: 'enter' }), '```',
  ].join('\n');
  const r = parseSteps(text);
  assert.deepStrictEqual(types(r), ['click', 'type', 'keys']);
  assert.strictEqual(r.error, null);
  assert.strictEqual(r.dropped, 0);
});

test('the same step reading as parseStep: say, risky, a thought is ignored', () => {
  const r = parseSteps([line({ type: 'click', id: 'e1' }, { risky: true }), line({ type: 'look' }, { thought: 'why' })].join('\n'));
  assert.strictEqual(r.steps[0].risky, true);
  assert.strictEqual(r.steps[0].say, 'Doing it…');
  assert.strictEqual(r.steps[1].thought, 'why', 'parseStep keeps it, the loop never shows it');
});

test('more than 5 steps: the rest are dropped and counted', () => {
  const r = parseSteps(Array.from({ length: 8 }, (_, i) => line({ type: 'scroll', dir: i % 2 ? 'up' : 'down' })).join('\n'));
  assert.strictEqual(r.steps.length, 5);
  assert.strictEqual(r.dropped, 3);
  assert.strictEqual(r.error, null);
});

test('a bad JSON line ends the batch there and is reported; the lines after it are dropped', () => {
  const r = parseSteps([line({ type: 'click', id: 'e1' }), '{"say": "oops", "action": {"type": "click"', line({ type: 'look' }), line({ type: 'wait', ms: 5 })].join('\n'));
  assert.deepStrictEqual(types(r), ['click']);
  assert.ok(r.error);
  assert.strictEqual(r.dropped, 2);
  const invalid = parseSteps([line({ type: 'click', id: 'e1' }), line({ type: 'click', id: 'nope' }), line({ type: 'look' })].join('\n'));
  assert.deepStrictEqual(types(invalid), ['click']);
  assert.match(invalid.error, /click: "id" must be an element id/);
  assert.strictEqual(invalid.dropped, 1);
});

test('nothing usable: no steps and a reason in words; prose alone says so', () => {
  assert.deepStrictEqual(parseSteps('I will click it'), { steps: [], dropped: 0, error: 'Reply with one JSON object per line, and nothing else.' });
  assert.deepStrictEqual(parseSteps(''), { steps: [], dropped: 0, error: 'Reply with one JSON object per line, and nothing else.' });
  const bad = parseSteps(JSON.stringify({ say: 'hi' }));
  assert.deepStrictEqual(bad.steps, []);
  assert.match(bad.error, /action/);
});

test('abilities: a step the device cannot do is a bad line', () => {
  const r = parseSteps([line({ type: 'look' }), line({ type: 'run', command: 'ls' })].join('\n'), { abilities: ['look'] });
  assert.deepStrictEqual(types(r), ['look']);
  assert.match(r.error, /run/);
});

test('grid: points outside 0-1000 are a bad line', () => {
  const r = parseSteps([line({ type: 'click_at', x: 10, y: 20 }), line({ type: 'click_at', x: 1500, y: 20 })].join('\n'), { grid: true });
  assert.strictEqual(r.steps.length, 1);
  assert.match(r.error, /0-1000/);
  assert.strictEqual(parseSteps(line({ type: 'click_at', x: 1500, y: 20 }), { grid: true }).steps.length, 0);
  assert.strictEqual(parseSteps(line({ type: 'click_at', x: 1500, y: 20 })).steps.length, 1, 'pixels need no such check');
});

test('a string that holds a raw line break still reads', () => {
  const r = parseSteps('{"say": "Typing…", "action": {"type": "type", "text": "a\nb"}}\n' + line({ type: 'keys', combo: 'enter' }));
  assert.deepStrictEqual(types(r), ['type', 'keys']);
  assert.strictEqual(r.steps[0].action.text, 'a\nb');
});

test('the reader hands over steps as lines complete, however the text is cut into chunks', () => {
  const a = line({ type: 'click', id: 'e1' });
  const b = line({ type: 'keys', combo: 'enter' });
  const text = `${a}\n${b}\n`;
  for (const size of [1, 3, 7, 50, text.length]) {
    const reader = createStepReader();
    const got = [];
    for (let i = 0; i < text.length; i += size) got.push(...reader.push(text.slice(i, i + size)));
    got.push(...reader.end());
    assert.deepStrictEqual(got.map((e) => e.step?.action.type), ['click', 'keys'], `chunks of ${size}`);
  }
  const reader = createStepReader();
  assert.deepStrictEqual(reader.push(a.slice(0, 20)), [], 'half a line waits');
  const first = reader.push(`${a.slice(20)}\n${b.slice(0, 5)}`);
  assert.strictEqual(first.length, 1, 'the line is out as soon as its end arrives; the next waits');
  assert.strictEqual(first[0].step.action.type, 'click');
  assert.deepStrictEqual(reader.end().map((e) => e.step?.action.type), [undefined], 'a cut-off last line is a bad one');
});

test('the reader: a last line without a newline is read at the end; two lines in one chunk come out in order', () => {
  const reader = createStepReader();
  const out = reader.push(`${line({ type: 'look' })}\n${line({ type: 'wait', ms: 5 })}`);
  assert.deepStrictEqual(out.map((e) => e.step.action.type), ['look']);
  assert.deepStrictEqual(reader.end().map((e) => e.step.action.type), ['wait']);
});

test('the reader: after a bad line or the fifth step, later steps are only counted as dropped', () => {
  const reader = createStepReader({ max: 2 });
  const got = reader.push([line({ type: 'look' }), line({ type: 'look' }), line({ type: 'look' }), 'prose', line({ type: 'look' })].join('\n') + '\n');
  assert.deepStrictEqual(got.map((e) => Object.keys(e)[0]), ['step', 'step', 'dropped', 'dropped']);
  const r2 = createStepReader();
  const got2 = r2.push(`{"nope": \n${line({ type: 'look' })}\n`);
  assert.deepStrictEqual(got2.map((e) => Object.keys(e)[0]), ['bad', 'dropped']);
});

test('the reader: a step written over several lines is one step; a new step line cuts a broken one off', () => {
  const pretty = JSON.stringify({ say: 'a', action: { type: 'click', id: 'e3' } }, null, 2);
  const r = createStepReader();
  assert.deepStrictEqual([...r.push(`${pretty}\n`), ...r.end()].map((e) => e.step?.action.type), ['click']);
  const r2 = createStepReader();
  const out = [...r2.push('{"say": "x", "action": {"type": "click"\n' + line({ type: 'look' }) + '\n'), ...r2.end()];
  assert.deepStrictEqual(out.map((e) => Object.keys(e)[0]), ['bad', 'dropped']);
});

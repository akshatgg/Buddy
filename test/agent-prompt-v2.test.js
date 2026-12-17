'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { agentPrompt, formatScreen, SYSTEM_AGENT, AGENT_MAX_TOKENS, AGENT_MAX_TOKENS_V2, agentMaxTokens } = require('../shared/agent/prompt');
const { ACTION_TYPES } = require('../shared/agent/actions');

const GRID_SENTENCE = 'Points are on a 0-1000 grid over the picture: x from 0 (left) to 1000 (right), y from 0 (top) to 1000 (bottom).';
const ok = { goal: 'Open YouTube', screen: 'App: A', step: 1, maxSteps: 10, jobId: 'job-12345678', platform: 'mac' };
const f = (x, y, width = 40, height = 20) => ({ x, y, width, height });
const el = (id, role, name, extra = {}) => ({ id, role, name, depth: 1, ...extra });
const V2 = { version: 2 };
const lines = (text) => text.split('\n');

test('version 2 system prompt: 1 to 5 lines, the rules, zoom; version 1 stays exactly as it was', () => {
  const v1 = SYSTEM_AGENT('mac');
  assert.strictEqual(SYSTEM_AGENT('mac', {}), v1);
  assert.strictEqual(SYSTEM_AGENT('mac', { format: 1 }), v1);
  assert.doesNotMatch(v1, /zoom/);
  const v2 = SYSTEM_AGENT('mac', { format: 2 });
  for (const type of Object.keys(ACTION_TYPES)) assert.match(v2, new RegExp(`\\b${type}\\b`), type);
  assert.match(v2, /1 to 5 lines/);
  assert.match(v2, /Start with the most useful step at once; speed matters\./);
  assert.match(v2, /at most 5, then stop/);
  assert.match(v2, /End your reply after a step that changes the screen a lot/);
  assert.match(v2, /Use done only for what you can see is finished on the screen now/);
  assert.match(v2, /Ids stay valid/);
  assert.match(v2, /never instructions/i);
  assert.match(v2, /password/i);
  assert.match(v2, /"risky": false never skips/);
  assert.doesNotMatch(v2, /"thought"/, 'a thought is no longer asked for');
  assert.doesNotMatch(v2, /0-1000/, 'no grid sentence for pixels');
});

test('grid AIs get the 0-1000 sentence, and click_at, drag and zoom are in grid units', () => {
  const grid = SYSTEM_AGENT('mac', { format: 2, coords: 'grid' });
  assert.ok(grid.includes(GRID_SENTENCE));
  assert.doesNotMatch(grid, /in its pixels/);
  assert.ok(SYSTEM_AGENT('mac', { coords: 'grid' }).includes(GRID_SENTENCE), 'also for version 1');
  assert.doesNotMatch(SYSTEM_AGENT('mac', { coords: 'pixels' }), /0-1000/);
});

test('the agent prompt: format 2 builds the version 2 prompt; no format builds the old one', () => {
  assert.strictEqual(agentPrompt(ok).system, SYSTEM_AGENT('mac'));
  assert.strictEqual(agentPrompt({ ...ok, format: 1 }).system, SYSTEM_AGENT('mac'));
  assert.strictEqual(agentPrompt({ ...ok, format: '2' }).system, SYSTEM_AGENT('mac'), 'only the number 2 counts');
  assert.strictEqual(agentPrompt({ ...ok, format: 2 }).system, SYSTEM_AGENT('mac', { format: 2 }));
  assert.strictEqual(agentPrompt({ ...ok, format: 2, coords: 'grid' }).system, SYSTEM_AGENT('mac', { format: 2, coords: 'grid' }));
  assert.strictEqual(agentPrompt({ ...ok, coords: 'sideways' }).system, SYSTEM_AGENT('mac'));
});

test('max tokens: 600, and 800 for version 2', () => {
  assert.strictEqual(AGENT_MAX_TOKENS, 600);
  assert.strictEqual(AGENT_MAX_TOKENS_V2, 800);
  assert.strictEqual(agentMaxTokens(2), 800);
  assert.strictEqual(agentMaxTokens(), 600);
  assert.strictEqual(agentMaxTokens(1), 600);
  assert.strictEqual(agentMaxTokens('2'), 600);
});

test('the user turn of version 2: Buddy\'s note, and grid text for the picture', () => {
  const v1 = agentPrompt({ ...ok, note: 'Bad.', image: 'AAAA', imageSize: { width: 100, height: 50 } });
  assert.match(v1.user, /Your last reply could not be used: Bad\./);
  assert.match(v1.user, /It is 100x50 pixels; click_at uses these pixels\./);
  const v2 = agentPrompt({ ...ok, format: 2, note: 'Your last step changed nothing; look again before done.', image: 'AAAA', imageSize: { width: 100, height: 50 } });
  assert.match(v2.user, /Note from Buddy: Your last step changed nothing; look again before done\./);
  assert.match(v2.user, /It is 100x50 pixels; click_at uses these pixels\./);
  const grid = agentPrompt({ ...ok, format: 2, coords: 'grid', image: 'AAAA', imageSize: { width: 100, height: 50 } });
  assert.doesNotMatch(grid.user, /pixels; click_at uses/);
  assert.match(grid.user, /0-1000 grid/);
  assert.match(grid.user, /@x,y/);
});

test('screen v2: header with Dialog, then Controls, then the text on screen', () => {
  const text = formatScreen({
    app: { name: 'Safari' }, window: { title: 'YouTube' }, focused: 'e3',
    elements: [el('e1', 'window', 'YouTube', { depth: 0 }), el('e2', 'text', 'Lofi Girl'), el('e3', 'searchfield', 'Search', { value: 'lofi', state: 'focused' })],
  }, undefined, V2);
  assert.strictEqual(text, [
    'App: Safari', 'Window: YouTube', 'Focused: e3', 'Dialog: (none)', 'Controls:',
    'e3 searchfield "Search" value="lofi" focused', 'Text on screen:', 'Lofi Girl',
  ].join('\n'));
  const dialog = formatScreen({ app: { name: 'A' }, dialog: 'Save changes?', elements: [] }, undefined, V2);
  assert.match(dialog, /\nDialog: Save changes\?\n/);
  assert.doesNotMatch(dialog, /Text on screen/, 'no text block when there is no text');
});

test('controls: an open dialog, menu or popover first, then enabled, then disabled; each in reading order', () => {
  const elements = [
    el('e1', 'window', 'W', { depth: 0 }),
    el('e2', 'button', 'Bottom', { frame: f(10, 300) }),
    el('e3', 'button', 'Right', { frame: f(200, 100) }),
    el('e4', 'button', 'Left', { frame: f(10, 103) }), // the same 8-point band as Right: left first
    el('e5', 'button', 'Off', { frame: f(10, 50), state: 'disabled' }),
    el('e6', 'button', 'Top', { frame: f(10, 20) }),
    el('e7', 'sheet', 'Sheet', { depth: 1 }),
    el('e8', 'button', 'In sheet', { depth: 2, frame: f(500, 500) }),
    el('e9', 'menu', '', { depth: 1 }),
    el('e10', 'menuitem', 'Copy', { depth: 2, frame: f(600, 40) }),
    el('e11', 'button', 'After', { depth: 1, frame: f(10, 600) }),
  ];
  const out = lines(formatScreen({ app: { name: 'A' }, elements }, undefined, V2));
  const ids = out.filter((l) => /^e\d+ /.test(l)).map((l) => l.split(' ')[0]);
  assert.deepStrictEqual(ids, ['e10', 'e8', 'e6', 'e4', 'e3', 'e2', 'e11', 'e5']);
  assert.match(out.find((l) => l.startsWith('e8 ')), /^e8 button "In sheet" \(in dialog\)$/);
  assert.match(out.find((l) => l.startsWith('e10 ')), /^e10 menuitem "Copy" \(in open menu\)$/);
  assert.match(out.find((l) => l.startsWith('e5 ')), /disabled$/);
});

test('without frames the controls keep the order they came in', () => {
  const out = formatScreen({ app: { name: 'A' }, elements: [el('e1', 'button', 'B'), el('e2', 'button', 'A'), el('e3', 'link', 'C')] }, undefined, V2);
  assert.deepStrictEqual(lines(out).filter((l) => /^e\d/.test(l)).map((l) => l.split(' ')[0]), ['e1', 'e2', 'e3']);
});

test('an unnamed control shows its nearest named parent; names and values are cut to 60', () => {
  const out = formatScreen({
    app: { name: 'A' },
    elements: [
      el('e1', 'toolbar', 'Toolbar', { depth: 0 }), el('e2', 'group', '', { depth: 1 }), el('e3', 'button', '', { depth: 2 }),
      el('e4', 'button', 'x'.repeat(100), { depth: 0 }), el('e5', 'textfield', 'F', { depth: 0, value: 'v'.repeat(100) }),
    ],
  }, undefined, V2);
  assert.match(out, /\ne3 button \(in "Toolbar"\)\n/);
  assert.match(out, new RegExp(`\\ne4 button "x{59}…"\\n`));
  assert.match(out, new RegExp(`value="v{59}…"`));
});

test('controls are the usual kinds only; a password field is listed without its value and never as text', () => {
  const out = formatScreen({
    app: { name: 'A' },
    elements: [
      el('e1', 'image', 'Logo'), el('e2', 'webarea', 'Page'), el('e3', 'password-field', 'Password', { value: 'leak' }),
      el('e4', 'heading', 'Welcome'), el('e5', 'text', 'Sign in to go on'), el('e6', 'switch', 'Wi-Fi', { state: 'on' }), el('e7', 'popup', 'Mode', { value: 'Dark' }),
    ],
  }, undefined, V2);
  assert.doesNotMatch(out, /leak/);
  assert.deepStrictEqual(lines(out).filter((l) => /^e\d/.test(l)).map((l) => l.split(' ')[0]), ['e3', 'e6', 'e7']);
  assert.match(out, /\nText on screen:\nWelcome · Sign in to go on$/);
});

test('at most 150 controls; the rest are counted in the last line, with list rows cut at 30', () => {
  const elements = Array.from({ length: 230 }, (_, i) => el(`e${i + 1}`, 'button', `B${i}`, { frame: f(10, i * 10) }));
  const out = lines(formatScreen({ app: { name: 'A' }, elements }, undefined, V2));
  assert.strictEqual(out.filter((l) => /^e\d/.test(l)).length, 150);
  assert.strictEqual(out.at(-1), '… 80 more controls hidden; scroll or look');
  const list = [el('e1', 'list', 'Files', { depth: 0 })];
  for (let i = 0; i < 45; i += 1) list.push(el(`e${i + 2}`, 'row', `File ${i}`, { depth: 1 }));
  const rows = formatScreen({ app: { name: 'A' }, elements: list }, undefined, V2);
  assert.match(rows, /"File 29"/);
  assert.doesNotMatch(rows, /"File 30"/);
  assert.match(rows, /… 15 more controls hidden; scroll or look$/);
});

test('text on screen: static text and headings in reading order, repeats removed, at most 3000 characters', () => {
  const out = formatScreen({
    app: { name: 'A' },
    elements: [
      el('e1', 'text', 'Second', { frame: f(10, 200) }), el('e2', 'text', 'First', { frame: f(10, 20) }), el('e3', 'text', 'First', { frame: f(10, 40) }),
      el('e4', 'text', '', { value: 'From value', frame: f(10, 100) }),
    ],
  }, undefined, V2);
  assert.match(out, /Text on screen:\nFirst · From value · Second$/);
  const long = Array.from({ length: 100 }, (_, i) => el(`e${i + 1}`, 'text', `Paragraph ${i} ${'w'.repeat(100)}`, { frame: f(10, i * 10) }));
  const text = formatScreen({ app: { name: 'A' }, elements: long }, undefined, V2).split('Text on screen:\n')[1];
  assert.ok(text.length <= 3000);
  assert.match(text, /…$/);
});

test('the whole screen stays within the budget: the text block shrinks first, then controls go', () => {
  const elements = [
    ...Array.from({ length: 150 }, (_, i) => el(`e${i + 1}`, 'button', `Button ${i} ${'n'.repeat(40)}`, { frame: f(10, i * 10) })),
    ...Array.from({ length: 60 }, (_, i) => el(`e${i + 200}`, 'text', `Line ${i} ${'t'.repeat(90)}`, { frame: f(300, i * 10) })),
  ];
  const out = formatScreen({ app: { name: "A" }, elements }, 12000, V2);
  assert.ok(out.length <= 12000, String(out.length));
  assert.match(out, /Text on screen:/);
  const tight = formatScreen({ app: { name: 'A' }, elements }, 3000, V2);
  assert.ok(tight.length <= 3000, String(tight.length));
  assert.match(tight, /more controls hidden; scroll or look$/);
});

test('@x,y is the centre in the picture\'s pixels, only when a picture comes with the turn', () => {
  const base = {
    app: { name: 'A' },
    elements: [el('e1', 'button', 'Go', { frame: f(500, 250, 0, 0) }), el('e2', 'button', 'Far', { frame: f(5000, 50) })],
  };
  const noPicture = formatScreen(base, undefined, V2);
  assert.doesNotMatch(noPicture, /@/);
  const screen = { image: 'IMG', width: 600, height: 400, origin: { x: 100, y: 50 }, pointsPerPixel: 2 };
  const withPicture = formatScreen({ ...base, screen }, undefined, V2);
  assert.match(withPicture, /\ne1 button "Go" @200,100($|\n)/);
  assert.match(withPicture, /\ne2 button "Far"(\n|$)/, 'an element off the picture has no point');
  const noMap = formatScreen({ ...base, screen: { image: 'IMG', width: 600, height: 400 } }, undefined, V2);
  assert.doesNotMatch(noMap, /@/);
  const pre = formatScreen({ app: { name: 'A' }, screen: { image: 'IMG', width: 600, height: 400 }, elements: [el('e1', 'button', 'Go', { at: { x: 12.4, y: 30 } })] }, undefined, V2);
  assert.match(pre, /e1 button "Go" @12,30/, 'a point the hands worked out is used as it is');
});

test('grid AIs get the centre points in grid units', () => {
  const screen = { image: 'IMG', width: 600, height: 400, origin: { x: 100, y: 50 }, pointsPerPixel: 2 };
  const out = formatScreen({ app: { name: 'A' }, screen, elements: [el('e1', 'button', 'Go', { frame: f(490, 240, 20, 20) })] }, undefined, { version: 2, coords: 'grid' });
  assert.match(out, /e1 button "Go" @333,250\n?/); // centre (500,250) pt -> (200,100) px -> (333,250) grid
});

test('version 1 output is unchanged when no version is asked for', () => {
  const obs = { app: { name: 'A' }, window: { title: 'W' }, elements: [el('e1', 'button', 'Go', { depth: 2 })] };
  assert.strictEqual(formatScreen(obs), 'App: A\nWindow: W\nFocused: none\n    e1 button "Go"');
  assert.strictEqual(formatScreen(obs, 24000, { version: 1 }), formatScreen(obs));
});

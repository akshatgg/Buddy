import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { createInstinctOrbit, ORBIT_TURN } from '../src/renderer/buddy/instinct-orbit.js';
import { RING } from '../src/renderer/buddy/symbols.js';

// A page made just big enough for it: elements that keep what they are given.
function fakeRoot() {
  const create = (tag) => {
    const el = {
      tag,
      children: [],
      parent: null,
      attributes: {},
      vars: {},
      style: { display: '', setProperty: (name, value) => { el.vars[name] = value; } },
      className: '',
      setAttribute: (name, value) => { el.attributes[name] = value; },
      append(...nodes) {
        for (const node of nodes) {
          node.parent = el;
          el.children.push(node);
        }
      },
      remove() {
        if (el.parent) el.parent.children = el.parent.children.filter((child) => child !== el);
        el.parent = null;
      },
    };
    return el;
  };
  const root = create('div');
  root.ownerDocument = { createElement: create };
  return root;
}

test('createInstinctOrbit puts one hidden span.buddy-instinct with the logo in the symbols container', () => {
  const root = fakeRoot();
  const orbit = createInstinctOrbit(root);
  assert.strictEqual(root.children.length, 1);
  const [el] = root.children;
  assert.strictEqual(el.tag, 'span');
  assert.strictEqual(el.className, 'buddy-instinct');
  assert.strictEqual(el.attributes['aria-hidden'], 'true');
  assert.strictEqual(el.style.display, 'none', 'not working: nothing shows and nothing animates');
  assert.strictEqual(el.children.length, 1);
  const [img] = el.children;
  assert.strictEqual(img.tag, 'img');
  assert.strictEqual(img.src, '../common/instinct-logo.png');
  assert.strictEqual(img.alt, '');
  assert.deepStrictEqual(Object.keys(orbit).sort(), ['pause', 'set']);
});

test("it starts where the dizzy stars' ring starts, on the ring", () => {
  const root = fakeRoot();
  createInstinctOrbit(root);
  assert.strictEqual(root.children[0].vars['--x'], String(RING.a));
  assert.strictEqual(root.children[0].vars['--y'], String(RING.y));
  assert.strictEqual(ORBIT_TURN, 2.4);
});

test('set(true) shows it, set(false) hides it; only true counts', () => {
  const root = fakeRoot();
  const orbit = createInstinctOrbit(root);
  const el = root.children[0];
  orbit.set(true);
  assert.strictEqual(el.style.display, '');
  orbit.set(false);
  assert.strictEqual(el.style.display, 'none');
  orbit.set(true);
  orbit.set('yes');
  assert.strictEqual(el.style.display, 'none');
  orbit.set(undefined);
  assert.strictEqual(el.style.display, 'none');
});

test('pause(true) hides it, pause(false) shows it again if it is working', () => {
  const root = fakeRoot();
  const orbit = createInstinctOrbit(root);
  const el = root.children[0];
  orbit.pause(true);
  orbit.set(true);
  assert.strictEqual(el.style.display, 'none', 'working but paused: hidden, no animation runs');
  orbit.pause(false);
  assert.strictEqual(el.style.display, '');
  orbit.pause(true);
  assert.strictEqual(el.style.display, 'none');
  orbit.set(false);
  orbit.pause(false);
  assert.strictEqual(el.style.display, 'none', 'not working: it stays hidden');
});

test('it stays where it is, however often it is told the same thing', () => {
  const root = fakeRoot();
  const orbit = createInstinctOrbit(root);
  orbit.set(true);
  orbit.set(true);
  orbit.pause(false);
  orbit.pause(false);
  assert.strictEqual(root.children.length, 1);
  assert.strictEqual(root.children[0].children.length, 1);
});

// instinct-orbit.css and the page: read from the files, as symbols.test.mjs does for symbols.css.
const read = (name) => fs.readFileSync(new URL(`../src/renderer/buddy/${name}`, import.meta.url), 'utf8');
const css = read('instinct-orbit.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = css.match(new RegExp(`(?:^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(m, `a rule for ${selector}`);
  return m[1];
};

test('the badge is a white circle 0.3 of the head wide, circling on its own keyframes once in 2.4 s', () => {
  const r = rule('.buddy-instinct');
  assert.match(r, /--size:\s*max\(\d+px,\s*calc\(var\(--head-w\)\s*\*\s*0\.3\)\)/);
  assert.match(r, /border-radius:\s*50%/);
  assert.match(r, /overflow:\s*hidden/);
  assert.match(r, /background:\s*#fff/);
  assert.match(r, /box-shadow/);
  assert.match(r, /pointer-events:\s*none/);
  assert.match(r, /animation:\s*buddy-instinct-orbit 2\.4s linear infinite/);
  assert.match(r, /left:\s*calc\(var\(--head-x\)\s*\+\s*var\(--x, 0\)\s*\*\s*var\(--head-w\)/);
  assert.match(r, /top:\s*calc\(var\(--head-y\)\s*\+\s*var\(--y, 0\)\s*\*\s*var\(--head-w\)/);
  assert.match(rule('.buddy-instinct img'), /object-fit:\s*cover/);
  assert.match(css, /@keyframes buddy-instinct-orbit/, 'its own keyframes: the stars\' turn and scale as they go');
});

/** The body of `@keyframes name { … }`. */
function keyframesOf(text, name) {
  const start = text.match(new RegExp(`@keyframes\\s+${name}\\s*\\{`));
  assert.ok(start, `@keyframes ${name}`);
  let depth = 1;
  let i = start.index + start[0].length;
  const from = i;
  while (depth > 0 && i < text.length) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') depth--;
    i++;
  }
  return text.slice(from, i - 1);
}

test('the badge traces the stars\' ring (RING): twelve steps round the ellipse, upright, opaque, and the loop closes where it began', () => {
  // Each step puts the badge on the ring's point at that part of a turn, from where it was placed (--x, --y).
  const POINT = /translate\(\s*calc\(\(\s*(-?[\d.]+)\s*-\s*var\(--x\)\)\s*\*\s*var\(--head-w\)\)\s*,\s*calc\(\(\s*(-?[\d.]+)\s*-\s*var\(--y\)\)\s*\*\s*var\(--head-w\)\)\s*\)/;
  const body = keyframesOf(css, 'buddy-instinct-orbit');
  const steps = [...body.matchAll(/([\d.]+)%\s*\{([^}]*)\}/g)].map(([, percent, decl]) => {
    const point = decl.match(POINT);
    assert.ok(point, `${percent}%: a translate to a point on the ring`);
    assert.doesNotMatch(decl, /rotate|scale/, `${percent}%: the logo stays upright and the same size`);
    const opacity = decl.match(/opacity:\s*([\d.]+)/);
    assert.ok(!opacity || Number(opacity[1]) === 1, `${percent}%: fully opaque`);
    return { turn: Number(percent) / 100, x: Number(point[1]), y: Number(point[2]), decl };
  });
  assert.strictEqual(steps.length, 13, 'twelve steps round the ring');
  steps.forEach(({ turn, x, y }, i) => {
    assert.ok(Math.abs(turn - i / 12) < 0.001, `step ${i} is at ${i}/12 of a turn: ${turn}`);
    const angle = (2 * Math.PI * i) / 12;
    assert.ok(Math.abs(x - RING.a * Math.cos(angle)) <= 0.0006, `step ${i}: x ${x}`);
    assert.ok(Math.abs(y - (RING.y + RING.b * Math.sin(angle))) <= 0.0006, `step ${i}: y ${y}`);
  });
  assert.strictEqual(steps[0].decl.trim(), steps[12].decl.trim(), 'the last step is the first: no jump at the loop point');
  assert.ok(Math.abs(steps[0].x - RING.a) <= 0.0006 && Math.abs(steps[0].y - RING.y) <= 0.0006, 'it starts where --x and --y put it');
});

test('with reduced motion it sits still at the ring\'s front-right point', () => {
  const start = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*)\}\s*$/);
  assert.ok(start, 'a reduced-motion block');
  assert.match(start[1], /\.buddy-instinct\s*\{[^}]*animation:\s*none/);
});

test('the buddy page loads the badge\'s style, and buddy.js makes the orbit after the symbols and wires it to Main', () => {
  assert.match(read('index.html'), /<link rel="stylesheet" href="instinct-orbit\.css">/);
  const js = read('buddy.js');
  assert.match(js, /import \{ createInstinctOrbit \} from '\.\/instinct-orbit\.js';/);
  assert.ok(js.indexOf('createInstinctOrbit(symbolsRoot)') > js.indexOf('createSymbols(symbolsRoot)'), 'after the symbols');
  assert.match(js, /window\.buddy\.onInstinct\(\(on\) => orbit\.set\(on === true\)\)/);
  assert.match(js, /onPause\(\(value\) => \{[\s\S]*?orbit\.pause\(paused\)/, 'told when the page pauses and resumes');
});

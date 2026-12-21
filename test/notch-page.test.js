'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PAGE = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'notch', 'index.html'), 'utf8');

test('the notch page allows its import map by hash, and nothing else inline', () => {
  const map = PAGE.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1];
  const hash = crypto.createHash('sha256').update(map).digest('base64');
  const csp = PAGE.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.ok(csp.includes(`'sha256-${hash}'`), 'the import map changed: put its new hash in the policy');
  assert.ok(!csp.includes('unsafe-inline'));
  assert.deepStrictEqual(JSON.parse(map).imports, {
    three: '../../../node_modules/three/build/three.module.js',
    'three/addons/': '../../../node_modules/three/examples/jsm/',
  });
});

test('the notch page has the face, the eyes, the status icon with Clawd, and the "z" letters', () => {
  for (const id of ['face', 'eye-left', 'eye-right', 'icon', 'say', 'zz']) assert.ok(PAGE.includes(`id="${id}"`), id);
  assert.match(PAGE, /<svg class="clawd"/);
  assert.match(PAGE, /<script type="module" src="face.js"><\/script>/);
});

test("the notch page has Instinct's logo as a round badge in the right wing, and the logo is a file the page can load", () => {
  assert.match(PAGE, /<span id="instinct" hidden><img src="\.\.\/common\/instinct-logo\.png" alt=""><\/span>/);
  assert.ok(PAGE.indexOf('id="instinct"') > PAGE.indexOf('id="right"'), 'in the right wing');
  const csp = PAGE.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /img-src 'self'/);
  const png = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'common', 'instinct-logo.png'));
  assert.strictEqual(png.subarray(1, 4).toString(), 'PNG');
  assert.deepStrictEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [64, 64]);
});

test('the badge is a 16 px white circle that turns once in 2.4 s, and does not turn for reduced motion', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'notch', 'notch.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/#instinct\s*\{([^}]*)\}/)[1];
  assert.match(rule, /width:\s*16px/);
  assert.match(rule, /height:\s*16px/);
  assert.match(rule, /border-radius:\s*50%/);
  assert.match(rule, /overflow:\s*hidden/);
  assert.match(rule, /background:\s*#fff/);
  assert.match(rule, /box-shadow/);
  assert.match(rule, /animation:\s*instinct-turn 2\.4s linear infinite/);
  assert.match(css, /@keyframes instinct-turn\s*\{\s*to\s*\{\s*transform:\s*rotate\(360deg\)/);
  assert.match(css, /#instinct img\s*\{[^}]*object-fit:\s*cover/);
  const reduced = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/)[1];
  assert.match(reduced, /#instinct\s*\{\s*animation:\s*none/);
});

test("notch.js: the badge opens the panel like the rest of the shape, only Clawd opens Claude mode, and a paused page does not turn it", () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'notch', 'notch.js'), 'utf8');
  assert.match(js, /e\.target\.closest\('#icon'\)\) window\.notch\.claude\(\);\s*else window\.notch\.click\(\);/);
  assert.doesNotMatch(js, /closest\('#instinct'\)/);
  assert.match(js, /window\.notch\.onInstinct\(\(on\) => \{\s*instinct = on === true;/);
  assert.match(js, /badge\.hidden = paused \|\|/, 'drawn hidden while paused');
  assert.match(js, /onPause\(\(on\) => \{[\s\S]*?badge\.hidden = on \|\|/, 'and hidden when the pause comes');
  assert.match(js, /iconPlaces\(/);
  assert.match(js, /rightLine\(/);
});

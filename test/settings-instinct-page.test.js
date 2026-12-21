'use strict';

// Settings → Instinct (Mac only): the page is a browser script, so this reads its source (as settings-windows-rows.test.js does)
// to see that its parts are all there and that it hides on Windows.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'src');
const html = fs.readFileSync(path.join(root, 'renderer', 'settings', 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(root, 'renderer', 'settings', 'settings.js'), 'utf8');
const preload = fs.readFileSync(path.join(root, 'preload', 'settings.js'), 'utf8');
const section = html.slice(html.indexOf('id="section-instinct"'), html.indexOf('id="section-memory"'));

test('the sidebar has Instinct after Claude Code, hidden until the page shows it on a Mac', () => {
  const items = [...html.matchAll(/<button[^>]*class="nav-item[^"]*"[^>]*data-section="(\w+)"/g)].map((m) => m[1]);
  assert.strictEqual(items[items.indexOf('claude') + 1], 'instinct');
  assert.match(html, /<button id="nav-instinct" [^>]*data-section="instinct" hidden>Instinct<\/button>/);
  assert.match(js, /\$\('nav-instinct'\)\.hidden = onWindows\(\)/, 'a Mac shows it, Windows does not');
  assert.match(js, /const SECTIONS = \[[^\]]*'claude', 'instinct', 'memory'/);
  assert.match(js, /section === 'instinct' && onWindows\(\)\) section = 'buddy'/, 'Windows never lands on it');
});

test('the section has its three steps, the switch with its words, and Check again', () => {
  assert.match(section, /<h1>Instinct<\/h1>/);
  assert.match(section, /Your own assistant, in Buddy\./);
  assert.deepStrictEqual([...section.matchAll(/<p class="row-title">([^<]+)</g)].map((m) => m[1]),
    ['1. Your Instinct chat', '2. Send through Messages', "3. Read Instinct's answers", 'Send everything I type to Instinct']);
  assert.match(section, /Buddy still does quick things itself, like “open YouTube” or “play music”\./);
  assert.match(section, /<input id="instinct-on" class="switch" type="checkbox" role="switch"/);
  assert.match(section, /<button id="instinct-check" [^>]*>Check again<\/button>/);
});

test('every id the page script uses for Instinct is in the page', () => {
  const used = new Set([...js.matchAll(/'(instinct-[\w-]+)'/g)].map((m) => m[1]));
  for (const key of ['chat', 'sending', 'reading']) for (const id of [`instinct-${key}`, `instinct-${key}-line`, `instinct-${key}-btn`]) used.add(id);
  assert.ok(used.size >= 12);
  for (const id of used) assert.match(html, new RegExp(`id="${id}"`), id);
});

test('the page loads the view script before its own, and uses the switch like the other switches', () => {
  assert.ok(html.indexOf('instinct-view.js') > 0 && html.indexOf('instinct-view.js') < html.indexOf('settings.js"'));
  assert.match(js, /\$\('instinct-on'\)\.addEventListener\('change', \(\) => save\(\{ instinctMode: \$\('instinct-on'\)\.checked \}/);
  assert.match(js, /\$\('instinct-on'\)\.checked = snap\.settings\.instinctMode === true/);
});

test('the page asks for the status when the section shows, after each button, on Check again and on coming back to the window', () => {
  assert.match(js, /if \(section === 'instinct'\) renderInstinct\(\)/);
  assert.match(js, /\$\('instinct-check'\)\.addEventListener\('click', \(\) => \{/);
  assert.match(js, /else renderInstinct\(\);\n\}\);/, 'a click on Check again otherwise only looks');
  assert.match(js, /if \(!\$\('section-instinct'\)\.hidden\) renderInstinct\(\)/);
  assert.match(js, /window\.buddy\.openUrl\(INSTINCT_URL\)/);
  assert.match(js, /const INSTINCT_URL = 'https:\/\/instinct\.com\/'/);
});

test('the preload offers the three Instinct calls, each on the channel main answers', () => {
  const channels = [...preload.matchAll(/ipcRenderer\.invoke\('(instinct:[\w-]+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(channels, ['instinct:status', 'instinct:allow-sending', 'instinct:open-privacy']);
  const main = fs.readFileSync(path.join(root, 'main', 'ipc', 'settings.js'), 'utf8');
  for (const channel of channels) assert.ok(main.includes(`'${channel}'`), channel);
});

test('Check again, pressed on a denied answer, asks Allow again; the focus refresh only looks; the denied line is not repeated by the page', () => {
  assert.match(js, /\$\('instinct-check'\)\.addEventListener\('click', \(\) => \{\s*if \(instinctView\.checkAgainAllows\(lastSending\)\) instinctAction\('allow', \{ recheck: true \}\);[^\n]*\s*else renderInstinct\(\);/);
  assert.match(js, /allowInstinct\(opts\)/, 'the flag goes to main');
  assert.match(preload, /allowInstinct: \(opts\) => ipcRenderer\.invoke\('instinct:allow-sending', opts\)/);
  assert.match(js, /if \(!\$\('section-instinct'\)\.hidden\) renderInstinct\(\)/, 'the focus refresh is still status only');
  assert.doesNotMatch(js, /Switch Buddy on under Automation/);
  assert.match(js, /sendProblem = r\.ok \? r\.problem \?\? null : null/, 'the answer to Allow says why it did not work');
});

test("the Instinct item in the side list shows Instinct's logo as a round image in the icon's place, with no glyph on it", () => {
  const css = fs.readFileSync(path.join(root, 'renderer', 'settings', 'settings.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector) => {
    const m = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `a rule for ${selector}`);
    return m[1];
  };
  const tile = rule('.nav-item[data-section="instinct"]::before');
  assert.match(tile, /border-radius:\s*50%/, 'round');
  const logo = tile.match(/url\(\s*["']?([^"')]+)["']?\s*\)/);
  assert.ok(logo, 'the logo is its background');
  assert.ok(fs.existsSync(path.join(root, 'renderer', 'settings', logo[1])), `${logo[1]} is a file`);
  assert.strictEqual(path.basename(logo[1]), 'instinct-logo.png');
  assert.match(tile, /center\s*\/\s*cover/, 'the whole logo fills the circle');
  assert.match(rule('.nav-item[data-section="instinct"]::after'), /content:\s*none/, 'no white glyph over the logo');
  const size = css.match(/\.nav-item::before\s*\{[^}]*width:\s*(\d+)px;\s*height:\s*(\d+)px/);
  assert.ok(size && size[1] === size[2] && Number(size[1]) >= 18 && Number(size[1]) <= 20, 'the icon is 18 to 20 px, the same as the others');
  assert.match(css, /\.nav-item\[data-section="buddy"\]/, 'the other items keep theirs');
});

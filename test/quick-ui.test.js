'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQuick, parseQuick } = require('../src/main/quick');


function same(phrases, expected) {
  for (const phrase of phrases) {
    const got = parseQuick(phrase);
    assert.ok(got, `should match: ${phrase}`);
    for (const [k, v] of Object.entries(expected)) assert.deepStrictEqual(got[k], v, `${phrase} -> ${k}`);
  }
}

test('scroll: direction, amounts, Hinglish', () => {
  same(['scroll down', 'Scroll down please', 'hey buddy scroll down', 'go down', 'neeche scroll karo', 'scroll neeche karo', 'neeche jao', 'scroll karo neeche'], { kind: 'ui', act: 'scroll', dir: 'down', amount: 2 });
  same(['scroll up', 'upar scroll karo', 'scroll upar', 'upar jao', 'go up'], { kind: 'ui', act: 'scroll', dir: 'up', amount: 2 });
  same(['scroll down a bit', 'scroll down a little', 'scroll down a little bit', 'thoda neeche scroll karo', 'thoda neeche', 'zara neeche jao'], { dir: 'down', amount: 1 });
  same(['scroll down a lot', 'scroll down bahut', 'bahut neeche scroll karo'], { dir: 'down', amount: 5 });
  same(['scroll down 3', 'scroll down 3 times', 'scroll down three times'], { dir: 'down', amount: 3 });
  same(['scroll up 4'], { dir: 'up', amount: 4 });
  assert.strictEqual(parseQuick('scroll down 500').amount, 10); // never a runaway scroll
});

test('tabs and zoom', () => {
  same(['next tab', 'go to the next tab', 'switch to next tab', 'agla tab', 'next tab karo', 'agle tab pe jao'], { kind: 'ui', act: 'keys', combo: 'ctrl+tab' });
  same(['previous tab', 'prev tab', 'go to previous tab', 'pichla tab', 'previous tab karo'], { combo: 'ctrl+shift+tab' });
  same(['zoom in', 'zoom in karo', 'zoom badhao'], { combo: 'cmd+=' });
  same(['zoom out', 'zoom out karo', 'zoom kam karo'], { combo: 'cmd+-' });
  assert.strictEqual(parseQuick('next tab').browser, undefined);
});

test('browser commands: back, forward, reload, new tab, find', () => {
  same(['go back', 'back', 'navigate back', 'peeche jao', 'pichhe jao', 'wapas jao'], { combo: 'cmd+[', browser: true });
  same(['go forward', 'forward', 'aage jao'], { combo: 'cmd+]', browser: true });
  same(['reload', 'reload page', 'reload this page', 'refresh', 'refresh the page', 'reload karo', 'page refresh karo'], { combo: 'cmd+r', browser: true });
  same(['new tab', 'open new tab', 'open a new tab', 'new tab kholo', 'naya tab kholo', 'naya tab'], { combo: 'cmd+t', browser: true });
  same(['find pricing', 'find pricing on this page', 'search for pricing on the page', 'page par pricing dhundo', 'pricing find karo'], { kind: 'ui', act: 'find', query: 'pricing', browser: true });
});

test('undo', () => {
  same(['undo', 'undo that', 'undo it', 'undo karo', 'undo kar do'], { combo: 'cmd+z' });
});

test('press a key', () => {
  same(['press enter', 'hit enter', 'press return', 'enter dabao', 'enter daba do'], { combo: 'enter' });
  same(['press cmd+t', 'press command t', 'press cmd t', 'cmd+t dabao'], { combo: 'cmd+t' });
  same(['press escape', 'press esc', 'escape dabao'], { combo: 'escape' });
  same(['press shift command 4', 'press shift+cmd+4'], { combo: 'shift+cmd+4' });
  same(['press control tab'], { combo: 'ctrl+tab' });
  same(['press page down', 'press pagedown'], { combo: 'pagedown' });
  same(['press arrow up', 'press up'], { combo: 'up' });
});

test('press: lock, log out and force quit keys are refused, not run', () => {
  for (const phrase of ['press ctrl+cmd+q', 'press control command q', 'press shift+cmd+q', 'press option+cmd+escape', 'press cmd alt esc']) {
    const got = parseQuick(phrase);
    assert.ok(got, phrase);
    assert.strictEqual(got.refused, true, phrase);
  }
  assert.strictEqual(parseQuick('press cmd+q').refused, undefined);
});

test('type keeps the case and the quotes', () => {
  assert.deepStrictEqual(parseQuick('type Hello'), { kind: 'ui', act: 'type', text: 'Hello' });
  assert.deepStrictEqual(parseQuick('Type hello world.'), { kind: 'ui', act: 'type', text: 'hello world' });
  assert.deepStrictEqual(parseQuick('type "See you at 5, and bring Sam"'), { kind: 'ui', act: 'type', text: 'See you at 5, and bring Sam' });
  assert.deepStrictEqual(parseQuick('hey buddy, type Akshat Gupta'), { kind: 'ui', act: 'type', text: 'Akshat Gupta' });
  assert.deepStrictEqual(parseQuick('Hello type karo'), { kind: 'ui', act: 'type', text: 'Hello' });
  assert.deepStrictEqual(parseQuick('type see you now'), { kind: 'ui', act: 'type', text: 'see you now' });
});

test('click at the pointer', () => {
  same(['click', 'click here', 'click karo', 'click kar do', 'yahan click karo', 'is par click karo'], { kind: 'ui', act: 'click', button: 'left', count: 1 });
  same(['double click', 'double-click', 'double click here', 'double click karo', 'double click kar do'], { act: 'click', button: 'left', count: 2 });
  same(['right click', 'right-click', 'right click here', 'right click karo'], { act: 'click', button: 'right', count: 1 });
});

test('again and a little more', () => {
  same(['again', 'do it again', 'once more', 'one more time', 'repeat', 'repeat that', 'phir se', 'dobara', 'ek baar aur', 'again karo'], { kind: 'again', half: false });
  same(['a little more', 'a bit more', 'little more', 'thoda aur', 'thoda aur karo', 'zara aur'], { kind: 'again', half: true });
});

test('task-like and ambiguous requests are NOT instant', () => {
  for (const phrase of [
    'scroll down and click send', 'scroll down then open gmail', 'scroll down, then next tab', 'scroll down to the footer', 'scroll',
    'down', 'neeche', 'go down the stairs', 'scroll down aur click karo',
    'next tab and close it', 'tab', 'zoom', 'zoom in on the photo and crop it', 'zoom call karo',
    'go back to the hotel and book', 'go back to my last mail', 'back to work', 'reload the model and run it',
    'new tab and open youtube', 'open new tab and search lofi',
    'find my invoice pdf', 'find my phone', 'find', 'find and replace all', 'find nearby restaurants and book one',
    'undo my last email', 'undo and redo', 'undo the changes in the file and save',
    'press', 'press play', 'press the button', 'press enter and then type hi', 'press enter to send', 'press cmd', 'press cmd+t and cmd+w',
    'type', 'type hello and press enter', 'type hello then enter', 'type hello to john', 'type hi, then send', 'type a long email to my boss',
    'click the send button', 'click on login', 'click send', 'click save then close', 'double click on the file and open it',
    'right click and copy', 'click and drag', 'click here and type hello',
    'again and again', 'again please do the whole thing from the start and then email it',
  ]) {
    assert.strictEqual(parseQuick(phrase), null, `must go to the AI: ${phrase}`);
  }
});

test('the old commands still win and do not turn into ui commands', () => {
  assert.deepStrictEqual(parseQuick('open instagram'), { kind: 'open', target: 'instagram' });
  assert.deepStrictEqual(parseQuick('next song'), { kind: 'media', change: 'next' });
  assert.deepStrictEqual(parseQuick('go back a song'), { kind: 'media', change: 'previous' });
  assert.deepStrictEqual(parseQuick('volume up'), { kind: 'volume', change: 'up' });
  assert.deepStrictEqual(parseQuick('search for cats'), { kind: 'search', where: 'google', query: 'cats' });
  assert.deepStrictEqual(parseQuick('pause'), { kind: 'media', change: 'pause' });
  assert.deepStrictEqual(parseQuick('youtube pe lofi chalao'), { kind: 'search', where: 'youtube', query: 'lofi', play: true });
});

// ----- running them -----

const SAFARI = { name: 'Safari', id: 'com.apple.Safari', pid: 5 };
const NOTES = { name: 'Notes', id: 'com.apple.Notes', pid: 6 };
const el = (name, role, x, y, w, h) => ({ id: `e${x}`, role, name, frame: { x, y, width: w, height: h } });

function fakeHands({ app = SAFARI, elements = [], result = () => ({ ok: true }), title = '', observeError = null } = {}) {
  const acts = [];
  return {
    acts,
    observe: async () => {
      if (observeError) throw observeError;
      return { app, window: { title }, elements, dialog: '', line: '', secureFocused: false, gen: 1, focused: null };
    },
    act: async (action, obs) => {
      assert.ok(obs?.app, 'act gets the look');
      acts.push(action);
      return result(action);
    },
    riskContext: async (action, obs) => ({ app: obs.app, title: obs.window.title, target: null, dialog: '', line: '', secure: false, exists: false, risky: false }),
  };
}

function make({ hands = fakeHands(), pointer = { x: 50, y: 50 }, nowRef = { t: 1000 }, system = 'darwin', withHands = true } = {}) {
  const clicks = [];
  const quick = createQuick({
    apps: null,
    openUrl: async () => {},
    osascript: async () => {},
    system,
    hands: withHands ? hands : null,
    click: async (args) => { clicks.push(args); },
    pointer: () => pointer,
    now: () => nowRef.t,
  });
  return { quick, hands, clicks, nowRef };
}

test('run: scroll acts as many times as asked and says what it did', async () => {
  const { quick, hands } = make();
  const r = await quick.try('scroll down a lot')();
  assert.deepStrictEqual(r, { ok: true, event: '✅ Scrolled down' });
  assert.deepStrictEqual(hands.acts, Array(5).fill({ type: 'scroll', dir: 'down' }));
  hands.acts.length = 0;
  await quick.try('scroll up')();
  assert.deepStrictEqual(hands.acts, [{ type: 'scroll', dir: 'up' }, { type: 'scroll', dir: 'up' }]);
});

test('run: tabs, zoom, undo and press are key combos through the hands', async () => {
  const { quick, hands } = make({ hands: fakeHands({ app: NOTES }) });
  for (const [say, combo, event] of [
    ['next tab', 'ctrl+tab', '✅ Next tab'],
    ['previous tab', 'ctrl+shift+tab', '✅ Previous tab'],
    ['zoom in', 'cmd+=', '✅ Zoomed in'],
    ['zoom out', 'cmd+-', '✅ Zoomed out'],
    ['undo', 'cmd+z', '✅ Undone'],
    ['press cmd+t', 'cmd+t', '✅ Pressed cmd+t'],
    ['press enter', 'enter', '✅ Pressed enter'],
  ]) {
    hands.acts.length = 0;
    const r = await quick.try(say)();
    assert.deepStrictEqual(r, { ok: true, event }, say);
    assert.deepStrictEqual(hands.acts, [{ type: 'keys', combo }], say);
  }
});

test('run: browser commands go on only when a browser is in front', async () => {
  const notes = make({ hands: fakeHands({ app: NOTES }) });
  for (const say of ['go back', 'go forward', 'reload', 'new tab', 'find pricing']) {
    const r = await notes.quick.try(say)();
    assert.deepStrictEqual(r, { ok: false, fallthrough: true }, say);
  }
  assert.deepStrictEqual(notes.hands.acts, [], 'nothing was done outside a browser');

  const chrome = make({ hands: fakeHands({ app: { name: 'Google Chrome', id: 'com.google.Chrome', pid: 9 } }) });
  for (const [say, combo, event] of [
    ['go back', 'cmd+[', '✅ Went back'], ['go forward', 'cmd+]', '✅ Went forward'], ['reload', 'cmd+r', '✅ Reloaded'], ['new tab', 'cmd+t', '✅ New tab'],
  ]) {
    chrome.hands.acts.length = 0;
    assert.deepStrictEqual(await chrome.quick.try(say)(), { ok: true, event }, say);
    assert.deepStrictEqual(chrome.hands.acts, [{ type: 'keys', combo }], say);
  }
  chrome.hands.acts.length = 0;
  const found = await chrome.quick.try('find pricing')();
  assert.deepStrictEqual(found, { ok: true, event: '✅ Finding pricing' });
  assert.deepStrictEqual(chrome.hands.acts, [{ type: 'keys', combo: 'cmd+f' }, { type: 'type', text: 'pricing' }]);
});

test('run: other browsers count too', async () => {
  for (const name of ['Safari', 'Arc', 'Firefox', 'Microsoft Edge', 'Brave Browser', 'Opera', 'Vivaldi']) {
    const { quick } = make({ hands: fakeHands({ app: { name, id: 'x', pid: 1 } }) });
    assert.strictEqual((await quick.try('reload')()).ok, true, name);
  }
});

test('run: a refused key is refused with a line and nothing is pressed', async () => {
  const { quick, hands } = make();
  const r = await quick.try('press ctrl+cmd+q')();
  assert.deepStrictEqual(r, { ok: false, line: "I won't press that key." });
  assert.deepStrictEqual(hands.acts, []);
});

test('run: type types the words as said, with their case', async () => {
  const { quick, hands } = make({ hands: fakeHands({ app: NOTES }) });
  const r = await quick.try('type Hello World')();
  assert.deepStrictEqual(r, { ok: true, event: '✅ Typed' });
  assert.deepStrictEqual(hands.acts, [{ type: 'type', text: 'Hello World' }]);
});

test('run: an act that needs a yes goes on to the AI, which asks', async () => {
  const hands = fakeHands({ app: NOTES, result: () => ({ ok: false, code: 'needs_approval', note: 'I need a yes first', question: 'Send this?' }) });
  const { quick } = make({ hands });
  assert.deepStrictEqual(await quick.try('press enter')(), { ok: false, fallthrough: true });
  assert.deepStrictEqual(await quick.try('type hello')(), { ok: false, fallthrough: true });
});

test('run: a refusal (password field, password app) says why and stops', async () => {
  const hands = fakeHands({ app: NOTES, result: () => ({ ok: false, code: 'refused', note: "I won't do that: I don't type into password fields." }) });
  const { quick } = make({ hands });
  assert.deepStrictEqual(await quick.try('type hello')(), { ok: false, line: "I won't do that: I don't type into password fields." });
  const pw = fakeHands({ app: { name: '1Password', id: 'com.1password.1password', pid: 2 }, result: () => ({ ok: false, code: 'password_app', note: "I don't touch password apps." }) });
  assert.deepStrictEqual(await make({ hands: pw }).quick.try('scroll down')(), { ok: false, line: "I don't touch password apps." });
});

test('run: a step that fails midway says so; a look that fails goes to the AI', async () => {
  let n = 0;
  const hands = fakeHands({ app: SAFARI, result: () => (++n === 2 ? { ok: false, code: 'press_failed', note: "I couldn't use that control." } : { ok: true }) });
  assert.deepStrictEqual(await make({ hands }).quick.try('find pricing')(), { ok: false, line: "I couldn't use that control." });
  const blind = fakeHands({ observeError: Object.assign(new Error('no'), { code: 'no_accessibility' }) });
  assert.deepStrictEqual(await make({ hands: blind }).quick.try('scroll down')(), { ok: false, fallthrough: true });
});

test('run: click at the pointer, with a check on what is under it', async () => {
  const elements = [
    el('Window', 'window', 0, 0, 800, 600),
    el('Notes', 'button', 40, 40, 30, 30),
    el('Send', 'button', 100, 100, 60, 30),
    el('Delete', 'button', 200, 100, 60, 30),
  ];
  const hands = fakeHands({ app: NOTES, elements });

  const plain = make({ hands, pointer: { x: 50, y: 50 } });
  assert.deepStrictEqual(await plain.quick.try('click')(), { ok: true, event: '✅ Clicked' });
  assert.deepStrictEqual(plain.clicks, [{ x: 50, y: 50, right: false, count: 1 }]);

  const dbl = make({ hands, pointer: { x: 50, y: 50 } });
  await dbl.quick.try('double click')();
  assert.deepStrictEqual(dbl.clicks, [{ x: 50, y: 50, right: false, count: 2 }]);
  const right = make({ hands, pointer: { x: 50, y: 50 } });
  assert.deepStrictEqual(await right.quick.try('right click')(), { ok: true, event: '✅ Right-clicked' });
  assert.deepStrictEqual(right.clicks, [{ x: 50, y: 50, right: true, count: 1 }]);

  // On a risky-named control it is not instant: the AI asks.
  for (const pointer of [{ x: 120, y: 110 }, { x: 230, y: 110 }]) {
    const risky = make({ hands, pointer });
    assert.deepStrictEqual(await risky.quick.try('click')(), { ok: false, fallthrough: true });
    assert.deepStrictEqual(risky.clicks, []);
  }
  // Over nothing Buddy can see (another window): not instant either.
  const away = make({ hands, pointer: { x: 900, y: 900 } });
  assert.deepStrictEqual(await away.quick.try('click')(), { ok: false, fallthrough: true });
  assert.deepStrictEqual(away.clicks, []);
});

test('run: never a click in a password app', async () => {
  const hands = fakeHands({ app: { name: '1Password', id: 'com.1password.1password', pid: 2 }, elements: [el('Window', 'window', 0, 0, 800, 600)] });
  const { quick, clicks } = make({ hands });
  const r = await quick.try('click')();
  assert.strictEqual(r.ok, false);
  assert.ok(r.line, 'says why');
  assert.deepStrictEqual(clicks, []);
});

test('run: again repeats the last act within 15 seconds, a little more does half', async () => {
  const { quick, hands, nowRef } = make();
  assert.strictEqual(quick.try('again'), null, 'nothing to repeat yet');
  await quick.try('scroll down a lot')();
  hands.acts.length = 0;
  nowRef.t += 10_000;
  assert.deepStrictEqual(await quick.try('again')(), { ok: true, event: '✅ Scrolled down' });
  assert.strictEqual(hands.acts.length, 5);
  hands.acts.length = 0;
  nowRef.t += 5000; // 5 s since the repeat
  await quick.try('a little more')();
  assert.strictEqual(hands.acts.length, 3, 'half of 5, rounded up');
  nowRef.t += 16_000;
  assert.strictEqual(quick.try('again'), null, 'too late: goes to the AI');
});

test('run: again repeats a key, and the volume', async () => {
  const { quick, hands } = make({ hands: fakeHands({ app: NOTES }) });
  await quick.try('next tab')();
  hands.acts.length = 0;
  await quick.try('again')();
  assert.deepStrictEqual(hands.acts, [{ type: 'keys', combo: 'ctrl+tab' }]);
  assert.strictEqual(quick.try('a little more'), null, 'half of a key is not a thing');
});

test('run: again does not repeat a click or typing, and anything else in between forgets', async () => {
  const hands = fakeHands({ app: NOTES, elements: [el('Window', 'window', 0, 0, 800, 600)] });
  const a = make({ hands });
  await a.quick.try('click')();
  assert.strictEqual(a.quick.try('again'), null);
  const b = make({ hands: fakeHands({ app: NOTES }) });
  await b.quick.try('type hi')();
  assert.strictEqual(b.quick.try('again'), null);
  const c = make({ hands: fakeHands({ app: NOTES }) });
  await c.quick.try('scroll down')();
  assert.strictEqual(c.quick.try('please summarise this page for me'), null);
  assert.strictEqual(c.quick.try('again'), null, 'a message that was not instant clears it');
});

test('run: a mixed request is the AI’s, and so is everything on Windows or without hands', async () => {
  const { quick } = make();
  for (const say of ['scroll down and click send', 'new tab and open gmail', 'type hello and press enter', 'next tab, then close it']) {
    assert.strictEqual(quick.try(say), null, say);
  }
  assert.strictEqual(make({ system: 'win32' }).quick.try('scroll down'), null);
  assert.strictEqual(make({ withHands: false }).quick.try('scroll down'), null);
  assert.strictEqual(make({ withHands: false }).quick.try('type hello'), null);
});

test('run: the Buddy name and fillers are ignored, case kept for typing', async () => {
  const hands = fakeHands({ app: NOTES });
  const quick = createQuick({ apps: null, openUrl: async () => {}, osascript: async () => {}, system: 'darwin', hands, click: async () => {}, pointer: () => ({ x: 1, y: 1 }), now: () => 1, buddyName: () => 'Max' });
  await quick.try('Hey Max, please type Good Morning')();
  assert.deepStrictEqual(hands.acts, [{ type: 'type', text: 'Good Morning' }]);
  hands.acts.length = 0;
  await quick.try('Max, scroll down now')();
  assert.strictEqual(hands.acts.length, 2);
});

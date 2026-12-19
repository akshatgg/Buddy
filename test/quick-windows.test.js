'use strict';

// Instant commands on a PC (all-platforms spec §4.2 and §5.5): open and quit through the Start menu apps, volume and
// media through the helper, a link in one named browser, and the UI commands through the PC's hands.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQuick } = require('../src/main/quick');
const { createWindowsApps } = require('../src/main/windows-apps');

const LIST = [
  { name: 'Notepad', id: 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' },
  { name: 'Google Chrome', id: 'chrome.exe' },
  { name: 'Spotify', id: 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify' },
  { name: 'File Explorer', id: 'explorer' },
];
const CHROME = { name: 'Google Chrome', id: 'chrome.exe', pid: 7 };
const NOTEPAD = { name: 'Notepad', id: 'notepad.exe', pid: 8 };
const YT = '"videoRenderer":{"videoId":"abc123DEF45"}';

async function make({ list = LIST, quitResult = { closed: 1 }, openUrlIn = async () => ({ ok: true }), hands = null, openFails = false, system = 'win32' } = {}) {
  const log = [];
  const helper = {
    async call(cmd, args) {
      if (cmd === 'apps') return { apps: list };
      if (cmd === 'openApp') { log.push(['openApp', args.id]); if (openFails) throw new Error("I couldn't open that app."); return { ok: true }; }
      return {};
    },
  };
  const apps = createWindowsApps({ helper });
  await apps.warm();
  const windows = {
    volume: async (change, level) => { log.push(['volume', change, level]); },
    media: async (change) => { log.push(['media', change]); },
    quit: async (names) => { log.push(['quit', names]); return typeof quitResult === 'function' ? quitResult() : quitResult; },
    openUrlIn: async (browser, url) => { log.push(['openUrlIn', browser, url]); return openUrlIn(browser, url); },
  };
  const quick = createQuick({
    apps, windows, openUrl: async (u) => { log.push(['openUrl', u]); }, osascript: async () => { throw new Error('no osascript on a PC'); },
    fetchText: async () => YT, system, hands,
    click: async (a) => { log.push(['click', a]); }, hitTest: async () => ({ pid: 8, role: 'AXButton', subrole: '', name: 'Notes', secure: false, ancestors: [] }),
    scroll: async (a) => { log.push(['scroll', a]); }, pointer: () => ({ x: 50, y: 50 }), now: () => 1000,
  });
  return { quick, log };
}

function fakeHands(app = NOTEPAD, { field = false } = {}) {
  const acts = [];
  return {
    acts,
    observe: async () => ({ app, window: { title: '' }, elements: field ? [{ id: 'f1', role: 'textfield', name: 'x', frame: { x: 0, y: 0, width: 100, height: 40 } }] : [], dialog: '', line: '', secureFocused: false, gen: 1, focused: field ? 'f1' : null }),
    act: async (a) => { acts.push(a); return { ok: true }; },
    riskContext: async (a, o) => ({ platform: 'windows', app: o.app, title: '', target: null, dialog: '', line: '', secure: false, exists: false, risky: false }),
  };
}

test('open: a Start menu app opens through the helper, an unknown one is the AI\'s, a site still opens in the browser', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('open notepad')(), { ok: true, event: '✅ Opened Notepad' });
  assert.deepStrictEqual(log.at(-1), ['openApp', 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App']);
  assert.deepStrictEqual(await quick.try('open chrome')(), { ok: true, event: '✅ Opened Google Chrome' });
  assert.strictEqual(quick.try('open photoshop'), null);
  assert.deepStrictEqual(await quick.try('open amazon.in')(), { ok: true, event: '✅ Opened amazon.in' });
  assert.deepStrictEqual(log.at(-1), ['openUrl', 'https://amazon.in']);
});

test('open: a site that has a desktop app opens the app when the PC has it (Spotify), the site when not (WhatsApp)', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('open spotify')(), { ok: true, event: '✅ Opened Spotify' });
  assert.deepStrictEqual(log.at(-1), ['openApp', 'SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify']);
  assert.deepStrictEqual(await quick.try('open whatsapp')(), { ok: true, event: '✅ Opened WhatsApp' });
  assert.deepStrictEqual(log.at(-1), ['openUrl', 'https://web.whatsapp.com']);
});

test('open: an app that will not start says so', async () => {
  const { quick } = await make({ openFails: true });
  assert.deepStrictEqual(await quick.try('open notepad')(), { ok: false, line: "I couldn't open Notepad." });
});

test('quit: closes the program by name, says when it was not open, and never Buddy or File Explorer', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('close notepad')(), { ok: true, event: '✅ Closed Notepad' });
  assert.deepStrictEqual(log.at(-1), ['quit', ['notepad', 'Notepad']]);
  assert.deepStrictEqual(await (await make({ quitResult: { closed: 0 } })).quick.try('close notepad')(), { ok: false, line: "Notepad isn't open." });
  assert.deepStrictEqual(await (await make({ quitResult: { protected: true } })).quick.try('close notepad')(), { ok: false, line: "I can't close that one." });
  for (const say of ['close buddy', 'quit explorer', 'close file explorer']) {
    const { quick: q, log: l } = await make();
    assert.deepStrictEqual(await q.try(say)(), { ok: false, line: "I can't close that one." }, say);
    assert.strictEqual(l.some((x) => x[0] === 'quit'), false);
  }
  assert.strictEqual((await make()).quick.try('close photoshop'), null);
});

test('quit: when more than one program fits the name, it asks which and closes nothing', async () => {
  const two = await make({ quitResult: { ambiguous: ['notepad', 'notepad++'] } });
  assert.deepStrictEqual(await two.quick.try('close notepad')(), { ok: false, line: 'Which one: notepad or notepad++?' });
  const three = await make({ quitResult: { ambiguous: ['a', 'b', 'c'] } });
  assert.deepStrictEqual(await three.quick.try('close notepad')(), { ok: false, line: 'Which one: a, b or c?' });
});

test('click at the pointer: an element the helper cannot name is a container on a PC (the AI looks), not on the Mac (unchanged)', async () => {
  for (const [system, fallsThrough] of [['win32', true], ['darwin', false]]) {
    const log = [];
    const hands = fakeHands(NOTEPAD);
    const quick = createQuick({
      apps: null, openUrl: async () => {}, osascript: async () => {}, system, hands,
      click: async (a) => { log.push(a); }, hitTest: async () => ({ pid: 8, role: 'AXUnknown', subrole: '', name: 'Thing', secure: false, ancestors: [] }),
      pointer: () => ({ x: 5, y: 5 }), now: () => 1,
    });
    const r = await quick.try('click')();
    assert.strictEqual(r.fallthrough === true, fallsThrough, system);
    assert.strictEqual(log.length, fallsThrough ? 0 : 1, system);
  }
});

test('quit: a helper that fails is a line, not a crash', async () => {
  const { quick } = await make({ quitResult: () => { throw new Error('x'); } });
  assert.deepStrictEqual(await quick.try('close notepad')(), { ok: false, line: "I couldn't close Notepad." });
});

test('volume and media go to the helper; the lines are the Mac\'s', async () => {
  const { quick, log } = await make();
  const say = async (t) => (await quick.try(t)());
  assert.deepStrictEqual(await say('volume up'), { ok: true, event: '✅ Volume up' });
  assert.deepStrictEqual(await say('volume down'), { ok: true, event: '✅ Volume down' });
  assert.deepStrictEqual(await say('mute'), { ok: true, event: '✅ Muted' });
  assert.deepStrictEqual(await say('unmute'), { ok: true, event: '✅ Unmuted' });
  assert.deepStrictEqual(await say('volume 40'), { ok: true, event: '✅ Volume set to 40' });
  assert.deepStrictEqual(await say('pause'), { ok: true, event: '✅ Paused' });
  assert.deepStrictEqual(await say('next song'), { ok: true, event: '✅ Next song' });
  assert.deepStrictEqual(await say('previous song'), { ok: true, event: '✅ Previous song' });
  assert.deepStrictEqual(log, [
    ['volume', 'up', undefined], ['volume', 'down', undefined], ['volume', 'mute', undefined], ['volume', 'unmute', undefined], ['volume', 'set', 40],
    ['media', 'pause'], ['media', 'next'], ['media', 'previous'],
  ]);
});

test('a helper that cannot do volume or media gives a line', async () => {
  const log = [];
  const quick = createQuick({ apps: null, windows: { volume: async () => { throw new Error('no device'); }, media: async () => { throw new Error('x'); } }, openUrl: async () => {}, osascript: async () => {}, system: 'win32' });
  assert.deepStrictEqual(await quick.try('volume up')(), { ok: false, line: "I couldn't do that." });
  assert.deepStrictEqual(await quick.try('pause')(), { ok: false, line: "I couldn't do that." });
  assert.deepStrictEqual(log, []);
});

test('"open chrome and play X" opens the video in Chrome; with no Chrome, in the default browser', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('open chrome and play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube in Google Chrome' });
  assert.deepStrictEqual(log.filter((l) => l[0] === 'openUrlIn'), [['openUrlIn', 'Google Chrome', 'https://www.youtube.com/watch?v=abc123DEF45']]);
  const none = await make({ openUrlIn: async () => ({ ok: false }) });
  assert.deepStrictEqual(await none.quick.try('open chrome and play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube' });
  assert.deepStrictEqual(none.log.filter((l) => l[0] === 'openUrl'), [['openUrl', 'https://www.youtube.com/watch?v=abc123DEF45']]);
  const broken = await make({ openUrlIn: async () => { throw new Error('x'); } });
  assert.strictEqual((await broken.quick.try('play kesariya on youtube on edge')()).ok, true);
});

test('"open youtube on chrome" opens the site in Chrome; with no Chrome, in the default browser', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('open youtube on chrome')(), { ok: true, event: '✅ Opened YouTube in Google Chrome' });
  assert.deepStrictEqual(log, [['openUrlIn', 'Google Chrome', 'https://www.youtube.com']]);
  const none = await make({ openUrlIn: async () => ({ ok: false }) });
  assert.deepStrictEqual(await none.quick.try('chrome me youtube kholo')(), { ok: true, event: '✅ Opened YouTube' });
  assert.deepStrictEqual(none.log.at(-1), ['openUrl', 'https://www.youtube.com']);
});

test('search: YouTube, Google and Spotify (the app when the PC has it, the web when not)', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('play kesariya on spotify')(), { ok: true, event: '✅ Searched Spotify for kesariya' });
  assert.deepStrictEqual(log.at(-1), ['openUrl', 'spotify:search:kesariya']);
  assert.deepStrictEqual(await quick.try('google weather in delhi')(), { ok: true, event: '✅ Searched Google for weather in delhi' });
  const noSpotify = await make({ list: [LIST[0]] });
  await noSpotify.quick.try('play kesariya on spotify')();
  assert.deepStrictEqual(noSpotify.log.at(-1), ['openUrl', 'https://open.spotify.com/search/kesariya']);
});

test('UI commands go through the hands, with Mac combos (the hands make them Ctrl)', async () => {
  const hands = fakeHands(CHROME);
  const { quick, log } = await make({ hands });
  assert.deepStrictEqual(await quick.try('next tab')(), { ok: true, ui: true, event: '✅ Next tab' });
  assert.deepStrictEqual(await quick.try('zoom in')(), { ok: true, ui: true, event: '✅ Zoomed in' });
  assert.deepStrictEqual(await quick.try('go back')(), { ok: true, ui: true, event: '✅ Went back' });
  assert.deepStrictEqual(await quick.try('new tab')(), { ok: true, ui: true, event: '✅ New tab' });
  assert.deepStrictEqual(await quick.try('press ctrl t')(), { ok: true, ui: true, event: '✅ Pressed ctrl+t' });
  assert.deepStrictEqual(hands.acts, [{ type: 'keys', combo: 'ctrl+tab' }, { type: 'keys', combo: 'cmd+=' }, { type: 'keys', combo: 'cmd+[' }, { type: 'keys', combo: 'cmd+t' }, { type: 'keys', combo: 'ctrl+t' }]);
  assert.deepStrictEqual(await quick.try('scroll down')(), { ok: true, ui: true, event: '✅ Scrolled down' });
  assert.deepStrictEqual(log.filter((l) => l[0] === 'scroll').length, 0, 'the pointer is not in the window, so the hands scroll');
});

test('UI commands: browser ones need a browser in front; typing needs a text box; a click is checked at the pointer', async () => {
  const notBrowser = fakeHands(NOTEPAD);
  const a = await make({ hands: notBrowser });
  assert.deepStrictEqual(await a.quick.try('go back')(), { ok: false, fallthrough: true });
  assert.deepStrictEqual(await a.quick.try('type hello')(), { ok: false, fallthrough: true });
  const field = fakeHands(NOTEPAD, { field: true });
  const b = await make({ hands: field });
  assert.deepStrictEqual(await b.quick.try('type hello')(), { ok: true, ui: true, event: '✅ Typed' });
  assert.deepStrictEqual(field.acts, [{ type: 'type', text: 'hello' }]);
  assert.deepStrictEqual(await b.quick.try('click')(), { ok: true, ui: true, event: '✅ Clicked' });
  assert.deepStrictEqual(b.log.find((l) => l[0] === 'click')[1], { x: 50, y: 50, right: false, count: 1, pid: 8 });
});

test('keys that close a window, open Task Manager or are Ctrl+Alt+Delete are refused, not pressed', async () => {
  const hands = fakeHands(CHROME);
  const { quick } = await make({ hands });
  for (const say of ['press alt+f4', 'press ctrl+shift+esc', 'press ctrl alt delete']) {
    assert.deepStrictEqual(await quick.try(say)(), { ok: false, line: "I won't press that key." }, say);
  }
  assert.deepStrictEqual(hands.acts, []);
});

test('the PC without a way to run something hands it to the AI, as before', async () => {
  const bare = createQuick({ apps: null, openUrl: async () => {}, osascript: async () => {}, system: 'win32' });
  for (const say of ['open notepad', 'close notepad', 'volume up', 'pause', 'next tab', 'scroll down']) assert.strictEqual(bare.try(say), null, say);
});

test('a chain on a PC: every part must run here, else the whole request is the AI\'s', async () => {
  const { quick, log } = await make();
  assert.deepStrictEqual(await quick.try('open spotify and volume up')(), { ok: true, event: '✅ Opened Spotify\n✅ Volume up' });
  assert.deepStrictEqual(log.map((l) => l[0]), ['openApp', 'volume']);
  assert.strictEqual(quick.try('open spotify and scroll down'), null);
});

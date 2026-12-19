'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQuick, parseQuick, siteFor, searchUrl, SITES, MEDIA_KEY_SCRIPT } = require('../src/main/quick');
const { findApp } = require('../src/main/apps');

function fakeApps(list = [], { openResult = '', openError = null } = {}) {
  const opened = [];
  return {
    opened,
    list: () => list,
    find: (asked) => findApp(list, asked),
    open: async (p) => {
      opened.push(p);
      if (openError) throw openError;
      return openResult;
    },
  };
}

test('parseQuick: English and Hinglish open forms', () => {
  for (const phrase of [
    'open instagram',
    'launch instagram',
    'start instagram',
    'go to instagram',
    'open up instagram',
    'take me to instagram',
    'show me instagram',
    'open the instagram app',
    'open the instagram website',
    'open instagram site',
    'instagram kholo',
    'instagram khol do',
    'instagram kholdo',
    'instagram khol',
    'instagram open karo',
    'instagram open kar do',
    'instagram open kardo',
    'instagram open kro',
    'instagram open kr do',
    'instagram chalu karo',
    'instagram start karo',
    'instagram chalao',
    'open instagram karo',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'open', target: 'instagram' }, phrase);
  }
  assert.deepStrictEqual(parseQuick('google maps kholo'), { kind: 'open', target: 'google maps' });
  assert.deepStrictEqual(parseQuick('google drive open karo'), { kind: 'open', target: 'google drive' });
  assert.deepStrictEqual(parseQuick('google docs kholo'), { kind: 'open', target: 'google docs' });
});

test('parseQuick: normalization, buddy names, politeness and fillers', () => {
  assert.deepStrictEqual(parseQuick('  Hey Max,  can you please just open   ínsta for me now?! ', ['Max']), { kind: 'open', target: 'insta' });
  assert.deepStrictEqual(parseQuick('ok buddy, plz open spotify yaar.', ['Max']), { kind: 'open', target: 'spotify' });
  assert.strictEqual(parseQuick('Max, could you open gmail jaldi'), null);
  assert.deepStrictEqual(parseQuick('Max, could you open gmail jaldi', ['Max']), { kind: 'open', target: 'gmail' });
  assert.deepStrictEqual(parseQuick('Max open gmail abhi', ['Max']), { kind: 'open', target: 'gmail' });
  assert.deepStrictEqual(parseQuick('will you please open github na'), { kind: 'open', target: 'github' });
  assert.deepStrictEqual(parseQuick('pls open canva plz'), { kind: 'open', target: 'canva' });
});

test('parseQuick: YouTube search forms', () => {
  for (const [phrase, play] of [
    ['play lofi music on youtube', true],
    ['search lofi music in youtube', false],
    ['search for lofi music on youtube', false],
    ['search youtube for lofi music', false],
    ['YouTube pe lofi music search karo', false],
    ['youtube par lofi music chalao', true],
    ['youtube me lofi music lagao', true],
    ['youtube mein lofi music play karo', true],
    ['youtube pe lofi music bajao', true],
    ['youtube pe lofi music dhundo', false],
    ['youtube pe lofi music dikhao', false],
    ['open youtube and play lofi music', true],
    ['launch the youtube then play lofi music', true],
    ['start youtube aur chalao lofi music', true],
    ['open youtube and search lofi music', false],
    ['open youtube then search for lofi music', false],
    ['youtube kholo aur lofi music chalao', true],
    ['youtube khol do and lofi music lagao', true],
    ['youtube open karo phir lofi music bajao', true],
    ['youtube kholo aur lofi music play karo', true],
    ['youtube kholo aur lofi music search karo', false],
    ['play lofi music song on youtube', true],
    ['play lofi music video from youtube', true],
    ['play lofi music gaana in youtube', true],
    ['play lofi music gana on youtube', true],
    ['lofi music youtube pe chalao', true],
    ['lofi music youtube par lagao', true],
    ['lofi music youtube me bajao', true],
    ['lofi music youtube mein play karo', true],
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'search', where: 'youtube', query: 'lofi music', play }, phrase);
  }
  assert.deepStrictEqual(parseQuick('youtube pe lofi chalao'), { kind: 'search', where: 'youtube', query: 'lofi', play: true });
});

test('parseQuick: Spotify search forms', () => {
  for (const [phrase, play] of [
    ['play kesariya on spotify', true],
    ['play kesariya in spotify', true],
    ['spotify pe kesariya chalao', true],
    ['spotify par kesariya lagao', true],
    ['spotify me kesariya bajao', true],
    ['spotify mein kesariya play karo', true],
    ['open spotify and play kesariya', true],
    ['open spotify aur play kesariya', true],
    ['open spotify and search kesariya', false],
    ['open spotify aur search kesariya', false],
    ['search kesariya on spotify', false],
    ['search spotify for kesariya', false],
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'search', where: 'spotify', query: 'kesariya', play }, phrase);
  }
});

test('parseQuick: media forms (English and Hinglish)', () => {
  for (const phrase of [
    'pause', 'pause it', 'pause the music', 'pause the song', 'stop the music', 'stop the song',
    'music band karo', 'gaana band karo', 'gana band karo', 'music roko', 'gaana rok do', 'roko',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'media', change: 'pause' }, phrase);
  }
  for (const phrase of [
    'resume', 'play', 'resume the music', 'play music', 'gaana chalao', 'music chalao', 'music chalu karo',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'media', change: 'play' }, phrase);
  }
  for (const phrase of [
    'next', 'next song', 'next track', 'skip', 'skip this', 'skip song', 'agla gaana', 'agla gana', 'next karo',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'media', change: 'next' }, phrase);
  }
  for (const phrase of [
    'previous', 'previous song', 'previous track', 'last song', 'pichla gaana', 'pichla gana', 'go back a song',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'media', change: 'previous' }, phrase);
  }
});

test('parseQuick: Google search forms', () => {
  for (const phrase of [
    'google weather in delhi',
    'google search weather in delhi',
    'look up weather in delhi',
    'search for weather in delhi',
    'search weather in delhi',
    'search weather in delhi on google',
    'weather in delhi google karo',
    'weather in delhi search karo',
    'weather in delhi dhundo',
    'google pe weather in delhi search karo',
    'google par weather in delhi dhundo',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'search', where: 'google', query: 'weather in delhi' }, phrase);
  }
  assert.deepStrictEqual(parseQuick('google pe pizza near me search karo'), { kind: 'search', where: 'google', query: 'pizza near me' });
});

test('parseQuick: volume forms', () => {
  for (const phrase of [
    'volume up', 'turn up the volume', 'turn the volume up', 'increase the volume', 'raise the volume',
    'volume badhao', 'volume badha do', 'awaaz tez karo', 'aawaz zyada karo', 'awaz up', 'sound increase',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'volume', change: 'up' }, phrase);
  }
  for (const phrase of [
    'volume down', 'turn down the volume', 'turn the volume down', 'decrease the volume', 'lower the volume',
    'volume down', 'awaaz kam karo', 'aawaz ghatao', 'awaz dheere karo', 'sound decrease', 'volume lower',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'volume', change: 'down' }, phrase);
  }
  for (const phrase of ['mute', 'mute karo', 'chup', 'silent']) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'volume', change: 'mute' }, phrase);
  }
  assert.deepStrictEqual(parseQuick('unmute'), { kind: 'volume', change: 'unmute' });
  assert.deepStrictEqual(parseQuick('set volume to 40'), { kind: 'volume', change: 'set', level: 40 });
  assert.deepStrictEqual(parseQuick('volume 40'), { kind: 'volume', change: 'set', level: 40 });
  assert.deepStrictEqual(parseQuick('volume 40 percent'), { kind: 'volume', change: 'set', level: 40 });
  assert.deepStrictEqual(parseQuick('set volume to 150'), { kind: 'volume', change: 'set', level: 100 });
});

test('parseQuick: quit forms', () => {
  for (const phrase of [
    'quit safari', 'close the safari app', 'exit safari',
    'safari band karo', 'safari band kar do', 'safari bandh karo', 'safari close karo', 'safari quit karo',
  ]) {
    assert.deepStrictEqual(parseQuick(phrase), { kind: 'quit', target: 'safari' }, phrase);
  }
  assert.deepStrictEqual(parseQuick('google chrome band karo'), { kind: 'quit', target: 'google chrome' });
});

test('parseQuick: guarded sentences return null', () => {
  for (const phrase of [
    'open the phone app and call Prince',
    'open Notes and write a shopping list',
    'what is open source',
    'search my files for the PDF from yesterday',
    'close this',
    "message Priya on WhatsApp I'm late",
    'fix my English',
    'write a mail to my boss',
    'open WhatsApp and message Rahul',
    'dark mode on karo',
    'kya haal hai',
    'open',
    'open one two three four five',
    'open notes, mail',
    'open notes & mail',
    'close window',
    'close the window',
    'close it',
    'close that',
    'close tab',
    'close everything',
    'search ' + Array(13).fill('word').join(' '),
    'look up my email',
    'mere photos dhundo',
    'open the app',
    'search karo',
    'search on google',
    'search kar do',
    'search kardo',
    'search do',
    'search please on google',
    'google karo',
    'search google',
    'whatsapp pe rahul ko search karo',
    'notes me meeting dhundo',
    'drive par resume search karo',
    'mail mein invoice dhundo',
    'play this on youtube',
    'play that on youtube',
    'play it on youtube',
    'play this song on youtube',
    'play that song on youtube',
    'play the song on youtube',
    'play this video on youtube',
    'open youtube and play this',
    'open youtube and play this song',
    'youtube kholo aur ye chalao',
    'youtube kholo aur yeh chalao',
    'youtube kholo aur ye gaana chalao',
    'is gaane ko youtube pe chalao',
    'play this song on spotify',
    'open spotify and play this',
    'spotify pe ye gaana chalao',
    'play a song',
    'play something',
    'play the video I sent',
    'play next episode on netflix',
  ]) {
    assert.strictEqual(parseQuick(phrase), null, phrase);
  }
  // With explicit "google", personal words are allowed
  assert.deepStrictEqual(parseQuick('google my pdf'), { kind: 'search', where: 'google', query: 'my pdf' });
});

test('siteFor and SITES resolution', () => {
  assert.strictEqual(SITES.insta.url, 'https://www.instagram.com');
  assert.strictEqual(SITES.claude.app, 'Claude');
  assert.strictEqual(SITES.chatgpt.app, 'ChatGPT');
  assert.strictEqual(SITES['chat gpt'].app, 'ChatGPT');
  assert.deepStrictEqual(siteFor('instagram.com'), { name: 'Instagram', url: 'https://www.instagram.com' });
  assert.deepStrictEqual(siteFor('irctc dot co dot in'), { name: 'irctc.co.in', url: 'https://irctc.co.in' });
  assert.deepStrictEqual(siteFor('example.org/docs'), { name: 'example.org/docs', url: 'https://example.org/docs' });
  for (const appName of ['maps', 'mail', 'music', 'photos', 'notes', 'calendar', 'constructor']) {
    assert.strictEqual(siteFor(appName), null, appName);
  }
});

test('searchUrl formats Google, YouTube and Spotify URLs', () => {
  assert.strictEqual(searchUrl('google', 'weather in delhi'), 'https://www.google.com/search?q=weather%20in%20delhi');
  assert.strictEqual(searchUrl('youtube', 'lofi & chill'), 'https://www.youtube.com/results?search_query=lofi%20%26%20chill');
  assert.strictEqual(searchUrl('spotify', 'lofi & chill'), 'https://open.spotify.com/search/lofi%20%26%20chill');
});

test('createQuick: SITES precedence over fuzzy apps, WhatsApp app vs web, and unknown targets', async () => {
  const urls = [];
  const appsWithXcode = fakeApps([{ name: 'Xcode', path: '/Applications/Xcode.app' }, { name: 'WhatsApp', path: '/Applications/WhatsApp.app' }]);
  const quick = createQuick({
    apps: appsWithXcode,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    system: 'darwin',
    buddyName: () => 'Max',
  });

  // "open x" opens x.com, not Xcode
  const goX = quick.try('open x');
  assert.ok(goX);
  assert.deepStrictEqual(await goX(), { ok: true, event: '✅ Opened X' });
  assert.deepStrictEqual(urls, ['https://x.com']);
  assert.deepStrictEqual(appsWithXcode.opened, []);

  // "open whatsapp" opens the Mac app when installed
  const goWa = quick.try('open whatsapp');
  assert.deepStrictEqual(await goWa(), { ok: true, event: '✅ Opened WhatsApp' });
  assert.deepStrictEqual(appsWithXcode.opened, ['/Applications/WhatsApp.app']);

  // "hey max open insta" strips buddy name and opens instagram.com
  const goInsta = quick.try('hey max open insta');
  assert.deepStrictEqual(await goInsta(), { ok: true, event: '✅ Opened Instagram' });
  assert.deepStrictEqual(urls.at(-1), 'https://www.instagram.com');

  // "open irctc dot co dot in" opens domain
  const goDomain = quick.try('open irctc dot co dot in');
  assert.deepStrictEqual(await goDomain(), { ok: true, event: '✅ Opened irctc.co.in' });
  assert.deepStrictEqual(urls.at(-1), 'https://irctc.co.in');

  // "open whatsapp" falls back to web.whatsapp.com when WhatsApp is not installed (even if fuzzy match exists)
  const appsNoWa = fakeApps([{ name: 'WhatsApp Business', path: '/Applications/WhatsApp Business.app' }]);
  const quickNoWa = createQuick({
    apps: appsNoWa,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickNoWa.try('open whatsapp')(), { ok: true, event: '✅ Opened WhatsApp' });
  assert.deepStrictEqual(urls.at(-1), 'https://web.whatsapp.com');
  assert.deepStrictEqual(appsNoWa.opened, []);

  // Unknown app returns null
  assert.strictEqual(quick.try('open foo'), null);
});

test('createQuick: Claude and ChatGPT open desktop app when installed, never fuzzy handler, else website', async () => {
  const urls = [];
  const handlerOnly = fakeApps([{ name: 'Claude Code URL Handler', path: '/Applications/Claude Code URL Handler.app' }]);
  const quickHandlerOnly = createQuick({
    apps: handlerOnly,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickHandlerOnly.try('open claude')(), { ok: true, event: '✅ Opened Claude' });
  assert.deepStrictEqual(urls, ['https://claude.ai']);
  assert.deepStrictEqual(handlerOnly.opened, []);

  assert.deepStrictEqual(await quickHandlerOnly.try('open chatgpt')(), { ok: true, event: '✅ Opened ChatGPT' });
  assert.deepStrictEqual(urls.at(-1), 'https://chatgpt.com');
  assert.deepStrictEqual(handlerOnly.opened, []);

  const withDesktopApps = fakeApps([
    { name: 'Claude Code URL Handler', path: '/Applications/Claude Code URL Handler.app' },
    { name: 'Claude', path: '/Applications/Claude.app' },
    { name: 'ChatGPT', path: '/Applications/ChatGPT.app' },
  ]);
  const quickDesktop = createQuick({
    apps: withDesktopApps,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickDesktop.try('open claude')(), { ok: true, event: '✅ Opened Claude' });
  assert.deepStrictEqual(await quickDesktop.try('open chat gpt')(), { ok: true, event: '✅ Opened ChatGPT' });
  assert.deepStrictEqual(withDesktopApps.opened, ['/Applications/Claude.app', '/Applications/ChatGPT.app']);
});

test('createQuick: Windows returns null for app, quit, volume and media, and works for sites and searches', async () => {
  const urls = [];
  const quick = createQuick({
    apps: null,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => { throw new Error('must not run on win32'); },
    fetchText: async () => '"videoRenderer":{"videoId":"abc123DEF45"}',
    system: 'win32',
  });

  assert.strictEqual(quick.try('open safari'), null);
  assert.strictEqual(quick.try('close safari'), null);
  assert.strictEqual(quick.try('volume up'), null);
  assert.strictEqual(quick.try('pause'), null);
  assert.strictEqual(quick.try('play'), null);
  assert.strictEqual(quick.try('next song'), null);
  assert.strictEqual(quick.try('previous song'), null);
  assert.strictEqual(quick.try('gaana chalao'), null);
  assert.strictEqual(quick.try('open spotify and volume up'), null);

  assert.deepStrictEqual(await quick.try('open whatsapp')(), { ok: true, event: '✅ Opened WhatsApp' });
  assert.deepStrictEqual(await quick.try('open amazon.in')(), { ok: true, event: '✅ Opened amazon.in' });
  assert.deepStrictEqual(await quick.try('search youtube for lofi music')(), { ok: true, event: '✅ Searched YouTube for lofi music' });
  assert.deepStrictEqual(await quick.try('play lofi music on youtube')(), { ok: true, event: '✅ Playing lofi music on YouTube' });
  assert.deepStrictEqual(await quick.try('play kesariya on spotify')(), { ok: true, event: '✅ Searched Spotify for kesariya' });
  assert.deepStrictEqual(await quick.try('google weather in delhi')(), { ok: true, event: '✅ Searched Google for weather in delhi' });
  assert.deepStrictEqual(urls, [
    'https://web.whatsapp.com',
    'https://amazon.in',
    'https://www.youtube.com/results?search_query=lofi%20music',
    'https://www.youtube.com/watch?v=abc123DEF45',
    'https://open.spotify.com/search/kesariya',
    'https://www.google.com/search?q=weather%20in%20delhi',
  ]);
});

test('createQuick: quit passes app name only in last argv item and refuses Buddy and Finder', async () => {
  const calls = [];
  const apps = fakeApps([
    { name: 'Safari', path: '/Applications/Safari.app' },
    { name: 'Finder', path: '/System/Library/CoreServices/Finder.app' },
  ]);
  const quick = createQuick({
    apps,
    openUrl: async () => {},
    osascript: async (args) => { calls.push(args); },
    system: 'darwin',
  });

  const goQuit = quick.try('close safari');
  assert.deepStrictEqual(await goQuit(), { ok: true, event: '✅ Closed Safari' });
  assert.deepStrictEqual(calls, [[
    '-e', 'on run argv',
    '-e', 'if application (item 1 of argv) is running then tell application (item 1 of argv) to quit',
    '-e', 'end run',
    'Safari',
  ]]);

  assert.deepStrictEqual(await quick.try('close buddy')(), { ok: false, line: "I can't close that one." });
  assert.deepStrictEqual(await quick.try('close finder')(), { ok: false, line: "I can't close that one." });
  assert.deepStrictEqual(await quick.try('close files')(), { ok: false, line: "I can't close that one." });
  assert.strictEqual(quick.try('close unknownapp'), null);
  assert.strictEqual(calls.length, 1);
});

test('createQuick: volume scripts clamp level and handle rejections cleanly', async () => {
  const scripts = [];
  let fail = false;
  const quick = createQuick({
    apps: fakeApps(),
    openUrl: async () => { if (fail) throw new Error('blocked'); },
    osascript: async (args) => {
      if (fail) throw new Error('osa failed');
      scripts.push(args);
    },
    system: 'darwin',
  });

  assert.deepStrictEqual(await quick.try('volume up')(), { ok: true, event: '✅ Volume up' });
  assert.deepStrictEqual(await quick.try('volume down')(), { ok: true, event: '✅ Volume down' });
  assert.deepStrictEqual(await quick.try('mute')(), { ok: true, event: '✅ Muted' });
  assert.deepStrictEqual(await quick.try('unmute')(), { ok: true, event: '✅ Unmuted' });
  assert.deepStrictEqual(await quick.try('set volume to 150')(), { ok: true, event: '✅ Volume set to 100' });
  assert.deepStrictEqual(scripts, [
    ['-e', 'set volume output volume ((output volume of (get volume settings)) + 12)'],
    ['-e', 'set volume output volume ((output volume of (get volume settings)) - 12)'],
    ['-e', 'set volume with output muted'],
    ['-e', 'set volume without output muted'],
    ['-e', 'set volume output volume 100'],
  ]);

  fail = true;
  assert.deepStrictEqual(await quick.try('open insta')(), { ok: false, line: "I couldn't open Instagram." });
  assert.deepStrictEqual(await quick.try('volume up')(), { ok: false, line: "I couldn't do that." });
});

test('createQuick: YouTube play fetches first video and falls back on errors, missing match, or missing fetchText', async () => {
  const urls = [];
  const fetchCalls = [];
  let mode = 'match';
  const quick = createQuick({
    apps: fakeApps(),
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    fetchText: async (url, opts) => {
      fetchCalls.push({ url, opts });
      if (mode === 'reject') throw new Error('network error');
      if (mode === 'empty') return '<html>no video here</html>';
      return 'prefix "videoRenderer":{"videoId":"dQw4w9WgXcQ"} and "videoRenderer":{"videoId":"99999999999"}';
    },
    system: 'darwin',
  });

  // play: true with matching videoId opens watch URL
  assert.deepStrictEqual(await quick.try('play lofi music on youtube')(), { ok: true, event: '✅ Playing lofi music on YouTube' });
  assert.deepStrictEqual(fetchCalls, [{ url: 'https://www.youtube.com/results?search_query=lofi%20music', opts: { timeoutMs: 2500 } }]);
  assert.strictEqual(urls.at(-1), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  // play: false does not call fetchText and opens search results
  assert.deepStrictEqual(await quick.try('search youtube for lofi music')(), { ok: true, event: '✅ Searched YouTube for lofi music' });
  assert.strictEqual(fetchCalls.length, 1);
  assert.strictEqual(urls.at(-1), 'https://www.youtube.com/results?search_query=lofi%20music');

  // fetchText rejects -> falls back to search results
  mode = 'reject';
  assert.deepStrictEqual(await quick.try('open youtube and play kesariya')(), { ok: true, event: '✅ Searched YouTube for kesariya' });
  assert.strictEqual(urls.at(-1), 'https://www.youtube.com/results?search_query=kesariya');

  // fetchText returns no videoId match -> falls back to search results
  mode = 'empty';
  assert.deepStrictEqual(await quick.try('youtube kholo aur kesariya chalao')(), { ok: true, event: '✅ Searched YouTube for kesariya' });
  assert.strictEqual(urls.at(-1), 'https://www.youtube.com/results?search_query=kesariya');

  // No fetchText dep -> falls back to search results
  const noFetchUrls = [];
  const quickNoFetch = createQuick({
    apps: fakeApps(),
    openUrl: async (u) => { noFetchUrls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickNoFetch.try('play kesariya song on youtube')(), { ok: true, event: '✅ Searched YouTube for kesariya' });
  assert.deepStrictEqual(noFetchUrls, ['https://www.youtube.com/results?search_query=kesariya']);
});

test('createQuick: Spotify uses app URI on Mac when installed, else web search URL', async () => {
  const appUrls = [];
  const quickWithSpotify = createQuick({
    apps: fakeApps([{ name: 'Spotify', path: '/Applications/Spotify.app' }]),
    openUrl: async (u) => { appUrls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickWithSpotify.try('play lofi chill on spotify')(), { ok: true, event: '✅ Searched Spotify for lofi chill' });
  assert.deepStrictEqual(await quickWithSpotify.try('open spotify and search kesariya')(), { ok: true, event: '✅ Searched Spotify for kesariya' });
  assert.deepStrictEqual(appUrls, [
    'spotify:search:lofi%20chill',
    'spotify:search:kesariya',
  ]);

  const webUrls = [];
  const quickWithoutSpotify = createQuick({
    apps: fakeApps([{ name: 'Spotify Helper', path: '/Applications/Spotify Helper.app' }]),
    openUrl: async (u) => { webUrls.push(u); },
    osascript: async () => {},
    system: 'darwin',
  });
  assert.deepStrictEqual(await quickWithoutSpotify.try('spotify pe lofi chill chalao')(), { ok: true, event: '✅ Searched Spotify for lofi chill' });
  assert.deepStrictEqual(webUrls, ['https://open.spotify.com/search/lofi%20chill']);
});

const spotify = (verb) => ['-e', 'if application "Spotify" is running then', '-e', `tell application "Spotify" to ${verb}`, '-e', 'else if application "Music" is running then', '-e', `tell application "Music" to ${verb}`, '-e', 'end if'];
const keyCall = (key) => ['-l', 'JavaScript', '-e', MEDIA_KEY_SCRIPT, String(key)];
const isKey = (args) => args[0] === '-l';

test('createQuick: media on the Mac sends the system media key, so YouTube in Chrome pauses too; the key goes in as an argument', async () => {
  const scripts = [];
  const quick = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async (args) => { scripts.push(args); }, system: 'darwin' });
  assert.deepStrictEqual(await quick.try('pause')(), { ok: true, event: '✅ Paused' });
  assert.deepStrictEqual(await quick.try('gaana chalao')(), { ok: true, event: '✅ Playing' });
  assert.deepStrictEqual(await quick.try('next song')(), { ok: true, event: '✅ Next song' });
  assert.deepStrictEqual(await quick.try('previous track')(), { ok: true, event: '✅ Previous song' });
  // "pause" first asks whether Spotify or Music is playing (nothing says so here), then the key.
  assert.deepStrictEqual(scripts.filter(isKey), [keyCall(16), keyCall(16), keyCall(17), keyCall(18)]);
  for (const call of scripts.filter(isKey)) {
    assert.match(call[4], /^\d+$/, 'the key is its own argument');
    assert.strictEqual(call[3], MEDIA_KEY_SCRIPT, 'the script is the same text every time');
  }
  assert.strictEqual(scripts.filter((a) => !isKey(a)).length, 1, 'only the question whether a player is playing');
});

test('createQuick: "pause" pauses Spotify or Music for certain when one is playing (a key would toggle it); else the key', async () => {
  for (const [stdout, expectKey] of [['yes\n', false], ['no\n', true], ['', true]]) {
    const scripts = [];
    const quick = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async (args) => { scripts.push(args); return { stdout }; }, system: 'darwin' });
    assert.deepStrictEqual(await quick.try('pause')(), { ok: true, event: '✅ Paused' });
    assert.deepStrictEqual(scripts.at(-1), expectKey ? keyCall(16) : spotify('pause'), stdout);
  }
  // A question that fails is "not known": the key.
  const scripts = [];
  const quick = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async (args) => { if (!isKey(args)) throw new Error('no'); scripts.push(args); }, system: 'darwin' });
  assert.deepStrictEqual(await quick.try('pause')(), { ok: true, event: '✅ Paused' });
  assert.deepStrictEqual(scripts, [keyCall(16)]);
});

test('createQuick: when the media key cannot be posted, Spotify and Music are driven as before; both failing is a line', async () => {
  const scripts = [];
  const quick = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async (args) => { scripts.push(args); if (isKey(args)) throw new Error('no accessibility'); }, system: 'darwin' });
  assert.deepStrictEqual(await quick.try('next song')(), { ok: true, event: '✅ Next song' });
  assert.deepStrictEqual(scripts.at(-1), spotify('next track'));
  assert.deepStrictEqual(await quick.try('gaana chalao')(), { ok: true, event: '✅ Playing' });
  assert.deepStrictEqual(scripts.at(-1), spotify('play'));
  const dead = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async () => { throw new Error('osa failed'); }, system: 'darwin' });
  assert.deepStrictEqual(await dead.try('music band karo')(), { ok: false, line: "I couldn't do that." });
});

test('createQuick: multi-command sentences, verb inheritance, single-command precedence, and must-stay-null cases', async () => {
  const urls = [];
  const scripts = [];
  let failOpenUrl = false;
  const apps = fakeApps([
    { name: 'WhatsApp', path: '/Applications/WhatsApp.app' },
    { name: 'Notes', path: '/System/Applications/Notes.app' },
    { name: 'Phone', path: '/Applications/Phone.app' },
  ]);
  const quick = createQuick({
    apps,
    openUrl: async (u) => {
      if (failOpenUrl && u.includes('spotify')) throw new Error('blocked');
      urls.push(u);
    },
    osascript: async (args) => { scripts.push(args); },
    fetchText: async () => '"videoRenderer":{"videoId":"vid12345678"}',
    system: 'darwin',
    buddyName: () => 'Max',
  });

  // Explicit two opens
  assert.deepStrictEqual(
    await quick.try('open youtube and open spotify')(),
    { ok: true, event: '✅ Opened YouTube\n✅ Opened Spotify' },
  );
  // Inherited "open" on second part
  assert.deepStrictEqual(
    await quick.try('open youtube and spotify')(),
    { ok: true, event: '✅ Opened YouTube\n✅ Opened Spotify' },
  );
  // Mixed site + native app
  assert.deepStrictEqual(
    await quick.try('open insta and whatsapp')(),
    { ok: true, event: '✅ Opened Instagram\n✅ Opened WhatsApp' },
  );
  assert.deepStrictEqual(apps.opened, ['/Applications/WhatsApp.app']);

  // Hinglish multi-command
  assert.deepStrictEqual(
    await quick.try('youtube kholo aur spotify kholo')(),
    { ok: true, event: '✅ Opened YouTube\n✅ Opened Spotify' },
  );

  // Open + volume, with wake word and politeness stripped once, plus 3 and 4 parts
  assert.deepStrictEqual(
    await quick.try('open spotify and volume up')(),
    { ok: true, event: '✅ Opened Spotify\n✅ Volume up' },
  );
  assert.deepStrictEqual(
    await quick.try('hey max, please open youtube, then insta, phir mute')(),
    { ok: true, event: '✅ Opened YouTube\n✅ Opened Instagram\n✅ Muted' },
  );
  assert.deepStrictEqual(
    await quick.try('open youtube, insta, github, canva')(),
    { ok: true, event: '✅ Opened YouTube\n✅ Opened Instagram\n✅ Opened GitHub\n✅ Opened Canva' },
  );
  assert.strictEqual(scripts.length, 2);

  // 5 parts exceeds limit -> null
  assert.strictEqual(quick.try('open youtube, insta, github, canva, reddit'), null);

  // Single-command YouTube/Spotify forms with and/aur take precedence over splitting
  assert.deepStrictEqual(
    await quick.try('open youtube and play kesariya')(),
    { ok: true, event: '✅ Playing kesariya on YouTube' },
  );
  assert.strictEqual(urls.at(-1), 'https://www.youtube.com/watch?v=vid12345678');

  assert.deepStrictEqual(
    await quick.try('open spotify and play kesariya')(),
    { ok: true, event: '✅ Searched Spotify for kesariya' },
  );
  assert.strictEqual(urls.at(-1), 'https://open.spotify.com/search/kesariya');

  assert.deepStrictEqual(
    await quick.try('youtube kholo aur kesariya chalao')(),
    { ok: true, event: '✅ Playing kesariya on YouTube' },
  );

  // Part failure returns { ok: false, line }
  failOpenUrl = true;
  assert.deepStrictEqual(
    await quick.try('open youtube and open spotify')(),
    { ok: false, line: "I couldn't open Spotify." },
  );
  failOpenUrl = false;

  // Must stay null (AI handles these)
  for (const phrase of [
    'open notes and write a shopping list',
    'open the phone app and call Prince',
    'open whatsapp and message Rahul',
    'open youtube and play this song',
    'open spotify and play this song',
    'open youtube and ',
  ]) {
    assert.strictEqual(quick.try(phrase), null, phrase);
  }
});

test('createQuick: "play X" in a named browser opens the video in that browser, else in the default one', async () => {
  const urls = [];
  const calls = [];
  const html = 'x "videoRenderer":{"videoId":"dQw4w9WgXcQ"} y';
  const make = (appList, execFile = async (file, args) => { calls.push([file, args]); }) => createQuick({
    apps: fakeApps(appList),
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => { throw new Error('not through osascript'); },
    execFile,
    fetchText: async () => html,
    system: 'darwin',
  });
  const chrome = { name: 'Google Chrome', path: '/Applications/Google Chrome.app' };
  const watch = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

  // Installed: `/usr/bin/open -a <app path> <url>`, run directly with the path and the url as arguments.
  const quick = make([chrome]);
  assert.deepStrictEqual(await quick.try('open chrome and play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube in Google Chrome' });
  assert.deepStrictEqual(urls, []);
  assert.deepStrictEqual(calls, [['/usr/bin/open', ['-a', '/Applications/Google Chrome.app', watch]]]);

  // Not installed: the default browser
  const none = make([]);
  assert.deepStrictEqual(await none.try('safari mein arijit singh ke gaane chalao')(), { ok: true, event: '✅ Playing arijit singh on YouTube' });
  assert.deepStrictEqual(urls, [watch]);
  assert.strictEqual(calls.length, 1);

  // The browser will not open it: the default browser still plays it
  urls.length = 0;
  const broken = make([chrome], async () => { throw new Error('boom'); });
  assert.deepStrictEqual(await broken.try('open chrome and play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube' });
  assert.deepStrictEqual(urls, [watch]);

  // No site named: YouTube, in the default browser
  urls.length = 0;
  assert.deepStrictEqual(await make([chrome]).try('play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube' });
  assert.deepStrictEqual(urls, [watch]);
  assert.strictEqual(calls.length, 1);

  // Without a way to run it: the default browser
  urls.length = 0;
  const noExec = createQuick({ apps: fakeApps([chrome]), openUrl: async (u) => { urls.push(u); }, osascript: async () => {}, fetchText: async () => html, system: 'darwin' });
  assert.deepStrictEqual(await noExec.try('open chrome and play arijit singh album')(), { ok: true, event: '✅ Playing arijit singh album on YouTube' });
  assert.deepStrictEqual(urls, [watch]);

  // Windows: no apps, the default browser
  const win = createQuick({ openUrl: async (u) => { urls.push(u); }, osascript: async () => {}, fetchText: async () => html, system: 'win32' });
  urls.length = 0;
  assert.deepStrictEqual(await win.try('chrome kholo aur arijit singh ka album chalao')(), { ok: true, event: '✅ Playing arijit singh album on YouTube' });
  assert.deepStrictEqual(urls, [watch]);
});

test('createQuick: "open X on chrome" opens the site in that browser, else in the default one', async () => {
  const urls = [];
  const calls = [];
  const make = (appList, execFile = async (file, args) => { calls.push([file, args]); }) => createQuick({
    apps: fakeApps(appList),
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => { throw new Error('not through osascript'); },
    execFile,
    system: 'darwin',
  });
  const chrome = { name: 'Google Chrome', path: '/Applications/Google Chrome.app' };

  assert.deepStrictEqual(await make([chrome]).try('open youtube on chrome')(), { ok: true, event: '✅ Opened YouTube in Google Chrome' });
  assert.deepStrictEqual(calls, [['/usr/bin/open', ['-a', '/Applications/Google Chrome.app', 'https://www.youtube.com']]]);
  assert.deepStrictEqual(urls, []);

  // Not installed, or it will not open: the default browser
  assert.deepStrictEqual(await make([]).try('open youtube in chrome')(), { ok: true, event: '✅ Opened YouTube' });
  assert.deepStrictEqual(urls, ['https://www.youtube.com']);
  urls.length = 0;
  assert.deepStrictEqual(await make([chrome], async () => { throw new Error('boom'); }).try('chrome me youtube kholo')(), { ok: true, event: '✅ Opened YouTube' });
  assert.deepStrictEqual(urls, ['https://www.youtube.com']);

  // Nothing opens at all
  const dead = createQuick({ apps: fakeApps([]), openUrl: async () => { throw new Error('no'); }, osascript: async () => {}, system: 'darwin' });
  assert.deepStrictEqual(await dead.try('open youtube on chrome')(), { ok: false, line: "I couldn't open YouTube." });
});

test('createQuick: "X chalao" opens the app when there is one, else plays X on YouTube', async () => {
  const urls = [];
  const apps = fakeApps([{ name: 'Notes', path: '/Applications/Notes.app' }]);
  const quick = createQuick({
    apps,
    openUrl: async (u) => { urls.push(u); },
    osascript: async () => {},
    fetchText: async () => '"videoRenderer":{"videoId":"dQw4w9WgXcQ"}',
    system: 'darwin',
  });
  assert.deepStrictEqual(await quick.try('notes chalao')(), { ok: true, event: '✅ Opened Notes' });
  assert.deepStrictEqual(apps.opened, ['/Applications/Notes.app']);
  assert.deepStrictEqual(await quick.try('kesariya chalao')(), { ok: true, event: '✅ Playing kesariya on YouTube' });
  assert.deepStrictEqual(urls, ['https://www.youtube.com/watch?v=dQw4w9WgXcQ']);
  assert.deepStrictEqual(await quick.try('instagram chalao')(), { ok: true, event: '✅ Opened Instagram' });
  // "arijit singh ke gaane chalao" is never an open
  urls.length = 0;
  assert.deepStrictEqual(await quick.try('arijit singh ke gaane chalao')(), { ok: true, event: '✅ Playing arijit singh on YouTube' });
});

test('createQuick: the time and the date are answered at once from the clock, in local time, on the Mac and the PC', async () => {
  const at = new Date(2026, 11, 18, 16, 35, 12); // Friday, 18 December 2026, 4:35 PM here
  for (const system of ['darwin', 'win32']) {
    const quick = createQuick({ apps: fakeApps(), openUrl: async () => { throw new Error('nothing opens'); }, osascript: async () => { throw new Error('no script'); }, system, now: () => at.getTime() });
    assert.deepStrictEqual(await quick.try('what time is it')(), { ok: true, answer: "It's 4:35 PM." }, system);
    assert.deepStrictEqual(await quick.try('aaj kya date hai')(), { ok: true, answer: "It's Friday, 18 December." }, system);
    assert.deepStrictEqual(await quick.try('what day is it')(), { ok: true, answer: "It's Friday." }, system);
  }
  // Midnight and noon, and the minutes always with two digits.
  const edge = (h, m) => createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async () => {}, system: 'darwin', now: () => new Date(2026, 0, 1, h, m).getTime() });
  assert.strictEqual((await edge(0, 5).try('what time is it')()).answer, "It's 12:05 AM.");
  assert.strictEqual((await edge(12, 0).try('what time is it')()).answer, "It's 12:00 PM.");
  assert.strictEqual((await edge(23, 59).try('what time is it')()).answer, "It's 11:59 PM.");
});

test('createQuick: the time is not part of a chain', () => {
  const quick = createQuick({ apps: fakeApps(), openUrl: async () => {}, osascript: async () => {}, system: 'darwin' });
  assert.strictEqual(quick.try('what time is it and mute'), null);
});

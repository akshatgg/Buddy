'use strict';

/**
 * Instant commands and website opening: common "open X", YouTube/Google searches, volume and quit run right away
 * without calling the AI, and known websites or domains open in the default browser when there is no Mac app.
 */

const { riskOf, isPasswordApp } = require('../../shared/agent/safety');
const {
  parseQuick, parseCommands, siteFor, searchUrl, clampVolume, nowAnswer, SITES, AGAIN_MS,
} = require('../../shared/quick-parse');
const { windowsKeyRule } = require('../../shared/agent/platform-rules');
const { ROLE_NAMES } = require('./agent/mac-hands');
const { winCombo } = require('./agent/windows-hands');

// What the words mean is shared/quick-parse.js (the iPhone and Android apps use it too); this runs the commands on the Mac and Windows.
const YT_VIDEO_RE = /"videoRenderer":\{"videoId":"([\w-]{11})"/;
const MEDIA_SPEC = {
  pause: { verb: 'pause', event: '✅ Paused' },
  play: { verb: 'play', event: '✅ Playing' },
  next: { verb: 'next track', event: '✅ Next song' },
  previous: { verb: 'previous track', event: '✅ Previous song' },
};

const PROTECTED_QUIT = new Set(['Buddy', 'Finder']);
const PROTECTED_QUIT_WINDOWS = new Set(['Buddy', 'File Explorer', 'Windows Explorer']);
const PROTECTED_WORDS = { darwin: ['buddy', 'finder'], win32: ['buddy', 'explorer', 'file explorer', 'windows explorer', 'finder'] };
const BROWSER_NAME = /^(safari|google chrome|chrome|arc|firefox|microsoft edge|brave browser|opera|vivaldi|chromium|orion|zen|dia|comet|duckduckgo)\b/i;

function volumeScript(cmd) {
  if (cmd.change === 'up') return { script: 'set volume output volume ((output volume of (get volume settings)) + 12)', event: '✅ Volume up' };
  if (cmd.change === 'down') return { script: 'set volume output volume ((output volume of (get volume settings)) - 12)', event: '✅ Volume down' };
  if (cmd.change === 'mute') return { script: 'set volume with output muted', event: '✅ Muted' };
  if (cmd.change === 'unmute') return { script: 'set volume without output muted', event: '✅ Unmuted' };
  const level = clampVolume(cmd.level);
  return { script: `set volume output volume ${level}`, event: `✅ Volume set to ${level}`, level };
}

// The system media keys (NX_KEYTYPE_PLAY, _NEXT, _PREVIOUS): they reach whatever is playing (YouTube in Chrome, a podcast, a
// player), not only Spotify and Music. Posted as a system-defined event; the posting process needs Accessibility, which Buddy
// has (its osascript child inherits it). The key goes in as an argument, never into the script's text.
const MEDIA_KEYS = { pause: 16, play: 16, next: 17, previous: 18 };
const MEDIA_KEY_SCRIPT = [
  "ObjC.import('AppKit'); ObjC.import('CoreGraphics');",
  'function run(argv) {',
  '  const key = Number(argv[0]);',
  '  const post = (down) => {',
  '    const data1 = (key << 16) | ((down ? 0xa : 0xb) << 8);',
  '    const ev = $.NSEvent.otherEventWithTypeLocationModifierFlagsTimestampWindowNumberContextSubtypeData1Data2(14, $.NSMakePoint(0, 0), down ? 0xa00 : 0xb00, 0, 0, $(), 8, data1, -1);',
  '    $.CGEventPost(0, ev.CGEvent);',
  '  };',
  '  post(true); post(false);',
  '}',
].join('\n');
const mediaKeyArgs = (change) => ['-l', 'JavaScript', '-e', MEDIA_KEY_SCRIPT, String(MEDIA_KEYS[change])];
// "yes" when Spotify or Music is playing now: "pause" then pauses it for certain, where the key would only toggle.
const PLAYING_ARGS = [
  '-e', 'set out to "no"',
  '-e', 'if application "Spotify" is running then',
  '-e', 'tell application "Spotify" to if player state is playing then set out to "yes"',
  '-e', 'end if',
  '-e', 'if application "Music" is running then',
  '-e', 'tell application "Music" to if player state is playing then set out to "yes"',
  '-e', 'end if',
  '-e', 'return out',
];

function mediaArgs(change) {
  const { verb } = MEDIA_SPEC[change];
  return [
    '-e', 'if application "Spotify" is running then',
    '-e', `tell application "Spotify" to ${verb}`,
    '-e', 'else if application "Music" is running then',
    '-e', `tell application "Music" to ${verb}`,
    '-e', 'end if',
  ];
}

// What a click at the pointer must not land on: a container only tells that the pointer is in the page or window, not
// what is under it, so the AI looks. (The AX tree is often partial, as in Chrome.)
const BIG_CONTAINERS = new Set(['AXWindow', 'AXWebArea', 'AXGroup', 'AXScrollArea', 'AXList', 'AXOutline', 'AXTable', 'AXSheet', 'AXSplitGroup', 'AXBrowser', 'AXApplication', '']);
// On a PC an element the helper cannot name (a custom control, often a whole app area) is as big a container as any.
const BIG_CONTAINERS_WINDOWS = new Set([...BIG_CONTAINERS, 'AXUnknown']);
const BIG_SUBROLES = new Set(['AXDialog', 'AXSystemDialog']);
const TEXT_ROLES = new Set(['textfield', 'textarea', 'searchfield', 'combobox']);
const axRole = (role) => ROLE_NAMES[role] || String(role || '').replace(/^AX/, '').toLowerCase();
const GO_ON = () => ({ ok: false, fallthrough: true }); // nothing was done: the AI takes the request
const CLICK_SAY = { 'left-1': '✅ Clicked', 'left-2': '✅ Double-clicked', 'right-1': '✅ Right-clicked', 'right-2': '✅ Right-clicked' };

const UI_KEY_SAY = {
  'ctrl+tab': '✅ Next tab', 'ctrl+shift+tab': '✅ Previous tab', 'cmd+=': '✅ Zoomed in', 'cmd+-': '✅ Zoomed out',
  'cmd+[': '✅ Went back', 'cmd+]': '✅ Went forward', 'cmd+r': '✅ Reloaded', 'cmd+t': '✅ New tab', 'cmd+z': '✅ Undone',
};

const uiSay = (cmd) => {
  if (cmd.act === 'scroll') return `✅ Scrolled ${cmd.dir}`;
  if (cmd.act === 'find') return `✅ Finding ${cmd.query}`;
  if (cmd.act === 'type') return '✅ Typed';
  if (cmd.act === 'click') return CLICK_SAY[`${cmd.button}-${cmd.count}`];
  return (!cmd.pressed && UI_KEY_SAY[cmd.combo]) || `✅ Pressed ${cmd.combo}`;
};

function uiActions(cmd) {
  if (cmd.act === 'scroll') return Array.from({ length: cmd.amount }, () => ({ type: 'scroll', dir: cmd.dir }));
  if (cmd.act === 'find') return [{ type: 'keys', combo: 'cmd+f' }, { type: 'type', text: cmd.query }];
  if (cmd.act === 'type') return [{ type: 'type', text: cmd.text }];
  return [{ type: 'keys', combo: cmd.combo }];
}

/** "again" repeats a scroll, a key press, the volume or a media key: never typing, a click or a search. */
const repeatable = (cmd) => (cmd.kind === 'ui' && ['scroll', 'keys'].includes(cmd.act)) || cmd.kind === 'volume' || cmd.kind === 'media';

function createQuick({
  apps = null, openUrl, osascript, execFile = null, fetchText = null, system = process.platform, buddyName = () => '',
  hands = null, click = null, hitTest = null, scroll = null, pointer = null, now = Date.now,
  windows = null, // on a PC (system 'win32'): { volume, media, quit, openUrlIn } (src/main/windows-system.js); with `apps` (windows-apps.js) and the hands
}) {
  let last = null; // the last instant act, in memory only: { cmd, at }

  async function openSite(site) {
    try {
      await openUrl(site.url);
      return '';
    } catch (err) {
      return err?.message || 'failed';
    }
  }

  /** The url in a named browser (`open -a`, run directly with the path and the url as arguments); the default browser when it is not there or will not. */
  async function openInBrowser(url, browserName) {
    if (system === 'win32' && browserName && windows) {
      try {
        if ((await windows.openUrlIn(browserName, url))?.ok) return { problem: '', browser: browserName };
      } catch {
        // Fall back to the default browser.
      }
      return { problem: await openSite({ url }), browser: null };
    }
    const browser = browserName && execFile ? hasExactApp(browserName) : null;
    if (browser) {
      try {
        await execFile('/usr/bin/open', ['-a', browser.path, url]);
        return { problem: '', browser: browser.name };
      } catch {
        // Fall back to the default browser.
      }
    }
    return { problem: await openSite({ url }), browser: null };
  }

  function hasExactApp(appName) {
    if (!apps) return null;
    const found = apps.find(appName);
    return found.kind === 'one' && found.app.name === appName ? found.app : null;
  }

  function runOpenApp(app) {
    return async () => {
      try {
        const problem = await apps.open(app.path);
        return problem ? { ok: false, line: `I couldn't open ${app.name}.` } : { ok: true, event: `✅ Opened ${app.name}` };
      } catch {
        return { ok: false, line: `I couldn't open ${app.name}.` };
      }
    };
  }

  function tryOpen(target) {
    const entry = siteFor(target);
    if (entry) {
      const desktopApp = entry.app ? hasExactApp(entry.app) : null;
      if (desktopApp) return runOpenApp(desktopApp);
      return async () => ((await openSite(entry)) ? { ok: false, line: `I couldn't open ${entry.name}.` } : { ok: true, event: `✅ Opened ${entry.name}` });
    }
    if (!apps) return null;
    const found = apps.find(target);
    return found.kind === 'one' ? runOpenApp(found.app) : null;
  }

  function tryQuit(target) {
    if (!apps || (system === 'win32' && !windows)) return null;
    const cannot = async () => ({ ok: false, line: "I can't close that one." });
    if ((PROTECTED_WORDS[system] || PROTECTED_WORDS.darwin).includes(target)) return cannot;
    const found = apps.find(target);
    if (found.kind !== 'one') return null;
    const appName = found.app.name;
    if ((system === 'win32' ? PROTECTED_QUIT_WINDOWS : PROTECTED_QUIT).has(appName)) return cannot;
    if (system === 'win32') {
      return async () => {
        try {
          const r = await windows.quit([target, appName]);
          if (r.protected) return { ok: false, line: "I can't close that one." };
          if (r.ambiguous) return { ok: false, line: `Which one: ${r.ambiguous.length === 2 ? r.ambiguous.join(' or ') : `${r.ambiguous.slice(0, -1).join(', ')} or ${r.ambiguous.at(-1)}`}?` };
          return r.closed > 0 ? { ok: true, event: `✅ Closed ${appName}` } : { ok: false, line: `${appName} isn't open.` };
        } catch {
          return { ok: false, line: `I couldn't close ${appName}.` };
        }
      };
    }
    return async () => {
      try {
        await osascript([
          '-e', 'on run argv',
          '-e', 'if application (item 1 of argv) is running then tell application (item 1 of argv) to quit',
          '-e', 'end run',
          appName,
        ]);
        return { ok: true, event: `✅ Closed ${appName}` };
      } catch {
        return { ok: false, line: `I couldn't close ${appName}.` };
      }
    };
  }

  /** A helper command on a PC (volume, the music keys) as an instant act: `event` when it worked. */
  function runWindows(work, event, line = "I couldn't do that.") {
    return async () => {
      try {
        await work();
        return { ok: true, event };
      } catch {
        return { ok: false, line };
      }
    };
  }

  function runOsascript(args, event) {
    return async () => {
      try {
        await osascript(args);
        return { ok: true, event };
      } catch {
        return { ok: false, line: "I couldn't do that." };
      }
    };
  }

  /**
   * Pause, play, next, previous on the Mac: Spotify's or Music's own pause when one of them is playing (a media key would
   * toggle), else the system media key, which drives anything playing; their AppleScript is the way back when the key fails.
   */
  function runMedia(change) {
    const { event } = MEDIA_SPEC[change];
    return async () => {
      try {
        let explicit = false;
        if (change === 'pause') {
          try {
            explicit = /yes/.test(String((await osascript(PLAYING_ARGS))?.stdout ?? ''));
          } catch {
            explicit = false; // not known: the key
          }
        }
        await osascript(explicit ? mediaArgs(change) : mediaKeyArgs(change));
        return { ok: true, event };
      } catch {
        try {
          await osascript(mediaArgs(change));
          return { ok: true, event };
        } catch {
          return { ok: false, line: "I couldn't do that." };
        }
      }
    };
  }

  function trySearch(cmd) {
    if (cmd.where === 'youtube') {
      const resultsUrl = searchUrl('youtube', cmd.query);
      return async () => {
        let url = resultsUrl;
        let event = `✅ Searched YouTube for ${cmd.query}`;
        if (cmd.play && fetchText) {
          try {
            const html = await fetchText(resultsUrl, { timeoutMs: 2500 });
            const match = String(html ?? '').match(YT_VIDEO_RE);
            if (match) {
              url = `https://www.youtube.com/watch?v=${match[1]}`;
              event = `✅ Playing ${cmd.query} on YouTube`;
            }
          } catch {
            // Fall back to the search results page when YouTube cannot be fetched.
          }
        }
        const opened = await openInBrowser(url, cmd.browser);
        if (opened.problem) return { ok: false, line: "I couldn't open YouTube." };
        return { ok: true, event: opened.browser ? `${event} in ${opened.browser}` : event };
      };
    }
    if (cmd.where === 'spotify') {
      const url = hasExactApp('Spotify')
        ? `spotify:search:${encodeURIComponent(cmd.query)}`
        : searchUrl('spotify', cmd.query);
      return async () => ((await openSite({ url }))
        ? { ok: false, line: "I couldn't open Spotify." }
        : { ok: true, event: `✅ Searched Spotify for ${cmd.query}` });
    }
    const url = searchUrl('google', cmd.query);
    return async () => ((await openSite({ url }))
      ? { ok: false, line: "I couldn't open Google." }
      : { ok: true, event: `✅ Searched Google for ${cmd.query}` });
  }

  async function lookAtFront() {
    try {
      const obs = await hands.observe();
      return obs?.app?.pid ? obs : null;
    } catch {
      return null; // no permission to look, or no app: the AI can say so
    }
  }

  function uiFailure(r, first) {
    if (r.code === 'needs_approval' && first) return GO_ON(); // the AI asks the person
    return { ok: false, line: r.note || "I couldn't do that." };
  }

  const inside = (p, f) => Boolean(f) && p.x >= f.x && p.x < f.x + f.width && p.y >= f.y && p.y < f.y + f.height;
  const validPoint = (p) => Boolean(p) && Number.isFinite(p.x) && Number.isFinite(p.y);
  const done = (cmd) => ({ ok: true, ui: true, event: uiSay(cmd) });

  /** Typing goes into the focused field only: with the cursor nowhere in particular, the request is the AI's. */
  const inTextField = (obs) => TEXT_ROLES.has((obs.elements || []).find((e) => e.id === obs.focused)?.role);

  /** Scrolling where the pointer is, when it is inside the front window (its first element); else the hands scroll its centre. */
  async function scrollAtPointer(cmd, obs) {
    const p = pointer?.();
    if (!scroll || !validPoint(p) || !inside(p, obs.elements?.[0]?.frame)) return null;
    if (isPasswordApp(obs.app)) return { ok: false, line: "I don't touch password apps." };
    try {
      for (let i = 0; i < cmd.amount; i += 1) await scroll({ x: p.x, y: p.y, dir: cmd.dir });
    } catch {
      return { ok: false, line: "I couldn't scroll." };
    }
    return done(cmd);
  }

  function runKeysAndText(cmd) {
    return async () => {
      const obs = await lookAtFront();
      if (!obs) return GO_ON();
      if (cmd.browser && !BROWSER_NAME.test(obs.app.name || '')) return GO_ON();
      if (cmd.act === 'type' && !inTextField(obs)) return GO_ON();
      if (cmd.act === 'scroll') {
        const at = await scrollAtPointer(cmd, obs);
        if (at) return at;
      }
      const acts = uiActions(cmd);
      for (let i = 0; i < acts.length; i += 1) {
        const r = await hands.act(acts[i], obs);
        if (!r.ok) return uiFailure(r, i === 0);
      }
      return done(cmd);
    };
  }

  /**
   * A click where the mouse pointer is. What is really there is asked of the helper (a hit test, not the partial tree
   * read earlier), and it goes on only for the front app's own, plain control that is safe by name and by its parents'
   * names. A page, a window or another container, a password field, another app, or a risky name: the AI looks and asks.
   */
  function runClick(cmd) {
    return async () => {
      if (!click || !hitTest || !pointer) return GO_ON();
      const obs = await lookAtFront();
      if (!obs) return GO_ON();
      if (isPasswordApp(obs.app)) return { ok: false, line: "I don't touch password apps." };
      const p = pointer();
      if (!validPoint(p)) return GO_ON();
      let hit;
      try {
        hit = await hitTest({ x: p.x, y: p.y });
      } catch {
        return GO_ON();
      }
      if (!hit || hit.pid !== obs.app.pid || hit.secure === true) return GO_ON();
      if ((system === 'win32' ? BIG_CONTAINERS_WINDOWS : BIG_CONTAINERS).has(hit.role || '') || BIG_SUBROLES.has(hit.subrole || '')) return GO_ON();
      const base = await hands.riskContext({ type: 'wait' }, obs);
      const things = [{ role: hit.role, subrole: hit.subrole, name: hit.name }, ...(hit.ancestors || []).slice(0, 4)];
      for (const t of things) {
        const target = { role: axRole(t.role), subrole: t.subrole || '', name: t.name || '', description: '' };
        const r = riskOf({ type: 'click_at', x: p.x, y: p.y }, { ...base, target });
        if (r.risk !== 'safe') return GO_ON(); // "never" too: the AI says why
      }
      const args = { x: p.x, y: p.y, right: cmd.button === 'right', count: cmd.count };
      if (cmd.button === 'left' && cmd.count === 1) args.pid = obs.app.pid; // Accessibility first
      try {
        await click(args);
      } catch {
        return { ok: false, line: "I couldn't click." };
      }
      return done(cmd);
    };
  }

  function tryUi(cmd) {
    if (!hands) return null;
    if (cmd.refused) return async () => ({ ok: false, line: "I won't press that key." });
    // On a PC Cmd is Ctrl (the hands map it); a key that closes a window, opens Task Manager or is Ctrl+Alt+Delete is never an instant command.
    if (system === 'win32' && cmd.act === 'keys' && windowsKeyRule(winCombo(cmd.combo))) return async () => ({ ok: false, line: "I won't press that key." });
    return cmd.act === 'click' ? runClick(cmd) : runKeysAndText(cmd);
  }

  /** "again" within 15 s of the last instant act; "a little more" is half a scroll. Nothing to repeat: the AI takes it. */
  function tryAgain(cmd) {
    if (!last || now() - last.at > AGAIN_MS) return null;
    let prev = last.cmd;
    if (cmd.half) {
      if (prev.act !== 'scroll') return null;
      prev = { ...prev, amount: Math.max(1, Math.ceil(prev.amount / 2)) };
    }
    return resolveCmd(prev);
  }

  /** The runner for a command, which also remembers it for "again" when it worked (and forgets the last one when it is not repeatable). */
  function resolveCmd(cmd) {
    const run = resolveOne(cmd);
    if (!run || cmd.kind === 'again') return run;
    return async () => {
      const res = await run();
      last = res.ok && repeatable(cmd) ? { cmd, at: now() } : null; // a fall-through or a failure leaves nothing to repeat
      return res;
    };
  }

  function resolveOne(cmd) {
    if (!cmd) return null;
    if (cmd.kind === 'again') return tryAgain(cmd);
    // The time and the date: an answer to say and show (not an act), from this computer's clock.
    if (cmd.kind === 'now') return async () => ({ ok: true, answer: nowAnswer(cmd.what, new Date(now())) });
    if (cmd.kind === 'ui') return tryUi(cmd);
    if (cmd.kind === 'search') return trySearch(cmd);
    if (cmd.kind === 'open') {
      const site = cmd.browser ? siteFor(cmd.target) : null;
      if (site) {
        // "open youtube on chrome": the site in that browser; the default one when it is not there or will not.
        return async () => {
          const opened = await openInBrowser(site.url, cmd.browser);
          if (opened.problem) return { ok: false, line: `I couldn't open ${site.name}.` };
          return { ok: true, event: opened.browser ? `✅ Opened ${site.name} in ${opened.browser}` : `✅ Opened ${site.name}` };
        };
      }
      const run = tryOpen(cmd.target);
      if (run || !cmd.orPlay) return run;
      // "kesariya chalao": no app of that name (a few to choose from might be one: the AI asks) means a song.
      if (apps && apps.find(cmd.target).kind !== 'none') return null;
      return trySearch({ where: 'youtube', query: cmd.target, play: true });
    }
    if (cmd.kind === 'volume') {
      const { script, event, level } = volumeScript(cmd);
      if (system === 'win32') return windows ? runWindows(() => windows.volume(cmd.change, level), event) : null;
      return runOsascript(['-e', script], event);
    }
    if (cmd.kind === 'media') {
      if (system === 'win32') return windows ? runWindows(() => windows.media(cmd.change), MEDIA_SPEC[cmd.change].event) : null;
      return runMedia(cmd.change);
    }
    if (cmd.kind === 'quit') return tryQuit(cmd.target);
    return null;
  }

  return {
    try(text) {
      const run = tryText(text);
      if (!run) last = null; // something that was not instant: "again" no longer means the last scroll
      return run;
    },
    /** Whether the words are "undo" as a command (not "press cmd+z"), so that the chat can undo Buddy's own text instead. */
    isUndo(text) {
      const cmd = parseQuick(text, [buddyName()]);
      return cmd?.kind === 'ui' && cmd.combo === 'cmd+z' && !cmd.pressed;
    },
    /** A message that was not tried as an instant command (it has a selection): "again" no longer means the last act. */
    forget() {
      last = null;
    },
    site(name) {
      const s = siteFor(name);
      return s ? { name: s.name, url: s.url } : null;
    },
    openSite,
  };

  function tryText(text) {
    const commands = parseCommands(text, [buddyName()]);
    if (!commands) return null;
    if (commands.length === 1) return resolveCmd(commands[0]);

    // A chain of asks runs only when this platform can run every part; else the whole request is the AI's.
    const runners = [];
    for (const cmd of commands) {
      const run = resolveCmd(cmd);
      if (!run) return null;
      runners.push(run);
    }

    return async () => {
      const events = [];
      for (const run of runners) {
        const res = await run();
        if (!res.ok) return { ok: false, line: res.line };
        events.push(res.event);
      }
      return { ok: true, event: events.join('\n') };
    };
  }
}

module.exports = { createQuick, parseQuick, siteFor, searchUrl, SITES, MEDIA_KEY_SCRIPT };

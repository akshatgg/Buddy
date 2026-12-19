'use strict';

/**
 * Buddy's ear: a hidden window whose page speaks (speechSynthesis), listens (the microphone, only while a command
 * runs) and recognises yes or no on the device (vosk). Made on first use, closed `idleMs` after the last call (unless
 * kept), made again after a crash. Main sends the page `ear:do` { id, cmd, args } and `ear:stop`; the page answers
 * `ear:done` { id, result }, accepted only from this window's own page. Commands: say, hear, listen, voices (ear.js).
 * `pcm()` sends the natural voice's sound to the page (`ear:pcm`, natural-play.js).
 * With the hearing worker running (hearing.js) `ear:wake` carries a MessagePort to it (and `ear:hearing-dead` is the page saying the port went quiet).
 * Once Buddy quits (quit()) no window is made any more: one made while Electron closes the windows would keep Buddy open.
 */

const path = require('node:path');
const { MY_VOICE } = require('../../shared/my-voice');

const ERR_ABORTED = -3; // a load that was cancelled rather than one that failed
const CALL_LIMIT_MS = 120000; // a page that never answers is gone, whatever else
// The longest phrase clip taken (MY_VOICE.maxPhraseMs of 16 kHz PCM16 as base64); a longer one is not a clip.
const MAX_PHRASE_CHARS = Math.ceil((MY_VOICE.maxPhraseMs * 16 * 2) / 3) * 4;

// The longest request taken for writing down early (as much as the page keeps of a recording: its words are a line or two).
const EARLY_MAX_CHARS = 2_800_000;
const TEXT_MAX = 4000; // words of a request that were already written down

const phraseOf = (v) => (typeof v === 'string' && v.length <= MAX_PHRASE_CHARS ? v : null);

function createEarWindow({ BrowserWindow, ipcMain, idleMs = 120000, model = null, hearing = null }) {
  let win = null;
  let ready = null;
  let idleTimer = null;
  let kept = false;
  let nextId = 1;
  const pending = new Map(); // id -> { resolve, timer }
  const listeners = { woke: [], started: [], request: [], early: [], gone: [] }; // main's ears on the wake loop (wake.js)
  let wakeArgs = null; // what the page was last told to listen for, sent again to a page made after a crash
  let followOn = false; // conversation mode (wake.js): a voice with no wake phrase is a request; goes with the wake args to a new loop
  let quitting = false; // Buddy quits: no new window, and the loop is not told the window went

  // The wake loop's message to the page. With the hearing worker running (hearing.js) a port to it travels IN the same message, so
  // the page can never pair a port with the wrong wake: the page listens with the worker's keyword spotter when it has the port,
  // and with Vosk when it does not.
  function sendWake(w, args0) {
    const args = args0 && followOn ? { ...args0, follow: true } : args0;
    const port = args && hearing && hearing.running() ? hearing.portForPage() : null;
    if (port) w.webContents.postMessage('ear:wake', args, [port]);
    else w.webContents.send('ear:wake', args);
  }
  // A worker that crashed and began again has no channel to the page: the loop is told again, with a new port, once the page has loaded.
  hearing?.onRestart?.(() => {
    const w = win;
    if (!w || w.isDestroyed() || !wakeArgs) return;
    Promise.resolve(ready).then(() => {
      if (w !== win || w.isDestroyed() || !wakeArgs) return;
      try { sendWake(w, wakeArgs); } catch { /* the page is gone */ }
    });
  });

  const mine = (sender) => Boolean(win) && !win.isDestroyed() && sender === win.webContents;

  function settle(id, result) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(result);
    if (!pending.size) armIdle();
  }

  function goneAll() {
    for (const id of [...pending.keys()]) settle(id, { gone: true });
  }

  function goneOne(id) {
    stopPage();
    settle(id, { gone: true });
  }

  function stopPage() {
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.send('ear:stop');
      } catch {
        /* the page is gone */
      }
    }
  }


  function armIdle() {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (kept || pending.size || !win) return;
    idleTimer = setTimeout(() => close(), idleMs);
  }

  function forget(w) {
    if (win !== w) return;
    clearTimeout(idleTimer);
    win = null;
    ready = null;
    goneAll();
    if (wakeArgs && !quitting) for (const fn of listeners.gone) fn(); // the loop's page is gone
  }

  function drop(w) {
    if (!w.isDestroyed()) w.destroy();
    forget(w);
  }

  function create({ quiet = false } = {}) {
    const w = new BrowserWindow({
      width: 200,
      height: 100,
      show: false,
      skipTaskbar: true,
      focusable: false,
      webPreferences: {
        preload: path.join(__dirname, '..', 'preload', 'ear.js'),
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
    win = w;
    w.on('closed', () => forget(w));
    const contents = w.webContents;
    contents.on('will-navigate', (event) => event.preventDefault?.());
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      console.error('[buddy] the ear page failed to load:', code, description);
      if (isMainFrame && code !== ERR_ABORTED) drop(w);
    });
    contents.on('render-process-gone', (_event, details) => {
      console.error('[buddy] the ear page crashed:', details?.reason);
      drop(w);
    });
    ready = w.loadFile(path.join(__dirname, '..', 'renderer', 'ear', 'index.html'), quiet ? { query: { quiet: '1' } } : undefined).catch((err) => {
      console.error('[buddy] could not load the ear page:', err.message);
      drop(w);
    });
  }

  function close() {
    if (win && !win.isDestroyed()) win.close();
  }

  // The always-on wake loop (ear.js): the page says it heard the phrase, and sends the request that followed.
  ipcMain.on('ear:woke', (event, msg) => {
    if (mine(event?.sender)) for (const fn of listeners.woke) fn({ phrase: phraseOf(msg?.phrase), asks: msg?.asks === true, engine: msg?.engine === 'kws' ? 'kws' : 'vosk' });
  });
  // A voice began a follow-up request (conversation mode): main lowers other sound while it listens.
  ipcMain.on('ear:started', (event) => {
    if (mine(event?.sender)) for (const fn of listeners.started) fn();
  });
  // The page heard nothing from the hearing worker though sound went in: the worker is treated as crashed (restarted, or given up).
  ipcMain.on('ear:hearing-dead', (event) => {
    if (mine(event?.sender)) hearing?.broken?.();
  });
  ipcMain.on('ear:request', (event, msg) => {
    if (!mine(event?.sender)) return;
    const audio = msg && typeof msg.audio === 'string' && msg.audio ? msg.audio : null;
    const phrase = phraseOf(msg?.phrase);
    // `text`: the words, when the page had them written down early (then there is no audio). Never longer than a request can be.
    const text = msg && typeof msg.text === 'string' && msg.text.trim() && msg.text.length <= TEXT_MAX ? msg.text.trim() : null;
    const request = { audio, phrase, text };
    if (msg?.follow === true) request.follow = true; // heard in conversation mode: no wake phrase came before it
    if (msg?.follow === true && msg.short === true) request.short = true; // ...with little voice: only a goodbye or an instant command is acted on
    for (const fn of listeners.request) fn(request);
  });
  // The page has a request so far and asks for it to be written down before the person has finished (early writing down):
  // main's listener decides whether that may be done at all (the checks a request gets) and answers { ok, text }.
  ipcMain.handle('ear:early', async (event, msg) => {
    try {
      if (!mine(event?.sender) || !listeners.early.length) return { ok: false };
      const audio = msg && typeof msg.audio === 'string' && msg.audio.length <= EARLY_MAX_CHARS ? msg.audio : null;
      if (!audio) return { ok: false };
      const r = await listeners.early[0]({ audio, phrase: phraseOf(msg?.phrase) });
      return r && r.ok === true && typeof r.text === 'string' ? { ok: true, text: r.text } : { ok: false };
    } catch {
      return { ok: false };
    }
  });

  ipcMain.on('ear:done', (event, msg) => {
    if (!mine(event?.sender) || !msg) return;
    settle(msg.id, msg.result && typeof msg.result === 'object' ? msg.result : {});
  });

  // The page asks for the model's bytes (to make its recognizer); nothing else gets them.
  ipcMain.handle('ear:model', async (event) => {
    try {
      if (!mine(event?.sender) || !model || !model.ready()) return {};
      const buf = await model.bytes();
      return { bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
    } catch {
      return {};
    }
  });

  return {
    window: () => win,
    close,
    keep(on) {
      kept = Boolean(on);
      if (kept) {
        clearTimeout(idleTimer);
        idleTimer = null;
      } else armIdle();
    },
    stop: stopPage,
    /**
     * The natural voice's sound for the page (natural-play.js): a chunk { job, seq, samples, rate }, or { job, end: true } or
     * { job, fail: true }. It waits for the page to load, and chunks keep their order. False when there is no page to hear it.
     */
    async pcm(msg) {
      const w = win;
      if (!w || w.isDestroyed()) return false;
      try {
        await ready;
        if (w !== win || w.isDestroyed()) return false;
        w.webContents.send('ear:pcm', msg);
        return true;
      } catch {
        return false;
      }
    },
    /**
     * Buddy is quitting. Electron closes every window and quits only when none is left, so a window made meanwhile (the
     * wake loop asking again for the page that went, a spoken line) would keep Buddy open, and every later quit with it.
     * From now on wake() does nothing and call() answers { gone: true }.
     */
    quit() {
      quitting = true;
      wakeArgs = null;
      clearTimeout(idleTimer);
      idleTimer = null;
    },
    /** Listens for events from the wake loop: 'woke' ({ phrase, asks, engine: 'kws' | 'vosk' }), 'started' (a voice began a follow-up request), 'request' ({ audio, phrase, text, follow? }; audio may be null, text is the words when they were written down early; phrase is base64 PCM16 of the wake phrase or null), 'early' (async ({ audio, phrase }) => { ok, text }: the first listener answers) and 'gone' (the window went while the loop ran). */
    on(event, fn) {
      if (listeners[event]) listeners[event].push(fn);
    },
    /**
     * Starts the always-on wake loop ({ phrases, floor, testOnly }) or, with null, ends it. It runs beside the commands:
     * the page pauses it while one runs and goes on after. Only a window made for the loop (or already there) is used:
     * ending the loop never makes one.
     */
    async wake(args) {
      if (quitting) return;
      wakeArgs = args;
      if (!args && !win) return;
      try {
        clearTimeout(idleTimer);
        idleTimer = null;
        if (!win) create();
        const w = win;
        await ready;
        if (w !== win || wakeArgs !== args) return;
        sendWake(w, args);
      } catch (err) {
        console.error('[buddy] the ear:', err.message);
      }
    },
    /**
     * Conversation mode (wake.js) on or off: told to the loop live, without restarting it. A page made later gets it in its wake
     * args. No window is made for it.
     */
    follow(on) {
      followOn = Boolean(on);
      if (!win || win.isDestroyed()) return;
      try { win.webContents.send('ear:follow', followOn); } catch { /* the page is gone */ }
    },
    /** Never rejects: a page that is gone answers { gone: true }. `voices` is not queued (ear.js) and needs `quiet` only to avoid the model. */
    async call(cmd, args, { quiet = false } = {}) {
      if (quitting && !win) return { gone: true };
      clearTimeout(idleTimer);
      idleTimer = null;
      try {
        if (!win) create({ quiet }); // quiet: made only to list the voices, so its page loads no model
        const w = win;
        const id = nextId++;
        const answer = new Promise((resolve) => {
          pending.set(id, { resolve, timer: setTimeout(() => goneOne(id), CALL_LIMIT_MS) });
        });
        await ready;
        if (w !== win) return answer; // dropped while loading: goneAll has answered it
        w.webContents.send('ear:do', { id, cmd, args });
        return await answer;
      } catch (err) {
        console.error('[buddy] the ear:', err.message);
        goneAll();
        return { gone: true };
      }
    },
  };
}

module.exports = { createEarWindow };

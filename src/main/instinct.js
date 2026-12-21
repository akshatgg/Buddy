'use strict';

/**
 * "Ask Instinct" on the Mac. The request goes to Instinct in Messages with one osascript run (Messages' own AppleScript
 * send, so nothing on screen moves and the person can keep working). Instinct's answers are read from Messages' database
 * (instinct-messages.js) the moment they land: a watch on its folder wakes a read KICK_MS after a change, and a check
 * every CHECK_MS catches a change the watch missed. Each answer goes to onReply once, oldest first. The watch goes on
 * WATCH_MS after the send or Instinct's last message (it often says "On it" first and has the result minutes later),
 * then ends by itself and closes the database.
 *
 * Without Full Disk Access the database cannot be opened: the request is still sent (to the handle saved before, or
 * Instinct's known number), and ask() says it cannot be read ({ reading: false }).
 */

const { findHandle, lastRowid, messagesAfter, sentStatus, KNOWN_HANDLE } = require('./instinct-messages');

const WATCH_MS = 10 * 60_000;
const CHECK_MS = 1000;
const SENT_WAIT_MS = 120_000; // how long a sent message is watched for a failure Messages reports late
const KICK_MS = 40; // a burst of file changes (the database, its log, its index) is one read
const PRIVACY = {
  instinct_automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  instinct_disk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
};
const SEND_SCRIPT = [
  'on run argv',
  'tell application "Messages"',
  'set s to 1st account whose service type = iMessage',
  'send (item 2 of argv) to participant (item 1 of argv) of s',
  'end tell',
  'end run',
];

/** osascript's arguments: the script, then the handle, then the text (a text first could start with "-", an option). */
const sendArgs = (handle, text) => [...SEND_SCRIPT.flatMap((line) => ['-e', line]), handle, text];
const validHandle = (h) => typeof h === 'string' && /^[+\w]/.test(h);
const noop = () => {};

function createInstinct({
  openDb, osascript, watchFolder, folder, store, openUrl, warmVoice = () => {}, now = Date.now, warn = console.warn,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
}) {
  let db = null;
  let watch = null; // { handle, after, until, onReply, onFail, timer, pending, sent, unwatch, check, kick }

  /** The database, opened once and tried with a read; null without Full Disk Access. `say` is told why it is not. */
  function database(say = warn) {
    if (db) return db;
    try {
      db = openDb();
      lastRowid(db);
      return db;
    } catch (err) {
      say('[buddy] instinct: cannot read Messages (Full Disk Access?):', err?.message);
      closeDb();
      return null;
    }
  }

  /** A listener of ours (the panel, the voice) is never allowed to break the watch. */
  function call(fn, ...args) {
    try {
      fn(...args);
    } catch (err) {
      warn('[buddy] instinct: a listener failed:', err?.message);
    }
  }

  function savedHandle() {
    try {
      const saved = store.get('instinctHandle');
      return validHandle(saved) ? saved : null;
    } catch {
      return null;
    }
  }

  function closeDb() {
    try { db?.close(); } catch { /* already closed */ }
    db = null;
  }

  /**
   * Instinct's handle: saved, else found in the database (and saved), else its known number (not saved: sending to it
   * starts the chat, and the next ask finds the chat then).
   */
  function handleFor(d) {
    const saved = savedHandle();
    if (saved) return saved;
    const found = d ? findHandle(d) : null;
    if (!validHandle(found)) return KNOWN_HANDLE;
    store.set({ instinctHandle: found });
    return found;
  }

  /** Never rejects: it says in its answer what went wrong. Without an onReply or onFail the answer or failure is not told to anyone. */
  async function ask(text, handlers = {}) {
    const onReply = typeof handlers?.onReply === 'function' ? handlers.onReply : noop;
    const onFail = typeof handlers?.onFail === 'function' ? handlers.onFail : noop;
    if (typeof text !== 'string' || !text.trim()) return { ok: false, code: 'instinct_empty' };
    try { warmVoice(); } catch { /* the voice is a nicety */ } // an answer may be said soon: the voice is loaded before it
    let d = database();
    let handle;
    let after = 0;
    try {
      handle = handleFor(d);
      after = watch ? watch.after : d ? lastRowid(d) : 0;
    } catch (err) {
      warn('[buddy] instinct: could not read Messages:', err?.message);
      closeDb(); // the next read opens it again
      d = null;
      handle = savedHandle() || KNOWN_HANDLE;
    }
    try {
      await osascript(sendArgs(handle, text));
    } catch (err) {
      const said = `${err?.stderr || ''} ${err?.message || ''}`;
      return { ok: false, code: /-1743/.test(said) ? 'instinct_automation' : 'instinct_send' };
    }
    if (!d) return { ok: true, reading: false };
    follow({ handle, after, onReply, onFail });
    return { ok: true, reading: true };
  }

  /** Watch Instinct's chat from `after` on; a watch already going keeps its place and takes the newest listener. */
  function follow({ handle, after, onReply, onFail }) {
    if (watch) {
      Object.assign(watch, { handle, onReply, onFail, until: now() + WATCH_MS });
      watch.kick();
      return;
    }
    const w = { handle, after, onReply, onFail, until: now() + WATCH_MS, timer: null, pending: null, sent: [], unwatch: () => {} };
    w.check = () => {
      if (watch !== w) return;
      const once = (...said) => { // a read that keeps failing is said once for this watch, not every second
        if (!w.warned) warn(...said);
        w.warned = true;
      };
      let rows = [];
      let status = [];
      try {
        const d = database(once);
        if (d) {
          rows = messagesAfter(d, w.handle, w.after);
          // our own new rows are written with error 0: they wait in the list for Messages to say how the send went
          for (const row of rows) if (row.mine && !row.error) w.sent.push({ id: row.id, since: now() });
          status = sentStatus(d, w.sent.map((p) => p.id));
        }
      } catch (err) {
        once('[buddy] instinct: could not read Messages:', err?.message);
        closeDb(); // the next check opens it again
      }
      for (const row of rows) {
        if (watch !== w) return; // stop() was called from a listener
        w.after = row.id;
        if (row.mine) {
          if (row.error) call(w.onFail);
          continue;
        }
        if (!row.text) continue;
        w.until = now() + WATCH_MS;
        call(w.onReply, row.text, { at: row.at });
      }
      const byId = new Map(status.map((r) => [r.id, r]));
      const waiting = [];
      for (const p of w.sent) {
        if (watch !== w) return;
        const r = byId.get(p.id);
        if (r?.error) call(w.onFail);
        else if (!r?.delivered && now() - p.since <= SENT_WAIT_MS) waiting.push(p);
      }
      w.sent = waiting;
      if (watch === w && now() >= w.until) stop();
    };
    w.kick = () => {
      if (w.pending) return;
      w.pending = timers.setTimeout(() => {
        w.pending = null;
        w.check();
      }, KICK_MS);
    };
    w.timer = timers.setInterval(w.check, CHECK_MS);
    try {
      w.unwatch = watchFolder(folder, (name) => {
        if (!name || String(name).startsWith('chat.db')) w.kick();
      });
    } catch (err) {
      warn('[buddy] instinct: no folder watch, checking every second:', err?.message);
    }
    watch = w;
  }

  function stop() {
    const w = watch;
    watch = null;
    if (w) {
      timers.clearInterval(w.timer);
      if (w.pending) timers.clearTimeout(w.pending);
      try { w.unwatch(); } catch { /* gone */ }
    }
    closeDb(); // also when only a send that failed left it open
  }

  return {
    ask,
    stop,
    watching: () => Boolean(watch),
    openPrivacy: (code) => openUrl(PRIVACY[code] || PRIVACY.instinct_disk),
  };
}

module.exports = { createInstinct, sendArgs, WATCH_MS, CHECK_MS, KICK_MS, SENT_WAIT_MS };

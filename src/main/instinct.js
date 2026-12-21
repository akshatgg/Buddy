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
  disk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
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

function createInstinct({
  openDb, osascript, watchFolder, folder, store, openUrl, warmVoice = () => {}, now = Date.now,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
}) {
  let db = null;
  let watch = null; // { handle, after, until, onReply, onFail, timer, pending, sent, unwatch, check, kick }

  /** The database, opened once and tried with a read; null without Full Disk Access. */
  function database() {
    if (db) return db;
    try {
      db = openDb();
      lastRowid(db);
      return db;
    } catch (err) {
      console.warn('[buddy] instinct: cannot read Messages (Full Disk Access?):', err.message);
      closeDb();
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
    const saved = store.get('instinctHandle');
    if (validHandle(saved)) return saved;
    const found = d ? findHandle(d) : null;
    if (!validHandle(found)) return KNOWN_HANDLE;
    store.set({ instinctHandle: found });
    return found;
  }

  async function ask(text, { onReply, onFail = () => {} }) {
    warmVoice(); // an answer may be said soon: the voice is loaded before it
    const d = database();
    const handle = handleFor(d);
    const after = watch ? watch.after : d ? lastRowid(d) : 0;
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
      let rows = [];
      let status = [];
      try {
        const d = database();
        if (d) {
          rows = messagesAfter(d, w.handle, w.after);
          // our own new rows are written with error 0: they wait in the list for Messages to say how the send went
          for (const row of rows) if (row.mine && !row.error) w.sent.push({ id: row.id, since: now() });
          status = sentStatus(d, w.sent.map((p) => p.id));
        }
      } catch (err) {
        console.warn('[buddy] instinct: could not read Messages:', err.message);
      }
      for (const row of rows) {
        w.after = row.id;
        if (row.mine) {
          if (row.error) w.onFail();
          continue;
        }
        if (!row.text) continue;
        w.until = now() + WATCH_MS;
        w.onReply(row.text, { at: row.at });
      }
      const byId = new Map(status.map((r) => [r.id, r]));
      w.sent = w.sent.filter((p) => {
        const r = byId.get(p.id);
        if (r?.error) {
          w.onFail();
          return false;
        }
        return !r?.delivered && now() - p.since <= SENT_WAIT_MS;
      });
      if (now() >= w.until) stop();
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
      console.warn('[buddy] instinct: no folder watch, checking every second:', err.message);
    }
    watch = w;
  }

  function stop() {
    if (!watch) return;
    const w = watch;
    watch = null;
    timers.clearInterval(w.timer);
    if (w.pending) timers.clearTimeout(w.pending);
    try { w.unwatch(); } catch { /* gone */ }
    closeDb();
  }

  return {
    ask,
    stop,
    watching: () => Boolean(watch),
    openPrivacy: (code) => openUrl(PRIVACY[code] || PRIVACY.disk),
  };
}

module.exports = { createInstinct, sendArgs, WATCH_MS, CHECK_MS, KICK_MS, SENT_WAIT_MS };

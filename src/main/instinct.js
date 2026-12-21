'use strict';

/**
 * "Ask Instinct" on the Mac. The request goes to Instinct in Messages with one osascript run (Messages' own AppleScript
 * send, so nothing on screen moves and the person can keep working). Instinct's answers are read from Messages' database
 * (instinct-messages.js) the moment they land: a watch on its folder wakes a read KICK_MS after a change, and a check
 * every CHECK_MS catches a change the watch missed. Each answer goes to onReply once, oldest first (the person's own
 * messages, sent here or from their phone, go to onMine). The watch goes on
 * WATCH_MS after the send or Instinct's last message (it often says "On it" first and has the result minutes later),
 * then ends by itself and closes the database.
 *
 * onWorking(working) tells when Instinct is at work on a request, once per change: true when a request is handed to
 * osascript (or the person sends one from elsewhere, other than a short closing like "thanks"), still true through its
 * acknowledgements and progress notes (looksUnderWay), false at its answer, at a send that fails, WORKING_MAX_MS after the
 * last thing that turned or kept it on, when the watch ends and at stop().
 *
 * status() tells what Settings → Instinct shows: whether Messages can be read (Full Disk Access), whether Instinct's chat is
 * there, and the last known answer about Buddy sending through Messages (Automation). It looks only: it never sends and
 * never makes macOS ask. allowSending() is the click that makes macOS ask (a read-only script, nothing is sent): it answers
 * { sending, problem }, where problem is null, 'denied' (macOS said no: Automation is where to turn Buddy on) or 'no_answer'
 * (Messages did not answer: it may not be signed in).
 *
 * ask() hands the text to osascript and returns at once, without waiting for Messages (that took seconds): a send that
 * fails later is told through onFail(code). Without Full Disk Access the database cannot be opened: the request is
 * still sent (to Instinct's known number, or a handle the person set by hand), and ask() says it cannot be read
 * ({ reading: false }).
 *
 * What is saved are settings only: that Buddy may control Messages (`instinctSending`: 'allowed' after a send or an Allow that
 * went through, cleared when macOS says no), so that Settings shows the step done after a restart. The handle is not saved:
 * `instinctHandle` is a manual override that nothing in Buddy writes.
 */

const { knownHandle, helloHandle, findHandle, lastRowid, messagesAfter, sentStatus, looksUnderWay, KNOWN_HANDLE } = require('./instinct-messages');

const WATCH_MS = 10 * 60_000;
const WORKING_MAX_MS = 180_000; // "working" ends by itself this long after the last send, phone message or progress note
const CHECK_MS = 1000;
const SENT_WAIT_MS = 120_000; // how long a sent message is watched for a failure Messages reports late
const KICK_MS = 40; // a burst of file changes (the database, its log, its index) is one read
const READ_BACKOFF_MS = 5000; // after a read fails mid-watch, no read (and no reopen) for this long
const PRIVACY = {
  instinct_automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  instinct_timeout: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation', // the Automation question may be waiting
  instinct_disk: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
};
// What allowSending runs: it only reads, but macOS asks (the first time) the same question as for a send
const ALLOW_SCRIPT = 'tell application "Messages" to get id of (1st account whose service type = iMessage)';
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
// A short thing sent from the phone that closes a conversation: Instinct has nothing to work on after it
const CLOSING = /^(?:thanks|thank you|thx|ok|okay|k|great|cool|nice|perfect|got it|yes|no|yep|nope)[\s.!]*$/i;

function createInstinct({
  openDb, osascript, watchFolder, folder, store, openUrl, warmVoice = () => {}, onWorking = noop, now = Date.now, warn = console.warn,
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
}) {
  let db = null;
  let generation = 0; // stop() moves it on: a send that fails after that is not told to anyone
  let working = false; // what onWorking was last told
  let workingAt = 0; // when that was last turned on or kept on
  let sending = savedSending(); // whether macOS lets Buddy control Messages, as last found out: 'allowed', 'denied' or 'unknown'
  let watch = null; // { handle, after, until, onReply, onFail, onMine, timer, pending, sent, unwatch, check, kick, pause }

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

  /** Tell onWorking, but only when it changed. Turning it on (again) restarts the WORKING_MAX_MS clock. */
  function setWorking(on) {
    if (on) workingAt = now();
    if (on === working) return;
    working = on;
    call(onWorking, on);
  }

  /** What Settings remembers of the okay for Messages: only 'allowed' is kept; anything else starts as not known yet. */
  function savedSending() {
    try {
      return store.get('instinctSending') === 'allowed' ? 'allowed' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** macOS let Buddy control Messages ('allowed'), or said no ('denied'): remembered across restarts. Never throws. */
  function setSending(answer) {
    sending = answer;
    const value = answer === 'allowed' ? 'allowed' : null;
    try {
      if ((store.get('instinctSending') ?? null) === value) return; // already remembered: no write at every send
      store.set({ instinctSending: value });
    } catch (err) {
      warn('[buddy] instinct: could not save the okay for Messages:', err?.message);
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
   * Instinct's handle, in this order: its known number, when that 1:1 chat is here; a saved handle (a manual override:
   * nothing in Buddy writes it); the 1:1 chat whose first message says "I'm Instinct" (never saved: a message that says
   * it must not become the handle for good); else its known number, where sending starts the chat.
   */
  function handleFor(d) {
    const known = d ? knownHandle(d) : null;
    if (validHandle(known)) return known;
    const saved = savedHandle();
    if (saved) return saved;
    const hello = d ? helloHandle(d) : null;
    return validHandle(hello) ? hello : KNOWN_HANDLE;
  }

  /**
   * The code for a send that failed: no Automation permission (-1743), a send that was killed or timed out (the
   * first-run Automation question left unanswered), or any other failure.
   */
  const notAllowed = (err) => /-1743/.test(`${err?.stderr || ''} ${err?.message || ''}`);

  function sendCode(err) {
    if (notAllowed(err)) return 'instinct_automation';
    if (err?.killed || err?.signal || err?.code === 'ETIMEDOUT') return 'instinct_timeout';
    return 'instinct_send';
  }

  /**
   * Never rejects, and does not wait for Messages: it resolves once the text is handed to osascript and the watch is
   * going. A send that fails after that is told through onFail(code). Without an onReply or onFail the answer or
   * failure is not told to anyone. { ok: false, code } for an empty text, or a send that could not even start.
   */
  async function ask(text, handlers = {}) {
    const onReply = typeof handlers?.onReply === 'function' ? handlers.onReply : noop;
    const onFail = typeof handlers?.onFail === 'function' ? handlers.onFail : noop;
    const onMine = typeof handlers?.onMine === 'function' ? handlers.onMine : noop;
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
    const mine = generation;
    try {
      Promise.resolve(osascript(sendArgs(handle, text))).then(() => {
        setSending('allowed'); // macOS let it through, whatever has happened to the watch since
      }, (err) => {
        if (notAllowed(err)) setSending('denied');
        if (mine !== generation) return;
        setWorking(false);
        call(onFail, sendCode(err));
      });
    } catch (err) { // thrown before it could start: no send, so nothing to watch for
      if (!watch) closeDb();
      return { ok: false, code: sendCode(err) };
    }
    if (!watch && !d) return { ok: true, reading: false }; // a watch going is never lost to a database error that passed
    follow({ handle, after, onReply, onFail, onMine });
    setWorking(true);
    return { ok: true, reading: true };
  }

  /** Messages says a send did not go: not working on it, and the person is told. */
  function notSent(w) {
    setWorking(false);
    call(w.onFail, 'instinct_not_sent');
  }

  /** Watch Instinct's chat from `after` on; a watch already going keeps its place and takes the newest listener. */
  function follow({ handle, after, onReply, onFail, onMine }) {
    if (watch) {
      Object.assign(watch, { handle, onReply, onFail, onMine, until: now() + WATCH_MS });
      watch.kick();
      return;
    }
    const w = { handle, after, onReply, onFail, onMine, until: now() + WATCH_MS, timer: null, pending: null, sent: [], unwatch: () => {}, pause: 0 };
    w.check = () => {
      if (watch !== w) return;
      const once = (...said) => { // a read that keeps failing is said once for this watch, not every second
        if (!w.warned) warn(...said);
        w.warned = true;
      };
      let rows = [];
      let status = [];
      try {
        const d = now() < w.pause ? null : database(once);
        if (!d && now() >= w.pause) w.pause = now() + READ_BACKOFF_MS; // could not even open it: not again at once
        if (d) {
          rows = messagesAfter(d, w.handle, w.after);
          // our own new rows are written with error 0: they wait in the list for Messages to say how the send went
          for (const row of rows) if (row.mine && !row.error) w.sent.push({ id: row.id, since: now() });
          status = sentStatus(d, w.sent.map((p) => p.id));
        }
      } catch (err) {
        once('[buddy] instinct: could not read Messages:', err?.message);
        closeDb(); // opened again after the pause
        w.pause = now() + READ_BACKOFF_MS;
      }
      for (const row of rows) {
        if (watch !== w) return; // stop() was called from a listener
        w.after = row.id;
        if (row.mine) {
          if (row.text) { // what the person sent, here or from their phone
            if (!row.error && !CLOSING.test(row.text.trim())) setWorking(true); // "thanks" from the phone gives Instinct nothing to do
            call(w.onMine, row.text, { at: row.at });
          }
          if (row.error) notSent(w);
          continue;
        }
        if (!row.text) continue;
        w.until = now() + WATCH_MS;
        if (!looksUnderWay(row.text)) setWorking(false);
        else if (working) workingAt = now(); // an acknowledgement or a progress note leaves it working, and keeps the clock going
        call(w.onReply, row.text, { at: row.at });
      }
      const byId = new Map(status.map((r) => [r.id, r]));
      const waiting = [];
      for (const p of w.sent) {
        if (watch !== w) return;
        const r = byId.get(p.id);
        if (r?.error) notSent(w);
        else if (!r?.delivered && now() - p.since <= SENT_WAIT_MS) waiting.push(p);
      }
      w.sent = waiting;
      if (working && now() - workingAt >= WORKING_MAX_MS) setWorking(false); // no answer and no note for this long: not working any more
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
    generation += 1;
    const w = watch;
    watch = null;
    if (w) {
      timers.clearInterval(w.timer);
      if (w.pending) timers.clearTimeout(w.pending);
      try { w.unwatch(); } catch { /* gone */ }
    }
    closeDb(); // also when only a send that failed left it open
    setWorking(false);
  }

  /**
   * What Settings shows: { chat, reading, sending }. `reading`: Messages' database opens and can be read; `chat`: Instinct's
   * chat is in it (its known number's, or the one whose first message says "I'm Instinct"); `sending`: the last known
   * answer for Automation. Never rejects, never sends, never makes macOS ask. A database only opened for this is closed again.
   */
  async function status() {
    const wasOpen = Boolean(db);
    let reading = false;
    let chat = false;
    try {
      const d = database(noop);
      reading = Boolean(d);
      if (d) chat = Boolean(findHandle(d));
    } catch (err) {
      warn('[buddy] instinct: could not look for the chat:', err?.message);
      closeDb();
    }
    if (!wasOpen && !watch) closeDb();
    return { chat, reading, sending };
  }

  /**
   * The click on Allow: a script that only reads Messages' account, which makes macOS ask the person (once) whether Buddy may
   * control Messages. Answers { sending, problem }: 'allowed' when it ran (problem null); 'denied' when macOS said no (-1743:
   * problem 'denied', Automation is where to turn Buddy on); 'unknown' for anything else (a question left unanswered, no iMessage
   * account, Messages not answering: problem 'no_answer'). Never rejects.
   */
  async function allowSending() {
    let problem = null;
    try {
      await osascript(['-e', ALLOW_SCRIPT]);
      setSending('allowed');
    } catch (err) {
      if (notAllowed(err)) {
        setSending('denied');
        problem = 'denied';
      } else {
        sending = 'unknown'; // nothing is known now; a remembered okay is only cleared by macOS saying no
        problem = 'no_answer';
        warn('[buddy] instinct: could not check Messages:', err?.message);
      }
    }
    return { sending, problem };
  }

  return {
    ask,
    stop,
    status,
    allowSending,
    watching: () => Boolean(watch),
    openPrivacy: (code) => openUrl(PRIVACY[code] || PRIVACY.instinct_disk),
  };
}

module.exports = { createInstinct, sendArgs, CLOSING, WATCH_MS, WORKING_MAX_MS, CHECK_MS, KICK_MS, SENT_WAIT_MS, READ_BACKOFF_MS };

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createInstinct, sendArgs, WATCH_MS, CHECK_MS, KICK_MS, SENT_WAIT_MS } = require('../src/main/instinct');

/** Timers the test moves by hand: tick(ms) runs what is due, in order. */
function fakeTimers() {
  let time = 0;
  let next = 1;
  const due = new Map(); // id -> { at, fn, every }
  const timers = {
    setTimeout: (fn, ms) => { const id = next++; due.set(id, { at: time + ms, fn, every: 0 }); return id; },
    clearTimeout: (id) => due.delete(id),
    setInterval: (fn, ms) => { const id = next++; due.set(id, { at: time + ms, fn, every: ms }); return id; },
    clearInterval: (id) => due.delete(id),
  };
  function tick(ms) {
    const end = time + ms;
    for (;;) {
      const [id, t] = [...due.entries()].sort((a, b) => a[1].at - b[1].at)[0] || [];
      if (!t || t.at > end) break;
      time = t.at;
      if (t.every) t.at += t.every; else due.delete(id);
      t.fn();
    }
    time = end;
  }
  return { timers, tick, now: () => time, pending: () => due.size };
}

/** Messages' database as instinct.js reads it, through instinct-messages.js's SQL: rows the test adds as Messages would. */
function fakeDb({ denied = false, known = false, hello = '+16283048827', findFails = false } = {}) {
  const rows = []; // { id, handle, mine, text, error, delivered }
  const statusReads = []; // the ids each sentStatus read asked for
  const state = { broken: false }; // broken: every read fails, as when Messages' file is busy
  let id = 100;
  const db = {
    closed: false,
    prepare(sql) {
      if (denied || state.broken) throw new Error('authorization denied');
      return {
        get: (...p) => {
          if (sql.includes('MAX(ROWID)')) return { id: rows.length ? rows.at(-1).id : id };
          if (sql.includes('chat_identifier = ?')) {
            if (findFails) throw new Error('database is locked');
            return known ? { handle: p[0] } : undefined;
          }
          return undefined;
        },
        all: (...p) => {
          if (sql.includes('is_delivered')) { // sentStatus: the ids asked for
            statusReads.push(p);
            return rows.filter((r) => p.includes(r.id)).map((r) => ({ ROWID: r.id, error: r.error || 0, is_delivered: r.delivered ? 1 : 0 }));
          }
          if (sql.includes('MIN(f.ROWID)')) return hello ? [{ handle: hello, text: "Hi. I'm Instinct." }] : [];
          const [handle, after] = p; // messagesAfter
          return rows.filter((r) => r.handle === handle && r.id > after).map((r) => ({
            id: r.id, text: r.text, body: null, mine: r.mine ? 1 : 0, error: r.error || 0, files: 0, at: 5000,
          }));
        },
      };
    },
    close() { this.closed = true; },
  };
  return {
    db,
    add: (fields) => { id += 1; rows.push({ id, handle: '+16283048827', mine: false, text: '', ...fields }); return id; },
    // Messages updates a sent row after it wrote it: the error, delivered and sent state change on the same row
    update: (rowId, fields) => Object.assign(rows.find((r) => r.id === rowId), fields),
    statusReads,
    breakReads: (broken) => { state.broken = broken; },
  };
}

function setup({ denied = false, sendFails = null, saved = {}, openFails = false, found = {} } = {}) {
  const t = fakeTimers();
  const d = fakeDb({ denied, ...found });
  const log = [];
  const warns = [];
  let data = { ...saved };
  let onChange = null;
  const instinct = createInstinct({
    openDb: () => { log.push(['open']); if (openFails) throw new Error('unable to open database file'); return d.db; },
    osascript: async (args) => { log.push(['osascript', args.slice(-2)]); if (sendFails) throw sendFails; },
    watchFolder: (dir, fn) => { log.push(['watch', dir]); onChange = fn; return () => { log.push(['unwatch']); onChange = null; }; },
    folder: '/Users/me/Library/Messages',
    store: { get: (k) => data[k], set: (p) => { data = { ...data, ...p }; } },
    openUrl: (u) => log.push(['openUrl', u]),
    warmVoice: () => log.push(['warm']),
    warn: (...a) => warns.push(a.join(' ')),
    now: t.now,
    timers: t.timers,
  });
  const replies = [];
  const fails = [];
  const ask = (text) => instinct.ask(text, { onReply: (s, meta) => replies.push([s, meta]), onFail: () => fails.push(true) });
  return { instinct, ...t, ...d, log, warns, replies, fails, ask, changed: (name) => onChange?.(name), saved: () => data };
}

test('sendArgs: the handle first, then the text, so a text starting with "-" is never an option', () => {
  const args = sendArgs('+16283048827', '-5 degrees?');
  assert.deepStrictEqual(args.slice(-2), ['+16283048827', '-5 degrees?']);
  assert.ok(args.includes('send (item 2 of argv) to participant (item 1 of argv) of s'));
});

test('ask: warms the voice, finds and saves the handle, sends, and watches', async () => {
  const s = setup({ found: { hello: '+16280000000' } });
  const r = await s.ask('Book a table for 2 at 8');
  assert.deepStrictEqual(r, { ok: true, reading: true });
  assert.deepStrictEqual(s.log.slice(0, 3), [['warm'], ['open'], ['osascript', ['+16280000000', 'Book a table for 2 at 8']]]);
  assert.deepStrictEqual(s.log.at(-1), ['watch', '/Users/me/Library/Messages']);
  assert.strictEqual(s.saved().instinctHandle, '+16280000000');
  assert.strictEqual(s.instinct.watching(), true);
});

test('the handle: saved first, then found in the database (and saved), else Instinct\'s known number (not saved)', async () => {
  const saved = setup({ saved: { instinctHandle: 'me@instinct.example' }, found: { known: true } });
  await saved.ask('Hi');
  assert.deepStrictEqual(saved.log.find((e) => e[0] === 'osascript'), ['osascript', ['me@instinct.example', 'Hi']]);
  const known = setup({ found: { known: true, hello: null } });
  await known.ask('Hi');
  assert.deepStrictEqual(known.log.find((e) => e[0] === 'osascript'), ['osascript', ['+16283048827', 'Hi']]);
  assert.strictEqual(known.saved().instinctHandle, '+16283048827', 'found in the database');
  const none = setup({ found: { known: false, hello: null } });
  assert.deepStrictEqual(await none.ask('Hi'), { ok: true, reading: true });
  assert.deepStrictEqual(none.log.find((e) => e[0] === 'osascript'), ['osascript', ['+16283048827', 'Hi']]);
  assert.strictEqual(none.saved().instinctHandle, undefined, 'a handle that was only guessed is not saved');
  assert.strictEqual(none.instinct.watching(), true);
});

test('an answer is handed over within KICK_MS of a change in the folder, and our own message is not', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.add({ mine: true, text: 'Book a table' });
  s.add({ text: 'On it!' });
  s.changed('chat.db-wal');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.replies, [['On it!', { at: 978307200000 + 5000 }]]); // the row's at (ms since 2001) as Unix ms
  s.changed('chat.db-wal');
  s.tick(KICK_MS);
  assert.strictEqual(s.replies.length, 1, 'each message is handed over once');
});

test('with no folder change, the check finds an answer within CHECK_MS', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.add({ text: 'Booked for 8 PM.' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.replies.map((r) => r[0]), ['Booked for 8 PM.']);
});

test('the watch ends WATCH_MS after Instinct last said something, and closes the database', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.tick(WATCH_MS - CHECK_MS);
  s.add({ text: 'Still looking…' });
  s.tick(CHECK_MS);
  assert.strictEqual(s.instinct.watching(), true, 'a new message keeps it going');
  s.tick(WATCH_MS + CHECK_MS);
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.db.closed, true);
  assert.ok(s.log.some((e) => e[0] === 'unwatch'));
  assert.strictEqual(s.pending(), 0, 'no timer left');
});

test('a second ask while watching keeps the one watch, and its answers go to the newest listener', async () => {
  const s = setup();
  await s.ask('Book a table');
  const replies2 = [];
  await s.instinct.ask('And a cab', { onReply: (t) => replies2.push(t), onFail: () => {} });
  assert.strictEqual(s.log.filter((e) => e[0] === 'watch').length, 1);
  s.add({ text: 'Cab booked.' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(replies2, ['Cab booked.']);
});

test('our own message with an error is a failure', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.add({ mine: true, text: 'Book a table', error: 22 });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.fails, [true]);
  assert.deepStrictEqual(s.replies, []);
});

test('an error Messages sets on our sent message after it was first read is still a failure, once', async () => {
  const s = setup();
  await s.ask('Book a table');
  const sent = s.add({ mine: true, text: 'Book a table' }); // written with error 0 first
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.fails, []);
  s.tick(CHECK_MS * 3);
  assert.deepStrictEqual(s.fails, [], 'still waiting');
  s.update(sent, { error: 22 });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.fails, [true]);
  s.tick(CHECK_MS * 5);
  s.changed('chat.db-wal');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.fails, [true], 'once');
  assert.ok(s.statusReads.length > 0);
  const reads = s.statusReads.length;
  s.tick(CHECK_MS * 3);
  assert.strictEqual(s.statusReads.length, reads, 'a failed message is not asked about again');
});

test('a delivered message is dropped from the list and never fails', async () => {
  const s = setup();
  await s.ask('Book a table');
  const sent = s.add({ mine: true, text: 'Book a table' });
  s.tick(CHECK_MS);
  s.update(sent, { delivered: true });
  s.tick(CHECK_MS);
  const reads = s.statusReads.length;
  s.update(sent, { error: 22 }); // too late: it was delivered
  s.tick(CHECK_MS * 3);
  assert.deepStrictEqual(s.fails, []);
  assert.strictEqual(s.statusReads.length, reads, 'not asked about again');
});

test('a sent message still waiting after SENT_WAIT_MS is dropped', async () => {
  const s = setup();
  await s.ask('Book a table');
  const sent = s.add({ mine: true, text: 'Book a table' });
  s.tick(SENT_WAIT_MS - CHECK_MS);
  s.add({ text: 'Still looking…' }); // keeps the watch going
  s.tick(CHECK_MS * 2);
  s.tick(CHECK_MS * 2);
  assert.ok(s.statusReads.length > 0, 'asked about while it waited');
  const reads = s.statusReads.length;
  s.update(sent, { error: 22 }); // after the wait: nobody is listening for this one any more
  s.tick(CHECK_MS * 3);
  assert.deepStrictEqual(s.fails, []);
  assert.strictEqual(s.statusReads.length, reads, 'not asked about again');
});

test('no Full Disk Access: still sent to the saved or known handle, but not read', async () => {
  for (const opts of [{ denied: true }, { openFails: true }]) {
    const s = setup(opts);
    const r = await s.ask('Book a table');
    assert.strictEqual(s.warns.length, 1, 'said once, through warn');
    assert.deepStrictEqual(r, { ok: true, reading: false });
    assert.deepStrictEqual(s.log.find((e) => e[0] === 'osascript'), ['osascript', ['+16283048827', 'Book a table']]);
    assert.strictEqual(s.instinct.watching(), false);
  }
  const s = setup({ denied: true, saved: { instinctHandle: 'me@instinct.example' } });
  await s.ask('Hi');
  assert.deepStrictEqual(s.log.find((e) => e[0] === 'osascript'), ['osascript', ['me@instinct.example', 'Hi']]);
});

test('a send that fails says why: no Automation okay (-1743), or anything else', async () => {
  const denied = Object.assign(new Error('Command failed'), { stderr: 'execution error: Not authorized to send Apple events to Messages. (-1743)' });
  assert.deepStrictEqual(await setup({ sendFails: denied }).ask('Hi'), { ok: false, code: 'instinct_automation' });
  const other = Object.assign(new Error('Command failed'), { stderr: 'execution error: Messages got an error. (-1728)' });
  const s = setup({ sendFails: other });
  assert.deepStrictEqual(await s.ask('Hi'), { ok: false, code: 'instinct_send' });
  assert.strictEqual(s.instinct.watching(), false);
});

test('a handler that throws is told through warn and does not stop the next answer or the watch', async () => {
  const s = setup();
  const got = [];
  await s.instinct.ask('Hi', {
    onReply: (t) => { got.push(t); if (t === 'one') throw new Error('panel is gone'); },
    onFail: () => { throw new Error('toast failed'); },
  });
  s.add({ text: 'one' });
  s.add({ text: 'two' });
  s.add({ mine: true, text: 'Hi', error: 22 });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(got, ['one', 'two']);
  assert.strictEqual(s.warns.length, 2);
  assert.ok(s.warns[0].includes('panel is gone') && s.warns[1].includes('toast failed'), s.warns.join('|'));
  assert.strictEqual(s.instinct.watching(), true);
});

test('stop() inside onReply ends the check: the rest of the rows are not handled', async () => {
  const s = setup();
  const got = [];
  await s.instinct.ask('Hi', { onReply: (t) => { got.push(t); s.instinct.stop(); }, onFail: () => got.push('fail') });
  s.add({ text: 'one' });
  s.add({ text: 'two' });
  s.add({ mine: true, text: 'Hi', error: 22 });
  s.tick(CHECK_MS * 3);
  assert.deepStrictEqual(got, ['one']);
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.db.closed, true);
});

test('stop() closes the database even when no watch is running', async () => {
  const s = setup({ sendFails: new Error('boom') });
  await s.ask('Hi'); // the send failed: no watch, but the database was opened
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.db.closed, false);
  s.instinct.stop();
  assert.strictEqual(s.db.closed, true);
  setup().instinct.stop(); // nothing open, nothing running: fine
});

test('ask never rejects: an empty text is not sent, a database that fails falls back to sending, handlers are optional', async () => {
  const s = setup();
  for (const empty of ['', '   \n', null, undefined, 5]) {
    assert.deepStrictEqual(await s.instinct.ask(empty, {}), { ok: false, code: 'instinct_empty' });
  }
  assert.ok(!s.log.some((e) => e[0] === 'osascript'), 'nothing was sent');
  assert.deepStrictEqual(await s.instinct.ask('Hi'), { ok: true, reading: true }, 'no handlers at all');
  s.add({ text: 'Hello!' });
  s.tick(CHECK_MS); // a reply with no onReply is dropped, not thrown
  assert.deepStrictEqual(s.warns, []);

  const locked = setup({ found: { findFails: true } });
  assert.deepStrictEqual(await locked.ask('Hi'), { ok: true, reading: false });
  assert.deepStrictEqual(locked.log.find((e) => e[0] === 'osascript'), ['osascript', ['+16283048827', 'Hi']]);
  assert.strictEqual(locked.instinct.watching(), false);
  assert.strictEqual(locked.db.closed, true, 'a database that failed is closed for the next try');
  assert.strictEqual(locked.warns.length, 1);
});

test('a read error mid-watch closes the database to reopen it, and is said once for the watch', async () => {
  const s = setup();
  await s.ask('Hi');
  const opens = () => s.log.filter((e) => e[0] === 'open').length;
  const first = opens();
  s.breakReads(true);
  s.tick(CHECK_MS * 5);
  assert.strictEqual(s.warns.length, 1, s.warns.join('|'));
  assert.ok(opens() > first, 'reopened on the next check');
  s.breakReads(false);
  s.add({ text: 'Back again' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.replies.map((r) => r[0]), ['Back again']);
  s.breakReads(true);
  s.tick(CHECK_MS * 3);
  assert.strictEqual(s.warns.length, 1, 'still once for this watch');
});

test('stop ends the watch at once; openPrivacy opens the right pane', async () => {
  const s = setup();
  await s.ask('Hi');
  s.instinct.stop();
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.pending(), 0);
  s.instinct.openPrivacy('instinct_automation');
  s.instinct.openPrivacy('instinct_disk');
  assert.deepStrictEqual(s.log.filter((e) => e[0] === 'openUrl').map((e) => e[1]), [
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  ]);
});

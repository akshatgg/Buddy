'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createInstinct, sendArgs, WATCH_MS, WORKING_MAX_MS, CHECK_MS, KICK_MS, SENT_WAIT_MS, READ_BACKOFF_MS } = require('../src/main/instinct');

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

function setup({ denied = false, sendFails = null, saved = {}, openFails = false, found = {}, hold = false } = {}) {
  const t = fakeTimers();
  const d = fakeDb({ denied, ...found });
  const log = [];
  const warns = [];
  let data = { ...saved };
  const sets = []; // every patch the store was asked to write
  let onChange = null;
  let sent = null;
  const working = []; // every value onWorking was told
  const instinct = createInstinct({
    onWorking: (on) => working.push(on),
    openDb: () => { log.push(['open']); if (openFails) throw new Error('unable to open database file'); return d.db; },
    osascript: (args) => {
      log.push(['osascript', args.slice(-2)]);
      if (hold) return new Promise((resolve, reject) => { sent = { resolve, reject }; }); // settles when the test says
      return sendFails ? Promise.reject(sendFails) : Promise.resolve();
    },
    watchFolder: (dir, fn) => { log.push(['watch', dir]); onChange = fn; return () => { log.push(['unwatch']); onChange = null; }; },
    folder: '/Users/me/Library/Messages',
    store: { get: (k) => data[k], set: (p) => { sets.push(p); data = { ...data, ...p }; } },
    openUrl: (u) => log.push(['openUrl', u]),
    warmVoice: () => log.push(['warm']),
    warn: (...a) => warns.push(a.join(' ')),
    now: t.now,
    timers: t.timers,
  });
  const replies = [];
  const fails = [];
  const mines = [];
  const ask = (text) => instinct.ask(text, { onReply: (s, meta) => replies.push([s, meta]), onFail: (code) => fails.push(code), onMine: (said, meta) => mines.push([said, meta]) });
  return { instinct, ...t, ...d, log, sets, working, warns, replies, fails, mines, ask, changed: (name) => onChange?.(name), saved: () => data, sent: () => sent };
}

test('sendArgs: the handle first, then the text, so a text starting with "-" is never an option', () => {
  const args = sendArgs('+16283048827', '-5 degrees?');
  assert.deepStrictEqual(args.slice(-2), ['+16283048827', '-5 degrees?']);
  assert.ok(args.includes('send (item 2 of argv) to participant (item 1 of argv) of s'));
});

test('ask: warms the voice, finds the handle, sends, and watches; nothing is saved', async () => {
  const s = setup({ found: { hello: '+16280000000' } });
  const r = await s.ask('Book a table for 2 at 8');
  assert.deepStrictEqual(r, { ok: true, reading: true });
  assert.deepStrictEqual(s.log.slice(0, 3), [['warm'], ['open'], ['osascript', ['+16280000000', 'Book a table for 2 at 8']]]);
  assert.deepStrictEqual(s.log.at(-1), ['watch', '/Users/me/Library/Messages']);
  assert.strictEqual(s.saved().instinctHandle, undefined, 'a handle found from a first message is not kept');
  assert.strictEqual(s.instinct.watching(), true);
});

test("the handle: Instinct's known chat, then a saved override, then the first-message chat, then the known number; nothing is saved", async () => {
  const sendTo = async (opts) => {
    const s = setup(opts);
    await s.ask('Hi');
    return [s.log.find((e) => e[0] === 'osascript')[1][0], s.saved().instinctHandle];
  };
  const known = '+16283048827';
  assert.deepStrictEqual(await sendTo({ saved: { instinctHandle: 'me@instinct.example' }, found: { known: true, hello: '+16280000000' } }), [known, 'me@instinct.example'], 'the known number\'s chat wins over a saved handle');
  assert.deepStrictEqual(await sendTo({ saved: { instinctHandle: 'me@instinct.example' }, found: { known: false, hello: '+16280000000' } }), ['me@instinct.example', 'me@instinct.example'], 'a saved override wins over a first-message chat');
  assert.deepStrictEqual(await sendTo({ found: { known: false, hello: '+16280000000' } }), ['+16280000000', undefined], 'a first-message chat is used, not saved');
  assert.deepStrictEqual(await sendTo({ found: { known: true, hello: null } }), [known, undefined]);
  const none = setup({ found: { known: false, hello: null } });
  assert.deepStrictEqual(await none.ask('Hi'), { ok: true, reading: true });
  assert.deepStrictEqual(none.log.find((e) => e[0] === 'osascript'), ['osascript', [known, 'Hi']]);
  assert.strictEqual(none.saved().instinctHandle, undefined);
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

test('a message of the person\'s own (here or from their phone) is handed to onMine once, with its text; it is not an answer', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.add({ mine: true, text: 'Book a table' });
  s.add({ mine: true, text: 'Also a cab, from my phone' });
  s.add({ mine: true, text: '' }); // nothing to show
  s.tick(CHECK_MS);
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.mines.map((m) => m[0]), ['Book a table', 'Also a cab, from my phone']);
  assert.strictEqual(s.mines[0][1].at, 5000 + 978307200000, 'with when it was sent');
  assert.deepStrictEqual(s.replies, []);
  assert.deepStrictEqual(s.fails, []);
});

test('onMine: a second ask takes the newest handler, and a handler that throws does not stop the watch', async () => {
  const s = setup();
  await s.ask('Hi');
  const second = [];
  await s.instinct.ask('Again', { onMine: (said) => second.push(said) });
  s.add({ mine: true, text: 'From my phone' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.mines, []);
  assert.deepStrictEqual(second, ['From my phone']);
  await s.instinct.ask('Once more', { onMine: () => { throw new Error('boom'); } });
  s.add({ mine: true, text: 'Another' });
  s.tick(CHECK_MS);
  assert.ok(s.warns.some((w) => w.includes('a listener failed')));
  assert.strictEqual(s.instinct.watching(), true);
  await s.ask('Last');
  s.add({ text: 'Done' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.replies.map((r) => r[0]), ['Done']);
});

test('our own message with an error is a failure', async () => {
  const s = setup();
  await s.ask('Book a table');
  s.add({ mine: true, text: 'Book a table', error: 22 });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.fails, ['instinct_not_sent']);
  assert.deepStrictEqual(s.replies, []);
  assert.deepStrictEqual(s.mines.map((m) => m[0]), ['Book a table'], 'it is also one of the person\'s own messages');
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
  assert.deepStrictEqual(s.fails, ['instinct_not_sent']);
  s.tick(CHECK_MS * 5);
  s.changed('chat.db-wal');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.fails, ['instinct_not_sent'], 'once');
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

test('a send that fails later says why through onFail: no Automation okay (-1743), or anything else', async () => {
  const denied = Object.assign(new Error('Command failed'), { stderr: 'execution error: Not authorized to send Apple events to Messages. (-1743)' });
  const a = setup({ sendFails: denied });
  assert.deepStrictEqual(await a.ask('Hi'), { ok: true, reading: true }, 'ask does not wait for the send');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(a.fails, ['instinct_automation']);
  const other = Object.assign(new Error('Command failed'), { stderr: 'execution error: Messages got an error. (-1728)' });
  const b = setup({ sendFails: other });
  assert.deepStrictEqual(await b.ask('Hi'), { ok: true, reading: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(b.fails, ['instinct_send']);
  const plain = setup({ sendFails: new Error('boom -1743') }); // the code can be in the message too
  await plain.ask('Hi');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(plain.fails, ['instinct_automation']);
});

test('a send that was killed or timed out is instinct_timeout (the first-run Automation question left unanswered)', async () => {
  const kills = [
    Object.assign(new Error('Command failed'), { killed: true }),
    Object.assign(new Error('Command failed'), { signal: 'SIGTERM' }),
    Object.assign(new Error('spawnSync osascript ETIMEDOUT'), { code: 'ETIMEDOUT' }),
  ];
  for (const err of kills) {
    const s = setup({ sendFails: err });
    assert.deepStrictEqual(await s.ask('Hi'), { ok: true, reading: true });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(s.fails, ['instinct_timeout']);
  }
  const denied = Object.assign(new Error('Command failed'), { killed: true, stderr: 'Not authorized (-1743)' });
  const s = setup({ sendFails: denied });
  await s.ask('Hi');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(s.fails, ['instinct_automation'], 'a clear no is still Automation');
});

test('ask resolves before osascript settles, and a late failure is told once, with no unhandled rejection', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);
  try {
    const s = setup({ hold: true });
    const r = await s.ask('Hi'); // never settled yet: this only resolves because ask does not wait
    assert.deepStrictEqual(r, { ok: true, reading: true });
    assert.deepStrictEqual(s.fails, []);
    assert.strictEqual(s.instinct.watching(), true);
    s.sent().reject(Object.assign(new Error('Command failed'), { stderr: 'Not authorized (-1743)' }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(s.fails, ['instinct_automation']);
    const t = setup({ hold: true });
    await t.ask('Hi');
    t.sent().reject(new Error('Messages got an error'));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(t.fails, ['instinct_send']);
    const ok = setup({ hold: true });
    await ok.ask('Hi');
    ok.sent().resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(ok.fails, [], 'a send that works says nothing');
    const broken = setup({ sendFails: new Error('Messages got an error') });
    await broken.instinct.ask('Hi', { onFail: () => { throw new Error('toast failed'); } }); // a throwing listener is not unhandled either
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(broken.warns.some((w) => w.includes('toast failed')), 'onFail really threw, and was told through warn');
    assert.deepStrictEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('a send that throws at once (not a promise) is an answer of ask: { ok: false, code }, no onFail, no watch', async () => {
  for (const [thrown, code] of [[new Error('spawn failed'), 'instinct_send'], [Object.assign(new Error('x'), { stderr: 'not allowed (-1743)' }), 'instinct_automation']]) {
    const t = fakeTimers();
    const fails = [];
    const db = fakeDb().db;
    const instinct = createInstinct({
      openDb: () => db,
      osascript: () => { throw thrown; },
      watchFolder: () => () => {},
      folder: '/x',
      store: { get: () => undefined, set: () => {} },
      openUrl: () => {},
      now: t.now,
      timers: t.timers,
      warn: () => {},
    });
    assert.deepStrictEqual(await instinct.ask('Hi', { onFail: (c) => fails.push(c) }), { ok: false, code });
    assert.deepStrictEqual(fails, []);
    assert.strictEqual(instinct.watching(), false);
    assert.strictEqual(t.pending(), 0);
    assert.strictEqual(db.closed, true, 'the database opened for it is closed again');
  }
});

test('a send that fails after stop() is not told: nobody is listening any more', async () => {
  const s = setup({ hold: true });
  await s.ask('Hi');
  s.instinct.stop();
  s.sent().reject(Object.assign(new Error('Command failed'), { stderr: '(-1743)' }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(s.fails, []);
  // but a new ask after the stop is told as usual
  const again = setup({ hold: true });
  await again.ask('One');
  again.instinct.stop();
  await again.ask('Two');
  again.sent().reject(new Error('boom'));
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepStrictEqual(again.fails, ['instinct_send']);
});

test('stop() right after ask resolves leaves no watch and no timers', async () => {
  const s = setup({ hold: true });
  await s.ask('Hi');
  s.instinct.stop();
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.pending(), 0);
  assert.strictEqual(s.db.closed, true);
});

test('a passing database error at ask does not lose a running watch or claim there is no Full Disk Access', async () => {
  const s = setup();
  await s.ask('Hi');
  assert.strictEqual(s.instinct.watching(), true);
  s.breakReads(true); // Messages is busy for a moment
  const got = [];
  const r = await s.instinct.ask('And more', { onReply: (t) => got.push(t), onFail: () => {} });
  assert.deepStrictEqual(r, { ok: true, reading: true });
  assert.strictEqual(s.instinct.watching(), true);
  assert.strictEqual(s.log.filter((e) => e[0] === 'watch').length, 1);
  s.breakReads(false);
  s.add({ text: 'Done' });
  s.tick(CHECK_MS);
  assert.deepStrictEqual(got, ['Done'], 'the newest listener still gets the answers');
});

test('reading: false only when there is no watch and the database cannot be read', async () => {
  const s = setup({ denied: true });
  assert.deepStrictEqual(await s.ask('Hi'), { ok: true, reading: false });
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

test('stop() with nothing running is fine, and with a watch it closes the database', async () => {
  const s = setup();
  s.instinct.stop(); // nothing open, nothing running
  await s.ask('Hi');
  assert.strictEqual(s.db.closed, false);
  s.instinct.stop();
  assert.strictEqual(s.db.closed, true);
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

test('a read error mid-watch closes the database, skips reads for READ_BACKOFF_MS, and is said once for the watch', async () => {
  const s = setup();
  await s.ask('Hi');
  const opens = () => s.log.filter((e) => e[0] === 'open').length;
  const first = opens();
  s.breakReads(true);
  s.tick(CHECK_MS); // the first failing read
  assert.strictEqual(s.warns.length, 1, s.warns.join('|'));
  s.tick(READ_BACKOFF_MS - CHECK_MS * 2);
  assert.strictEqual(opens(), first, 'no reopen storm: nothing is opened while backing off');
  s.tick(CHECK_MS * 2);
  assert.ok(opens() > first, 'reopened after the pause');
  s.breakReads(false);
  s.add({ text: 'Back again' });
  s.tick(READ_BACKOFF_MS + CHECK_MS);
  assert.deepStrictEqual(s.replies.map((r) => r[0]), ['Back again']);
  s.breakReads(true);
  s.tick(READ_BACKOFF_MS * 2);
  assert.strictEqual(s.warns.length, 1, 'still once for this watch');
});

test('stop ends the watch at once; openPrivacy opens the right pane', async () => {
  const s = setup();
  await s.ask('Hi');
  s.instinct.stop();
  assert.strictEqual(s.instinct.watching(), false);
  assert.strictEqual(s.pending(), 0);
  s.instinct.openPrivacy('instinct_automation');
  s.instinct.openPrivacy('instinct_timeout');
  s.instinct.openPrivacy('instinct_disk');
  assert.deepStrictEqual(s.log.filter((e) => e[0] === 'openUrl').map((e) => e[1]), [
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
    'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  ]);
});

test('openPrivacy gives back what openUrl gives, so the caller can wait for the pane', async () => {
  const opened = Promise.resolve('opened');
  const instinct = createInstinct({
    openDb: () => { throw new Error('no'); }, osascript: () => Promise.resolve(), watchFolder: () => () => {}, folder: '/x',
    store: { get: () => undefined, set: () => {} }, openUrl: () => opened,
  });
  assert.strictEqual(instinct.openPrivacy('instinct_disk'), opened);
});

test('onWorking: true when ask hands the request over; an acknowledgement keeps it; the answer ends it; each change once', async () => {
  const s = setup();
  assert.deepStrictEqual(s.working, [], 'nothing before an ask');
  await s.ask('Draft one email per company');
  assert.deepStrictEqual(s.working, [true]);
  s.add({ mine: true, text: 'Draft one email per company' });
  s.add({ text: 'On it. I\'ll pull the founder emails…' });
  s.add({ text: 'Drafting one email per company now…' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.strictEqual(s.replies.length, 2);
  assert.deepStrictEqual(s.working, [true], 'progress notes change nothing, and our own row is not a second change');
  s.add({ text: '17 drafts are sitting in your Gmail' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
  s.add({ text: 'Anything else?' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false], 'an answer while not working is not a change');
});

test('onWorking: a second ask while working is not a second change; a reply is told after the state moved', async () => {
  const s = setup();
  await s.ask('One');
  await s.ask('Two');
  assert.deepStrictEqual(s.working, [true]);
  s.add({ text: 'Delhi is 12 degrees right now with fog.' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
});

test('onWorking: a send that fails turns it off, for every failure code', async () => {
  const stderr = (code) => Object.assign(new Error('Command failed'), { stderr: `execution error: (${code})` });
  for (const err of [stderr(-1743), stderr(-1728), Object.assign(new Error('timed out'), { killed: true })]) {
    const s = setup({ sendFails: err });
    await s.ask('Hi');
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(s.working, [true, false], err.message);
    assert.strictEqual(s.fails.length, 1);
  }
  const late = setup();
  await late.ask('Hi');
  const id = late.add({ mine: true, text: 'Hi' });
  late.changed('chat.db');
  late.tick(KICK_MS);
  late.update(id, { error: 22 }); // Messages says later that it was not sent
  late.tick(CHECK_MS);
  assert.deepStrictEqual(late.fails, ['instinct_not_sent']);
  assert.deepStrictEqual(late.working, [true, false]);
});

test('onWorking: a row that Messages already marked failed never turns it on', async () => {
  const s = setup();
  await s.ask('Hi'); // true
  s.tick(0);
  s.add({ mine: true, text: 'From my phone', error: 22 });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false], 'one change to true by the ask, one back by the failure, no flicker between');
});

test('onWorking: stop() turns it off, and so does the watch ending by itself', async () => {
  const a = setup();
  await a.ask('Hi');
  a.instinct.stop();
  assert.deepStrictEqual(a.working, [true, false]);
  a.instinct.stop();
  assert.deepStrictEqual(a.working, [true, false], 'stopping again is no change');
  const b = setup();
  await b.ask('Hi');
  b.tick(WATCH_MS + CHECK_MS);
  assert.strictEqual(b.instinct.watching(), false);
  assert.deepStrictEqual(b.working, [true, false]);
  const idle = setup();
  idle.instinct.stop();
  assert.deepStrictEqual(idle.working, [], 'nothing was working');
});

test('onWorking: a message the person sent from their phone turns it on', async () => {
  const s = setup();
  await s.ask('Hi'); // starts the watch
  s.add({ text: 'Hello! Anything you need?' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
  s.add({ mine: true, text: 'Check my calendar, from my phone' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false, true]);
  s.add({ mine: true, text: 'And my mail' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false, true], 'already working: no change');
  s.add({ text: 'You have 2 meetings today.' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false, true, false]);
});

test('onWorking: an ask that cannot read Messages (no watch) or cannot send never turns it on; a listener that throws is no harm', async () => {
  const blind = setup({ denied: true });
  assert.deepStrictEqual(await blind.ask('Hi'), { ok: true, reading: false });
  assert.deepStrictEqual(blind.working, [], 'no watch: no answer would ever turn it off');
  const empty = setup();
  await empty.ask('   ');
  assert.deepStrictEqual(empty.working, []);
  const warns = [];
  const d = fakeDb();
  const t = fakeTimers();
  const loud = createInstinct({
    onWorking: () => { throw new Error('page is gone'); },
    openDb: () => d.db, osascript: () => Promise.resolve(), watchFolder: () => () => {}, folder: '/m',
    store: { get: () => undefined }, openUrl: () => {}, warn: (...a) => warns.push(a.join(' ')), now: t.now, timers: t.timers,
  });
  assert.deepStrictEqual(await loud.ask('Hi'), { ok: true, reading: true });
  assert.ok(warns.some((w) => w.includes('page is gone')));
  loud.stop();
});

test('without onWorking nothing changes', async () => {
  const s = createInstinct({
    openDb: () => fakeDb().db, osascript: () => Promise.resolve(), watchFolder: () => () => {}, folder: '/m',
    store: { get: () => undefined, set: () => {} }, openUrl: () => {}, timers: fakeTimers().timers,
  });
  assert.deepStrictEqual(await s.ask('Hi'), { ok: true, reading: true });
  s.stop();
});

test('a send that macOS lets through writes the okay once, not at every send', async () => {
  const s = setup();
  await s.ask('One');
  await s.ask('Two');
  assert.deepStrictEqual(s.sets, [{ instinctSending: 'allowed' }]);
  const kept = setup({ saved: { instinctSending: 'allowed' } });
  await kept.ask('One');
  assert.deepStrictEqual(kept.sets, [], 'already remembered: nothing written');
});

test('the okay is written again when the answer changes', async () => {
  const s = setup({ saved: { instinctSending: 'allowed' }, sendFails: NOT_ALLOWED });
  await s.ask('One');
  assert.deepStrictEqual(s.sets, [{ instinctSending: null }]);
  await s.ask('Two');
  assert.strictEqual(s.sets.length, 1, 'denied twice: written once');
});

// ---- status() and allowSending(): what Settings → Instinct shows ----

const NOT_ALLOWED = Object.assign(new Error('Command failed'), { stderr: 'execution error: Not authorized to send Apple events to Messages. (-1743)' });
const allowedCalls = (s) => s.log.filter((e) => e[0] === 'osascript');

test('status: reading and the chat found, sending not yet known; the database is closed again, and nothing is sent', async () => {
  const s = setup();
  assert.deepStrictEqual(await s.instinct.status(), { chat: true, reading: true, sending: 'unknown' });
  assert.strictEqual(s.db.closed, true, 'no watch is running: closed again');
  assert.deepStrictEqual(allowedCalls(s), [], 'status never talks to Messages');
  assert.deepStrictEqual(s.warns, [], 'no noise for a look');
});

test('status: the chat is found by its known number, or by its first message; neither is no chat', async () => {
  assert.strictEqual((await setup({ found: { known: true, hello: null } }).instinct.status()).chat, true);
  assert.strictEqual((await setup({ found: { hello: '+16280000000' } }).instinct.status()).chat, true);
  assert.deepStrictEqual(await setup({ found: { hello: null } }).instinct.status(), { chat: false, reading: true, sending: 'unknown' });
});

test('status: without Full Disk Access nothing can be read, so no chat is found either', async () => {
  for (const opts of [{ denied: true }, { openFails: true }]) {
    const s = setup(opts);
    assert.deepStrictEqual(await s.instinct.status(), { chat: false, reading: false, sending: 'unknown' });
    assert.deepStrictEqual(s.warns, []);
  }
});

test('status: a read that fails while looking for the chat is no chat, and still never rejects', async () => {
  const s = setup({ found: { findFails: true } });
  assert.deepStrictEqual(await s.instinct.status(), { chat: false, reading: true, sending: 'unknown' });
  assert.strictEqual(s.db.closed, true);
});

test('status: while a watch is going the database it uses stays open', async () => {
  const s = setup();
  await s.ask('hi');
  assert.strictEqual(s.instinct.watching(), true);
  assert.deepStrictEqual((await s.instinct.status()).reading, true);
  assert.strictEqual(s.db.closed, false);
  s.instinct.stop();
  assert.strictEqual(s.db.closed, true);
});

test('allowSending: a read-only script, nothing sent; allowed when it runs, and status remembers it', async () => {
  const s = setup();
  assert.deepStrictEqual(await s.instinct.allowSending(), { sending: 'allowed', problem: null });
  const [, args] = allowedCalls(s)[0];
  assert.deepStrictEqual(args, ['-e', 'tell application "Messages" to get id of (1st account whose service type = iMessage)']);
  assert.ok(!args.join(' ').includes('send '), 'no send in it');
  assert.strictEqual((await s.instinct.status()).sending, 'allowed');
  assert.strictEqual(s.instinct.watching(), false, 'no watch for a permission check');
  assert.deepStrictEqual(s.working, [], 'Instinct is not at work');
});

test('allowSending: no Automation okay (-1743) is denied, and remembered', async () => {
  const s = setup({ sendFails: NOT_ALLOWED });
  assert.deepStrictEqual(await s.instinct.allowSending(), { sending: 'denied', problem: 'denied' });
  assert.strictEqual((await s.instinct.status()).sending, 'denied');
});

test('allowSending: any other failure says nothing about the okay: unknown, and Messages did not answer; it never rejects', async () => {
  for (const err of [new Error('boom'), Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' }), undefined, 'text']) {
    const t = setup({ sendFails: err === undefined ? Object.assign(new Error('x'), { code: 'ETIMEDOUT' }) : err });
    assert.deepStrictEqual(await t.instinct.allowSending(), { sending: 'unknown', problem: 'no_answer' });
    assert.strictEqual((await t.instinct.status()).sending, 'unknown');
  }
});

test('allowSending: an osascript that throws at once is "Messages did not answer", not denied', async () => {
  const instinct = createInstinct({ openDb: () => { throw new Error('x'); }, osascript: () => { throw new Error('spawn failed'); }, watchFolder: () => () => {}, folder: '/m', store: { get: () => null }, openUrl: () => {}, warn: () => {} });
  assert.deepStrictEqual(await instinct.allowSending(), { sending: 'unknown', problem: 'no_answer' });
  assert.deepStrictEqual(await instinct.status(), { chat: false, reading: false, sending: 'unknown' });
});

test('allowSending: a check that works again after a denial turns the row allowed', async () => {
  let fail = NOT_ALLOWED;
  const s = setup();
  const allow = createInstinct({ openDb: () => s.db, osascript: async () => { if (fail) throw fail; }, watchFolder: () => () => {}, folder: '/m', store: { get: () => null, set: () => {} }, openUrl: () => {}, warn: () => {} });
  assert.strictEqual((await allow.allowSending()).problem, 'denied');
  fail = null;
  assert.deepStrictEqual(await allow.allowSending(), { sending: 'allowed', problem: null });
});

// ---- The okay is remembered across restarts ----

test('the okay for Messages is saved when an Allow or a real send goes through, and cleared when macOS says no', async () => {
  const a = setup();
  assert.strictEqual(a.saved().instinctSending, undefined);
  await a.instinct.allowSending();
  assert.strictEqual(a.saved().instinctSending, 'allowed');
  const b = setup();
  await b.ask('hi');
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(b.saved().instinctSending, 'allowed', 'a real send that went through');
  const c = setup({ saved: { instinctSending: 'allowed' }, sendFails: NOT_ALLOWED });
  assert.strictEqual((await c.instinct.allowSending()).problem, 'denied');
  assert.strictEqual(c.saved().instinctSending, null, 'cleared by a no');
  const d = setup({ saved: { instinctSending: 'allowed' }, sendFails: NOT_ALLOWED });
  await d.ask('hi');
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual(d.saved().instinctSending, null, 'cleared by a send macOS refused');
});

test('another failure leaves what was saved alone', async () => {
  const s = setup({ saved: { instinctSending: 'allowed' }, sendFails: new Error('boom') });
  await s.instinct.allowSending();
  assert.strictEqual(s.saved().instinctSending, 'allowed');
});

test('after a restart status reports the saved okay, and a store that cannot save is no harm', async () => {
  const s = setup({ saved: { instinctSending: 'allowed' } });
  assert.deepStrictEqual(await s.instinct.status(), { chat: true, reading: true, sending: 'allowed' });
  for (const saved of [{ instinctSending: null }, { instinctSending: 'denied' }, {}]) {
    assert.strictEqual((await setup({ saved }).instinct.status()).sending, 'unknown', JSON.stringify(saved));
  }
  const warns = [];
  const broken = createInstinct({ openDb: () => setup().db, osascript: async () => {}, watchFolder: () => () => {}, folder: '/m', store: { get: () => { throw new Error('x'); }, set: () => { throw new Error('disk full'); } }, openUrl: () => {}, warn: (...a) => warns.push(a.join(' ')) });
  assert.strictEqual((await broken.status()).sending, 'unknown');
  assert.deepStrictEqual(await broken.allowSending(), { sending: 'allowed', problem: null });
  assert.strictEqual(warns.length, 1);
});

test('a real send that goes through makes sending allowed; one with no Automation okay makes it denied', async () => {
  const ok = setup();
  await ok.ask('hi');
  await Promise.resolve();
  assert.strictEqual((await ok.instinct.status()).sending, 'allowed');
  const no = setup({ sendFails: NOT_ALLOWED });
  await no.ask('hi');
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual((await no.instinct.status()).sending, 'denied');
  assert.deepStrictEqual(no.fails, ['instinct_automation']);
  const other = setup({ sendFails: new Error('boom') });
  await other.ask('hi');
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual((await other.instinct.status()).sending, 'unknown', 'another failure says nothing about the okay');
});

test('a send that is still waiting (the macOS question is open) leaves sending unknown until it ends', async () => {
  const s = setup({ hold: true });
  await s.ask('hi');
  assert.strictEqual((await s.instinct.status()).sending, 'unknown');
  s.sent().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual((await s.instinct.status()).sending, 'allowed');
});

test('a send answered after stop() still says what the okay was', async () => {
  const s = setup({ hold: true });
  await s.ask('hi');
  s.instinct.stop();
  s.sent().resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.strictEqual((await s.instinct.status()).sending, 'allowed');
});

// ---- "Working" does not linger ----

test('onWorking: no answer and no note for WORKING_MAX_MS ends it by itself, and the watch goes on', async () => {
  const s = setup();
  await s.ask('Draft one email per company');
  assert.deepStrictEqual(s.working, [true]);
  s.tick(WORKING_MAX_MS - CHECK_MS);
  assert.deepStrictEqual(s.working, [true], 'not yet');
  s.tick(CHECK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
  assert.strictEqual(s.instinct.watching(), true, 'the answer can still come');
  s.add({ text: '17 drafts are sitting in your Gmail' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false], 'a late answer is not a change');
});

test('onWorking: a progress note keeps it on for another WORKING_MAX_MS from the note', async () => {
  const s = setup();
  await s.ask('Draft one email per company');
  s.tick(100_000);
  s.add({ text: 'Drafting one email per company now…' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  s.tick(WORKING_MAX_MS - 100_000); // 180 s since the send, 80 s since the note
  assert.deepStrictEqual(s.working, [true]);
  s.tick(100_000 - KICK_MS + CHECK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
});

test('onWorking: a phone message turns it on and starts the clock from then', async () => {
  const s = setup();
  await s.ask('Hi');
  s.add({ text: 'Hello! Anything you need?' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false]);
  s.tick(10_000);
  s.add({ mine: true, text: 'Check my calendar' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false, true]);
  s.tick(WORKING_MAX_MS - CHECK_MS);
  assert.deepStrictEqual(s.working, [true, false, true]);
  s.tick(2 * CHECK_MS);
  assert.deepStrictEqual(s.working, [true, false, true, false]);
});

test('onWorking: a short closing from the phone ("thanks", "ok") does not turn it on', async () => {
  const s = setup();
  await s.ask('Hi');
  s.add({ text: 'Hello! Anything you need?' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  for (const closing of ['Thanks', 'thank you!', 'thx', 'ok', 'Okay.', 'k', 'Great!', 'cool', 'nice', 'Perfect', 'got it', 'yes', 'No', 'yep', 'nope']) {
    s.add({ mine: true, text: closing });
    s.changed('chat.db');
    s.tick(KICK_MS);
  }
  assert.deepStrictEqual(s.working, [true, false], 'none of them is a request');
  assert.strictEqual(s.mines.length, 15, 'each is still shown as the person\'s');
  s.add({ mine: true, text: 'thanks, now check my mail' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  assert.deepStrictEqual(s.working, [true, false, true], 'a request that starts with thanks is a request');
});

test('onWorking: a closing while it works does not keep the clock going', async () => {
  const s = setup();
  await s.ask('Hi');
  s.tick(100_000);
  s.add({ mine: true, text: 'thanks' });
  s.changed('chat.db');
  s.tick(KICK_MS);
  s.tick(WORKING_MAX_MS - 100_000);
  assert.deepStrictEqual(s.working, [true, false]);
});

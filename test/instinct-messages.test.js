'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const {
  findHandle, knownHandle, helloHandle, lastRowid, messagesAfter, sentStatus, messageText, bodyText, spokenReply, looksUnderWay, KNOWN_HANDLE, FILE_LINE,
} = require('../src/main/instinct-messages');

const APPLE_EPOCH_MS = 978307200000;

/** A database with the columns of Messages' chat.db that Buddy reads. */
function fakeMessages() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, style INTEGER);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, error INTEGER DEFAULT 0, is_delivered INTEGER DEFAULT 0,
      cache_has_attachments INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, date INTEGER);
  `);
  let nextChat = 1;
  const chat = (handle, style = 45) => {
    const id = nextChat++;
    db.prepare('INSERT INTO chat VALUES (?, ?, ?)').run(id, handle, style);
    return id;
  };
  const msg = (chatId, fields) => {
    const f = { text: null, body: null, mine: 0, error: 0, delivered: 0, files: 0, assoc: 0, item: 0, atMs: APPLE_EPOCH_MS + 1000, ...fields };
    const r = db.prepare('INSERT INTO message (text, attributedBody, is_from_me, error, is_delivered, cache_has_attachments, associated_message_type, item_type, date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(f.text, f.body, f.mine, f.error, f.delivered, f.files, f.assoc, f.item, BigInt(f.atMs - APPLE_EPOCH_MS) * 1000000n);
    db.prepare('INSERT INTO chat_message_join VALUES (?, ?)').run(chatId, r.lastInsertRowid);
    return Number(r.lastInsertRowid);
  };
  return { db, chat, msg };
}

/** An attributedBody as Messages writes it: a typedstream whose NSString holds the text after a '+' and its length. */
function typedstream(text) {
  const bytes = Buffer.from(text, 'utf8');
  const len = bytes.length < 0x80 ? Buffer.from([bytes.length]) : Buffer.concat([Buffer.from([0x81]), Buffer.from([bytes.length & 0xff, bytes.length >> 8])]);
  return Buffer.concat([Buffer.from('\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x12NSAttributedString\x00\x84\x84\x08NSObject\x00\x85\x92\x84\x84\x84\x08NSString\x01\x94\x84\x01', 'latin1'), Buffer.from('+'), len, bytes, Buffer.from([0x86])]);
}

test('findHandle: the 1:1 chat whose first message from them says "I\'m Instinct"', () => {
  const m = fakeMessages();
  const other = m.chat('+15550001111');
  m.msg(other, { text: 'Instinct is cool, try it' }); // someone talking about it is not Instinct
  const group = m.chat('chat123', 43);
  m.msg(group, { text: "Hi all. I'm Instinct, your personal assistant." }); // a group is never it
  const instinct = m.chat('+16280000000');
  m.msg(instinct, { text: "Hi Akshat. I'm Instinct, your personal assistant." });
  assert.strictEqual(findHandle(m.db), '+16280000000');
});

test('findHandle: a friend who says "instinctively" later, or says it in their first message in lower case, is not Instinct', () => {
  const m = fakeMessages();
  const friend = m.chat('+15550001111');
  m.msg(friend, { text: 'hey, long time' });
  m.msg(friend, { text: "honestly i'm instinctively against it" }); // older than Instinct's hello, and it says "i'm instinct"
  const lower = m.chat('+15550002222');
  m.msg(lower, { text: "i'm instinct about these things" });
  const instinct = m.chat('+16280000000');
  m.msg(instinct, { text: "Hi Akshat. I'm Instinct, your personal assistant." });
  assert.strictEqual(findHandle(m.db), '+16280000000');
  const only = fakeMessages();
  only.msg(only.chat('+15550002222'), { text: "i'm instinct about these things" });
  assert.strictEqual(findHandle(only.db), null);
});

test('findHandle: only a chat\'s first message from them counts, not a tapback or one of mine before it', () => {
  const m = fakeMessages();
  const instinct = m.chat('+16280000000');
  m.msg(instinct, { text: 'Hi, can you help?', mine: 1 });
  m.msg(instinct, { text: 'Liked "Hi"', assoc: 2000 });
  m.msg(instinct, { text: "Hi Akshat. I'm Instinct, your personal assistant." });
  const later = m.chat('+15550001111');
  m.msg(later, { text: 'hello' });
  m.msg(later, { text: "I'm Instinct, ha" }); // not its first message
  assert.strictEqual(findHandle(m.db), '+16280000000');
});

test('findHandle: the oldest chat whose first message says it; the curly apostrophe too', () => {
  const m = fakeMessages();
  m.msg(m.chat('a@b.com'), { text: 'Hi. I’m Instinct.' });
  m.msg(m.chat('c@d.com'), { text: "Hi. I'm Instinct." });
  assert.strictEqual(findHandle(m.db), 'a@b.com');
});

test('knownHandle and helloHandle each ask one rule alone', () => {
  const m = fakeMessages();
  m.msg(m.chat('+16280000000'), { text: "Hi Akshat. I'm Instinct, your personal assistant." });
  assert.strictEqual(knownHandle(m.db), null, 'no chat with the known number');
  assert.strictEqual(helloHandle(m.db), '+16280000000');
  m.msg(m.chat(KNOWN_HANDLE, 43), { text: 'a group with that number is not the 1:1 chat' });
  assert.strictEqual(knownHandle(m.db), null);
  m.msg(m.chat(KNOWN_HANDLE), { text: 'hello' });
  assert.strictEqual(knownHandle(m.db), KNOWN_HANDLE);
  assert.strictEqual(helloHandle(m.db), '+16280000000', 'the first-message rule does not look at the known number');
});

test('findHandle: the known number\'s 1:1 chat wins, even over another chat that says "I\'m Instinct"', () => {
  const known = fakeMessages();
  known.msg(known.chat(KNOWN_HANDLE), { text: 'Done!' });
  assert.strictEqual(findHandle(known.db), KNOWN_HANDLE);
  const fan = fakeMessages();
  fan.msg(fan.chat('+15550001111'), { text: "I'm Instinct's biggest fan lol" });
  fan.msg(fan.chat(KNOWN_HANDLE), { text: 'Done!' });
  assert.strictEqual(findHandle(fan.db), KNOWN_HANDLE);
  const group = fakeMessages();
  group.msg(group.chat(KNOWN_HANDLE, 43), { text: 'Done!' }); // only a 1:1 chat counts
  assert.strictEqual(findHandle(group.db), null);
  assert.strictEqual(findHandle(fakeMessages().db), null);
});

test('lastRowid: the newest message, or 0', () => {
  const m = fakeMessages();
  assert.strictEqual(lastRowid(m.db), 0);
  const c = m.chat('+1');
  m.msg(c, { text: 'a' });
  const b = m.msg(c, { text: 'b' });
  assert.strictEqual(lastRowid(m.db), b);
});

test('messagesAfter: only that chat, after the id, oldest first, with no reactions or group events', () => {
  const m = fakeMessages();
  const instinct = m.chat('+16283048827');
  const other = m.chat('+15550001111');
  const before = m.msg(instinct, { text: 'old' });
  m.msg(other, { text: 'not this chat' });
  const mine = m.msg(instinct, { text: 'book a table', mine: 1, atMs: APPLE_EPOCH_MS + 5000 });
  m.msg(instinct, { text: 'Loved "book a table"', assoc: 2000 }); // a tapback
  m.msg(instinct, { text: null, item: 1 }); // a group event
  const answer = m.msg(instinct, { text: 'On it!', atMs: APPLE_EPOCH_MS + 9000 });
  assert.deepStrictEqual(messagesAfter(m.db, '+16283048827', before), [
    { id: mine, mine: true, error: 0, text: 'book a table', at: APPLE_EPOCH_MS + 5000 },
    { id: answer, mine: false, error: 0, text: 'On it!', at: APPLE_EPOCH_MS + 9000 },
  ]);
  assert.deepStrictEqual(messagesAfter(m.db, '+16283048827', answer), []);
});

test('sentStatus: the error and delivered state of the rows asked for, and nothing for none', () => {
  const m = fakeMessages();
  const c = m.chat('+16283048827');
  const waiting = m.msg(c, { text: 'a', mine: 1 });
  const failed = m.msg(c, { text: 'b', mine: 1, error: 22 });
  const delivered = m.msg(c, { text: 'c', mine: 1, delivered: 1 });
  const other = m.msg(c, { text: 'd', mine: 1 });
  assert.deepStrictEqual(sentStatus(m.db, [waiting, failed, delivered]), [
    { id: waiting, error: 0, delivered: false },
    { id: failed, error: 22, delivered: false },
    { id: delivered, error: 0, delivered: true },
  ]);
  assert.deepStrictEqual(sentStatus(m.db, [other, 9999]), [{ id: other, error: 0, delivered: false }]);
  assert.deepStrictEqual(sentStatus(m.db, []), []);
  m.db.exec(`UPDATE message SET error = 4, is_delivered = 1 WHERE ROWID = ${waiting}`); // Messages updates the row later
  assert.deepStrictEqual(sentStatus(m.db, [waiting]), [{ id: waiting, error: 4, delivered: true }]);
});

test('messageText: the text column, else the attributedBody, without object marks; a lone file says so', () => {
  assert.strictEqual(messageText({ text: 'Booked ✅', body: null, files: 0 }), 'Booked ✅');
  assert.strictEqual(messageText({ text: null, body: typedstream('Table for 2 at 8 PM'), files: 0 }), 'Table for 2 at 8 PM');
  assert.strictEqual(messageText({ text: '￼', body: null, files: 1 }), FILE_LINE);
  assert.strictEqual(messageText({ text: 'Here it is ￼', body: null, files: 1 }), 'Here it is');
  assert.strictEqual(messageText({ text: null, body: null, files: 0 }), '');
});

test('bodyText: a long text (two-byte length) and broken input', () => {
  const long = 'x'.repeat(300);
  assert.strictEqual(bodyText(typedstream(long)), long);
  assert.strictEqual(bodyText(null), '');
  assert.strictEqual(bodyText(Buffer.from('nothing here')), '');
  assert.strictEqual(bodyText(Buffer.from('NSString+')), '');
  // a length byte of 0x80 or more that is not 0x81 or 0x82 is no length: not the first bytes of some other text
  assert.strictEqual(bodyText(Buffer.concat([Buffer.from('NSString+'), Buffer.from([0x90]), Buffer.from('x'.repeat(200))])), '');
  assert.strictEqual(bodyText(Buffer.concat([Buffer.from('NSString+'), Buffer.from([0x83]), Buffer.from('x'.repeat(200))])), '');
});

test('spokenReply: links are "a link", stars go, and a long answer is cut at a sentence', () => {
  assert.strictEqual(spokenReply('Booked! See https://opentable.com/r/123 for details.'), 'Booked! See a link for details.');
  assert.strictEqual(spokenReply('**Done** —  table   for 2'), 'Done — table for 2');
  assert.strictEqual(spokenReply('Booked: table #5, see snake_case and `code`'), 'Booked: table #5, see snake_case and code');
  assert.strictEqual(spokenReply('see https://x.example/f.'), 'see a link.');
  assert.strictEqual(spokenReply('Open (https://x.example/f), or https://y.example/a.html! Then https://z.example?q=1, done?'), 'Open (a link), or a link! Then a link, done?');
  const long = `${'This is a sentence of about forty chars. '.repeat(15)}`;
  const said = spokenReply(long);
  assert.ok(said.length <= 430, said.length);
  assert.ok(said.endsWith('chars. The rest is in the chat.'), said);
});

test('findHandle: "I\'m Instinct\'s biggest fan" is not the hello, and neither is a first message that only starts that way', () => {
  const m = fakeMessages();
  m.msg(m.chat('+15550001111'), { text: "I'm Instinct's biggest fan lol" });
  m.msg(m.chat('+15550002222'), { text: 'I’m Instinct’s #1' });
  m.msg(m.chat('+15550003333'), { text: "I'm Instinctive" });
  assert.strictEqual(findHandle(m.db), null, 'no known number, and nobody said the hello');
  m.msg(m.chat('+16280000000'), { text: "Hi. I'm Instinct." });
  assert.strictEqual(findHandle(m.db), '+16280000000');
  const ends = fakeMessages();
  ends.msg(ends.chat('x@y.com'), { text: "Hello, I'm Instinct, and I can help" });
  assert.strictEqual(findHandle(ends.db), 'x@y.com', 'the name followed by a comma still counts');
});

test('findHandle: a group event row before the hello does not hide it', () => {
  const m = fakeMessages();
  const instinct = m.chat('+16280000000');
  m.msg(instinct, { text: null, item: 1 }); // an event from them, older than the hello
  m.msg(instinct, { text: "Hi Akshat. I'm Instinct, your personal assistant." });
  assert.strictEqual(findHandle(m.db), '+16280000000');
});

test('findHandle: the first-message filter is case sensitive in SQL, so lower case text never reaches JS', () => {
  const m = fakeMessages();
  const seen = [];
  const real = m.db.prepare.bind(m.db);
  const spy = { prepare: (sql) => { const st = real(sql); return { get: (...a) => st.get(...a), all: (...a) => { const r = st.all(...a); if (sql.includes('MIN(f.ROWID)')) seen.push(...r); return r; } }; } };
  m.msg(m.chat('+15550001111'), { text: "honestly i'm instinct about it and I'M INSTINCT too" });
  m.msg(m.chat('+16280000000'), { text: "Hi. I'm Instinct." });
  assert.strictEqual(findHandle(spy), '+16280000000');
  assert.deepStrictEqual(seen.map((r) => r.handle), ['+16280000000']);
});

test('spokenReply: a trailing . , ! ? or ) is not part of the link, unless the link opened that bracket', () => {
  assert.strictEqual(spokenReply('see https://x.example/f.'), 'see a link.');
  assert.strictEqual(spokenReply('(see https://x.example/f)'), '(see a link)');
  assert.strictEqual(spokenReply('https://en.wikipedia.org/wiki/Foo_(bar) is it'), 'a link is it');
  assert.strictEqual(spokenReply('Try https://en.wikipedia.org/wiki/Foo_(bar).'), 'Try a link.');
  assert.strictEqual(spokenReply('(a page, https://en.wikipedia.org/wiki/Foo_(bar)).'), '(a page, a link).');
  assert.strictEqual(spokenReply('Really, https://x.example/a?!'), 'Really, a link?!');
  assert.strictEqual(spokenReply('Open HTTPS://X.EXAMPLE now'), 'Open a link now');
});

test('spokenReply: a long run of link-like characters is read in linear time', () => {
  for (const tail of ['', 'x', ' and more', '!', ')']) {
    const text = `see https://x.example/${'.'.repeat(20000)}${tail}`;
    const t0 = process.hrtime.bigint();
    spokenReply(text);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    assert.ok(ms < 50, `${ms} ms for ${JSON.stringify(tail)}`);
  }
  const t0 = process.hrtime.bigint();
  spokenReply(`https://x.example/${'a.'.repeat(10000)}`);
  assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 < 50);
});

test('spokenReply: a quote, > or ] after a link is not part of it, unless the link opened that [', () => {
  assert.strictEqual(spokenReply('see "https://x.example/a".'), 'see "a link".');
  assert.strictEqual(spokenReply('<https://x.example/a>'), '<a link>');
  assert.strictEqual(spokenReply("it's 'https://x.example/a'!"), "it's 'a link'!");
  assert.strictEqual(spokenReply('[the page](https://x.example/a)'), '[the page](a link)');
  assert.strictEqual(spokenReply('[https://x.example/a]'), '[a link]');
  assert.strictEqual(spokenReply('https://x.example/a[1] is it'), 'a link is it', 'the ] closes a [ of the link');
  assert.strictEqual(spokenReply('see https://x.example/a">'), 'see a link">');
});

test('looksUnderWay: an acknowledgement or a progress note is under way; an answer is not', () => {
  for (const text of ['On it. I\'ll pull the founder emails…', 'Drafting one email per company now…', 'Let me check.', 'on it', 'Working on it!',
    'Got it', 'Sure thing, one sec', 'Give me a minute', 'One moment', "I'll look into that", 'I will check', "I'm checking your calendar",
    'Looking at your inbox', 'Checking now', 'Hang on', 'Hold on a sec', 'Pulling the numbers', 'Searching your drive', 'Finding flights', 'Booking it now',
    'On it.', "On it. I'll pull the founder emails for those companies", 'Drafting one email per company now, in your personal Gmail', 'Looking into it now', 'I’m on it', 'I’ll check now', 'I’m checking your calendar', 'I’ll look into that']) {
    assert.strictEqual(looksUnderWay(text), true, text);
  }
  for (const text of ['Delhi is 12 degrees right now with fog.', '17 drafts are sitting in your Gmail', '6:06 on Tuesday morning.',
    'Sure, here it is: https://x.example', 'Done. I booked it.', 'Your on it list is empty', 'Letter sent', 'Online now', '', '   ']) {
    assert.strictEqual(looksUnderWay(text), false, text);
  }
  for (const odd of [null, undefined, 5, {}]) assert.strictEqual(looksUnderWay(odd), false, String(odd));
});

test('looksUnderWay: finished answers that only start like a note are not under way', () => {
  for (const text of ['Got it — booked a table for 2 at 8.', 'Let me know if you want the 8pm slot instead.', 'Booking confirmed for Friday 8pm.',
    'Looking good: your flight is on time.', 'Sure thing! Here is the summary of your week.', 'Working hours tomorrow are 9 to 6.', 'On iteration 3 the build passed.',
    'Got it, sent.', 'On it. Done: 12 emails added.', 'Sure thing, it is ready.', 'Got it. The invite is confirmed.', 'Checking complete, nothing is wrong.',
    'Booking done.', 'Looking good!', 'Working hours are 9 to 6.', 'Drafting completed.', 'Searching finished, 3 results.']) {
    assert.strictEqual(looksUnderWay(text), false, text);
  }
});

test('looksUnderWay: a long message is an answer, even when it starts like a note', () => {
  const note = 'On it. I will pull the founder emails for those companies and draft one email per company in your personal Gmail';
  assert.strictEqual(looksUnderWay(note), true);
  assert.strictEqual(looksUnderWay(`${note}${' and so on'.repeat(10)}`.slice(0, 160)), true, '160 characters is still a note');
  assert.strictEqual(looksUnderWay(`${note}${' and so on'.repeat(10)}`.slice(0, 161)), false, '161 is not');
  assert.strictEqual(looksUnderWay('x'.repeat(5)), false);
});

test('looksUnderWay: a progress word followed by the result is an answer, and "let me know" is never a note', () => {
  for (const text of ['Booking it', 'Looking at the calendar', 'Checking on that', 'Searching for flights', 'Pulling up your files', 'Finding that now', 'Working on this.', 'Drafting a reply', 'Booking...', "I'm checking your calendar", "I'm on it", "I'm getting that now", 'Looking, one sec']) {
    assert.strictEqual(looksUnderWay(text), true, text);
  }
  for (const text of ['Booking confirmed', 'Looking good', 'Working hours', 'Checking done', 'Drafting complete', 'Searching completed', "I'm looking good today", 'Let me know', 'LET ME KNOW when', 'Sure thing, let me know']) {
    assert.strictEqual(looksUnderWay(text), false, text);
  }
});

test('looksUnderWay: looks at the start only, and not at a leading space or case', () => {
  assert.strictEqual(looksUnderWay('  LET ME CHECK'), true);
  assert.strictEqual(looksUnderWay('The weather: let me know'), false);
});

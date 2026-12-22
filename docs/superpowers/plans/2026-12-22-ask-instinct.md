# Ask Instinct Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the Mac, "ask Instinct to book a table for 2 at 8" sends those words to Instinct (the person's own AI assistant, which they text in Messages) at once, and every answer Instinct sends back appears in Buddy's chat and is read out within a fraction of a second of landing.

**Architecture:** A shared word parser (`shared/instinct-parse.js`) spots the command with no AI. On the Mac, `src/main/instinct.js` sends the text with one `osascript` run, which uses Messages' AppleScript `send`, so nothing on screen moves. It reads Instinct's answers straight from Messages' own database (`~/Library/Messages/chat.db`, read-only, through Node's built-in `node:sqlite`). A file watch on that folder wakes it the moment Messages saves a message, and a 1-second check catches anything the watch misses. `src/main/actions.js` routes the command before the instant commands and the AI, and puts each answer into the chat, the speech bubble and Buddy's voice.

**Tech Stack:** Electron 44 (Node 24.21, `node:sqlite` built in), Node 24 for tests (`node --test`), AppleScript via `osascript`, ESLint.

## Global Constraints

- Mac only in this plan. On Windows, the iPhone web app and Android, `instinct` is `null` and nothing changes. Android gets its own plan later.
- Speed budget, measured end to end:
  - Words → recognised: under 5 ms (regex, no AI).
  - Recognised → handed to Messages: under 400 ms (one `osascript` run, measured at 37 ms for a bare run).
  - Instinct's message saved by Messages → shown in the chat: under 200 ms through the file watch, never more than 1.1 s (the check).
  - Shown → first word spoken: the natural voice is warmed when the request is sent, so no model load on the answer.
- Privacy:
  - Buddy only ever reads Instinct's one chat. It never reads, keeps or uploads any other message.
  - The only things saved are settings: whether Instinct mode is on and that sending was allowed (and an optional manual handle).
  - Nothing goes to Buddy's server.
- Sending needs no card or "Okay to send?". The person named Instinct, and that is the okay.
- Instinct's chat is the 1:1 chat (`chat.style = 45`) whose first message from them contains "I'm Instinct". If that message isn't on this Mac, Buddy falls back to Instinct's number `+16283048827`.
- Messages' `message.date` is nanoseconds since 2001-01-01. It does not fit a JS number, so divide it in SQL (`m.date / 1000000`) and add `978307200000` to get Unix ms.
- `osascript` arguments: the handle goes first and the text second. A text starting with `-` would otherwise be read as an option (checked: `"-5 degrees"` fails as the first argument and works as the second).
- `web/shared/` must stay an exact copy of `shared/`: run `npm run sync:web` after changing `shared/`.
- Commits:
  - Made as `git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit ...`.
  - Plain conventional messages, with no co-author or tool lines.
- Code style: match the repo. `'use strict'`, CommonJS, short plain-English doc comments saying what and why.
- Full suite: `npm test` (ESLint, then `node --test`). It must stay green after every task.

## As built

The code in the tasks below is the first draft. Reviews changed these points, and the code in the repo is what counts:

- **Finding the chat:** Instinct's number wins when that 1:1 chat exists; otherwise the chat whose first message says "I'm Instinct" (checked exactly, in SQL with `GLOB` and then in JS). The handle is not saved, and there is no "no chat" error: Buddy falls back to the number.
- **Sending does not wait:** `ask()` returns as soon as the text is handed to `osascript`. A failure comes later through `onFail(code)` and turns the "Sent" line red.
- **Heard with no wake word:** Buddy asks "Send that to Instinct?" and sends only on a yes. A hands-free request never attaches the selected text.
- **In the chat:** your message shows as "To Instinct" on the right and Instinct's on the left (a new `instinct` item kind), kept out of the AI's history. With the panel hidden the answer goes in the speech bubble.
- **Later additions:** messages you send Instinct from your phone are mirrored, the Instinct logo turns beside Buddy while Instinct works, Instinct mode sends everything you type to Instinct, and Settings has an Instinct section for the permissions.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `shared/instinct-parse.js` | Create | The words: `parseInstinct(text, names)` → `{ kind: 'instinct', text }` or `null` |
| `web/shared/instinct-parse.js` | Create (by `npm run sync:web`) | Copy for the iPhone web app |
| `test/instinct-parse.test.js` | Create | Phrases that must and must not match |
| `src/main/instinct-messages.js` | Create | Reading Messages' database: find Instinct's chat, newest row id, messages after an id, message text, the spoken form |
| `test/instinct-messages.test.js` | Create | Against an in-memory SQLite database with Messages' columns |
| `src/main/instinct.js` | Create | `createInstinct(...)`: send via `osascript`, watch for answers, stop, open the right System Settings pane |
| `test/instinct.test.js` | Create | With a fake database, fake `osascript`, fake folder watch and fake timers |
| `src/main/actions.js` | Modify | `instinct` dependency, the route in `answer()`, `askInstinct`, `instinctSaid`, the `allow-instinct` button |
| `src/renderer/panel/chat-view.js` | Modify | Label for the `allow-instinct` button |
| `test/helpers/actions-setup.js` | Modify | Pass an `instinct` option through to `createActions` |
| `test/actions-instinct.test.js` | Create | The chat side, with a fake instinct |
| `src/main/store.js` | Modify | `instinctHandle: null` default |
| `src/main/main.js` | Modify | Make the Mac's instinct, pass it to actions, stop it on quit |
| `tools/try-instinct.js` | Create | Manual live check: sends one real message and prints answers with timings |

---

### Task 1: The words ("ask Instinct …")

**Files:**
- Create: `shared/instinct-parse.js`
- Create: `test/instinct-parse.test.js`
- Create (generated): `web/shared/instinct-parse.js`

**Interfaces:**
- Produces:
  - `parseInstinct(text: string, names?: string[]) → { kind: 'instinct', text: string } | null`.
  - `text` is what to send, in the person's own words and casing, with the first letter capitalised. It is `''` for a bare "ask Instinct".
  - `names` are what the buddy is called (e.g. `['Aarav']`). `'buddy'` is always included.

- [ ] **Step 1: Write the failing test**

Create `test/instinct-parse.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseInstinct } = require('../shared/instinct-parse');

const YES = [
  ['ask instinct to book a table for 2 at 8', 'Book a table for 2 at 8'],
  ['Ask Instinct what the weather is in Goa', 'What the weather is in Goa'],
  ['tell instinct that I am running late', 'I am running late'],
  ['tell instinct yes', 'Yes'],
  ['message Instinct: find me a flight to Delhi on Friday', 'Find me a flight to Delhi on Friday'],
  ['text instinct, cancel the booking', 'Cancel the booking'],
  ['please ask instinct to pay the electricity bill', 'Pay the electricity bill'],
  ['ask instinct to email Rahul at rahul@x.com', 'Email Rahul at rahul@x.com'],
  ['Ask Instinct to book a table.', 'Book a table.'],
  ['Instinct, what is on my calendar today?', 'What is on my calendar today?'],
  ['hey instinct book a cab', 'Book a cab'],
  ['instinct se pucho kal ka weather kaisa hai', 'Kal ka weather kaisa hai'],
  ['instinct ko bolo ki main late hoon', 'Main late hoon'],
  ['instinct ko bata do main late hoon', 'Main late hoon'],
  ['kal ka weather instinct se pucho', 'Kal ka weather'],
  ['main late hoon, instinct ko bata do', 'Main late hoon'],
  ['ask instinct', ''],
];

test('parseInstinct: the request, in the person\'s own words', () => {
  for (const [said, text] of YES) {
    assert.deepStrictEqual(parseInstinct(said), { kind: 'instinct', text }, said);
  }
});

test('parseInstinct: the buddy\'s name or "hey Buddy" in front is left out', () => {
  assert.deepStrictEqual(parseInstinct('Hey Buddy, ask Instinct to order milk', ['Aarav']), { kind: 'instinct', text: 'Order milk' });
  assert.deepStrictEqual(parseInstinct('Aarav, tell Instinct yes please', ['Aarav']), { kind: 'instinct', text: 'Yes please' });
  assert.deepStrictEqual(parseInstinct('ok aarav ask instinct to call mom', ['Aarav']), { kind: 'instinct', text: 'Call mom' });
});

test('parseInstinct: words about Instinct, or for someone else, are not a request to it', () => {
  for (const said of [
    'what is instinct',
    'tell me about instinct',
    'instinct is a great app',
    'my instinct says no',
    'go with your instinct',
    'ask rahul to call me',
    'open instinct',
    'instinctive answer please',
    '',
  ]) {
    assert.strictEqual(parseInstinct(said), null, said);
  }
  assert.strictEqual(parseInstinct(null), null);
  assert.strictEqual(parseInstinct(undefined), null);
});
```

- [ ] **Step 2: Run the test to make sure it fails**

Run: `cd /Users/akshat/projects/buddy-instinct && node --test test/instinct-parse.test.js`
Expected: FAIL with `Cannot find module '../shared/instinct-parse'`.

- [ ] **Step 3: Write the parser**

Create `shared/instinct-parse.js`:

```js
'use strict';

/**
 * "Ask Instinct …": the words that send a request to Instinct (the person's own AI assistant, which they text in
 * Messages), as { kind: 'instinct', text } with what to send in the person's own words, or null for anything else. It
 * only reads text: the Mac sends it (src/main/instinct.js), and the iPhone web app and a later Android port can use the
 * same words. A request is only one that names Instinct as who to ask: "my instinct says no" or "what is Instinct" are
 * for the AI.
 */

const SEP = '[\\s,!?:;.-]+';
const VERBS = '(?:pucho|poocho|puchho|puchiye|puch lo|pooch lo|bolo|bol do|batao|bata do|message karo|msg karo|likho)';
// "ask / tell / message / text Instinct (to|that) <request>"
const LEAD = new RegExp(`^(?:please${SEP})?(?:ask|tell|message|msg|text|ping)${SEP}instinct(?:${SEP}|$)(?:(?:to|that)\\s+)?`, 'i');
// "Instinct, <request>" (a comma or colon after the name: "Instinct is great" is not one) and "hey Instinct <request>"
const CALLED = /^(?:instinct\s*[,:]\s*|hey[\s,]+instinct(?:[\s,:!.-]+|$))/i;
// "Instinct se pucho <request>", "Instinct ko bolo (ki) <request>"
const HINGLISH_LEAD = new RegExp(`^instinct${SEP}(?:se|say|ko)${SEP}${VERBS}(?:${SEP}ki)?(?:${SEP}|$)`, 'i');
// "<request> Instinct se pucho", "<request>, Instinct ko bata do"
const HINGLISH_TAIL = new RegExp(`^(.+?)${SEP}instinct${SEP}(?:se|say|ko)${SEP}${VERBS}[\\s.!?]*$`, 'i');

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The text without "hey Buddy," or the buddy's own name in front, as the person may say or type it. */
function withoutName(text, names) {
  const list = [...new Set([...(Array.isArray(names) ? names : [names]), 'buddy'].map((n) => String(n || '').trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  for (const name of list) {
    const re = new RegExp(`^(?:(?:hey|hi|hello|ok|okay)${SEP})?${escape(name)}(?:${SEP}|$)`, 'i');
    if (re.test(text)) return text.replace(re, '');
  }
  return text;
}

/** The request as it goes to Instinct: no quotes around it, and a capital first letter. */
function tidy(text) {
  const s = text.trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
}

function parseInstinct(text, names = []) {
  if (typeof text !== 'string') return null;
  const s = withoutName(text.trim(), names).trim();
  if (!s) return null;
  for (const re of [LEAD, CALLED, HINGLISH_LEAD]) {
    if (re.test(s)) return { kind: 'instinct', text: tidy(s.replace(re, '')) };
  }
  const tail = s.match(HINGLISH_TAIL);
  if (tail) return { kind: 'instinct', text: tidy(tail[1]) };
  return null;
}

module.exports = { parseInstinct };
```

- [ ] **Step 4: Run the test to make sure it passes**

Run: `node --test test/instinct-parse.test.js`
Expected: PASS, 3 tests.

If a YES row fails, fix the regex, not the test. Two checks:
- `"Ask Instinct to book a table."` must keep its full stop.
- `"instinct ko bolo ki …"` must drop `ki`.

- [ ] **Step 5: Copy to web/shared and run the full suite**

Run: `npm run sync:web && npm test`
Expected: `web/shared/instinct-parse.js` exists, and all tests pass (including "web/shared is an exact copy of shared/").

- [ ] **Step 6: Commit**

```bash
git add shared/instinct-parse.js web/shared/instinct-parse.js test/instinct-parse.test.js
git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "feat(instinct): the words that ask Instinct, with no AI"
```

---

### Task 2: Reading Instinct's chat from Messages' database

**Files:**
- Create: `src/main/instinct-messages.js`
- Create: `test/instinct-messages.test.js`

**Interfaces:**
- Consumes: a `db` with `prepare(sql).get(...params)` and `.all(...params)` (node:sqlite `DatabaseSync`).
- Produces:
  - `findHandle(db) → string | null`. Instinct's handle, e.g. `'+16283048827'`.
  - `lastRowid(db) → number`. The newest message's ROWID, or 0.
  - `messagesAfter(db, handle, after) → Array<{ id: number, mine: boolean, error: number, text: string, at: number }>`. Real messages only, with no reactions or group events, oldest first. `at` is Unix ms.
  - `messageText({ text, body, files }) → string`.
  - `bodyText(body: Uint8Array | null) → string`.
  - `spokenReply(text: string) → string`.
  - `KNOWN_HANDLE: '+16283048827'` and `FILE_LINE: string`.

- [ ] **Step 1: Write the failing test**

Create `test/instinct-messages.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { DatabaseSync } = require('node:sqlite');
const {
  findHandle, lastRowid, messagesAfter, messageText, bodyText, spokenReply, KNOWN_HANDLE, FILE_LINE,
} = require('../src/main/instinct-messages');

const APPLE_EPOCH_MS = 978307200000;

/** A database with the columns of Messages' chat.db that Buddy reads. */
function fakeMessages() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, style INTEGER);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, text TEXT, attributedBody BLOB, is_from_me INTEGER, error INTEGER DEFAULT 0,
      cache_has_attachments INTEGER DEFAULT 0, associated_message_type INTEGER DEFAULT 0, item_type INTEGER DEFAULT 0, date INTEGER);
  `);
  let nextChat = 1;
  const chat = (handle, style = 45) => {
    const id = nextChat++;
    db.prepare('INSERT INTO chat VALUES (?, ?, ?)').run(id, handle, style);
    return id;
  };
  const msg = (chatId, fields) => {
    const f = { text: null, body: null, mine: 0, error: 0, files: 0, assoc: 0, item: 0, atMs: APPLE_EPOCH_MS + 1000, ...fields };
    const r = db.prepare('INSERT INTO message (text, attributedBody, is_from_me, error, cache_has_attachments, associated_message_type, item_type, date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(f.text, f.body, f.mine, f.error, f.files, f.assoc, f.item, BigInt(f.atMs - APPLE_EPOCH_MS) * 1000000n);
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

test('findHandle: the curly apostrophe too, then the known number, then nothing', () => {
  const curly = fakeMessages();
  curly.msg(curly.chat('a@b.com'), { text: 'Hi. I’m Instinct.' });
  assert.strictEqual(findHandle(curly.db), 'a@b.com');
  const known = fakeMessages();
  known.msg(known.chat(KNOWN_HANDLE), { text: 'Done!' });
  assert.strictEqual(findHandle(known.db), KNOWN_HANDLE);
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
});

test('spokenReply: links are "a link", stars go, and a long answer is cut at a sentence', () => {
  assert.strictEqual(spokenReply('Booked! See https://opentable.com/r/123 for details.'), 'Booked! See a link for details.');
  assert.strictEqual(spokenReply('**Done** —  table   for 2'), 'Done — table for 2');
  const long = `${'This is a sentence of about forty chars. '.repeat(15)}`;
  const said = spokenReply(long);
  assert.ok(said.length <= 430, said.length);
  assert.ok(said.endsWith('chars. The rest is in the chat.'), said);
});
```

- [ ] **Step 2: Run the test to make sure it fails**

Run: `node --test test/instinct-messages.test.js`
Expected: FAIL with `Cannot find module '../src/main/instinct-messages'`.

- [ ] **Step 3: Write the reader**

Create `src/main/instinct-messages.js`:

```js
'use strict';

/**
 * Reading the person's Instinct chat in the Mac's Messages database (~/Library/Messages/chat.db), read-only: which chat
 * it is, the newest message's number, and the messages after a number. Only that one chat is ever read. `db` is a
 * node:sqlite DatabaseSync (anything with prepare(sql).get/all). Nothing here writes, keeps or sends anything.
 */

const KNOWN_HANDLE = '+16283048827'; // Instinct's number, for a Mac that does not have its first message
const FILE_LINE = "Sent a picture or a file. It's in Messages.";
const APPLE_EPOCH_MS = 978307200000; // 2001-01-01, where Messages' dates start
const SPOKEN_MAX = 400; // a longer answer is cut at a sentence when said; the chat shows all of it

/** Instinct's handle: the 1:1 chat (style 45) whose first message from them says "I'm Instinct", else its known number if that chat is here, else null. */
function findHandle(db) {
  const hello = db.prepare(`
    SELECT c.chat_identifier AS handle FROM chat c
    JOIN chat_message_join j ON j.chat_id = c.ROWID
    JOIN message m ON m.ROWID = j.message_id
    WHERE c.style = 45 AND m.is_from_me = 0 AND (m.text LIKE ? OR m.text LIKE ?)
    ORDER BY m.ROWID LIMIT 1`).get("%I'm Instinct%", '%I’m Instinct%');
  if (hello?.handle) return String(hello.handle);
  const known = db.prepare('SELECT chat_identifier AS handle FROM chat WHERE chat_identifier = ? LIMIT 1').get(KNOWN_HANDLE);
  return known?.handle ? String(known.handle) : null;
}

/** The newest message's ROWID in the whole database, or 0: what was already there before a send. */
function lastRowid(db) {
  return Number(db.prepare('SELECT MAX(ROWID) AS id FROM message').get()?.id || 0);
}

/**
 * The chat's messages after `after`, oldest first: real messages only (a tapback has an associated_message_type, a
 * group event an item_type). The date is divided in SQL: Messages keeps nanoseconds, which do not fit a JS number.
 */
function messagesAfter(db, handle, after) {
  return db.prepare(`
    SELECT m.ROWID AS id, m.text AS text, m.attributedBody AS body, m.is_from_me AS mine, m.error AS error,
      m.cache_has_attachments AS files, m.date / 1000000 AS at
    FROM chat c
    JOIN chat_message_join j ON j.chat_id = c.ROWID
    JOIN message m ON m.ROWID = j.message_id
    WHERE c.chat_identifier = ? AND m.ROWID > ? AND m.associated_message_type = 0 AND m.item_type = 0
    ORDER BY m.ROWID`).all(handle, after).map((r) => ({
    id: Number(r.id),
    mine: Number(r.mine) === 1,
    error: Number(r.error || 0),
    text: messageText(r),
    at: Number(r.at) + APPLE_EPOCH_MS,
  }));
}

/** A message's words: the text column, else the attributedBody, without the object marks attachments leave. */
function messageText({ text, body, files }) {
  const words = (typeof text === 'string' && text ? text : bodyText(body)).replace(/￼/g, '').trim();
  if (words) return words;
  return Number(files) ? FILE_LINE : '';
}

/**
 * The text in an attributedBody, for the few messages whose text column is empty: a typedstream whose NSString keeps
 * the UTF-8 after a '+', with its length in one byte, or 0x81 and two bytes, or 0x82 and four (little-endian).
 */
function bodyText(body) {
  if (!body) return '';
  const b = Buffer.from(body);
  const at = b.indexOf('NSString');
  if (at < 0) return '';
  let i = b.indexOf(0x2b, at + 8);
  if (i < 0 || i + 1 >= b.length) return '';
  i += 1;
  let len = b[i];
  i += 1;
  if (len === 0x81) {
    if (i + 2 > b.length) return '';
    len = b.readUInt16LE(i);
    i += 2;
  } else if (len === 0x82) {
    if (i + 4 > b.length) return '';
    len = b.readUInt32LE(i);
    i += 4;
  }
  if (i + len > b.length) return '';
  return b.subarray(i, i + len).toString('utf8');
}

/** An answer as Buddy says it: links as "a link", no markdown stars, and a long one cut at a sentence. */
function spokenReply(text) {
  const s = String(text || '').replace(/\bhttps?:\/\/\S+/gi, 'a link').replace(/[*_`#]+/g, '').replace(/\s+/g, ' ').trim();
  if (s.length <= SPOKEN_MAX) return s;
  const cut = s.slice(0, SPOKEN_MAX);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  const head = end > 100 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
  return `${head} The rest is in the chat.`;
}

module.exports = { findHandle, lastRowid, messagesAfter, messageText, bodyText, spokenReply, KNOWN_HANDLE, FILE_LINE };
```

- [ ] **Step 4: Run the test to make sure it passes**

Run: `node --test test/instinct-messages.test.js`
Expected: PASS, 7 tests.

- [ ] **Step 5: Check the queries against the real database, without printing any message text**

Run:

```bash
node -e "
const { DatabaseSync } = require('node:sqlite');
const m = require('./src/main/instinct-messages');
const db = new DatabaseSync(process.env.HOME + '/Library/Messages/chat.db', { readOnly: true });
let t = Date.now(); const h = m.findHandle(db); console.log('handle', h, Date.now() - t, 'ms');
t = Date.now(); const rows = m.messagesAfter(db, h, m.lastRowid(db) - 200); console.log('rows', rows.length, Date.now() - t, 'ms', 'empty texts', rows.filter((r) => !r.text).length);
"
```

Expected: `handle +16283048827` in under 200 ms, `rows` returned in under 10 ms, and `empty texts 0` (or only file-less system rows).

- [ ] **Step 6: Run the full suite and commit**

Run: `npm test` (expect it to pass).

```bash
git add src/main/instinct-messages.js test/instinct-messages.test.js
git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "feat(instinct): read Instinct's chat from the Messages database"
```

---

### Task 3: Send and watch (`createInstinct`)

**Files:**
- Create: `src/main/instinct.js`
- Create: `test/instinct.test.js`

**Interfaces:**
- Consumes (Task 2): `findHandle`, `lastRowid`, `messagesAfter`, `KNOWN_HANDLE`.
- Produces `createInstinct({ openDb, osascript, watchFolder, folder, store, openUrl, warmVoice?, now?, timers? })`, which returns an object with these members:
  - `ask(text, { onReply(text, { at }), onFail() }) → Promise<{ ok: true, reading: boolean } | { ok: false, code }>`. The codes are `'instinct_no_chat' | 'instinct_automation' | 'instinct_send'`.
  - `stop() → void`. Ends the watch and closes the database.
  - `watching() → boolean`.
  - `openPrivacy(code) → void`. Opens System Settings: Automation for `'instinct_automation'`, otherwise Full Disk Access.
- Other exports: `sendArgs(handle, text) → string[]`, `WATCH_MS`, `CHECK_MS`, `KICK_MS`.
- Dependency shapes:
  - `openDb() → db`. It throws when there is no Full Disk Access; a query can throw for the same reason.
  - `osascript(args) → Promise`. It rejects with `err.stderr` on failure.
  - `watchFolder(dir, fn(name)) → unwatch()`.
  - `store` has `get` and `set`.
  - `timers = { setTimeout, clearTimeout, setInterval, clearInterval }`.

- [ ] **Step 1: Write the failing test**

Create `test/instinct.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createInstinct, sendArgs, WATCH_MS, CHECK_MS, KICK_MS } = require('../src/main/instinct');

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
function fakeDb({ denied = false } = {}) {
  const rows = []; // { id, handle, mine, text, error }
  let id = 100;
  const db = {
    closed: false,
    prepare(sql) {
      if (denied) throw new Error('authorization denied');
      return {
        get: (...p) => {
          if (sql.includes('MAX(ROWID)')) return { id: rows.length ? rows.at(-1).id : id };
          if (sql.includes('LIKE')) return { handle: '+16283048827' };
          return { handle: p[0] };
        },
        all: (handle, after) => rows.filter((r) => r.handle === handle && r.id > after).map((r) => ({
          id: r.id, text: r.text, body: null, mine: r.mine ? 1 : 0, error: r.error || 0, files: 0, at: 5000,
        })),
      };
    },
    close() { this.closed = true; },
  };
  return {
    db,
    add: (fields) => { id += 1; rows.push({ id, handle: '+16283048827', mine: false, text: '', ...fields }); return id; },
  };
}

function setup({ denied = false, sendFails = null, saved = {}, openFails = false } = {}) {
  const t = fakeTimers();
  const d = fakeDb({ denied });
  const log = [];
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
    now: t.now,
    timers: t.timers,
  });
  const replies = [];
  const fails = [];
  const ask = (text) => instinct.ask(text, { onReply: (s, meta) => replies.push([s, meta]), onFail: () => fails.push(true) });
  return { instinct, ...t, ...d, log, replies, fails, ask, changed: (name) => onChange?.(name), saved: () => data };
}

test('sendArgs: the handle first, then the text, so a text starting with "-" is never an option', () => {
  const args = sendArgs('+16283048827', '-5 degrees?');
  assert.deepStrictEqual(args.slice(-2), ['+16283048827', '-5 degrees?']);
  assert.ok(args.includes('send (item 2 of argv) to participant (item 1 of argv) of s'));
});

test('ask: warms the voice, finds and saves the handle, sends, and watches', async () => {
  const s = setup();
  const r = await s.ask('Book a table for 2 at 8');
  assert.deepStrictEqual(r, { ok: true, reading: true });
  assert.deepStrictEqual(s.log.slice(0, 3), [['warm'], ['open'], ['osascript', ['+16283048827', 'Book a table for 2 at 8']]]);
  assert.deepStrictEqual(s.log.at(-1), ['watch', '/Users/me/Library/Messages']);
  assert.strictEqual(s.saved().instinctHandle, '+16283048827');
  assert.strictEqual(s.instinct.watching(), true);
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

test('no Full Disk Access: still sent to the saved or known handle, but not read', async () => {
  for (const opts of [{ denied: true }, { openFails: true }]) {
    const s = setup(opts);
    const r = await s.ask('Book a table');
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
```

- [ ] **Step 2: Run the test to make sure it fails**

Run: `node --test test/instinct.test.js`
Expected: FAIL with `Cannot find module '../src/main/instinct'`.

- [ ] **Step 3: Write the module**

Create `src/main/instinct.js`:

```js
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

const { findHandle, lastRowid, messagesAfter, KNOWN_HANDLE } = require('./instinct-messages');

const WATCH_MS = 10 * 60_000;
const CHECK_MS = 1000;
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
  let watch = null; // { handle, after, until, onReply, onFail, timer, pending, unwatch, check, kick }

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

  /** Instinct's handle: saved, else found in the database (and saved), else its known number when nothing can be read. */
  function handleFor(d) {
    const saved = store.get('instinctHandle');
    if (validHandle(saved)) return saved;
    if (!d) return KNOWN_HANDLE;
    const found = findHandle(d);
    if (validHandle(found)) store.set({ instinctHandle: found });
    return validHandle(found) ? found : null;
  }

  async function ask(text, { onReply, onFail = () => {} }) {
    warmVoice(); // an answer may be said soon: the voice is loaded before it
    const d = database();
    const handle = handleFor(d);
    if (!handle) return { ok: false, code: 'instinct_no_chat' };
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
    const w = { handle, after, onReply, onFail, until: now() + WATCH_MS, timer: null, pending: null, unwatch: () => {} };
    w.check = () => {
      if (watch !== w) return;
      let rows = [];
      try {
        const d = database();
        if (d) rows = messagesAfter(d, w.handle, w.after);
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

module.exports = { createInstinct, sendArgs, WATCH_MS, CHECK_MS, KICK_MS };
```

- [ ] **Step 4: Run the test to make sure it passes**

Run: `node --test test/instinct.test.js`
Expected: PASS, 10 tests.

- [ ] **Step 5: Run the full suite and commit**

Run: `npm test` (expect it to pass).

```bash
git add src/main/instinct.js test/instinct.test.js
git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "feat(instinct): send to Instinct in Messages and watch for its answers"
```

---

### Task 4: The chat: route, answers in the chat, bubble and voice

**Files:**
- Modify: `src/main/actions.js`. The changes are:
  - the imports at the top;
  - a constants block near `SHOWN` (line ~96);
  - the `createActions` parameters (line ~120);
  - the start of `answer()` (line ~482);
  - new functions `askInstinct` and `instinctSaid`, placed after `sadForAWhile` (line ~1451);
  - a new branch in `act()`, before the final `else if (button === 'settings')` (line ~1355).
- Modify: `src/renderer/panel/chat-view.js` (LABELS, line ~16)
- Modify: `test/helpers/actions-setup.js` (`setup` params, and the `createActions` call)
- Create: `test/actions-instinct.test.js`

**Interfaces:**
- Consumes:
  - `parseInstinct(text, names)` (Task 1).
  - `spokenReply(text)` (Task 2).
  - `instinct.ask(text, { onReply, onFail })` and `instinct.openPrivacy(code)` (Task 3).
- Produces:
  - `createActions({ ..., instinct = null })`.
  - Panel button `'allow-instinct'`, labelled "Allow in System Settings".

- [ ] **Step 1: Let the test setup pass an instinct**

In `test/helpers/actions-setup.js`:
- add `instinct = null,` after `powerOn,` in `setup`'s parameter list;
- add `instinct,` after `quick,` in the `createActions({ ... })` call.

- [ ] **Step 2: Write the failing test**

Create `test/actions-instinct.test.js`:

```js
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { setup, settle, entries, chatOf, lastItem } = require('./helpers/actions-setup');

/** instinct.js as actions.js uses it: ask() answers `result`; the test plays Instinct's answers with reply(). */
function fakeInstinct(log, result = { ok: true, reading: true }) {
  let listener = null;
  return {
    async ask(text, handlers) {
      log.push(['instinctAsk', text]);
      listener = handlers;
      return result;
    },
    openPrivacy: (code) => log.push(['openPrivacy', code]),
    reply: (text) => listener.onReply(text, { at: 0 }),
    fail: () => listener.onFail(),
  };
}

const asked = (log) => entries(log, 'ask');

test('"ask Instinct to …" goes to Instinct at once, with no AI and no card', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask Instinct to book a table for 2 at 8');
  assert.deepStrictEqual(asked(s.log), []);
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table for 2 at 8']]);
  assert.deepStrictEqual(lastItem(s), { id: 2, type: 'event', text: '✅ Sent to Instinct', buttons: [] });
});

test("Instinct's answers come into the chat on screen, one item each, with Copy", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('tell instinct I am late');
  instinct.reply('No problem, I told them.');
  instinct.reply('They will hold the table till 8:30.');
  const chat = chatOf(s);
  assert.deepStrictEqual(chat.slice(-2), [
    { id: 3, type: 'buddy', say: 'Instinct:', text: 'No problem, I told them.', notes: [], buttons: ['copy'] },
    { id: 4, type: 'buddy', say: 'Instinct:', text: 'They will hold the table till 8:30.', notes: [], buttons: ['copy'] },
  ]);
});

test('with the panel hidden an answer shows in the bubble; a spoken request hears every answer, in order', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: {} });
  await s.actions.voice('ask instinct to find a flight to Goa');
  s.blur();
  instinct.reply('Found 3 flights. The cheapest is 4,200 rupees at 7 AM. See https://x.example/f');
  instinct.reply('Want me to book it?');
  await settle();
  const said = entries(s.log, 'say').map((e) => e[1]);
  assert.ok(said.includes('Instinct says: Found 3 flights. The cheapest is 4,200 rupees at 7 AM. See a link'), said.join(' | '));
  assert.ok(said.indexOf('Instinct says: Want me to book it?') > said.indexOf('Instinct says: Found 3 flights. The cheapest is 4,200 rupees at 7 AM. See a link'));
  assert.ok(entries(s.log, 'bubble').some((e) => e[1] === 'Instinct: Want me to book it?'));
});

test('a typed request: answers are shown, never said', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: {} });
  await s.actions.open();
  await s.actions.send('ask instinct what is on my calendar');
  instinct.reply('Lunch with Priya at 1.');
  await settle();
  assert.deepStrictEqual(entries(s.log, 'say').filter((e) => e[1].startsWith('Instinct')), []);
});

test('a selection goes with the request, in quotes under it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), replies: { captureSelection: { text: 'Flight AI 101, 7 AM' } } });
  await s.actions.open();
  await s.actions.send('ask instinct to book this');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book this\n\n"Flight AI 101, 7 AM"']]);
});

test('"ask instinct" alone asks what to ask, and sends nothing', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('ask instinct');
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(lastItem(s), { id: 2, type: 'buddy', say: '', text: 'What should I ask Instinct?', notes: [], buttons: [] });
});

test('no Automation okay: a red line with Allow in System Settings, which opens that pane', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log, { ok: false, code: 'instinct_automation' }) });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  const item = lastItem(s);
  assert.strictEqual(item.type, 'error');
  assert.strictEqual(item.code, 'instinct_automation');
  assert.deepStrictEqual(item.buttons, ['allow-instinct']);
  await s.actions.act(item.id, 'allow-instinct');
  assert.deepStrictEqual(log.at(-1), ['openPrivacy', 'instinct_automation']);
});

test('sent but not readable (no Full Disk Access): Sent, then a red line to allow it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log, { ok: true, reading: false }) });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  const [sent, line] = chatOf(s).slice(-2);
  assert.strictEqual(sent.text, '✅ Sent to Instinct');
  assert.strictEqual(line.code, 'instinct_disk');
  assert.deepStrictEqual(line.buttons, ['allow-instinct']);
});

test('Messages could not deliver it: a red line in the chat', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail();
  assert.deepStrictEqual(lastItem(s), { id: 3, type: 'error', text: "Messages couldn't deliver that to Instinct.", code: 'instinct_not_sent', buttons: [] });
});

test('without an instinct (Windows), the words go to the AI as before', async () => {
  const s = setup();
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.strictEqual(asked(s.log).length, 1);
});
```

- [ ] **Step 3: Run the test to make sure it fails**

Run: `node --test test/actions-instinct.test.js`
Expected: FAIL. `createActions` ignores `instinct`, so the AI is asked and the first test's `asked(s.log)` is not empty.

- [ ] **Step 4: Add the imports and lines to `src/main/actions.js`**

At the top, next to the other `require`s, add:

```js
const { parseInstinct } = require('../../shared/instinct-parse');
const { spokenReply } = require('./instinct-messages');
```

Just above `const SHOWN = {`, add:

```js
// "Ask Instinct" (src/main/instinct.js): what Buddy shows and says around it.
const INSTINCT_LINES = {
  what: 'What should I ask Instinct?',
  sent: '✅ Sent to Instinct',
  instinct_disk: "I sent it, but I can't read Instinct's answer yet. Allow Buddy in Full Disk Access, then I'll read it to you.",
  instinct_no_chat: "I can't find your Instinct chat in Messages. Text Instinct once from this Mac, then ask me again.",
  instinct_automation: 'Buddy needs your okay to use Messages. Allow Buddy under Automation, then ask me again.',
  instinct_send: "Messages couldn't send it to Instinct. Check that Messages is signed in.",
  instinct_not_sent: "Messages couldn't deliver that to Instinct.",
};
const INSTINCT_ALLOW = new Set(['instinct_automation', 'instinct_disk']); // fixed in System Settings: the red line has the button
```

- [ ] **Step 5: Take the dependency and route the words**

In `createActions({ ... })`'s parameter list, add after `mail = null,`:

```js
  instinct = null, // "ask Instinct …" on the Mac (instinct.js); null elsewhere, where the words go to the AI
```

In `answer(c, you)`, make the very first lines of the function (above `if (quick && c.selection) quick.forget?.();`):

```js
    // "Ask Instinct …": straight to Instinct, before the instant commands and the AI (naming Instinct is the okay).
    const forInstinct = instinct ? parseInstinct(you.text, [store.get('buddyName') || '']) : null;
    if (forInstinct) return askInstinct(c, forInstinct.text);
```

- [ ] **Step 6: Add `askInstinct` and `instinctSaid`**

Right after `function sadForAWhile() { ... }`, add:

```js
  let instinctVoice = Promise.resolve(); // Instinct's answers are said one after the other, never over each other

  /**
   * "Ask Instinct …": the words (and the selection, quoted under them) go to Instinct in Messages at once. Its answers
   * come back by themselves (instinctSaid) for as long as instinct.js watches, so the chat is free again right away.
   */
  async function askInstinct(c, text) {
    if (!text) {
      add(c, { type: 'buddy', say: '', text: INSTINCT_LINES.what, notes: [], buttons: [] });
      return true;
    }
    const sent = c.selection.trim() ? `${text}\n\n"${c.selection.trim()}"` : text;
    const spoken = c.spoken;
    const r = await instinct.ask(sent, {
      onReply: (said) => instinctSaid(said, spoken),
      onFail: () => instinctSaid(null, spoken),
    });
    if (c !== chat) return false;
    if (!r.ok) {
      const code = INSTINCT_LINES[r.code] ? r.code : 'instinct_send';
      add(c, { type: 'error', text: INSTINCT_LINES[code], code, buttons: INSTINCT_ALLOW.has(code) ? ['allow-instinct'] : [] });
      return false;
    }
    add(c, { type: 'event', text: INSTINCT_LINES.sent, buttons: [] });
    if (!r.reading) add(c, { type: 'error', text: INSTINCT_LINES.instinct_disk, code: 'instinct_disk', buttons: ['allow-instinct'] });
    return true;
  }

  /**
   * One message from Instinct (null: Messages could not deliver the request). It goes into the chat open now, into the
   * speech bubble when the panel is hidden, and out loud when the request was spoken.
   */
  function instinctSaid(said, spoken) {
    const c = chat;
    const failed = said === null;
    const text = failed ? INSTINCT_LINES.instinct_not_sent : said;
    add(c, failed
      ? { type: 'error', text, code: 'instinct_not_sent', buttons: [] }
      : { type: 'buddy', say: 'Instinct:', text, notes: [], buttons: ['copy'] });
    push(c);
    if (!ui.isPanelVisible()) ui.bubble(failed ? text : `Instinct: ${text}`);
    if (!failed && lastMood !== 'thinking') ui.mood('happy');
    if (spoken && talkBack) {
      const line = failed ? text : `Instinct says: ${spokenReply(text)}`;
      instinctVoice = instinctVoice.then(() => talkBack.say(line)).catch((err) => console.warn('[buddy] could not speak:', err.message));
    }
  }
```

- [ ] **Step 7: The button**

In `act()`, add this branch immediately before the final `} else if (button === 'settings') {`:

```js
    } else if (button === 'allow-instinct') {
      instinct?.openPrivacy(item.code); // System Settings, at the pane the red line is about
```

In `src/renderer/panel/chat-view.js` LABELS, add after `call: 'Call', ...`:

```js
    'allow-instinct': 'Allow in System Settings', // Messages for "ask Instinct": Automation or Full Disk Access
```

- [ ] **Step 8: Run the tests to make sure they pass**

Run: `node --test test/actions-instinct.test.js`
Expected: PASS, 10 tests.

If the selection test fails because `captureSelection` isn't how `open()` fills `c.selection` in this setup, read how `test/actions.test.js:27` does it, and mirror that setup. Do not change `askInstinct`.

- [ ] **Step 9: Run the full suite and commit**

Run: `npm test` (expect it to pass; actions.test.js and chat-view tests are unchanged).

```bash
git add src/main/actions.js src/renderer/panel/chat-view.js test/helpers/actions-setup.js test/actions-instinct.test.js
git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "feat(instinct): ask Instinct from the chat, and show and say its answers as they land"
```

---

### Task 5: Wire it into the Mac app, and a live check script

**Files:**
- Modify: `src/main/store.js` (DEFAULTS)
- Modify: `src/main/main.js`. The changes are:
  - the imports at the top (lines 9–11);
  - the instinct created just before `const actions = createActions({` (line ~453);
  - `instinct` passed into `createActions`;
  - `quit.onQuit`.
- Create: `tools/try-instinct.js`

**Interfaces:**
- Consumes: `createInstinct` (Task 3), `createActions({ instinct })` (Task 4).
- Produces: the running app sends to and reads from the real Messages. `options.instinct` lets a test pass its own, or `null` for none.

- [ ] **Step 1: The setting**

In `src/main/store.js` DEFAULTS, add after `agentAgreed: false, ...`:

```js
  instinctHandle: null, // Instinct's handle in Messages, found on the first "ask Instinct" (src/main/instinct.js); never set from Settings
```

- [ ] **Step 2: Make it in main.js**

At the top of `src/main/main.js`, next to `const path = require('node:path');`, add:

```js
const fs = require('node:fs');
const os = require('node:os');
```

(If `fs` or `os` is already required further down under the same name, skip that line.)

Next to the other `require('./…')` lines, add:

```js
const { createInstinct } = require('./instinct');
```

Just above `const actions = createActions({`, add:

```js
  // "Ask Instinct" (Mac): sends through Messages and reads Instinct's answers from its database, which needs Full Disk
  // Access. Made lazily: nothing is opened until the person asks Instinct something. A test passes its own (or null).
  const messagesFolder = path.join(os.homedir(), 'Library', 'Messages');
  const instinct = options.instinct !== undefined ? options.instinct : process.platform === 'darwin' ? createInstinct({
    openDb: () => new (require('node:sqlite').DatabaseSync)(path.join(messagesFolder, 'chat.db'), { readOnly: true }),
    // A first send waits on macOS's "Buddy wants to control Messages" question: a minute to answer it.
    osascript: (args) => runOsascript('osascript', args, { timeout: 60_000 }),
    watchFolder: (dir, fn) => {
      const w = fs.watch(dir, (_event, name) => fn(name));
      w.on('error', () => {});
      return () => w.close();
    },
    folder: messagesFolder,
    store,
    openUrl: (u) => shell.openExternal(u),
    warmVoice: () => natural?.warm(),
  }) : null;
  quit.onQuit(() => instinct?.stop());
```

In the `createActions({ ... })` call, add after `mail,`:

```js
    instinct, // "ask Instinct …" (Mac)
```

- [ ] **Step 3: Run the full suite**

Run: `npm test`
Expected: PASS. If an end-to-end test of `main.js` now fails on `fs.watch` or `node:sqlite`, have it pass `instinct: null` in its options. Do not touch the real Messages from tests.

- [ ] **Step 4: The live check script**

Create `tools/try-instinct.js`:

```js
'use strict';

/**
 * By hand, on a Mac: sends ONE real message to Instinct with Buddy's own code (src/main/instinct.js) and prints each
 * answer with how long after the send it came and how long after Messages saved it Buddy saw it. Needs Full Disk Access
 * and the okay to control Messages for the app it runs in (Terminal, iTerm).
 *   node tools/try-instinct.js "What's the time in Tokyo right now?" [watch ms, default 120000]
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { createInstinct } = require('../src/main/instinct');

const run = promisify(execFile);
const folder = path.join(os.homedir(), 'Library', 'Messages');
let saved = {};
const start = Date.now();
const since = () => `${String(Date.now() - start).padStart(6)} ms`;
const instinct = createInstinct({
  openDb: () => new DatabaseSync(path.join(folder, 'chat.db'), { readOnly: true }),
  osascript: (args) => run('osascript', args, { timeout: 60_000 }),
  watchFolder: (dir, fn) => {
    const w = fs.watch(dir, (_event, name) => fn(name));
    return () => w.close();
  },
  folder,
  store: { get: (k) => saved[k], set: (p) => { saved = { ...saved, ...p }; } },
  openUrl: () => {},
});
const text = process.argv[2] || "What's the time in Tokyo right now?";
instinct.ask(text, {
  onReply: (said, { at }) => console.log(`[${since()}] seen ${Date.now() - at} ms after Messages saved it: ${said}`),
  onFail: () => console.log(`[${since()}] Messages could not deliver it`),
}).then((r) => {
  console.log(`[${since()}] send: ${JSON.stringify(r)} to ${saved.instinctHandle || '(known number)'}`);
  if (!r.ok || !r.reading) process.exit(r.ok ? 0 : 1);
  setTimeout(() => {
    instinct.stop();
    process.exit(0);
  }, Number(process.argv[3] || 120_000));
});
```

- [ ] **Step 5: Run the live check (sends one real message to Instinct)**

Run: `node tools/try-instinct.js "What's the time in Tokyo right now?" 90000`

Expected:
- `send: {"ok":true,"reading":true} to +16283048827` in under 1 s. The first run may wait on macOS's Automation question; the person clicks OK.
- Then one or more `seen N ms after Messages saved it: …` lines, with N under 200 for most.

If `send` fails with `instinct_send`, the AppleScript route needs changing. Try `send (item 2 of argv) to chat id "any;-;" & (item 1 of argv)` in `SEND_SCRIPT`, adjust the `sendArgs` test, and re-run.

- [ ] **Step 6: Commit**

```bash
git add src/main/store.js src/main/main.js tools/try-instinct.js
git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "feat(instinct): ask Instinct in the Mac app, and a script to try it live"
```

---

### Task 6: Try it in the running app, then open the PR

**Files:** none new (fixes only if the live run finds a problem).

- [ ] **Step 1: Launch the dev app from this worktree**

```bash
npx electron . --remote-debugging-port=9334
```

- [ ] **Step 2: Ask Instinct by typing in the panel, then by voice**

- **Typed:** type "ask Instinct what's the weather in Delhi today" in the panel.
  - Expect "✅ Sent to Instinct" at once.
  - Then "Instinct: …" items as answers land.
- **Spoken:** "Hey Buddy, ask Instinct to remind me to call Mom at 6".
  - Expect "Sent to Instinct" spoken.
  - Then "Instinct says: …" spoken for each answer.
- **Without Full Disk Access** for the dev Electron:
  - Expect the red line with "Allow in System Settings", and the button opens Full Disk Access.
  - After the person allows it and restarts the app, the answers are read.

- [ ] **Step 3: Full suite, push, PR (plain commit and PR text)**

```bash
npm test
git push -u origin instinct
gh pr create --base master --head instinct --title "Ask Instinct from Buddy on the Mac" --body "$(cat <<'EOF'
## What this PR does
"Ask Instinct to …" sends the request to Instinct in Messages at once (no AI, nothing moves on screen), and every answer Instinct sends back shows in Buddy's chat and is read out as soon as it lands.

## Changes
- shared/instinct-parse.js: the words ("ask / tell / message Instinct …", "Instinct, …", Hinglish "Instinct se pucho …").
- src/main/instinct-messages.js: reads only Instinct's chat from Messages' database, read-only.
- src/main/instinct.js: sends with Messages' AppleScript, watches the Messages folder for answers (1 s check as backup), stops 10 minutes after Instinct's last message.
- actions.js + panel: the route before instant commands and the AI, answers as chat items, bubble when hidden, voice when asked by voice, "Allow in System Settings" for Automation / Full Disk Access.
- tools/try-instinct.js: sends one real message and prints answers with timings.

## Why
The owner uses Instinct in Messages and wants to reach it hands-free through Buddy, fast.

## Notes
- Mac only for now; Windows, iPhone and Android are unchanged. Android is next.
- Needs Full Disk Access (to read the answers) and the okay to control Messages (asked by macOS on the first send).
- Only Instinct's chat is read; nothing is kept but its handle, and nothing goes to Buddy's server.
EOF
)"
```

---

## Self-review

1. **Spec coverage:**

   | Requirement | Covered by |
   |---|---|
   | Instant command | Task 1 |
   | Send fast with nothing moving on screen | Task 3 `sendArgs` / `ask` |
   | Read answers fast | Task 3 watch + check, Task 2 SQL |
   | Show and speak answers | Task 4 `instinctSaid` |
   | Bubble when hidden | Task 4 |
   | Typed requests are not spoken | Task 4 test |
   | Permissions guidance | Task 3 `openPrivacy` + Task 4 button |
   | Privacy (one chat only, only the handle saved) | Task 2 SQL + Task 5 store |
   | Speed measured live | Task 5 script |
   | Mac only | Task 4 null-instinct test, Task 5 `darwin` check |
   | PR with plain text and no tool lines | Task 6 |
   | Android | Out of scope by design; its own plan |

2. **Placeholders:** none. Every code step has full code.

3. **Names, consistent across tasks:**
   - `parseInstinct`;
   - `findHandle` / `lastRowid` / `messagesAfter` / `messageText` / `bodyText` / `spokenReply` / `KNOWN_HANDLE` / `FILE_LINE`;
   - `createInstinct` → `ask` / `stop` / `watching` / `openPrivacy`;
   - `sendArgs`, `WATCH_MS`, `CHECK_MS`, `KICK_MS`;
   - codes `instinct_no_chat` / `instinct_automation` / `instinct_send` / `instinct_disk` / `instinct_not_sent`;
   - button `allow-instinct`;
   - store key `instinctHandle`.

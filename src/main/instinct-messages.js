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

// Instinct's hello: "I'm Instinct" as words, in that case, and not "I'm Instinct's ..." (GLOB in SQL only narrows the rows)
const HELLO = /\bI['’]m Instinct(?![\w'’])/;

/** Instinct's known number, when that 1:1 chat (style 45) is here; else null. */
function knownHandle(db) {
  const known = db.prepare('SELECT chat_identifier AS handle FROM chat WHERE style = 45 AND chat_identifier = ? LIMIT 1').get(KNOWN_HANDLE);
  return known?.handle ? String(known.handle) : null;
}

/** The oldest 1:1 chat whose FIRST message from them says "I'm Instinct": what a friend says later in their chat never counts. Else null. */
function helloHandle(db) {
  const firsts = db.prepare(`
    SELECT c.chat_identifier AS handle, m.text AS text FROM chat c
    JOIN message m ON m.ROWID = (
      SELECT MIN(f.ROWID) FROM chat_message_join j JOIN message f ON f.ROWID = j.message_id
      WHERE j.chat_id = c.ROWID AND f.is_from_me = 0 AND f.associated_message_type = 0 AND f.item_type = 0)
    WHERE c.style = 45 AND (m.text GLOB ? OR m.text GLOB ?)
    ORDER BY m.ROWID`).all("*I'm Instinct*", '*I’m Instinct*');
  const hello = firsts.find((r) => typeof r.text === 'string' && HELLO.test(r.text));
  return hello?.handle ? String(hello.handle) : null;
}

/** Instinct's handle: its known number's chat if it is here, else the first-message chat, else null. */
function findHandle(db) {
  return knownHandle(db) || helloHandle(db);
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

/**
 * Where our own sent messages stand. Messages writes a sent row with error 0 and changes error, is_delivered and
 * is_sent on that same row later, so a failure shows up after the row was first read. One query for all the ids.
 */
function sentStatus(db, ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(', ');
  return db.prepare(`SELECT ROWID, error, is_delivered FROM message WHERE ROWID IN (${marks})`)
    .all(...ids).map((r) => ({ id: Number(r.ROWID), error: Number(r.error || 0), delivered: Number(r.is_delivered || 0) !== 0 }));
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
  } else if (len >= 0x80) {
    return ''; // not a length
  }
  if (i + len > b.length) return '';
  return b.subarray(i, i + len).toString('utf8');
}

// a link: from "http(s)://" to the next space (linear: no nested quantifiers). The end of the sentence is trimmed after.
const URL_RE = /\bhttps?:\/\/\S+/gi;

/**
 * "a link" for a URL found by URL_RE, with what ended the sentence or quoted it ( . , ! ? " ' > ) ] ) put back after it.
 * A ")" or "]" that closes a "(" or "[" of the URL stays in it.
 */
function linkWord(url) {
  const open = { ')': 0, ']': 0 };
  const shut = { ')': 0, ']': 0 };
  for (let i = 0; i < url.length; i++) {
    const ch = url[i];
    if (ch === '(') open[')']++;
    else if (ch === '[') open[']']++;
    else if (ch === ')' || ch === ']') shut[ch]++;
  }
  let end = url.length;
  while (end > 0 && '.,!?)]"\'>'.includes(url[end - 1])) {
    const ch = url[end - 1];
    if (ch === ')' || ch === ']') {
      if (shut[ch] <= open[ch]) break;
      shut[ch]--;
    }
    end--;
  }
  return `a link${url.slice(end)}`;
}

/** An answer as Buddy says it: links as "a link", no markdown stars or backticks, and a long one cut at a sentence. */
function spokenReply(text) {
  const s = String(text || '').replace(URL_RE, linkWord).replace(/[*`]+/g, '').replace(/\s+/g, ' ').trim();
  if (s.length <= SPOKEN_MAX) return s;
  const cut = s.slice(0, SPOKEN_MAX);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '));
  const head = end > 100 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
  return `${head} The rest is in the chat.`;
}

// Instinct's first words of a request still being worked on ("On it.", "Drafting one email per company now…", "Let me
// check"), as against its answer. Only the start of the text is looked at, and every alternative ends at a word boundary
// ("On iteration 3" is not "on it"). A progress word ("looking", "booking", …) does not count when what follows is the
// result ("Looking good", "Booking confirmed", "Working hours", "Checking complete"): that is an answer.
const WORD_END = '(?![A-Za-z])';
const PROGRESS = '(?:looking|checking|working|drafting|pulling|searching|finding|booking)';
const RESULT_WORD = '(?:confirmed|good|great|fine|hours?|done|complete|completed|finished|ready|sent|booked|successful)';
const PROGRESS_NOTE = `(?!\\s+${RESULT_WORD}${WORD_END})`;
const UNDER_WAY = new RegExp(`^(?:(on it|got it|sure thing)${WORD_END}|working on it${WORD_END}|give me${WORD_END}`
  + `|one (?:sec|second|moment|min(?:ute)?)${WORD_END}|let me${WORD_END}|i['’]?ll${WORD_END}|i will${WORD_END}`
  + `|i['’]?m (?:on${WORD_END}|(?:${PROGRESS}|getting)${WORD_END}${PROGRESS_NOTE})|${PROGRESS}${WORD_END}${PROGRESS_NOTE}`
  + `|hang on${WORD_END}|hold on${WORD_END})`, 'i');
const COMPLETION = /\b(?:done|booked|sent|added|here|confirmed|finished|complete|completed|ready)\b/i; // "Got it, booked." is the answer
const NOTE_MAX = 160; // a progress note is short: a longer message is the answer

/** Whether Instinct's message says it is still on the request (an acknowledgement or a progress note) and is not the answer. */
function looksUnderWay(text) {
  if (typeof text !== 'string') return false;
  const start = text.trimStart();
  if (start.length > NOTE_MAX || /let me know/i.test(start)) return false;
  const found = UNDER_WAY.exec(start);
  if (!found) return false;
  return !(found[1] && COMPLETION.test(start.slice(found[0].length))); // "on it" / "got it" / "sure thing" followed by the result
}

module.exports = { looksUnderWay, findHandle, knownHandle, helloHandle, lastRowid, messagesAfter, sentStatus, messageText, bodyText, spokenReply, KNOWN_HANDLE, FILE_LINE };

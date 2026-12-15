'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createMail, mailUrl, isBrowser, MAX_URL } = require('../src/main/mail');

test('isBrowser recognizes browsers case-insensitively and treats an empty handler as a browser', () => {
  for (const name of [
    '', '   ', null, undefined, 'Google Chrome', 'chromium', 'Safari', 'Firefox', 'Arc', 'Brave Browser',
    'Microsoft Edge', 'Opera', 'Vivaldi',
  ]) {
    assert.strictEqual(isBrowser(name), true, String(name));
  }
  for (const name of ['Mail', 'Apple Mail', 'Microsoft Outlook', 'Spark', 'Mimestream', 'Thunderbird']) {
    assert.strictEqual(isBrowser(name), false, name);
  }
});

test('mailUrl builds Gmail compose URL for a browser and mailto: for a mail app', () => {
  assert.strictEqual(
    mailUrl({ to: 'rahul@example.com', subject: 'Late tomorrow', text: 'Hi Rahul,\n\nI will be late.' }, true),
    'https://mail.google.com/mail/?view=cm&fs=1&to=rahul%40example.com&su=Late%20tomorrow&body=Hi%20Rahul%2C%0A%0AI%20will%20be%20late.',
  );
  assert.strictEqual(
    mailUrl({ to: 'rahul@example.com', subject: 'Late tomorrow', text: 'Hi Rahul,\n\nI will be late.' }, false),
    'mailto:rahul%40example.com?subject=Late%20tomorrow&body=Hi%20Rahul%2C%0D%0A%0D%0AI%20will%20be%20late.',
  );
});

test('mailUrl encodes &, ?, #, spaces, newlines, and Hindi text, and omits empty fields', () => {
  const tricky = { to: 'x@y.com', subject: 'Q&A? #1', text: 'Line 1 & 2?\n#tag\nकल छुट्टी चाहिए' };
  const gmail = mailUrl(tricky, true);
  assert.strictEqual(
    gmail,
    `https://mail.google.com/mail/?view=cm&fs=1&to=x%40y.com&su=${encodeURIComponent('Q&A? #1')}&body=${encodeURIComponent(tricky.text)}`,
  );
  const mailto = mailUrl(tricky, false);
  assert.strictEqual(
    mailto,
    `mailto:x%40y.com?subject=${encodeURIComponent('Q&A? #1')}&body=${encodeURIComponent('Line 1 & 2?\r\n#tag\r\nकल छुट्टी चाहिए')}`,
  );

  assert.strictEqual(mailUrl({ to: '', subject: '', text: 'Hello' }, true), 'https://mail.google.com/mail/?view=cm&fs=1&body=Hello');
  assert.strictEqual(mailUrl({ to: '', subject: 'Hi', text: '' }, true), 'https://mail.google.com/mail/?view=cm&fs=1&su=Hi');
  assert.strictEqual(mailUrl({ to: '', subject: '', text: '' }, true), 'https://mail.google.com/mail/?view=cm&fs=1');
  assert.strictEqual(mailUrl({ to: '', subject: '', text: 'Hello' }, false), 'mailto:?body=Hello');
  assert.strictEqual(mailUrl({ to: 'x@y.com', subject: '', text: '' }, false), 'mailto:x%40y.com');
  assert.strictEqual(mailUrl({ to: '', subject: '', text: '' }, false), 'mailto:');
});

test('createMail opens Gmail for a browser or empty handler, and mailto: for Mail', async () => {
  const opened = [];
  const draft = { to: 'rahul@example.com', subject: 'Hi', text: 'Line 1\nLine 2' };

  for (const handlerName of ['Google Chrome', '']) {
    const mail = createMail({ openUrl: async (u) => opened.push(u), handler: () => handlerName });
    assert.deepStrictEqual(await mail.start(draft), { ok: true, bodyLeftOut: false });
    assert.ok(opened.at(-1).startsWith('https://mail.google.com/mail/?view=cm&fs=1&'), handlerName);
  }

  const appleMail = createMail({ openUrl: async (u) => opened.push(u), handler: () => 'Mail' });
  assert.deepStrictEqual(await appleMail.start(draft), { ok: true, bodyLeftOut: false });
  assert.ok(opened.at(-1).startsWith('mailto:rahul%40example.com?subject=Hi&body=Line%201%0D%0ALine%202'));
});

test('createMail leaves out the body when the URL exceeds 6000 characters', async () => {
  const opened = [];
  const mail = createMail({ openUrl: async (u) => opened.push(u), handler: () => 'Safari' });
  const longText = 'a '.repeat(3500);
  const res = await mail.start({ to: 'rahul@example.com', subject: 'Long', text: longText });
  assert.deepStrictEqual(res, { ok: true, bodyLeftOut: true });
  assert.strictEqual(opened[0], 'https://mail.google.com/mail/?view=cm&fs=1&to=rahul%40example.com&su=Long');
  assert.ok(opened[0].length <= MAX_URL);
});

test('createMail resolves { ok: false } and never throws when openUrl rejects', async () => {
  const mail = createMail({ openUrl: async () => { throw new Error('cannot open'); }, handler: () => 'Mail' });
  const res = await mail.start({ to: 'rahul@example.com', subject: 'Hi', text: 'Hello' });
  assert.deepStrictEqual(res, { ok: false });
});

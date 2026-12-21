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

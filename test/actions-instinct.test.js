'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { setup, settle, entries, chatOf, lastItem, reply } = require('./helpers/actions-setup');

/** instinct.js as actions.js uses it: ask() answers `result`; the test plays Instinct's answers with reply(). */
function fakeInstinct(log, result = { ok: true, reading: true }) {
  let listener = null;
  return {
    async ask(text, handlers) {
      log.push(['instinctAsk', text]);
      listener = handlers;
      return typeof result === 'function' ? result() : result;
    },
    openPrivacy: (code) => log.push(['openPrivacy', code]),
    reply: (text) => listener.onReply(text, { at: 0 }),
    fail: (code) => listener.onFail(code),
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
  assert.ok(entries(s.log, 'speech').some((e) => e[1] === 'Instinct: Want me to book it?'));
  assert.deepStrictEqual(entries(s.log, 'bubble'), [], 'the short bubble is not used for Instinct any more');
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
  instinct.fail('instinct_not_sent');
  assert.deepStrictEqual(lastItem(s), { id: 3, type: 'error', text: "Messages couldn't deliver that to Instinct.", code: 'instinct_not_sent', buttons: [] });
});

test('without an instinct (Windows), the words go to the AI as before', async () => {
  const s = setup();
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.strictEqual(asked(s.log).length, 1);
});

// ---- fix wave 2, part C ----

test('C1: the answer to "What should I ask Instinct?" goes to Instinct, spoken', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { requests: ['book a table for 2'] } });
  await s.actions.voice('ask instinct');
  await settle();
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table for 2']]);
  assert.deepStrictEqual(asked(s.log), []);
});

test('C1: typed "ask instinct", then a typed answer, goes to Instinct; and only that one message', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('ask instinct');
  await s.actions.send('book a table');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
  await s.actions.send('what is two plus two');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']], 'the next message is the AI\'s again');
  assert.strictEqual(asked(s.log).length, 1);
});

test('C1: the next message after "ask instinct" is Instinct\'s even if it would be an instant command', async () => {
  const log = [];
  const quick = { try: (t) => { log.push(['quickTry', t]); return null; }, forget: () => log.push(['forget']), isUndo: () => false };
  const s = setup({ instinct: fakeInstinct(log), quick });
  await s.actions.open();
  await s.actions.send('ask instinct');
  await s.actions.send('open youtube'); // the flag means "the next message": this is accepted
  assert.deepStrictEqual(log.filter((e) => e[0] === 'instinctAsk'), [['instinctAsk', 'Open youtube']]);
  assert.ok(!log.some((e) => e[0] === 'quickTry'));
});

test('C1: the flag is for one message: a later bare "ask instinct" asks again, and the next is sent again', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('ask instinct');
  await s.actions.send('call mom');
  assert.deepStrictEqual(log, [['instinctAsk', 'Call mom']]);
  await s.actions.send('ask instinct');
  assert.strictEqual(lastItem(s).text, 'What should I ask Instinct?');
  await s.actions.send('call dad');
  assert.deepStrictEqual(log.at(-1), ['instinctAsk', 'Call dad']);
});

test('C2: heard with no wake word, Instinct is asked aloud first; a yes sends', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { answers: ['yes'] } });
  await s.actions.voice('ask instinct to book a table', { follow: true });
  await settle();
  assert.ok(entries(s.log, 'say').some((e) => e[1] === 'Send that to Instinct?'), 'asked aloud');
  assert.deepStrictEqual(entries(s.log, 'hear').map((e) => e[1]), ['do']);
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
});

test('C2: a no, or nothing heard, sends nothing and says "Okay, not sent."', async () => {
  for (const answers of [['no'], []]) {
    const log = [];
    const s = setup({ instinct: fakeInstinct(log), talk: { answers } });
    await s.actions.voice('ask instinct to book a table', { follow: true });
    await settle();
    assert.deepStrictEqual(log, []);
    assert.deepStrictEqual(chatOf(s).filter((i) => i.type === 'event').map((i) => i.text), ['Okay, not sent.']);
  }
});

test('C2: after "Hey Buddy" (a wake word) there is nothing to confirm', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.voice('ask instinct to book a table');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
  assert.deepStrictEqual(entries(s.log, 'hear'), []);
});

test('C3: Instinct\'s answer that lands while Buddy waits for the AI is not said as Buddy\'s own', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const s = setup({ instinct, talk: {}, ask: async () => { await held; const chat = reply({ kind: 'answer', text: 'Sunny and warm.' }); return { text: '', chat }; } });
  await s.actions.open();
  await s.actions.send('ask instinct to book a cab'); // typed
  const weather = s.actions.voice('what is the weather');
  await settle();
  instinct.reply('Cab booked for 5.');
  release();
  await weather;
  await settle();
  const said = entries(s.log, 'say').map((e) => e[1]);
  assert.ok(said.some((l) => l.includes('Sunny and warm')), said.join(' | '));
  assert.ok(!said.some((l) => l.includes('Instinct')), `Instinct's words are not Buddy's: ${said.join(' | ')}`);
  assert.ok(chatOf(s).some((i) => i.say === 'Instinct:'), 'but it is in the chat');
});

test('C3: Instinct\'s not-sent line is not re-spoken either', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const s = setup({ instinct, talk: {}, ask: async () => { await held; return { text: '', chat: reply({ kind: 'answer', text: 'Sunny.' }) }; } });
  await s.actions.open();
  await s.actions.send('ask instinct to book a cab');
  const weather = s.actions.voice('what is the weather');
  await settle();
  instinct.fail('instinct_not_sent');
  release();
  await weather;
  await settle();
  assert.ok(!entries(s.log, 'say').some((e) => e[1].includes("couldn't deliver")));
});

test('C4: hushing stops the voice and the answers queued behind it', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: { holdSay: 2 } }); // the "Sent" line is said first, then Instinct's first answer waits
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  s.talkBack.releaseSay();
  instinct.reply('First answer.');
  instinct.reply('Second answer.');
  await settle();
  assert.deepStrictEqual(entries(s.log, 'say').map((e) => e[1]).filter((l) => l.startsWith('Instinct')), ['Instinct says: First answer.']);
  const before = entries(s.log, 'stop').length;
  s.actions.hushVoice();
  assert.strictEqual(entries(s.log, 'stop').length, before + 1, 'the voice was stopped');
  s.talkBack.releaseSay();
  await settle();
  assert.deepStrictEqual(entries(s.log, 'say').map((e) => e[1]).filter((l) => l.startsWith('Instinct')), ['Instinct says: First answer.'], 'the second is never said');
  instinct.reply('Third answer.');
  await settle();
  assert.ok(entries(s.log, 'say').some((e) => e[1] === 'Instinct says: Third answer.'), 'a later answer is said again');
});

test('C4: hushing with nothing of Instinct\'s being said does not stop the voice for it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  const before = entries(s.log, 'stop').length;
  s.actions.hushVoice();
  assert.strictEqual(entries(s.log, 'stop').length, before);
});

test('C5: with the panel hidden, a spoken answer is in the speech bubble while said, then it is done', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: { holdSay: 2 } }); // the "Sent" line is said first, then the answer waits
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  s.talkBack.releaseSay();
  await settle();
  s.blur();
  const mark = s.log.length;
  instinct.reply('Found 3 flights.');
  await settle();
  const after = () => s.log.slice(mark).map((e) => e[0]).filter((k) => ['speech', 'say', 'speechDone', 'bubble'].includes(k));
  assert.deepStrictEqual(after(), ['speech', 'say'], 'shown, being said, not done yet');
  assert.deepStrictEqual(entries(s.log, 'speech').at(-1), ['speech', 'Instinct: Found 3 flights.']);
  s.talkBack.releaseSay();
  await settle();
  assert.deepStrictEqual(after(), ['speech', 'say', 'speechDone']);
});

test('C5: a typed request with the panel hidden: the speech bubble, done at once', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct what is on my calendar');
  s.blur();
  const mark = s.log.length;
  instinct.reply('Lunch with Priya at 1.');
  await settle();
  assert.deepStrictEqual(s.log.slice(mark).filter((e) => ['speech', 'speechDone', 'bubble'].includes(e[0])), [['speech', 'Instinct: Lunch with Priya at 1.'], ['speechDone']]);
});

test('C5: a failure shows in the speech bubble too, and a running job gets its bubble back', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  let running = false;
  const agent = { running: () => running, reassert: () => log.push(['reassert']), reply: () => false, stop: () => {}, start: async () => ({ end: 'done', line: 'Done.', steps: [] }) };
  const s = setup({ instinct, agent });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  s.blur();
  running = true;
  const mark = s.log.length;
  instinct.fail('instinct_not_sent');
  await settle();
  assert.deepStrictEqual(s.log.slice(mark).filter((e) => ['speech', 'speechDone'].includes(e[0])), [['speech', "Messages couldn't deliver that to Instinct."], ['speechDone']]);
  assert.deepStrictEqual(log.at(-1), ['reassert']);
});

test('C5: with the panel showing, nothing goes to the speech bubble', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.reply('Done.');
  assert.deepStrictEqual(entries(s.log, 'speech'), []);
  assert.deepStrictEqual(entries(s.log, 'speechDone'), []);
});

test('C6: the request and Instinct\'s answers never go to the AI as history', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to pay my credit card bill');
  instinct.reply('Paid 12,000 rupees from HDFC.');
  await s.actions.send('what is the weather');
  const [, , given] = asked(s.log)[0];
  assert.deepStrictEqual(given.history, []);
  assert.ok(!JSON.stringify(given).includes('credit card'), 'nothing of the request');
  assert.ok(!JSON.stringify(given).includes('HDFC'), 'nothing of the answer');
  await s.actions.send('and tomorrow?');
  const [, , second] = asked(s.log)[1];
  assert.deepStrictEqual(second.history.map((m) => m.text), ['what is the weather', 'An answer.']);
  assert.ok(!JSON.stringify(chatOf(s)).includes('"instinct"'), 'the page is not told which items are Instinct\'s');
});

test('C7: the selection goes with one request, not the next', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), replies: { captureSelection: { text: 'Flight AI 101, 7 AM' } } });
  await s.actions.open();
  assert.strictEqual(s.actions.state().selection, 'Flight AI 101, 7 AM');
  await s.actions.send('ask instinct to book this');
  assert.strictEqual(s.actions.state().selection, '', 'the chip is gone');
  assert.ok(entries(s.log, 'state').at(-1)[1].selection === '', 'the page was told');
  await s.actions.send('ask instinct to also book a cab');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book this\n\n"Flight AI 101, 7 AM"'], ['instinctAsk', 'Also book a cab']]);
});

test('C7: a selection made again while the send was on its way is kept', async () => {
  const log = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const instinct = fakeInstinct(log, async () => { await held; return { ok: true, reading: true }; });
  const s = setup({ instinct, replies: { captureSelection: { text: 'old' } } });
  await s.actions.open();
  const sending = s.actions.send('ask instinct to book this');
  await settle();
  const state = s.actions.state();
  assert.strictEqual(state.selection, 'old');
  release();
  await sending;
  assert.strictEqual(s.actions.state().selection, '');
});

test('C8: nothing at all while Buddy is off', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  let on = true;
  const s = setup({ instinct, talk: {}, powerOn: () => on });
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  s.blur();
  on = false;
  const items = chatOf(s).length;
  const mark = s.log.length;
  instinct.reply('Found 3 flights.');
  instinct.fail('instinct_not_sent');
  await settle();
  assert.strictEqual(chatOf(s).length, items);
  assert.deepStrictEqual(s.log.slice(mark), [], 'nothing said, shown or pushed');
});

test('C9: a later failure shows the line for its code: Automation gets the Allow button', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_automation');
  const item = lastItem(s);
  assert.deepStrictEqual(item, { id: 3, type: 'error', text: 'Buddy needs your okay to use Messages. Allow Buddy under Automation, then ask me again.', code: 'instinct_automation', buttons: ['allow-instinct'] });
  await s.actions.act(item.id, 'allow-instinct');
  assert.deepStrictEqual(log.at(-1), ['openPrivacy', 'instinct_automation']);
  instinct.fail('instinct_send');
  assert.strictEqual(lastItem(s).text, "Messages couldn't send it to Instinct. Check that Messages is signed in.");
  assert.deepStrictEqual(lastItem(s).buttons, []);
});

test('C9: a code that is not an Instinct error is the send line', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  for (const code of ['what', 'sent', 'toString', undefined, 7]) {
    instinct.fail(code);
    assert.strictEqual(lastItem(s).code, 'instinct_send', String(code));
    assert.strictEqual(lastItem(s).text, "Messages couldn't send it to Instinct. Check that Messages is signed in.");
  }
});

test('C9: a chat replaced while the send was on its way gets no "Sent" line', async () => {
  const log = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const instinct = fakeInstinct(log, async () => { await held; return { ok: true, reading: true }; });
  const s = setup({ instinct });
  await s.actions.open();
  const sending = s.actions.send('ask instinct to book a table');
  await settle();
  await s.actions.dismiss();
  release();
  await sending;
  await settle();
  assert.deepStrictEqual(chatOf(s), []);
});

test('C9: "again" cannot repeat an older instant command after a request to Instinct', async () => {
  const log = [];
  const quick = { try: () => null, forget: () => log.push(['forget']), isUndo: () => false };
  const s = setup({ instinct: fakeInstinct(log), quick });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.deepStrictEqual(log.filter((e) => e[0] === 'forget'), [['forget']]);
});

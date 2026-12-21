'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { setup, settle, entries, chatOf, lastItem, reply, fakeAgent } = require('./helpers/actions-setup');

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
    mine: (text) => listener.onMine(text, { at: 0 }), // what the person sent Instinct from elsewhere (their phone)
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
    { id: 3, type: 'instinct', from: 'instinct', text: 'No problem, I told them.', buttons: ['copy'] },
    { id: 4, type: 'instinct', from: 'instinct', text: 'They will hold the table till 8:30.', buttons: ['copy'] },
  ]);
  assert.deepStrictEqual(chat[0], { id: 1, type: 'instinct', from: 'you', text: 'I am late', buttons: [] }, 'with the question it answers, once');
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

test('sent but not readable: the text is no longer waiting for a row that will never be seen', async () => {
  const log = [];
  const instinct = fakeInstinct(log, { ok: true, reading: false });
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.mine('Book a table'); // a row for the same words later is the person's own, from elsewhere
  const mine = chatOf(s).filter((i) => i.type === 'instinct' && i.from === 'you');
  assert.strictEqual(mine.length, 2, 'not taken for Buddy\'s own send');
});

test('Messages could not deliver it: a red line in the chat', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_not_sent');
  const chat = chatOf(s);
  assert.deepStrictEqual(chat.at(-1), { id: 3, type: 'error', text: "Messages couldn't deliver that to Instinct.", code: 'instinct_not_sent', buttons: [] }, 'a new red line');
  assert.strictEqual(chat.at(-2).text, '✅ Sent to Instinct', 'the Sent line stays: the row check can belong to an earlier ask');
});

test('without an instinct (Windows), the words go to the AI as before', async () => {
  const s = setup();
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.strictEqual(asked(s.log).length, 1);
});

test('the answer to "What should I ask Instinct?" goes to Instinct, spoken', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { requests: ['book a table for 2'] } });
  await s.actions.voice('ask instinct');
  await settle();
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table for 2']]);
  assert.deepStrictEqual(asked(s.log), []);
});

test('typed "ask instinct", then a typed answer, goes to Instinct; and only that one message', async () => {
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

test('the next message after "ask instinct" is Instinct\'s even if it would be an instant command', async () => {
  const log = [];
  const quick = { try: (t) => { log.push(['quickTry', t]); return null; }, forget: () => log.push(['forget']), isUndo: () => false };
  const s = setup({ instinct: fakeInstinct(log), quick });
  await s.actions.open();
  await s.actions.send('ask instinct');
  await s.actions.send('open youtube'); // the flag means "the next message": this is accepted
  assert.deepStrictEqual(log.filter((e) => e[0] === 'instinctAsk'), [['instinctAsk', 'Open youtube']]);
  assert.ok(!log.some((e) => e[0] === 'quickTry'));
});

test('the flag is for one message: a later bare "ask instinct" asks again, and the next is sent again', async () => {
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

test('heard with no wake word, Instinct is asked aloud first; a yes sends', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { answers: ['yes'] } });
  await s.actions.voice('ask instinct to book a table', { follow: true });
  await settle();
  assert.ok(entries(s.log, 'say').some((e) => e[1] === 'Send that to Instinct?'), 'asked aloud');
  assert.deepStrictEqual(entries(s.log, 'hear').map((e) => e[1]), ['send'], 'a yes to "send" counts');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
});

test('a no, or nothing heard, sends nothing and says "Okay." once', async () => {
  for (const answers of [['no'], []]) {
    const log = [];
    const s = setup({ instinct: fakeInstinct(log), talk: { answers } });
    await s.actions.voice('ask instinct to book a table', { follow: true });
    await settle();
    assert.deepStrictEqual(log, []);
    assert.deepStrictEqual(chatOf(s).filter((i) => i.type === 'event').map((i) => i.text), [], 'no second "Okay, not sent."');
    assert.deepStrictEqual(chatOf(s).filter((i) => i.say === 'Okay.').length, 1, 'only the "Okay." that sureAloud adds');
  }
});

test('after "Hey Buddy" (a wake word) there is nothing to confirm', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.voice('ask instinct to book a table');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
  assert.deepStrictEqual(entries(s.log, 'hear'), []);
});

test('Instinct\'s answer that lands while Buddy waits for the AI is not said as Buddy\'s own', async () => {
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
  assert.ok(chatOf(s).some((i) => i.type === 'instinct' && i.from === 'instinct'), 'but it is in the chat');
});

test('Instinct\'s not-sent line is not re-spoken either', async () => {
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

test('hushing stops the voice and the answers queued behind it', async () => {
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

test('hushing with nothing of Instinct\'s being said does not stop the voice for it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  const before = entries(s.log, 'stop').length;
  s.actions.hushVoice();
  assert.strictEqual(entries(s.log, 'stop').length, before);
});

test('with the panel hidden, a spoken answer is in the speech bubble while said, then it is done', async () => {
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

test('a typed request with the panel hidden: the speech bubble, done at once', async () => {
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

test('a failure shows in the speech bubble too, and a running job gets its bubble back', async () => {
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

test('with the panel showing, nothing goes to the speech bubble', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.reply('Done.');
  assert.deepStrictEqual(entries(s.log, 'speech'), []);
  assert.deepStrictEqual(entries(s.log, 'speechDone'), []);
});

test('the request and Instinct\'s answers never go to the AI as history', async () => {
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
  assert.ok(!JSON.stringify(chatOf(s)).includes('"instinct":true'), 'the page is not told which items are Instinct\'s by a flag');
  assert.ok(!JSON.stringify(chatOf(s)).includes('"said"'));
});

test('the selection goes with one request, not the next', async () => {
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

test('a selection made again while the send was on its way is kept', async () => {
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

test('nothing at all while Buddy is off', async () => {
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

test('a later failure shows the line for its code: Automation gets the Allow button', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_automation');
  const item = lastItem(s);
  assert.deepStrictEqual(item, { id: 2, type: 'error', text: 'Buddy needs your okay to use Messages. Allow Buddy under Automation, then ask me again.', code: 'instinct_automation', buttons: ['allow-instinct'] });
  await s.actions.act(item.id, 'allow-instinct');
  assert.deepStrictEqual(log.at(-1), ['openPrivacy', 'instinct_automation']);
  instinct.fail('instinct_send');
  assert.strictEqual(lastItem(s).text, "Messages couldn't send it to Instinct. Check that Messages is signed in.");
  assert.deepStrictEqual(lastItem(s).buttons, []);
});

test('a code that is not an Instinct error is the send line', async () => {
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

test('a chat replaced while the send was on its way gets no "Sent" line', async () => {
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

test('"again" cannot repeat an older instant command after a request to Instinct', async () => {
  const log = [];
  const quick = { try: () => null, forget: () => log.push(['forget']), isUndo: () => false };
  const s = setup({ instinct: fakeInstinct(log), quick });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.deepStrictEqual(log.filter((e) => e[0] === 'forget'), [['forget']]);
});

test('heard with no wake word, "send it", "yes send it", "haan bhej do" and "bhej do" are a yes', async () => {
  for (const words of ['send it', 'yes send it', 'haan bhej do', 'bhej do', 'yes']) {
    const log = [];
    const s = setup({ instinct: fakeInstinct(log), talk: { heardText: [words] } });
    await s.actions.voice('ask instinct to book a table', { follow: true });
    await settle();
    assert.deepStrictEqual(entries(s.log, 'hear'), [['hear', 'send']], words);
    assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']], words);
  }
});

test('"no", "mat bhejo", "no, don\'t" and a wrong word are a no', async () => {
  for (const words of ['no', 'mat bhejo', "no, don't", 'later', '']) {
    const log = [];
    const s = setup({ instinct: fakeInstinct(log), talk: { heardText: [words] } });
    await s.actions.voice('ask instinct to book a table', { follow: true });
    await settle();
    assert.deepStrictEqual(log, [], JSON.stringify(words));
  }
});

test('the other questions keep their verb: the screen question still hears "do"', async () => {
  const s = setup({ talk: { heardText: ['yes'] }, answers: [reply({ kind: 'screen' })], replies: {} });
  await s.actions.voice('what is on my screen', { follow: true });
  await settle();
  assert.deepStrictEqual(entries(s.log, 'hear').map((e) => e[1]).slice(0, 1), ['do']);
});

test('a spoken "ask instinct" the person never answered does not catch a later, unrelated request', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { requests: [] }, answers: [reply({ kind: 'answer', text: 'Sunny.' })] });
  await s.actions.voice('ask instinct'); // the follow-up listen hears nothing
  await settle();
  await s.actions.voice('what is the weather'); // a new request after the wake word
  await settle();
  assert.deepStrictEqual(log, []);
  assert.strictEqual(asked(s.log).length, 1);
});

test('a typed "ask instinct" does not catch a typed message three minutes later', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('ask instinct');
  s.wait(3 * 60_000);
  await s.actions.send('what is the weather');
  assert.deepStrictEqual(log, []);
  assert.strictEqual(asked(s.log).length, 1);
});

test('a typed "ask instinct" within two minutes does; a typed ask is not answered by a spoken message, nor the reverse', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.open();
  await s.actions.send('ask instinct');
  s.wait(60_000);
  await s.actions.send('book a table');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
  await s.actions.send('ask instinct');
  await s.actions.voice('what is the weather'); // spoken, not the typed follow-up
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
  await settle();
});

test('"ask instinct" heard with no wake word: the follow-up still needs a spoken yes (a yes sends, a no does not)', async () => {
  for (const [heard, sent] of [['send it', true], ['no', false]]) {
    const log = [];
    const s = setup({ instinct: fakeInstinct(log), talk: { requests: ['book a table'], heardText: [heard] } });
    await s.actions.voice('ask instinct', { follow: true });
    await settle();
    assert.ok(entries(s.log, 'say').some((e) => e[1] === 'Send that to Instinct?'), heard);
    assert.deepStrictEqual(entries(s.log, 'hear'), [['hear', 'send']]);
    assert.deepStrictEqual(log, sent ? [['instinctAsk', 'Book a table']] : [], heard);
  }
});

test('the answer to "What should I ask Instinct?" that is itself a request is sent as parsed', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('ask instinct');
  await s.actions.send('ask instinct to call mom');
  assert.deepStrictEqual(log, [['instinctAsk', 'Call mom']]);
});

test('the speech bubble shows each answer as it is said, not when it arrives', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: { holdSay: 2 } });
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  s.talkBack.releaseSay(); // the "Sent" line
  await settle();
  s.blur();
  const doneBefore = entries(s.log, 'speechDone').length;
  instinct.reply('First answer.');
  instinct.reply('Second answer.');
  await settle();
  const shown = () => entries(s.log, 'speech').map((e) => e[1]).filter((t) => t.startsWith('Instinct'));
  assert.deepStrictEqual(shown(), ['Instinct: First answer.'], 'the second waits for the first to be said');
  s.talkBack.releaseSay();
  await settle();
  assert.deepStrictEqual(shown(), ['Instinct: First answer.', 'Instinct: Second answer.']);
  assert.strictEqual(entries(s.log, 'speechDone').length - doneBefore, 2);
});

test('a send that fails takes the place of its own "Sent to Instinct" line', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_automation');
  const chat = chatOf(s);
  assert.ok(!chat.some((i) => i.text === '✅ Sent to Instinct'));
  assert.deepStrictEqual(chat.at(-1), { id: 2, type: 'error', text: 'Buddy needs your okay to use Messages. Allow Buddy under Automation, then ask me again.', code: 'instinct_automation', buttons: ['allow-instinct'] });
  assert.strictEqual(chat.length, 2);
});

test('a failure that arrives before the Sent line was added shows the red line only', async () => {
  let handlers = null;
  const instinct = { async ask(text, h) { handlers = h; h.onFail('instinct_send'); return { ok: true, reading: true }; }, openPrivacy: () => {} };
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.ok(handlers);
  const chat = chatOf(s);
  assert.ok(!chat.some((i) => i.text === '✅ Sent to Instinct'));
  assert.deepStrictEqual(chat.filter((i) => i.type === 'error').map((i) => i.code), ['instinct_send']);
});

test('when the Sent line is gone (a new chat), the failure is added as before', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  await s.actions.dismiss();
  await s.actions.open();
  instinct.fail('instinct_not_sent');
  assert.deepStrictEqual(chatOf(s).map((i) => i.code), ['instinct_not_sent']);
});

test('a failure from the row check never repaints another ask\'s Sent line', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  await s.actions.send('ask instinct to book a cab');
  instinct.fail('instinct_not_sent');
  const chat = chatOf(s);
  assert.deepStrictEqual(chat.filter((i) => i.text === '✅ Sent to Instinct').length, 2, 'both Sent lines are still there');
  assert.strictEqual(chat.at(-1).code, 'instinct_not_sent');
});

test('a send failure of this ask (Automation, send, timeout) takes the place of its Sent line', async () => {
  for (const code of ['instinct_automation', 'instinct_send', 'instinct_timeout']) {
    const log = [];
    const instinct = fakeInstinct(log);
    const s = setup({ instinct });
    await s.actions.open();
    await s.actions.send('ask instinct to book a table');
    instinct.fail(code);
    const chat = chatOf(s);
    assert.ok(!chat.some((i) => i.text === '✅ Sent to Instinct'), code);
    assert.strictEqual(chat.at(-1).code, code);
    assert.strictEqual(chat.length, 2, code);
  }
});

test('a timed-out send says Messages did not answer, with the Allow button for the Automation pane', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_timeout');
  const item = lastItem(s);
  assert.deepStrictEqual(item, {
    id: 2, type: 'error', code: 'instinct_timeout', buttons: ['allow-instinct'],
    text: "Messages didn't answer in time. If your Mac asked to let Buddy use Messages, allow it, then ask me again.",
  });
  await s.actions.act(item.id, 'allow-instinct');
  assert.deepStrictEqual(log.at(-1), ['openPrivacy', 'instinct_timeout']);
});

test('a timed-out send that ask() refuses at once is the same red line', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log, { ok: false, code: 'instinct_timeout' }) });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.strictEqual(lastItem(s).code, 'instinct_timeout');
  assert.deepStrictEqual(lastItem(s).buttons, ['allow-instinct']);
});

test('a hands-free request goes without the selection; typed in the open panel it goes with it', async () => {
  const replies = { captureSelection: { text: 'Flight AI 101, 7 AM' } };
  const quiet = [];
  const a = setup({ instinct: fakeInstinct(quiet), replies });
  await a.actions.voice('ask instinct to book this');
  assert.deepStrictEqual(quiet, [['instinctAsk', 'Book this']], 'no quote with a hidden panel');
  const typed = [];
  const b = setup({ instinct: fakeInstinct(typed), replies });
  await b.actions.open();
  await b.actions.send('ask instinct to book this');
  assert.deepStrictEqual(typed, [['instinctAsk', 'Book this\n\n"Flight AI 101, 7 AM"']]);
  const spokenOpen = [];
  const c = setup({ instinct: fakeInstinct(spokenOpen), replies, talk: {} });
  await c.actions.open();
  await c.actions.voice('ask instinct to book this');
  assert.deepStrictEqual(spokenOpen, [['instinctAsk', 'Book this\n\n"Flight AI 101, 7 AM"']], 'a spoken request with the panel showing is not hidden');
});

test("Instinct's answer that lands while the panel is closed is there when it is opened again", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct what is on my calendar');
  await s.actions.dismiss();
  assert.deepStrictEqual(chatOf(s), []);
  instinct.reply('Lunch with Priya at 1.');
  await s.actions.open();
  assert.strictEqual(s.actions.state().resumed, true);
  assert.ok(chatOf(s).some((i) => i.text === 'Lunch with Priya at 1.'), 'the answer shows');
});

test("a closed panel's Instinct answer is resumed whatever app is in front, for five minutes from when it landed", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct what is on my calendar');
  await s.actions.dismiss();
  s.wait(4 * 60_000);
  instinct.reply('Lunch with Priya at 1.');
  s.wait(4 * 60_000); // eight minutes since the panel closed, four since the answer
  await s.actions.open();
  assert.strictEqual(s.actions.state().resumed, true);
  await s.actions.dismiss();
  instinct.reply('And dinner at 8.');
  s.wait(6 * 60_000);
  await s.actions.open();
  assert.strictEqual(s.actions.state().resumed, false, 'too long ago');
  assert.deepStrictEqual(chatOf(s), []);
});

test('Allow in System Settings waits for the pane to open', async () => {
  const log = [];
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const instinct = { ...fakeInstinct(log), openPrivacy: (code) => { log.push(['openPrivacy', code]); return held.then(() => log.push(['opened'])); } };
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_automation');
  let done = false;
  const acting = s.actions.act(lastItem(s).id, 'allow-instinct').then(() => { done = true; });
  await settle();
  assert.strictEqual(done, false, 'still opening');
  release();
  await acting;
  assert.deepStrictEqual(log.at(-1), ['opened']);
});

// ---- the chat with Instinct, as a conversation ----

const instinctItems = (s) => chatOf(s).filter((i) => i.type === 'instinct');

test('a sent request becomes your message to Instinct, with the text that was sent', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), replies: { captureSelection: { text: 'Flight AI 101, 7 AM' } } });
  await s.actions.open();
  await s.actions.send('ask Instinct to book this');
  assert.deepStrictEqual(chatOf(s)[0], { id: 1, type: 'instinct', from: 'you', text: 'Book this\n\n"Flight AI 101, 7 AM"', buttons: [] });
  assert.strictEqual(chatOf(s)[1].text, '✅ Sent to Instinct', 'the Sent line stays between them');
});

test('a request that was refused stays as the person wrote it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log, { ok: false, code: 'instinct_automation' }) });
  await s.actions.open();
  await s.actions.send('ask Instinct to book a table');
  assert.deepStrictEqual(chatOf(s)[0], { id: 1, type: 'you', text: 'ask Instinct to book a table' });
  assert.strictEqual(chatOf(s)[1].code, 'instinct_automation');
});

test('the same item is changed in place: a spoken request says only "Sent to Instinct", not the whole chat', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.open();
  await s.actions.send('hello there');
  await s.actions.voice('ask instinct to find a flight to Goa');
  await settle();
  const said = entries(s.log, 'say').map((e) => e[1]);
  assert.deepStrictEqual(said, ['Sent to Instinct'], said.join(' | '));
});

test('a send that fails leaves your message to Instinct, and takes the place of the Sent line only', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_automation');
  const chat = chatOf(s);
  assert.deepStrictEqual(chat.map((i) => i.type), ['instinct', 'error']);
  assert.strictEqual(chat[0].from, 'you');
});

test("an answer in a chat opened since the question gets the question first, once", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct what is the weather in Delhi today');
  await s.actions.dismiss();
  await s.actions.open();
  assert.deepStrictEqual(chatOf(s), []);
  instinct.reply('Sunny, 24 degrees.');
  instinct.reply('Rain tomorrow.');
  assert.deepStrictEqual(chatOf(s), [
    { id: 1, type: 'instinct', from: 'you', text: 'What is the weather in Delhi today', buttons: [] },
    { id: 2, type: 'instinct', from: 'instinct', text: 'Sunny, 24 degrees.', buttons: ['copy'] },
    { id: 3, type: 'instinct', from: 'instinct', text: 'Rain tomorrow.', buttons: ['copy'] },
  ]);
});

test('an answer lands with nothing sent before it: no question is made up', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  await s.actions.dismiss();
  instinct.reply('Booked.');
  assert.deepStrictEqual(instinctItems(s).map((i) => i.from), ['you', 'instinct']);
});

test("a message the person sent Instinct from their phone shows as theirs, and is never said", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, talk: {} });
  await s.actions.voice('ask instinct to find a flight');
  await settle();
  const said = entries(s.log, 'say').length;
  const bubbled = entries(s.log, 'speech').length;
  instinct.mine('Also check the hotel prices');
  await settle();
  assert.deepStrictEqual(chatOf(s).at(-1), { id: 3, type: 'instinct', from: 'you', text: 'Also check the hotel prices', buttons: [] });
  assert.strictEqual(entries(s.log, 'say').length, said, 'not said');
  assert.strictEqual(entries(s.log, 'speech').length, bubbled, 'not in the speech bubble');
  instinct.reply('Prices are in.'); // its answer needs no second copy of the question
  assert.deepStrictEqual(instinctItems(s).map((i) => i.text), ['Find a flight', 'Also check the hotel prices', 'Prices are in.']);
});

test("the row of Buddy's own send is not shown twice", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.mine('Book a table');
  assert.deepStrictEqual(instinctItems(s).length, 1);
  instinct.mine('Book a table'); // the same words again: Buddy's send was seen, so this one is from the phone
  assert.deepStrictEqual(instinctItems(s).map((i) => i.text), ['Book a table', 'Book a table']);
});

test('two quick sends, both rows back in one read: neither is shown twice', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  await s.actions.send('ask instinct to book a cab');
  instinct.mine('Book a table');
  instinct.mine('Book a cab');
  assert.deepStrictEqual(instinctItems(s).map((i) => i.text), ['Book a table', 'Book a cab']);
  instinct.mine('Book a cab'); // a third, from the phone, is shown
  assert.strictEqual(instinctItems(s).length, 3);
});

test("a row is Buddy's own when its words match with the whitespace collapsed, a selection's lines included", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, replies: { captureSelection: { text: 'Dear Sir,\nthanks' } } });
  await s.actions.open();
  await s.actions.send('ask instinct to shorten this');
  instinct.mine('  Shorten this \n\n "Dear Sir,   thanks"\n');
  assert.strictEqual(instinctItems(s).length, 1);
});

test("only the last 20 sends are remembered as Buddy's own", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  for (let n = 1; n <= 21; n += 1) await s.actions.send(`ask instinct to do thing ${n}`);
  const before = instinctItems(s).length;
  instinct.mine('Do thing 1'); // the oldest was dropped: this one looks like the phone's
  assert.strictEqual(instinctItems(s).length, before + 1);
  instinct.mine('Do thing 21');
  assert.strictEqual(instinctItems(s).length, before + 1);
});

test('a send that fails leaves no entry behind for a later phone message with the same words', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_send');
  const before = instinctItems(s).length;
  instinct.mine('Book a table');
  assert.strictEqual(instinctItems(s).length, before + 1);
});

test('a message from the phone with the same words as one in an older chat is shown in the new chat', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.mine('Book a table'); // Buddy's own row, seen
  await s.actions.dismiss();
  await s.actions.open();
  instinct.mine('Book a table');
  assert.deepStrictEqual(chatOf(s).map((i) => [i.from, i.text]), [['you', 'Book a table']]);
});

test("a message from the phone is not shown while Buddy is off", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  let on = true;
  const s = setup({ instinct, powerOn: () => on });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  on = false;
  const mark = s.log.length;
  instinct.mine('From my phone');
  instinct.reply('Booked.');
  assert.strictEqual(chatOf(s).length, 2);
  assert.deepStrictEqual(s.log.slice(mark), []);
  on = true;
  instinct.reply('Back on.'); // and what was ignored did not count as the last question
  assert.deepStrictEqual(instinctItems(s).map((i) => i.text), ['Book a table', 'Back on.']);
});

test('a message from the phone that lands while the panel is closed is there when it is opened again', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  await s.actions.dismiss();
  instinct.mine('From my phone');
  await s.actions.open();
  assert.strictEqual(s.actions.state().resumed, true);
  assert.deepStrictEqual(chatOf(s).map((i) => i.text), ['From my phone']);
});

test("Instinct's conversation never goes to the AI as history", async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to pay my credit card bill');
  instinct.mine('From my phone: also the rent');
  instinct.reply('Paid.');
  await s.actions.send('what is the weather');
  const [, , given] = asked(s.log)[0];
  assert.deepStrictEqual(given.history, []);
});

// ---- Instinct mode: what is typed or said goes to Instinct, except the quick things ----

const stateEntries = (s) => entries(s.log, 'state').map((e) => e[1]);

test('mode on: a message goes to Instinct as it was typed, and the AI is not asked', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true });
  await s.actions.open();
  await s.actions.send("  what's the weather in goa  ");
  assert.deepStrictEqual(log, [['instinctAsk', "what's the weather in goa"]], 'trimmed, not capitalised');
  assert.deepStrictEqual(asked(s.log), []);
  assert.deepStrictEqual(chatOf(s).map((i) => [i.type, i.from, i.text]), [['instinct', 'you', "what's the weather in goa"], ['event', undefined, '✅ Sent to Instinct']]);
});

test('mode on: the screen is not read ahead for a spoken message either', async () => {
  for (const [mode, reads] of [[true, 0], [false, 1]]) {
    const log = [];
    let looks = 0;
    const eyes = { observe: async () => { looks += 1; return { app: { name: 'Notes' }, elements: [] }; }, look: async () => ({ image: '', screenText: '' }) };
    const s = setup({ instinct: fakeInstinct(log), instinctMode: mode, talk: {}, eyes, agent: fakeAgent([]) });
    await s.actions.voice('what is the weather in goa');
    await settle();
    assert.strictEqual(looks, reads, `mode ${mode}`);
    assert.strictEqual(asked(s.log).length, mode ? 0 : 1);
  }
});

test('mode on: an instant command is still Buddy\'s own, and nothing goes to Instinct', async () => {
  const { createQuick } = require('../src/main/quick');
  const urls = [];
  const quick = createQuick({ apps: null, openUrl: async (u) => { urls.push(u); }, osascript: async () => {}, system: 'darwin' });
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick });
  await s.actions.open();
  await s.actions.send('open insta');
  assert.deepStrictEqual(urls, ['https://www.instagram.com']);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(asked(s.log), []);
  assert.deepStrictEqual(lastItem(s), { id: 2, type: 'event', text: '✅ Opened Instagram', buttons: [] });
});

test('mode on: an instant command that falls through goes to Instinct, not to the AI', async () => {
  const log = [];
  const quick = { try: () => async () => ({ ok: false, fallthrough: true }), forget: () => {}, isUndo: () => false };
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick });
  await s.actions.open();
  await s.actions.send('press enter');
  assert.deepStrictEqual(log, [['instinctAsk', 'press enter']]);
  assert.deepStrictEqual(asked(s.log), []);
});

test('mode on: "undo" right after Buddy put text in the app undoes that text, as today', async () => {
  const log = [];
  const quick = { try: () => null, forget: () => {}, isUndo: (t) => t === 'undo' };
  const s = setup({ instinct: fakeInstinct(log), quick, answers: [reply({ text: 'Dear Sir,', doIt: true })] });
  await s.actions.open();
  await s.actions.send('write it here'); // the mode is off: the AI puts it in the app
  s.changeInstinctMode(true);
  await s.actions.send('undo');
  assert.deepStrictEqual(entries(s.log, 'helper').at(-1), ['helper', 'press', { pid: 7, key: 'z', modifiers: ['cmd'] }]);
  assert.deepStrictEqual(log, []);
  assert.strictEqual(asked(s.log).length, 1);
  await s.actions.send('and now?'); // not an undo: Instinct's
  assert.deepStrictEqual(log, [['instinctAsk', 'and now?']]);
});

/** Instinct mode on, and Instinct has just answered a typed message (so overheard words are likely a reply to it). */
async function modeAfterAnswer({ answers = [], result } = {}) {
  const log = [];
  const instinct = fakeInstinct(log, result);
  const s = setup({ instinct, instinctMode: true, talk: { answers } });
  await s.actions.open();
  await s.actions.send('what is on today');
  instinct.reply('Lunch with Priya at 1.');
  log.length = 0; // only what happens next
  return { log, instinct, s };
}

test('mode on: words heard with no wake word and no recent Instinct answer are ignored: nothing said, nothing sent', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, talk: { answers: ['yes'] } });
  const out = await s.actions.voice('what is the weather', { follow: true });
  await settle();
  assert.deepStrictEqual(out, { ignored: true });
  assert.deepStrictEqual(entries(s.log, 'hear'), [], 'no question asked');
  assert.deepStrictEqual(entries(s.log, 'say'), []);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(chatOf(s), [], 'nothing shown');
});

test('mode on: Instinct answered 5 s ago, overheard words are asked about aloud first, and a yes sends them', async () => {
  const { log, s } = await modeAfterAnswer({ answers: ['yes'] });
  s.wait(5_000);
  const out = await s.actions.voice('what is the weather', { follow: true });
  await settle();
  assert.deepStrictEqual(out, {});
  assert.ok(entries(s.log, 'say').some((e) => e[1] === 'Send that to Instinct?'), 'asked aloud');
  assert.deepStrictEqual(log, [['instinctAsk', 'what is the weather']]);
  assert.deepStrictEqual(asked(s.log), []);
});

test('mode on: Instinct answered 5 s ago, a no sends nothing, and the next overheard sentence is ignored without asking', async () => {
  const { log, s } = await modeAfterAnswer({ answers: ['no', 'yes'] });
  s.wait(5_000);
  const first = await s.actions.voice('what is the weather', { follow: true });
  await settle();
  assert.deepStrictEqual(first, { ignored: true });
  assert.deepStrictEqual(log, []);
  const asks = entries(s.log, 'hear').length;
  s.wait(1_000);
  const second = await s.actions.voice('and what about tomorrow', { follow: true });
  await settle();
  assert.deepStrictEqual(second, { ignored: true });
  assert.strictEqual(entries(s.log, 'hear').length, asks, 'not asked again');
  assert.strictEqual(entries(s.log, 'say').filter((e) => e[1] === 'Send that to Instinct?').length, 1);
  assert.deepStrictEqual(log, []);
});

test('mode on: silence is a decline too', async () => {
  const { s } = await modeAfterAnswer({ answers: [] }); // nothing heard
  s.wait(5_000);
  await s.actions.voice('what is the weather', { follow: true });
  await settle();
  const asks = entries(s.log, 'hear').length;
  const out = await s.actions.voice('hmm', { follow: true });
  assert.deepStrictEqual(out, { ignored: true });
  assert.strictEqual(entries(s.log, 'hear').length, asks);
});

test('mode on: after a decline, a wake-word message and a fresh Instinct answer, overheard words are offered again', async () => {
  const { log, instinct, s } = await modeAfterAnswer({ answers: ['no', 'yes'] });
  s.wait(5_000);
  await s.actions.voice('what is the weather', { follow: true }); // declined
  await settle();
  await s.actions.voice('what is two plus two'); // with the wake word: clears the mark, and goes to Instinct
  await settle();
  instinct.reply('Four.');
  s.wait(5_000);
  const out = await s.actions.voice('and three plus three', { follow: true });
  await settle();
  assert.deepStrictEqual(out, {});
  assert.deepStrictEqual(log.map((e) => e[1]), ['what is two plus two', 'and three plus three']);
  assert.strictEqual(entries(s.log, 'say').filter((e) => e[1] === 'Send that to Instinct?').length, 2);
});

test('mode on: a typed message clears the decline too', async () => {
  const { log, instinct, s } = await modeAfterAnswer({ answers: ['no', 'yes'] });
  s.wait(5_000);
  await s.actions.voice('what is the weather', { follow: true }); // declined
  await settle();
  await s.actions.send('thanks');
  instinct.reply('Welcome.');
  s.wait(5_000);
  const out = await s.actions.voice('one more thing', { follow: true });
  await settle();
  assert.deepStrictEqual(out, {});
  assert.deepStrictEqual(log.map((e) => e[1]), ['thanks', 'one more thing']);
});

test('mode on: Instinct answered 40 s ago, overheard words are ignored without asking', async () => {
  const { log, s } = await modeAfterAnswer({ answers: ['yes'] });
  s.wait(40_000);
  const out = await s.actions.voice('what is the weather', { follow: true });
  await settle();
  assert.deepStrictEqual(out, { ignored: true });
  assert.deepStrictEqual(entries(s.log, 'hear'), []);
  assert.deepStrictEqual(log, []);
});

test('mode on: a failure line from Instinct is not an answer: overheard words stay ignored', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct, instinctMode: true, talk: { answers: ['yes'] } });
  await s.actions.open();
  await s.actions.send('what is on today');
  instinct.fail('instinct_not_sent');
  s.wait(2_000);
  const out = await s.actions.voice('what is the weather', { follow: true });
  assert.deepStrictEqual(out, { ignored: true });
  assert.deepStrictEqual(entries(s.log, 'hear'), []);
});

test('mode on: an instant command heard with no wake word runs as it does today, with no question', async () => {
  const { createQuick } = require('../src/main/quick');
  const urls = [];
  const quick = createQuick({ apps: null, openUrl: async (u) => { urls.push(u); }, osascript: async () => {}, system: 'darwin' });
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick, talk: {} });
  await s.actions.voice('open insta', { follow: true });
  await settle();
  assert.deepStrictEqual(urls, ['https://www.instagram.com']);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(entries(s.log, 'hear'), []);
});

test('mode on: a selection goes with the message, quoted under it', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.open();
  await s.actions.send('shorten this');
  assert.deepStrictEqual(log, [['instinctAsk', 'shorten this\n\n"Dear Sir"']]);
});

test('"instinct mode" turns the mode on, with a line; "back to buddy" turns it off', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('Instinct mode');
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode'), [['setInstinctMode', true]]);
  assert.deepStrictEqual(lastItem(s), { id: 2, type: 'event', text: '✅ Instinct mode is on. What you type goes to Instinct.', buttons: [] });
  assert.deepStrictEqual(s.actions.state().instinct, { on: true });
  assert.deepStrictEqual([log, asked(s.log)], [[], []], 'nothing went to Instinct or to the AI');
  await s.actions.send('back to buddy');
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode').at(-1), ['setInstinctMode', false]);
  assert.deepStrictEqual(lastItem(s), { id: 4, type: 'event', text: '✅ Instinct mode is off.', buttons: [] });
  assert.deepStrictEqual(s.actions.state().instinct, { on: false });
  assert.deepStrictEqual(asked(s.log), []);
});

test('the words that turn the mode on or off are said back for a spoken request', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: {} });
  await s.actions.voice('instinct mode');
  await settle();
  assert.deepStrictEqual(entries(s.log, 'say').map((e) => e[1]), ['Instinct mode is on. What you type goes to Instinct.']);
  await s.actions.voice('instinct mode off');
  await settle();
  assert.strictEqual(entries(s.log, 'say').at(-1)[1], 'Instinct mode is off.');
});

test('with the mode off, "back to buddy" goes to the AI as before', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log) });
  await s.actions.open();
  await s.actions.send('back to buddy');
  assert.strictEqual(asked(s.log).length, 1);
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode'), []);
});

test('"ask instinct …" while the mode is on still sends the parsed text, capitalised', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  assert.deepStrictEqual(log, [['instinctAsk', 'Book a table']]);
});

test('the state has instinct: { on } only where there is an Instinct; without one the key is absent and the words go to the AI', async () => {
  const s = setup({});
  await s.actions.open();
  assert.ok(!('instinct' in s.actions.state()));
  await s.actions.send('instinct mode');
  assert.strictEqual(asked(s.log).length, 1);
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode'), []);
  assert.ok(!stateEntries(s).some((st) => 'instinct' in st));
  const withOne = setup({ instinct: fakeInstinct([]), instinctMode: true });
  assert.deepStrictEqual(withOne.actions.state().instinct, { on: true });
  const off = setup({ instinct: fakeInstinct([]) });
  assert.deepStrictEqual(off.actions.state().instinct, { on: false });
});

test('without an Instinct the mode is ignored even when the store says on', async () => {
  const s = setup({ instinctMode: true });
  await s.actions.open();
  await s.actions.send('what is the weather');
  assert.strictEqual(asked(s.log).length, 1);
});

test('instinctMode(on) sets the mode and pushes the state; refresh() pushes it again after Settings changed it', async () => {
  const s = setup({ instinct: fakeInstinct([]) });
  await s.actions.open();
  const from = s.log.length;
  await s.actions.instinctMode(true);
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode'), [['setInstinctMode', true]]);
  assert.deepStrictEqual(entries(s.log.slice(from), 'state').at(-1)[1].instinct, { on: true });
  s.changeInstinctMode(false); // Settings saved it in the store
  s.actions.refresh();
  assert.deepStrictEqual(entries(s.log, 'state').at(-1)[1].instinct, { on: false });
  assert.deepStrictEqual(await s.actions.instinctMode('yes'), undefined, 'only true or false');
  assert.strictEqual(entries(s.log, 'setInstinctMode').length, 1);
});

test('instinctMode(on) does nothing without an Instinct', async () => {
  const s = setup({});
  await s.actions.instinctMode(true);
  assert.deepStrictEqual(entries(s.log, 'setInstinctMode'), []);
});

// ---- A chat that comes back only because Instinct answered never carries app actions into another app ----

const { MAIL, APP } = require('./helpers/actions-setup');
const pressesOf = (s) => entries(s.log, 'helper').filter((e) => e[1] === 'press');

/** Text put in app A (Undo and a "Send it?" card offered), a question to Instinct, the panel hidden, Instinct answers. */
async function textInAppThenInstinctAnswers(options = {}) {
  const log = [];
  const instinct = fakeInstinct(log);
  const quick = { try: () => null, forget: () => {}, isUndo: (t) => t === 'undo' };
  const s = setup({ instinct, quick, answers: [reply({ text: 'Dear Sir,', doIt: true, send: true })], ...options });
  await s.actions.open();
  await s.actions.send('write it here');
  assert.ok(chatOf(s).some((i) => i.text === 'Send it?'), 'a Send card is offered');
  await s.actions.send('ask instinct what is on my calendar');
  s.blur();
  instinct.reply('Lunch with Priya at 1.');
  return { s, log, instinct };
}

test('an Instinct answer resumes the chat in another app as the Instinct conversation only: no Undo, no cards, no old selection', async () => {
  const { s } = await textInAppThenInstinctAnswers({ replies: { captureSelection: { text: '' } } });
  s.helper.lastApp = MAIL;
  await s.actions.open();
  assert.strictEqual(s.actions.state().appName, 'Mail');
  assert.strictEqual(s.actions.state().resumed, false, 'the page keeps no old draft in the new app\'s chat');
  assert.deepStrictEqual(chatOf(s).map((i) => [i.type, i.from, i.text]), [
    ['instinct', 'you', 'What is on my calendar'],
    ['instinct', 'instinct', 'Lunch with Priya at 1.'],
  ]);
  assert.deepStrictEqual(chatOf(s).map((i) => i.id), [1, 2], 'fresh ids, in order');
  assert.ok(!chatOf(s).some((i) => i.buttons?.includes('undo') || i.text === 'Send it?'));
  const before = pressesOf(s).length;
  await s.actions.send('undo'); // a fresh chat's undo: the AI's, not ⌘Z in Mail
  assert.strictEqual(pressesOf(s).length, before, 'nothing pressed in Mail');
});

test('that chat keeps the time the Instinct answer landed: it is not renewed by being carried over', async () => {
  const { s } = await textInAppThenInstinctAnswers();
  s.helper.lastApp = MAIL;
  s.wait(2 * 60_000);
  await s.actions.open();
  assert.strictEqual(chatOf(s).length, 2);
  s.blur();
  s.wait(2 * 60_000); // four minutes since the answer: still fresh, in the first app again
  s.helper.lastApp = APP;
  await s.actions.open();
  assert.ok(chatOf(s).some((i) => i.text === 'Lunch with Priya at 1.'));
  s.blur();
  s.wait(2 * 60_000); // six minutes since the answer
  s.helper.lastApp = MAIL;
  await s.actions.open();
  assert.deepStrictEqual(chatOf(s), []);
});

test('the same app in front keeps the whole chat as it is: Undo, the card, the draft', async () => {
  const { s } = await textInAppThenInstinctAnswers();
  await s.actions.open();
  assert.strictEqual(s.actions.state().resumed, true);
  assert.ok(chatOf(s).some((i) => i.text === 'Send it?'));
  assert.ok(chatOf(s).some((i) => i.buttons?.includes('undo')));
  await s.actions.send('undo');
  assert.deepStrictEqual(pressesOf(s).at(-1), ['helper', 'press', { pid: 7, key: 'z', modifiers: ['cmd'] }]);
});

// ---- Instinct mode with a selection ----

function quickOnly() {
  const { createQuick } = require('../src/main/quick');
  const urls = [];
  return { urls, quick: createQuick({ apps: null, openUrl: async (u) => { urls.push(u); }, osascript: async () => {}, system: 'darwin' }) };
}

test('mode on, text selected: a typed instant command is Buddy\'s, and nothing goes to Instinct', async () => {
  const { urls, quick } = quickOnly();
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.open();
  await s.actions.send('open insta');
  assert.deepStrictEqual(urls, ['https://www.instagram.com']);
  assert.deepStrictEqual(log, []);
  assert.deepStrictEqual(asked(s.log), []);
});

test('mode on, text selected: a hands-free instant command is Buddy\'s too', async () => {
  const { urls, quick } = quickOnly();
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick, talk: {}, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.voice('open insta');
  await settle();
  assert.deepStrictEqual(urls, ['https://www.instagram.com']);
  assert.deepStrictEqual(log, []);
});

test('mode on, text selected: "undo" still undoes what Buddy put in the app', async () => {
  const log = [];
  const quick = { try: () => null, forget: () => {}, isUndo: (t) => t === 'undo' };
  const s = setup({ instinct: fakeInstinct(log), quick, replies: { captureSelection: { text: 'Dear Sir' } }, answers: [reply({ text: 'Dear Madam,', doIt: true })] });
  await s.actions.open();
  await s.actions.send('write it here');
  s.changeInstinctMode(true);
  await s.actions.open(); // a selection again
  await s.actions.send('undo');
  assert.deepStrictEqual(pressesOf(s).at(-1), ['helper', 'press', { pid: 7, key: 'z', modifiers: ['cmd'] }]);
  assert.deepStrictEqual(log, []);
});

test('mode on, text selected, the box empty: Enter is Buddy\'s own fix (the AI is asked), nothing goes to Instinct', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, replies: { captureSelection: { text: 'Dear Sir' } }, answers: [reply({ text: 'Dear Madam', doIt: false })] });
  await s.actions.open();
  await s.actions.send('');
  assert.deepStrictEqual(log, []);
  assert.strictEqual(asked(s.log).length, 1);
  assert.strictEqual(asked(s.log)[0][2].message, 'Fix this.');
  assert.strictEqual(asked(s.log)[0][2].selection, 'Dear Sir');
});

test('mode on, text selected: the words "Fix this." typed by the person go to Instinct with the quote, as before', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.open();
  await s.actions.send('Fix this.');
  assert.deepStrictEqual(log, [['instinctAsk', 'Fix this.\n\n"Dear Sir"']]);
  assert.deepStrictEqual(asked(s.log), []);
});

test('mode on, text selected: typed words go to Instinct with the quoted selection (the panel showing)', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.open();
  await s.actions.send('make it warmer');
  assert.deepStrictEqual(log, [['instinctAsk', 'make it warmer\n\n"Dear Sir"']]);
});

test('mode off, text selected: an instant command is not tried (as before)', async () => {
  const { urls, quick } = quickOnly();
  const s = setup({ instinct: fakeInstinct([]), quick, replies: { captureSelection: { text: 'Dear Sir' } } });
  await s.actions.open();
  await s.actions.send('open insta');
  assert.deepStrictEqual(urls, []);
  assert.strictEqual(asked(s.log).length, 1);
});

// ---- Conversation mode: a follow-up nobody confirms ends quietly ----

test('mode on: a follow-up heard with no wake word that gets a no, or nothing, is ignored and nothing is sent', async () => {
  for (const answers of [['no'], []]) {
    const { log, s } = await modeAfterAnswer({ answers });
    s.wait(5_000);
    const out = await s.actions.voice('what is the weather', { follow: true });
    await settle();
    assert.deepStrictEqual(out, { ignored: true });
    assert.deepStrictEqual(log, []);
    assert.deepStrictEqual(asked(s.log), []);
    assert.deepStrictEqual(chatOf(s).filter((i) => i.type === 'event').map((i) => i.text), ['✅ Sent to Instinct'], 'no extra "Okay, …" line from the Instinct code');
    assert.strictEqual(chatOf(s).filter((i) => i.say === 'Okay.').length, 1, 'only sureAloud\'s own "Okay."');
  }
});

test('mode on: a confirmed follow-up is sent and not ignored', async () => {
  const { log, s } = await modeAfterAnswer({ answers: ['yes'] });
  s.wait(5_000);
  const out = await s.actions.voice('what is the weather', { follow: true });
  await settle();
  assert.deepStrictEqual(out, {});
  assert.deepStrictEqual(log, [['instinctAsk', 'what is the weather']]);
});

test('"ask instinct …" heard with no wake word and answered no is not marked ignored (the explicit route)', async () => {
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), talk: { answers: ['no'] } });
  const out = await s.actions.voice('ask instinct to book a table', { follow: true });
  await settle();
  assert.deepStrictEqual(out, {});
  assert.deepStrictEqual(log, []);
});

// ---- Small ones ----

test('mode on: sending to Instinct forgets the older instant command, as the explicit route does', async () => {
  let forgotten = 0;
  const quick = { try: () => null, forget: () => { forgotten += 1; }, isUndo: () => false };
  const log = [];
  const s = setup({ instinct: fakeInstinct(log), instinctMode: true, quick });
  await s.actions.open();
  await s.actions.send('what is the weather');
  assert.deepStrictEqual(log, [['instinctAsk', 'what is the weather']]);
  assert.ok(forgotten >= 1);
  const before = forgotten;
  await s.actions.send('ask instinct to book a table');
  assert.ok(forgotten > before);
});

test('mode on: forget is called right before the send, so "again" cannot repeat an older command', async () => {
  const order = [];
  const quick = { try: () => null, forget: () => order.push('forget'), isUndo: () => false };
  const instinct = { ...fakeInstinct([]), async ask() { order.push('ask'); return { ok: true, reading: true }; } };
  const s = setup({ instinct, instinctMode: true, quick });
  await s.actions.open();
  await s.actions.send('what is the weather');
  assert.deepStrictEqual(order.slice(-2), ['forget', 'ask']);
});

test('a send whose osascript failed is not the question a later answer belongs to', async () => {
  for (const code of ['instinct_automation', 'instinct_send', 'instinct_timeout']) {
    const log = [];
    const instinct = fakeInstinct(log);
    const s = setup({ instinct });
    await s.actions.open();
    await s.actions.send('ask instinct to book a table');
    instinct.fail(code);
    await s.actions.dismiss();
    await s.actions.open();
    instinct.reply('Something else landed.');
    assert.ok(!instinctItems(s).some((i) => i.from === 'you'), `${code}: no question is made up`);
  }
});

test('a later ask is not forgotten when an earlier send fails; the row check\'s not-sent does not clear it', async () => {
  const log = [];
  const instinct = fakeInstinct(log);
  const s = setup({ instinct });
  await s.actions.open();
  await s.actions.send('ask instinct to book a table');
  instinct.fail('instinct_not_sent');
  await s.actions.dismiss();
  await s.actions.open();
  instinct.reply('Booked.');
  assert.deepStrictEqual(instinctItems(s).map((i) => i.text), ['Book a table', 'Booked.']);
});

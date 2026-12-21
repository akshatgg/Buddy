'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { parseInstinct, parseInstinctMode, capitalize } = require('../shared/instinct-parse');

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
  ['can you ask instinct to book a table', 'Book a table'],
  ['could you tell instinct I am late', 'I am late'],
  ['will you message instinct to call back', 'Call back'],
  ['would you text instinct to pay the bill', 'Pay the bill'],
  ['please can you ping instinct to send the report', 'Send the report'],
  ['can you please ask instinct to book a cab', 'Book a cab'],
  ['hi instinct, book a cab', 'Book a cab'],
  ['ok instinct, book a cab', 'Book a cab'],
  ['hi instinct, book a cab', 'Book a cab'],
  ['ok instinct: book a cab', 'Book a cab'],
  ['okay, instinct, book a cab', 'Book a cab'],
  ['hey instinct, book a cab', 'Book a cab'],
  ['ask instinct... book a table', 'Book a table'],
  ['ask instinct…', ''],
  ['ask instinct… book a table', 'Book a table'],
  ['can you tell instinct to book a cab', 'Book a cab'],
  ['ask instinct to', ''],
  ['tell instinct that', ''],
  ["tell instinct I'm going to my cousins'", "I'm going to my cousins'"],
  ['ask instinct "book a table"', 'Book a table'],
  ["ask instinct 'book a table'", 'Book a table'],
  ['ask instinct. book a table', 'Book a table'],
];

test('parseInstinct: the request, in the person\'s own words', () => {
  for (const [said, text] of YES) {
    assert.deepStrictEqual(parseInstinct(said), { kind: 'instinct', text }, said);
  }
});

test('parseInstinct: polite starts after the buddy\'s name', () => {
  assert.deepStrictEqual(parseInstinct('Buddy, can you ask Instinct to book a cab', ['Aarav']), { kind: 'instinct', text: 'Book a cab' });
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
    'ask instinct.com about pricing',
    'can you open instinct',
    'can you tell me about instinct',
    '',
  ]) {
    assert.strictEqual(parseInstinct(said), null, said);
  }
  assert.strictEqual(parseInstinct(`ask instinct ${'x'.repeat(2000)}`), null, 'more than 2000 characters');
  assert.deepStrictEqual(parseInstinct(`ask instinct ${'x'.repeat(1900)}`)?.kind, 'instinct');
  assert.strictEqual(parseInstinct(`${'a, '.repeat(900)} instinct se pucho`), null);
  assert.strictEqual(parseInstinct(null), null);
  assert.strictEqual(parseInstinct(undefined), null);
});

test('parseInstinct: a filler word and "instinct" with no comma or colon is talk about Instinct, not a request', () => {
  for (const said of [
    'ok instinct says no',
    'Okay, instinct it is',
    'ok, instinct tells me to wait',
    'hello instinct is down again',
    'hi instinct how are you doing',
    'hello instinct book a cab',
  ]) {
    assert.strictEqual(parseInstinct(said), null, said);
  }
});

test('parseInstinct: "tell instinct is ..." is a statement about Instinct, not something to tell it', () => {
  for (const said of [
    'can you tell instinct is slow today?',
    'could you tell instinct was wrong',
    'tell instinct seems off',
    "tell instinct isn't working",
    'tell instinct has gone quiet',
  ]) {
    assert.strictEqual(parseInstinct(said), null, said);
  }
  assert.deepStrictEqual(parseInstinct("tell instinct I'm late"), { kind: 'instinct', text: "I'm late" });
  assert.deepStrictEqual(parseInstinct('tell instinct issues with the cab'), { kind: 'instinct', text: 'Issues with the cab' }, 'a word that only starts with is');
  assert.deepStrictEqual(parseInstinct('tell instinct that it is late'), { kind: 'instinct', text: 'It is late' });
});

test('parseInstinct: a yes/no question to Instinct goes through (only "tell instinct is ..." is about it)', () => {
  for (const [said, text] of [
    ['ask instinct is my flight on time', 'Is my flight on time'],
    ['ask instinct has the package arrived', 'Has the package arrived'],
    ['message instinct is the table confirmed?', 'Is the table confirmed?'],
    ['can you ask instinct is the shop open', 'Is the shop open'],
    ['ask instinct, is my flight on time?', 'Is my flight on time?'],
    ['tell instinct, is it done?', 'Is it done?'],
    ['tell instinct: was the cab booked', 'Was the cab booked'],
    ['please text instinct was the bill paid', 'Was the bill paid'],
  ]) {
    assert.deepStrictEqual(parseInstinct(said), { kind: 'instinct', text }, said);
  }
});

test('parseInstinct: "instinct." and "instinct.com" stay words, only dots with a space or the end after are separators', () => {
  assert.strictEqual(parseInstinct('ask instinct.com about pricing'), null);
  assert.strictEqual(parseInstinct('ask instinct...com pricing'), null);
  assert.deepStrictEqual(parseInstinct('ask instinct.'), { kind: 'instinct', text: '' });
});

test('capitalize: the first letter, the rest as it is; nothing stays nothing', () => {
  assert.strictEqual(capitalize('book a table'), 'Book a table');
  assert.strictEqual(capitalize('Book A Table'), 'Book A Table');
  assert.strictEqual(capitalize('3 tickets'), '3 tickets');
  assert.strictEqual(capitalize(''), '');
  assert.strictEqual(capitalize(undefined), '');
});

test('parseInstinctMode: the words that turn Instinct mode on', () => {
  for (const said of [
    'instinct mode', 'Instinct mode on', 'turn on instinct mode', 'start instinct mode', 'talk to instinct', 'instinct se baat karo',
    'Instinct mode.', 'please turn on instinct mode', 'hey buddy, instinct mode', 'Buddy, talk to Instinct!', '  instinct   mode  on  ',
  ]) assert.strictEqual(parseInstinctMode(said), 'on', said);
});

test('parseInstinctMode: the words that turn it off, with the buddy\'s own name too', () => {
  for (const said of [
    'instinct mode off', 'turn off instinct mode', 'stop instinct mode', 'exit instinct mode', 'leave instinct mode', 'back to buddy',
    'instinct mode band karo', 'Back to Buddy.', 'please stop instinct mode', 'hey buddy, back to buddy',
  ]) assert.strictEqual(parseInstinctMode(said), 'off', said);
  assert.strictEqual(parseInstinctMode('back to Aarav', ['Aarav']), 'off');
  assert.strictEqual(parseInstinctMode('hey Aarav, instinct mode', ['Aarav']), 'on');
  assert.strictEqual(parseInstinctMode('back to Aarav'), null, 'a name the buddy does not have');
});

test('parseInstinctMode: only the whole message counts; a near miss is for the AI', () => {
  for (const said of [
    'what is instinct mode', 'instinct mode is cool', 'how do I turn on instinct mode', 'instinct mode off please do it later at 5',
    'turn on instinct mode and book a table', 'back to buddy tomorrow', 'talk to instinct about my flight', 'ask instinct mode',
    'instinct', 'mode', 'back to', '', '   ', 'open youtube', 'instinct se baat karo kal',
  ]) assert.strictEqual(parseInstinctMode(said), null, said);
  for (const bad of [undefined, null, 5, {}, 'x'.repeat(3000)]) assert.strictEqual(parseInstinctMode(bad), null);
});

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

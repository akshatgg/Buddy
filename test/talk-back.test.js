'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createTalkBack } = require('../src/main/talk-back');
const { answerGrammar, YES_WORDS, NO_WORDS } = require('../shared/voice-words');

function setup({ answers = [], ready = true, transcribe, missing = [], voices = [], voiceName = null } = {}) {
  const log = [];
  const voiceCalls = [];
  const ear = {
    call: async (cmd, args) => {
      if (cmd === 'voices') { voiceCalls.push(args); return { voices }; }
      log.push([cmd, args]);
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a ?? {};
    },
    stop: () => log.push(['stop']),
  };
  let ensures = 0;
  const model = { ready: () => ready, words: () => null, missing: () => new Set(missing), ensure: () => { ensures += 1; return Promise.resolve(); } };
  const clock = { t: 0 };
  const sent = [];
  const tb = createTalkBack({ ear, model, now: () => clock.t, voiceName: () => voiceName, transcribe: transcribe || (async (a, m) => { sent.push([a, m]); return 'yes'; }) });
  return { tb, log, sent, voiceCalls, clock, ensures: () => ensures };
}

test('say speaks and returns nothing', async () => {
  const { tb, log } = setup({ answers: [{}] });
  assert.strictEqual(await tb.say('Send it?'), undefined);
  assert.deepStrictEqual(log, [['say', { text: 'Send it?', voiceName: null, fallbackName: null }]]);
});

test('hear with the model ready: the grammar, no server, and the words decide', async () => {
  const { tb, log } = setup({ answers: [{ text: 'yes' }] });
  assert.strictEqual(await tb.hear('send'), 'yes');
  assert.deepStrictEqual(log[0], ['hear', {
    verb: 'send', grammar: answerGrammar('send', null).grammar, needsServer: false,
    decisive: { yes: [...YES_WORDS, 'send'], no: NO_WORDS },
  }]);
});

test('a word the model lacks is left out of the grammar and the server hears the answer too', async () => {
  const { tb, log } = setup({ answers: [{ audio: 'QUJD' }], missing: ['nahi'] });
  assert.strictEqual(await tb.hear('send'), 'yes');
  const args = log[0][1];
  assert.ok(!args.grammar.includes('nahi'));
  assert.ok(args.grammar.includes('yes') && args.grammar.includes('[unk]'));
  assert.strictEqual(args.needsServer, true);
});

test('a no word, or anything unclear, is no', async () => {
  assert.strictEqual(await setup({ answers: [{ text: 'no' }] }).tb.hear('send'), 'no');
  assert.strictEqual(await setup({ answers: [{ text: '[unk]' }] }).tb.hear('send'), 'no');
  assert.strictEqual(await setup({ answers: [{ text: '' }] }).tb.hear('call'), 'no');
});

test('a recording goes to transcribe as audio/wav and is judged the same way', async () => {
  const s = setup({ answers: [{ audio: 'QUJD' }] });
  assert.strictEqual(await s.tb.hear('send'), 'yes');
  assert.deepStrictEqual(s.sent, [['QUJD', 'audio/wav']]);
});

test('transcribe failing is no', async () => {
  const s = setup({ answers: [{ audio: 'QUJD' }], transcribe: async () => { throw new Error('offline'); } });
  assert.strictEqual(await s.tb.hear('send'), 'no');
});

test('the model missing: it is fetched once, no grammar, the server must hear', async () => {
  const s = setup({ answers: [{ text: 'haan' }], ready: false });
  assert.strictEqual(await s.tb.hear('send'), 'yes');
  assert.strictEqual(s.ensures(), 1);
  assert.strictEqual(s.log[0][1].grammar, null);
  assert.strictEqual(s.log[0][1].needsServer, true);
});

test('stopped, gone or an error is no', async () => {
  assert.strictEqual(await setup({ answers: [{ stopped: true }] }).tb.hear('send'), 'no');
  assert.strictEqual(await setup({ answers: [{ gone: true }] }).tb.hear('send'), 'no');
  assert.strictEqual(await setup({ answers: [new Error('x')] }).tb.hear('send'), 'no');
});

test('listen gives the trimmed words, or null', async () => {
  const s = setup({ answers: [{ audio: 'QUJD' }, {}, { audio: 'QUJD' }, new Error('x')], transcribe: async () => '  hello there ' });
  assert.strictEqual(await s.tb.listen(), 'hello there');
  assert.deepStrictEqual(s.log[0], ['listen', { quietMs: 1500, nothingMs: 8000, maxMs: 20000 }]);
  assert.strictEqual(await s.tb.listen(), null);
  const t = setup({ answers: [{ audio: 'QUJD' }], transcribe: async () => '   ' });
  assert.strictEqual(await t.tb.listen(), null);
  const u = setup({ answers: [new Error('x')] });
  assert.strictEqual(await u.tb.listen(), null);
});

test('listen with a failing transcribe is null', async () => {
  const s = setup({ answers: [{ audio: 'QUJD' }], transcribe: async () => { throw new Error('x'); } });
  assert.strictEqual(await s.tb.listen(), null);
});

test('stop stops the ear', () => {
  const s = setup();
  s.tb.stop();
  assert.deepStrictEqual(s.log, [['stop']]);
});

const DEVICE = [{ name: 'Daniel', lang: 'en-GB' }, { name: 'Rishi', lang: 'en-IN' }, { name: 'Zarvox', lang: 'en-US' }];

test('say uses the best English voice when none is chosen', async () => {
  const { tb, log } = setup({ answers: [{}], voices: DEVICE });
  await tb.say('Hello');
  assert.deepStrictEqual(log, [['say', { text: 'Hello', voiceName: 'Rishi', fallbackName: 'Rishi' }]]);
});

test('say uses the chosen voice, and falls back silently when it is gone', async () => {
  const a = setup({ answers: [{}], voices: DEVICE, voiceName: 'Daniel' });
  await a.tb.say('Hello');
  assert.strictEqual(a.log[0][1].voiceName, 'Daniel');
  const b = setup({ answers: [{}], voices: DEVICE, voiceName: 'Removed' });
  await b.tb.say('Hello');
  assert.strictEqual(b.log[0][1].voiceName, 'Rishi');
});

test('say can try a voice before it is saved (Play)', async () => {
  const { tb, log } = setup({ answers: [{}], voices: DEVICE, voiceName: 'Daniel' });
  await tb.say('Hi', null);
  assert.strictEqual(log[0][1].voiceName, 'Rishi');
});

test('say still speaks when the voices cannot be listed', async () => {
  const { tb, log } = setup({ answers: [{}] });
  await tb.say('Hello');
  assert.deepStrictEqual(log, [['say', { text: 'Hello', voiceName: null, fallbackName: null }]]);
});

test('the voice list is asked for once in 30 s, quietly, and again after', async () => {
  const { tb, voiceCalls, clock } = setup({ answers: [{}, {}, {}], voices: DEVICE });
  await tb.say('a');
  await tb.say('b');
  assert.strictEqual(voiceCalls.length, 1);
  clock.t = 29999;
  await tb.say('c');
  assert.strictEqual(voiceCalls.length, 1);
  clock.t = 30000;
  await tb.voices();
  assert.strictEqual(voiceCalls.length, 2);
});

test('an empty voice list is kept for 30 s too', async () => {
  const { tb, voiceCalls, clock } = setup({ answers: [{}, {}] });
  await tb.say('a');
  await tb.say('b');
  assert.strictEqual(voiceCalls.length, 1);
  clock.t = 30000;
  await tb.say('c');
  assert.strictEqual(voiceCalls.length, 2);
});

test('a chosen voice that is gone still sends the best one as the fallback', async () => {
  const { tb, log } = setup({ answers: [{}], voices: DEVICE, voiceName: 'Daniel' });
  await tb.say('x');
  assert.deepStrictEqual(log[0][1], { text: 'x', voiceName: 'Daniel', fallbackName: 'Rishi' });
});

test('hear with silence: true tells nothing heard or a failure (null) from a heard no', async () => {
  const quiet = { silence: true };
  assert.strictEqual(await setup({ answers: [{ text: '' }] }).tb.hear('send', quiet), null);
  assert.strictEqual(await setup({ answers: [{ text: '[unk]' }] }).tb.hear('send', quiet), null);
  assert.strictEqual(await setup({ answers: [{}] }).tb.hear('send', quiet), null);
  assert.strictEqual(await setup({ answers: [new Error('x')] }).tb.hear('send', quiet), null);
  assert.strictEqual(await setup({ answers: [{ text: 'no' }] }).tb.hear('send', quiet), 'no');
  assert.strictEqual(await setup({ answers: [{ text: 'yes' }] }).tb.hear('send', quiet), 'yes');
});

// ---- the natural voice ----

function withNatural({ usable = true, results = [{ used: true }], voices = [] } = {}) {
  const base = setup({ voices, answers: [{}, {}] });
  const said = [];
  let stops = 0;
  const natural = {
    usable: () => usable,
    say: async (text, chosen) => { said.push([text, chosen]); const r = results.shift(); if (r instanceof Error) throw r; return r; },
    stop: () => { stops += 1; },
  };
  const ear = {
    call: async (cmd, args) => { base.log.push([cmd, args]); return cmd === 'voices' ? { voices } : {}; },
    stop: () => base.log.push(['stop']),
  };
  const tb = createTalkBack({ ear, model: { ready: () => true, words: () => null, missing: () => new Set(), ensure: async () => {} }, natural, voiceName: () => null, transcribe: async () => 'yes' });
  return { tb, said, log: base.log, stops: () => stops };
}

test('a line the natural voice spoke is not spoken again by the system voice', async () => {
  const { tb, said, log } = withNatural();
  assert.strictEqual(await tb.say('Hello', 'am_michael'), undefined);
  assert.deepStrictEqual(said, [['Hello', 'am_michael']]);
  assert.deepStrictEqual(log, []);
});

test('a line the natural voice did not speak at all is spoken by the system voice, as before', async () => {
  const { tb, said, log } = withNatural({ results: [{ used: false }], voices: [{ name: 'Rishi', lang: 'en-IN' }] });
  assert.strictEqual(await tb.say('Hello'), undefined);
  assert.strictEqual(said.length, 1);
  assert.deepStrictEqual(log.filter(([c]) => c === 'say'), [['say', { text: 'Hello', voiceName: 'Rishi', fallbackName: 'Rishi' }]]);
});

test('a natural voice that throws is no failure of the line: the system voice speaks', async () => {
  const { tb, log } = withNatural({ results: [new Error('boom')] });
  await tb.say('Hello');
  assert.strictEqual(log.filter(([c]) => c === 'say').length, 1);
});

test('the natural voice is not asked when it is not usable (off, no model, given up)', async () => {
  const { tb, said, log } = withNatural({ usable: false });
  await tb.say('Hello');
  assert.deepStrictEqual(said, []);
  assert.strictEqual(log.filter(([c]) => c === 'say').length, 1);
});

test('a page that went is told, as with the system voice', async () => {
  const { tb } = withNatural({ results: [{ used: true, gone: true }] });
  assert.deepStrictEqual(await tb.say('Hello'), { gone: true });
});

test('stop stops the natural voice\'s making and the ear page\'s sound', async () => {
  const { tb, log, stops } = withNatural();
  tb.stop();
  assert.strictEqual(stops(), 1);
  assert.deepStrictEqual(log, [['stop']]);
});

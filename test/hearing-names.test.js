'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createNameGate } = require('../src/main/hearing-names');

const W = 512;
const MS = 16;

/** A stand-in recognizer: `say(fed, finished)` answers { text, tokens, timestamps } for a stream fed this many samples. */
function fakeRecognizer(say) {
  const streams = [];
  class Stream {
    constructor() { this.fed = 0; this.finished = false; this.ready = false; streams.push(this); }
    acceptWaveform({ samples }) { this.fed += samples.length; this.ready = true; }
    inputFinished() { this.finished = true; this.ready = true; }
  }
  return {
    streams,
    createStream: () => new Stream(),
    isReady: (s) => s.ready,
    decode: (s) => { s.ready = false; },
    getResult: (s) => say(s.fed, s.finished, streams.indexOf(s)),
  };
}

const word = (text, firstTs = 0.1) => ({ text, tokens: text.split(' ').map((w, i) => (i ? ` ${w}` : ` ${w}`)), timestamps: text.split(' ').map((_, i) => firstTs + i * 0.3) });

/** Feeds `ms` of audio, window by window, speech or not; answers the spots. Samples are numbered from `at.t`. */
function feed(gate, at, ms, speech) {
  const spots = [];
  for (let n = 0; n < Math.round((ms * MS) / W); n++) {
    at.t += W;
    spots.push(...gate.window({ samples: new Float32Array(W), end: at.t, speech }));
  }
  return spots;
}

test('a lone name after quiet is a spot, once the voice has been quiet a moment; the spot says it came from the recognizer', () => {
  const rec = fakeRecognizer((fed) => (fed > 3000 ? word('MAX') : { text: '', tokens: [], timestamps: [] }));
  const gate = createNameGate({ recognizer: rec, names: ['max', 'buddy'] });
  const at = { t: 0 };
  assert.deepStrictEqual(feed(gate, at, 1000, false), []);
  assert.deepStrictEqual(feed(gate, at, 400, true), [], 'not while the voice goes on: it may become "maximum"');
  const spots = feed(gate, at, 300, false);
  assert.strictEqual(spots.length, 1);
  assert.strictEqual(spots[0].keyword, 'max');
  assert.strictEqual(spots[0].via, 'asr');
  assert.ok(spots[0].endSample > 0 && spots[0].endSample <= at.t);
  assert.ok(spots[0].endSample - spots[0].startSample >= 400 * MS, 'long enough to check a voice by');
  assert.ok(rec.streams.at(-1).fed >= 0.7 * 16000, 'the recognizer is given the quiet that follows at once, so its last word comes now');
});

test('"maximum" and other words are no spot', () => {
  for (const text of ['MAXIMUM', 'MARKS', 'BODY', '']) {
    const rec = fakeRecognizer(() => (text ? word(text) : { text: '', tokens: [], timestamps: [] }));
    const gate = createNameGate({ recognizer: rec, names: ['max', 'buddy'] });
    const at = { t: 0 };
    feed(gate, at, 1000, false);
    feed(gate, at, 500, true);
    assert.deepStrictEqual(feed(gate, at, 400, false), [], text);
  }
});

test('the name with more after it in the same breath is a spot while the voice goes on', () => {
  const rec = fakeRecognizer((fed) => (fed > 9000 ? word('MAX OPEN YOU TUBE') : fed > 4000 ? word('MAX') : { text: '', tokens: [], timestamps: [] }));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 1000, false);
  const spots = feed(gate, at, 1200, true);
  assert.strictEqual(spots.length, 1);
  assert.strictEqual(spots[0].keyword, 'max');
  assert.ok(spots[0].endSample < 0.9 * at.t, 'the end of the name, not of the request');
  assert.deepStrictEqual(feed(gate, at, 400, false), [], 'once per utterance');
});

test('a name inside a sentence is no spot: only the first word of an utterance after quiet counts', () => {
  const rec = fakeRecognizer(() => word('I AM AT MAX LEVEL'));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 1000, false);
  feed(gate, at, 1500, true);
  assert.deepStrictEqual(feed(gate, at, 400, false), []);
  // a name said right after other talk, with only a short pause between, is no wake either
  const rec2 = fakeRecognizer((fed, finished, n) => (n === 0 ? word('HELLO') : word('MAX')));
  const gate2 = createNameGate({ recognizer: rec2, names: ['max'] });
  const at2 = { t: 0 };
  feed(gate2, at2, 1000, false);
  feed(gate2, at2, 400, true);
  feed(gate2, at2, 200, false); // the pause: 200 ms
  feed(gate2, at2, 300, true);
  assert.deepStrictEqual(feed(gate2, at2, 400, false), [], 'a 200 ms pause is not quiet');
});

test('quiet of 500 ms before it is enough; the very start of the audio counts as quiet', () => {
  const rec = fakeRecognizer(() => word('BUDDY'));
  const gate = createNameGate({ recognizer: rec, names: ['buddy'] });
  const at = { t: 0 };
  feed(gate, at, 300, true); // the loop has only just started
  assert.strictEqual(feed(gate, at, 300, false).length, 1);
  const gate2 = createNameGate({ recognizer: fakeRecognizer(() => word('BUDDY')), names: ['buddy'] });
  const at2 = { t: 0 };
  feed(gate2, at2, 300, true);
  feed(gate2, at2, 140, false);
  feed(gate2, at2, 300, true);
  feed(gate2, at2, 300, false);
  // that was the same utterance, 140 ms of pause
  assert.strictEqual(gate2.window({ samples: new Float32Array(W), end: at2.t + W, speech: false }).length, 0);
});

test('voice that is not eligible costs no recognizer work at all', () => {
  const rec = fakeRecognizer(() => word('X'));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 300, true);
  feed(gate, at, 100, false);
  const before = rec.streams.length;
  feed(gate, at, 800, true); // 100 ms after the first: the same utterance, never a start
  assert.strictEqual(rec.streams.length, before, 'no new stream');
});

test('a long utterance is let go of: the recognizer stops after a few seconds of one that is not the name', () => {
  const rec = fakeRecognizer(() => word('SOMETHING ELSE ENTIRELY'));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 1000, false);
  feed(gate, at, 6000, true);
  assert.ok(rec.streams.at(-1).fed < 3 * 16000 + 3 * W, `fed ${rec.streams.at(-1).fed}`);
});

test('reset forgets the segment; after it the next voice is a start again', () => {
  const rec = fakeRecognizer(() => word('MAX'));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 400, true);
  gate.reset();
  const spots = [...feed(gate, at, 300, true), ...feed(gate, at, 300, false)];
  assert.strictEqual(spots.length, 1);
});

test('a first word still being made out is not given up on: "MA" on its way to "MAX"', () => {
  const rec = fakeRecognizer((fed) => (fed < 7000 ? word('MA') : word('MAX')));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 1000, false);
  feed(gate, at, 500, true);
  assert.strictEqual(feed(gate, at, 300, false).length, 1);
});

test('"hey max" and a greeting the recognizer wrote another way ("he max") are the name called; a greeting alone is not yet anything', () => {
  for (const said of ['HEY MAX', 'HE MAX', 'HI MAX OPEN YOU TUBE', 'OK MAX']) {
    const rec = fakeRecognizer(() => word(said));
    const gate = createNameGate({ recognizer: rec, names: ['max'] });
    const at = { t: 0 };
    feed(gate, at, 1000, false);
    const spots = [...feed(gate, at, 500, true), ...feed(gate, at, 300, false)];
    assert.strictEqual(spots.length, 1, said);
    assert.strictEqual(spots[0].keyword, 'max', said);
  }
  const rec = fakeRecognizer(() => word('HEY'));
  const gate = createNameGate({ recognizer: rec, names: ['max'] });
  const at = { t: 0 };
  feed(gate, at, 1000, false);
  feed(gate, at, 300, true);
  assert.deepStrictEqual(feed(gate, at, 300, false), []);
  const rec2 = fakeRecognizer(() => word('HE MAXED OUT'));
  const gate2 = createNameGate({ recognizer: rec2, names: ['max'] });
  const at2 = { t: 0 };
  feed(gate2, at2, 1000, false);
  feed(gate2, at2, 800, true);
  assert.deepStrictEqual(feed(gate2, at2, 300, false), []);
});

test('a greeting mushed by the room ("the max", "a max", "eh max") is the name called, but only when the name ends it', () => {
  for (const said of ['THE MAX', 'A MAX', 'EH MAX', 'AY MAX', 'ARE MAX']) {
    const gate = createNameGate({ recognizer: fakeRecognizer(() => word(said)), names: ['max'] });
    const at = { t: 0 };
    feed(gate, at, 1000, false);
    const spots = [...feed(gate, at, 500, true), ...feed(gate, at, 300, false)];
    assert.strictEqual(spots.length, 1, said);
  }
  for (const said of ['THE MAXIMUM IS TEN', 'A MAX OF FIVE', 'THE MAX SPEED', 'ARE MAX READY', 'THE BUDDY SYSTEM']) {
    const gate = createNameGate({ recognizer: fakeRecognizer(() => word(said)), names: ['max', 'buddy'] });
    const at = { t: 0 };
    feed(gate, at, 1000, false);
    const spots = [...feed(gate, at, 800, true), ...feed(gate, at, 300, false)];
    assert.strictEqual(spots.length, 0, said);
  }
  for (const said of ['YO MAX OPEN CHROME', 'OYE MAX VOLUME DOWN', 'ARRE MAX STOP']) {
    const gate = createNameGate({ recognizer: fakeRecognizer(() => word(said)), names: ['max'] });
    const at = { t: 0 };
    feed(gate, at, 1000, false);
    assert.strictEqual([...feed(gate, at, 800, true), ...feed(gate, at, 300, false)].length, 1, said);
  }
});

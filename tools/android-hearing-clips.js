'use strict';

/**
 * Makes the speech clips the Android device test of the sharper ears feeds the wake engine
 * (android/app/src/androidTest/.../HearingEarsDeviceTest.kt): the same voices and sentences as the real-model tests of
 * test/hearing-worker.test.js, spoken by the Mac's `say`, as 16 kHz mono 16-bit WAV, written to
 * android/app/src/androidTest/assets/hearing/. The file names are what the device test reads: <voice>-<words>.wav with
 * every run of non-word characters turned into "_". Needs macOS.
 *
 *   node tools/android-hearing-clips.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const TO = path.join(__dirname, '..', 'android', 'app', 'src', 'androidTest', 'assets', 'hearing');

// "hey buddy" and the same with a request in the same breath: the Mac's test catches at least 7 of the 8.
const WAKE_VOICES = ['Rishi', 'Samantha', 'Daniel', 'Flo (English (US))'];
const WAKE_TEXTS = ['hey buddy', 'hey buddy, open youtube on chrome'];
// Near misses: none may wake it.
const NEAR_TEXTS = ['hey daddy', 'hello everybody', 'hey baby', 'he is a body builder'];
// Sentences with the name or "buddy" in them, and other names, for a buddy called Max: none may wake it.
const NAME_VOICES = ['Samantha', 'Daniel', 'Rishi'];
const NAME_TEXTS = ['the maximum is ten', 'a max of five', 'the buddy system', 'hey mike', 'maximum', 'I am at max level', 'what is the max speed of a car', 'mix it', 'text me', 'relax'];

// Conversation mode (src/main/wake.js), said with no wake phrase in the quiet after an answer: a question, and a goodbye that ends it (a lone "thanks" has under the 600 ms of voice that count).
const FOLLOW_VOICES = ['Samantha', 'Daniel'];
const FOLLOW_TEXTS = ['what is the capital of France', 'thank you very much'];

const fileOf = (voice, text) => `${voice.replace(/\W+/g, '_')}-${text.replace(/\W+/g, '_')}.wav`;

const clips = new Map();
for (const voice of WAKE_VOICES) for (const text of [...WAKE_TEXTS, ...NEAR_TEXTS]) clips.set(fileOf(voice, text), [voice, text]);
for (const voice of NAME_VOICES) for (const text of NAME_TEXTS) clips.set(fileOf(voice, text), [voice, text]);

for (const voice of FOLLOW_VOICES) for (const text of FOLLOW_TEXTS) clips.set(fileOf(voice, text), [voice, text]);

fs.mkdirSync(TO, { recursive: true });
for (const [file, [voice, text]] of clips) {
  execFileSync('say', ['-v', voice, '-o', path.join(TO, file), '--data-format=LEI16@16000', text]);
}
console.log(`wrote ${clips.size} clips to ${path.relative(process.cwd(), TO)}`);

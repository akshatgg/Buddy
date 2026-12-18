'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { isPlainQuestion } = require('../shared/question-rules');

test('plain questions: what, who, when, where, how, why, kya, kaun, kab, kaise, tell me', () => {
  for (const q of [
    'what time is it', "What's the capital of France?", 'who is the prime minister of India', 'when is Diwali this year',
    'where is Goa', 'why is the sky blue', 'kya time hua hai', 'kaun hai India ka PM', 'kab hai Holi', 'kaise ho', 'kitne baje hain',
    'tell me a joke', 'tell me what time it is', 'batao 5 ka table', 'how many days are in a leap year',
    'how do I close a window', 'how to open a PDF in Word', 'youtube kaise kholte hain', 'is it going to rain today', 'does Mumbai have a beach?',
  ]) assert.strictEqual(isPlainQuestion(q), true, q);
});

test('a request to act or to look at the screen or an app is not a plain question', () => {
  for (const q of [
    'open YouTube', 'search YouTube for lofi music', 'click the blue button', 'type hello', 'send it to Priya', 'play some music',
    'go to amazon.in', 'scroll down', 'close this window', 'fill the form', 'apply to this job', 'write a reply to this mail',
    'what time is it, then open Clock', 'what is on my screen', 'what does this page say?', 'who sent this mail in my app',
    'can you open youtube', 'kya tum youtube khol sakte ho', 'youtube kholo', 'dark mode on karo', 'turn up the volume',
    'make a folder Trip on my Desktop', 'what is the time and send it to Rahul', '',
  ]) assert.strictEqual(isPlainQuestion(q), false, q);
});

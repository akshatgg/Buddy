'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { echoesPrompt, PROMPT } = require('../shared/prompt-echo');

test('the whole prompt, and a run of its words in order, are echoes (the exact rules)', () => {
  assert.strictEqual(echoesPrompt(PROMPT), true);
  assert.strictEqual(echoesPrompt('Buddy, Chrome, YouTube, Spotify, WhatsApp.'), true);
  assert.strictEqual(echoesPrompt('arijit singh gaane chalao'), true);
  assert.strictEqual(echoesPrompt(''), false);
  assert.strictEqual(echoesPrompt('Chrome'), false, 'one word may be what was said');
  assert.strictEqual(echoesPrompt('volume'), false);
});

test('a garbled echo of the prompt (the live one) and a reordered-free run of its words are caught', () => {
  for (const said of [
    'Buddy, Cri-Tube, Sotify, WhatsApp, Arijit Singh, gaane, chahiye.',
    'Chrome YouTube Spotify WhatsApp Arijit Singh gaane chalao kholo',
    'Buddy, Chrome, Youtub, Spotify, Whatsap, Arijit Singh, gane, chalao.',
    'Chrome, YouTube, Spotify, WhatsApp, Arijit Singh, gaane, volume, kal',
  ]) assert.strictEqual(echoesPrompt(said), true, said);
});

test('real requests are never echoes', () => {
  for (const said of [
    'Arijit Singh ke gaane chalao', 'Buddy, open WhatsApp', 'open Chrome and play Arijit Singh', 'Spotify pe Arijit Singh ke gaane chalao',
    'volume kam karo', 'mujhe kal ka weather chahiye', 'open YouTube', 'Chrome kholo aur YouTube pe Arijit Singh ke gaane chalao',
    'what time is it', 'Hey Buddy, volume down', 'play Arijit Singh gaane on Spotify and open WhatsApp',
  ]) assert.strictEqual(echoesPrompt(said), false, said);
});

test('words must be in the prompt\'s order, and most of the text must be prompt words', () => {
  assert.strictEqual(echoesPrompt('chahiye mujhe kal namaste volume kholo chalao gaane singh arijit whatsapp spotify youtube chrome buddy'), false);
  assert.strictEqual(echoesPrompt('Buddy Chrome YouTube Spotify WhatsApp Arijit Singh and then I went to the market yesterday evening'), false);
});

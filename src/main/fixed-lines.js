'use strict';

/**
 * Buddy's short lines that are always the same words, said by voice: after "Hey <name>", when it is busy, when it cannot reach the
 * internet, and the answers to "Send it?". Their sound is made once per voice and kept (line-cache.js), so that they are never late.
 */
const { WAKE_LINES, VOICE_LINES } = require('../../shared/voice-words');
const { BUSY_LINE } = require('./wake');

const FIXED_LINES = [
  WAKE_LINES.yes,
  BUSY_LINE,
  VOICE_LINES.noInternet,
  VOICE_LINES.sent,
  VOICE_LINES.notSent,
  VOICE_LINES.notNow,
  VOICE_LINES.didntCatch,
  VOICE_LINES.didntSend,
  VOICE_LINES.didntCall,
];

module.exports = { FIXED_LINES };

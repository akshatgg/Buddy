'use strict';

/**
 * A follow-up (conversation mode, no wake phrase) with less than FOLLOW.minSpeechMs of voice is usually a cough or a click
 * that Whisper wrote words for. But a few real words are this short: "thanks", "bas", "pause", "next", "mute". A follow-up
 * of at least FOLLOW.shortMinMs and under minSpeechMs ("short") is acted on only when it is one of those: a goodbye (the
 * conversation ends) or an instant command (the one parser the instant-command path uses). Anything else short is dropped,
 * as a hallucination is. The one rule, shared so the phones decide the same way (src/main/wake.js is the Mac/Windows caller).
 */

const { isStopPhrase } = require('./hearing-rules');
const { parseCommands } = require('./quick-parse');

/** Whether the words of a short follow-up may be acted on: a stop phrase or an instant command. `names`: Buddy's name(s). */
function shortFollowAllowed(words, names = []) {
  const list = (Array.isArray(names) ? names : [names]).filter(Boolean);
  if (!String(words || '').trim()) return false;
  if (isStopPhrase(words, list.join(' '))) return true;
  return Boolean(parseCommands(words, list));
}

module.exports = { shortFollowAllowed };

'use strict';

/**
 * Whether what the person said is a plain question: something to answer in words, never a job on their screen. A
 * reply of kind "do" to one is a mistake (the chat AI starts the computer agent for "what time is it"): actions.js
 * asks again for a direct answer. Careful in one direction only: a request that names an action (open, click,
 * send, ...) or the screen or an app is not a plain question, so a real job is never turned into an answer.
 */

// A question starts with one of these (after "hey", "please" or "can you tell me").
const QUESTION_START = /^(?:(?:hey|hi|ok|okay|please|buddy|so|and|zara|ek baat|batao|bata do|bataiye|tell me|can you tell me|could you tell me|do you know)[\s,]+)*(?:what|what's|whats|who|who's|whos|whose|when|where|which|why|how|kya|kaun|kon|kab|kahan|kaha|kaise|kaisa|kaisi|kyun|kyu|kyon|kitna|kitne|kitni|kis|konsa|kaunsa|is|are|was|were|does|did|do you know|tell me|batao|bata do|bataiye)\b/i;
// "How do I open ...", "youtube kaise kholte hain": words about an action, not the action: a question however it goes on.
const HOW_TO = /^(?:how (?:do|can|should|would|to|did|does)\b|what does\b.*\bmean\b|why (?:do|does|is|are|did)\b)|\bkaise\b/i;
const ACTION = new RegExp(`\\b(?:${[
  'open', 'click', 'type', 'send', 'play', 'search', 'go to', 'scroll', 'close', 'fill', 'apply', 'write', 'reply', 'press', 'select', 'copy', 'paste',
  'delete', 'save', 'download', 'install', 'launch', 'start', 'stop', 'pause', 'mute', 'unmute', 'turn', 'switch', 'set', 'change', 'make', 'create',
  'find', 'show me', 'take', 'call', 'message', 'mail', 'email', 'book', 'order', 'buy', 'pay', 'post', 'upload', 'share', 'drag', 'move', 'rename',
  'kholo', 'khol', 'karo', 'kar do', 'bhejo', 'bhej', 'chalao', 'chala', 'likho', 'likh', 'band', 'lagao', 'hatao', 'dhundo', 'dikhao', 'badlo',
].map((w) => w.replace(' ', '\\s+')).join('|')})\\b`, 'i');
// The screen or an app named: the request is about what is there, which Buddy has to look at.
const SCREEN = /\b(?:screen|window|tab|desktop|folder|page|app|this mail|my mail|inbox|document|file)\b/i;

function isPlainQuestion(text) {
  const t = String(text ?? '').trim();
  if (!t) return false;
  if (SCREEN.test(t) && !HOW_TO.test(t)) return false;
  if (HOW_TO.test(t)) return !/\b(?:and|then)\s+(?:open|click|send|type|play|search|close|write|reply)\b/i.test(t);
  if (!QUESTION_START.test(t)) return false;
  return !ACTION.test(t);
}

module.exports = { isPlainQuestion };

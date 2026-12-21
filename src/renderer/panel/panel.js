'use strict';
/* global ChatView, ClaudeCli, VoiceTiming, VoiceEarly */

/*
 * The panel is a chat. The main process keeps the chat and sends all of it after every change (src/main/actions.js);
 * this page only draws it, and sends what the person types and the buttons they click. What to draw for each item
 * comes from chat-view.js. Every word from the chat is put in as text, never as HTML.
 *
 * The list is drawn anew on every change, so it is not a live region (a screen reader would read the whole chat out
 * again each time): what is new in it is read out through #announce instead.
 *
 * The panel also listens: it records what is said, works out when the person has finished (voice-timing.js), has it
 * written down through Buddy's server, and sends the words as if they had been typed.
 *
 * Claude mode (the end of this file) shows a Claude Code session from the person's terminal instead of the chat: the
 * sessions running now to pick from, then the one picked as it goes on. The box then types into that terminal.
 */

const $ = (id) => document.getElementById(id);
const { canSend, itemParts, selectionPreview, speaker, spokenLine, thinkingLine } = ChatView;
const { exampleLine, jobHeading } = ChatView; // a Claude Code job in the chat
const { instinctOf, whereLine, boxPlaceholder } = ChatView; // Instinct mode
const {
  rows: cliRows, inline: cliInline, blocks: cliBlocks, tableLines, workingVerb,
  statusLine, workerList, command, suggestions, helpLines, costLines, MODEL_LABELS, EFFORTS, EFFORT_LABELS,
  noSuchEffort, pickerOpen, pickerMove, pickerEffort, pickerPick, pickerApply,
} = ClaudeCli; // Claude mode, as the terminal draws it
const { createVoiceTiming, levelOf, recordingMime, listensOnOpen } = VoiceTiming;
const { createEarly, endOf, resolveWords } = VoiceEarly;

let state = null; // the chat as the main process sent it last
let sending = false; // a message is on its way: the next one waits until its answer is in
let generation = 0; // counts how often the panel has been opened; an answer to a request from an earlier opening is stale
let newest = null; // the last item and whether the buddy was thinking, as last drawn: something new there scrolls to it
let heard = null; // what a screen reader was told of each item, by id; null until the chat is first drawn
const acting = new Set(); // the items whose button was clicked and is still being done, so that a second click waits
let fixIn = ''; // where Open Settings on the line under the box goes ('' when the line has no such button)
let voice = 'idle'; // the listening: 'idle', 'starting' (opening the microphone), 'listening' or 'writing' (writing it down)
let listen = null; // what a listening holds while it records: the microphone, the recorder, the meter, the timing
let voiceTurn = 0; // counts the listenings; what comes back for one that was stopped meanwhile is dropped
let holding = false; // the hold-to-talk key is down (main says so); cleared whenever a listening ends, the panel opens or hides
const HOLD_MAX_MS = 30000; // a held key listens at most this long (a key stuck down, or forgotten)
let mode = 'chat'; // what the panel shows: 'chat' (the buddy's chat), or 'claude' (Claude mode, the end of this file)
// Claude mode: the session shown (null while the sessions are listed), the id the last open asked for, whether words
// are on their way to its terminal, and the newest item drawn.
// notes: the answers to slash commands, at the end of the session; picker: the /model picker while it is open (or null);
// tick: redraws while a worker runs.
const claude = { session: null, asked: null, talking: false, newest: 0, open: new Set(), notes: [], picker: null, nextNote: 1, tick: null };

function show(el, visible) {
  el.hidden = !visible;
}

function make(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/**
 * A line under the box for a message, a click or a recording that did not go through. With `settingsCode`, it has an
 * Open Settings button that opens Settings where the fix is (the microphone: 'no_microphone').
 */
$('stop-job').addEventListener('click', () => window.buddy.stopJob());

function showSendError(message, settingsCode = '') {
  fixIn = message ? settingsCode : '';
  $('send-error-text').textContent = message || '';
  show($('send-error-settings'), Boolean(fixIn));
  show($('send-error'), Boolean(message));
}

function drawButtons(parts) {
  const row = make('div', 'actions');
  for (const { button, label, primary } of parts.buttons) {
    let look = primary ? 'btn small primary' : 'btn small';
    if (parts.kind === 'event') look = 'btn small quiet'; // a small line's Undo reads like a link
    const b = make('button', look, label);
    b.type = 'button';
    b.disabled = acting.has(parts.id);
    b.addEventListener('click', () => act(parts.id, button, row));
    row.append(b);
  }
  return row;
}

/**
 * One item of the chat: yours on the right, the buddy's on the left, what happened as a small line in the middle. A
 * message starts with who it is from ("You:", "Aarav:"), for screen readers only: the side it is on says it to the eye.
 */
function drawItem(parts, buddyName) {
  const li = make('li', `item ${parts.kind}${parts.from ? ` from-${parts.from}` : ''}`);
  if (parts.kind === 'event') {
    li.append(make('p', 'text', parts.text));
    if (parts.buttons.length) li.append(drawButtons(parts));
    return li;
  }
  if (parts.kind === 'job') return drawJob(li, parts, buddyName);
  const bubble = make('div', 'bubble');
  bubble.append(make('span', 'visually-hidden', `${speaker(parts.kind, buddyName, parts.from)} `));
  if (parts.kind === 'instinct') { // the chat with Instinct: what you sent it on the right, its own words on the left, each labelled
    bubble.append(make('p', 'who', parts.from === 'you' ? 'To Instinct' : 'Instinct'));
  }
  if (parts.say) bubble.append(make('p', 'say', parts.say));
  if (parts.text) bubble.append(make('p', 'text', parts.text));
  if (parts.notes.length) {
    const notes = make('ul', 'notes');
    notes.append(...parts.notes.map((note) => make('li', '', note)));
    bubble.append(notes);
  }
  if (parts.buttons.length) bubble.append(drawButtons(parts));
  li.append(bubble);
  return li;
}

/**
 * A Claude Code job: a bubble on the buddy's side with where it works, its newest lines while it runs (a small spinner
 * beside the last one), and its summary once it is done.
 */
function drawJob(li, parts, buddyName) {
  const bubble = make('div', 'bubble');
  bubble.append(make('span', 'visually-hidden', `${speaker(parts.kind, buddyName)} `));
  bubble.append(make('p', 'say', jobHeading(parts)));
  if (parts.lines.length) {
    const lines = make('ul', `lines${parts.done ? '' : ' live'}`);
    lines.append(...parts.lines.map((line) => make('li', '', line)));
    bubble.append(lines);
  }
  if (parts.done && parts.text) bubble.append(make('p', 'text', parts.text));
  if (parts.buttons.length) bubble.append(drawButtons(parts));
  li.append(bubble);
  return li;
}

/**
 * Reads out to a screen reader the items that are new in the chat, or that changed (an Undo that was used), and not
 * the person's own messages: they wrote them. What was there when the chat was first drawn is not read out.
 */
const isMine = (p) => p.kind === 'you' || (p.kind === 'instinct' && p.from === 'you'); // what the person wrote (to Buddy or to Instinct)

function announce(parts, buddyName) {
  const now = new Map(parts.map((p) => [p.id, spokenLine(p, buddyName)]));
  const lines = heard ? parts.filter((p) => !isMine(p) && heard.get(p.id) !== now.get(p.id)).map((p) => now.get(p.id)) : [];
  heard = now;
  // New lines each time, so that the same words twice (two answers alike) are read out twice too.
  if (lines.length) $('announce').replaceChildren(...lines.map((line) => make('p', '', line)));
}

/**
 * The list is drawn anew on every change, which takes the keyboard focus with it when it was on one of its buttons:
 * then it goes back to the box, so that the person can type on. Not when they put it somewhere else, or are selecting
 * words in the chat to copy them.
 */
function focusBoxIfLost() {
  const at = document.activeElement;
  if (at && at !== document.body && at.isConnected) return;
  const selection = document.getSelection();
  if (selection && !selection.isCollapsed) return;
  $('box').focus();
}

function updateSend() {
  if (mode === 'claude') {
    $('send').disabled = !(claude.session && !claude.talking && voice !== 'writing' && $('box').value.trim());
    return;
  }
  const ready = Boolean(state) && voice !== 'writing' && canSend({ busy: state.busy || sending, text: $('box').value, selection: state.selection });
  $('send').disabled = !ready;
}

/** Shows the newest item: its end, or its start when it is taller than the list (a long mail is read from the top). */
function scrollToNewest() {
  const chat = $('chat');
  const last = $('items').lastElementChild;
  if (last && !state.busy && last.offsetHeight > chat.clientHeight) {
    chat.scrollTop = last.offsetTop - 8; // the list is the item's offset parent (panel.css)
  } else {
    chat.scrollTop = chat.scrollHeight;
  }
}

/** The "Instinct" button (only where there is an Instinct), whether it is pressed, and what the box says while the mode is on. */
function drawInstinct() {
  const i = instinctOf(state);
  show($('instinct-mode'), i.available);
  $('instinct-mode').setAttribute('aria-pressed', String(i.on));
  $('box').setAttribute('aria-label', i.on && mode !== 'claude' ? 'Message Instinct' : 'Tell me what to do');
}

let instinctWasOn = false; // Instinct mode as the last state had it: it turning on (from Settings) takes the panel out of Claude mode

/** Back to the buddy's chat from Claude mode. */
function leaveClaude() {
  mode = 'chat';
  claude.session = null;
  window.buddy.claudeClose();
  stopTicking();
  applyMode();
}

function render({ scroll = false } = {}) {
  const s = state;
  // Instinct mode and Claude mode are never on together: the mode turning on takes the panel out of Claude mode.
  const instinctOn = instinctOf(s).on;
  if (instinctOn && !instinctWasOn && mode === 'claude') leaveClaude();
  instinctWasOn = instinctOn;
  $('who').textContent = s.buddyName || 'Buddy';
  $('where').textContent = whereLine(s, mode === 'claude');
  drawInstinct();
  if (mode !== 'claude') $('box').placeholder = boxPlaceholder(voice, s, PLACEHOLDERS[voice]);
  $('greeting').textContent = s.greeting || 'Hi! What should we do?';
  const example = exampleLine(s.exampleProject); // a job in their project, when they have one (Claude Code)
  $('example-code').textContent = example;
  show($('example-code'), Boolean(example));
  show($('example-sep'), Boolean(example));

  const parts = (Array.isArray(s.chat) ? s.chat : []).map(itemParts).filter(Boolean);
  const focusInList = $('items').contains(document.activeElement);
  $('items').replaceChildren(...parts.map((p) => drawItem(p, s.buddyName)));
  if (focusInList) focusBoxIfLost();
  announce(parts, s.buddyName);
  show($('empty'), parts.length === 0);
  // Written only when it changes: the line is read out whenever its words are written.
  const thinking = thinkingLine(s.buddyName);
  if ($('thinking').textContent !== thinking) $('thinking').textContent = thinking;
  show($('thinking'), Boolean(s.busy));
  show($('stop-job'), s.job === true); // a job is running: Stop ends it

  $('notice-text').textContent = s.notice || '';
  show($('notice-fix'), Boolean(s.noticeFix));
  show($('notice'), Boolean(s.notice));
  $('selection-text').textContent = s.selection ? `“${selectionPreview(s.selection)}”` : '';
  show($('selection'), Boolean(s.selection));
  updateSend();

  // Scrolled when something new came in at the bottom, not when an older item changed (its Undo used, say), so
  // that the list stays where the person is reading.
  const now = { id: parts.length ? parts[parts.length - 1].id : null, busy: Boolean(s.busy) };
  if (scroll || !newest || now.id !== newest.id || (now.busy && !newest.busy)) scrollToNewest();
  newest = now;
  if (mode === 'claude') applyMode(); // the chat changed behind Claude mode: what it shows stays hidden
}

async function send({ spoken = false } = {}) {
  cancelListening(); // ↩ or the send button while listening: what was typed goes, and nothing of the listening
  if (mode === 'claude') return talkToClaude();
  if (!state || !canSend({ busy: state.busy || sending, text: $('box').value, selection: state.selection })) return;
  const mine = generation;
  const message = $('box').value.trim();
  $('box').value = '';
  showSendError('');
  sending = true;
  updateSend();
  let r;
  try {
    r = await window.buddy.send(message, { spoken }); // an empty message with a selection fixes the selection
  } finally {
    if (mine === generation) {
      sending = false;
      updateSend();
    }
  }
  if (mine !== generation || r.ok) return; // the answer (or what went wrong) is in the chat by now
  if (!$('box').value) $('box').value = message; // it did not go: the words are given back, to send again
  showSendError(r.error.message);
  updateSend();
}

async function act(id, button, row) {
  if (acting.has(id)) return;
  const mine = generation;
  acting.add(id);
  for (const b of row.querySelectorAll('button')) b.disabled = true;
  showSendError('');
  let r;
  try {
    r = await window.buddy.act(id, button);
  } finally {
    if (mine === generation) {
      acting.delete(id);
      render();
      // Still this opening of the panel. Where it stayed open (Copy, Not now, Try again, Undo on "Remembered"), the
      // button that was clicked went with the list drawn again: the keyboard goes back to the box.
      focusBoxIfLost();
    }
  }
  if (mine === generation && !r.ok) showSendError(r.error.message);
}

const box = $('box');
box.addEventListener('input', () => {
  window.buddy.hush(); // typing ends any question Buddy is asking out loud
  cancelListening(); // typing stops listening, and nothing of it is sent
  updateSend();
  showSuggest();
});
box.addEventListener('keydown', (e) => {
  if (pickerKey(e)) return;
  // Tab takes the first suggested command.
  if (e.key === 'Tab' && !e.shiftKey && !$('claude-suggest').hidden) {
    e.preventDefault();
    $('claude-suggest').querySelector('button')?.click();
    return;
  }
  // ↩ sends and ⇧↩ starts a new line. While an input method is composing (Hindi, Devanagari), ↩ belongs to it.
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  send();
});
$('send').addEventListener('click', () => {
  send();
  box.focus();
});
$('drop-selection').addEventListener('click', async () => {
  const r = await window.buddy.dropSelection();
  if (!r.ok) showSendError(r.error.message);
  box.focus();
});
$('close').addEventListener('click', closePanel);
$('settings').addEventListener('click', () => {
  cancelListening();
  window.buddy.openSettings();
});
$('send-error-settings').addEventListener('click', () => {
  cancelListening(); // Settings takes the focus: what was being said is not sent
  if (fixIn) window.buddy.openSettings(fixIn);
});
// Allow on the notice (Accessibility): straight to the page in System Settings where it is switched on.
$('notice-fix').addEventListener('click', () => {
  cancelListening();
  if (state?.noticeFix) window.buddy.openSettings(state.noticeFix);
});

/** ✕ and Esc: the panel closes, and a listening ends with it (nothing of it is sent). */
function closePanel() {
  cancelListening();
  window.buddy.close();
}

document.addEventListener('keydown', (e) => {
  if (e.isComposing) return; // Esc belongs to the input method while it is composing
  if (e.key === 'Escape') {
    if (mode === 'claude' && claude.picker) { // the picker first, wherever the focus is
      claude.picker = null;
      drawClaude(claude.session);
      return;
    }
    closePanel();
  }
});

window.buddy.onOpen((s) => {
  generation += 1;
  // A listening from before this opening ends here, and nothing of it is sent: the person opened the panel again (or closed
  // it on purpose and opened it). What is already being written down goes on.
  holding = false;
  if (voice === 'listening' || voice === 'starting') cancelListening();
  sending = false;
  acting.clear();
  heard = null; // what is in the chat as it opens is not read out: only what comes after
  showSendError('');
  if (!s.resumed) box.value = ''; // a new chat starts with an empty box; a resumed one keeps what was typed
  state = s;
  render({ scroll: true });
  box.focus();
  if (mode === 'claude') claudeReopen();
  if (listensOnOpen(s.voice, { busy: s.busy })) startListening({ byItself: true });
});

window.buddy.onState((s) => {
  state = s;
  render();
});

/* ---- Voice: the panel listens, and what was said is written down and sent ---- */

const LEVEL_EVERY_MS = 100; // how often the loudness is looked at, and sent to main: at most 10 times a second
const SLICE_MS = 250; // the recorder hands over what it has this often, so the recording's size is known as it grows
const MAX_RECORDING_BYTES = 2_000_000; // about 2 MB: the most Buddy's server takes
const RECORDING_TYPE = 'audio/webm;codecs=opus';
const FULL_BARS_LEVEL = 0.25; // the bars stand at their full height at this loudness (a voice is mostly under it)
const MIC_SETTINGS = 'no_microphone'; // Open Settings for the microphone: Permissions on the Mac, Windows' own Settings
// How long the page waits, once the system says it is hidden, before it stops listening: a late "hidden" for a hide
// that is already over is followed by "shown" well within this.
const HIDDEN_SETTLE_MS = 300;
const PLACEHOLDERS = {
  idle: 'Tell me what to do…',
  starting: 'Tell me what to do…',
  listening: 'Listening… speak now',
  writing: 'Writing down what you said…',
};
// What 🎤 does now, on its tooltip: while what was said is written down, it drops that.
const MIC_TITLES = { idle: 'Talk', starting: 'Cancel', listening: 'Done talking: send it', writing: 'Stop writing it down' };
const VOICE_WORDS = {
  off: "Voice isn't set up yet.",
  notCaught: "I didn't catch that. Try again, or type.",
  allowMac: 'Allow the microphone in Settings.',
  allowWindows: 'Turn on the microphone in Windows Settings → Privacy & security → Microphone.',
  noMic: "I can't find a microphone.",
  micFailed: "I couldn't use the microphone. Try again.",
  notWritten: "I couldn't write down what you said. Try again.",
  wait: 'Wait for my answer first.',
};

/**
 * Draws the listening: 🎤 glows while it listens, the bars follow the voice, the box says what is going on. The box can
 * still be typed in while what was said is written down: typing stops that.
 */
function setVoice(next) {
  voice = next;
  const on = next === 'starting' || next === 'listening';
  $('box-frame').classList.toggle('listening', next === 'listening');
  $('box-frame').classList.toggle('writing', next === 'writing');
  const talkingToClaude = mode === 'claude' && claude.session && (next === 'idle' || next === 'starting');
  $('box').placeholder = talkingToClaude ? CLAUDE_WORDS.placeholder(claude.session.title || claude.session.name) : boxPlaceholder(next, mode === 'claude' ? null : state, PLACEHOLDERS[next]);
  $('mic').setAttribute('aria-pressed', String(on));
  $('mic').title = MIC_TITLES[next];
  show($('voice-bars'), next === 'listening' || next === 'writing');
  if (next !== 'listening') drawBars([0, 0, 0]);
  // What the box says, for a screen reader too (its placeholder is not read out as it changes).
  if (next === 'listening' || next === 'writing') $('announce').replaceChildren(make('p', '', PLACEHOLDERS[next]));
  updateSend();
}

/** Listening ends with something to tell the person, on the line under the box. */
function voiceProblem(message, settingsCode = '') {
  setVoice('idle');
  showSendError(message, settingsCode);
}

/** What to say when the microphone could not be opened, and whether Settings has the fix. */
function micProblem(err, system) {
  if (system === 'win32') return { message: VOICE_WORDS.allowWindows, settings: true }; // Windows blocks it in its own Settings
  const name = err?.name;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { message: VOICE_WORDS.noMic, settings: false };
  if (system === 'darwin' && (name === 'NotAllowedError' || name === 'SecurityError')) return { message: VOICE_WORDS.allowMac, settings: true };
  return { message: VOICE_WORDS.micFailed, settings: false };
}

/**
 * Starts listening: as the panel opens (`byItself`, when the person wants that) or on 🎤. Main says first whether
 * the microphone may be used (on the Mac, macOS asks the person the first time); then it is opened and recorded.
 */
async function startListening({ byItself = false, hold = false } = {}) {
  if (voice !== 'idle' || !state) return;
  if (state.voice?.on !== true) {
    if (!byItself) showSendError(VOICE_WORDS.off);
    return;
  }
  const system = state.voice.system;
  const turn = ++voiceTurn;
  const stillMine = () => turn === voiceTurn; // not stopped meanwhile (typing, 🎤, Esc, the panel hidden or opened again)
  // Listening by itself, a microphone that cannot be used says nothing: the person did not ask for it, and would see
  // the same red line at every opening. On 🎤 it says what to do.
  const problem = (message, settingsCode = '') => (byItself ? setVoice('idle') : voiceProblem(message, settingsCode));
  const micFix = (err) => {
    const fix = micProblem(err, system);
    return problem(fix.message, fix.settings ? MIC_SETTINGS : '');
  };
  showSendError('');
  setVoice('starting');

  let access;
  try {
    access = await window.buddy.micAccess();
  } catch {
    access = { ok: false, error: { message: VOICE_WORDS.micFailed } };
  }
  if (!stillMine()) return;
  if (!access.ok) return problem(access.error.message);
  // Refused by the system (macOS, or Windows' privacy switch): said as a refused recording would be.
  if (['denied', 'restricted', 'not-determined'].includes(access.mic)) return micFix({ name: 'NotAllowedError' });

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    if (!stillMine()) return;
    return micFix(err);
  }
  if (!stillMine()) {
    for (const track of stream.getTracks()) track.stop(); // it came too late: let go of it at once
    return;
  }
  try {
    listen = record(stream, { hold });
  } catch {
    return problem(VOICE_WORDS.micFailed);
  }
  setVoice('listening');
  window.buddy.listening(true);
  // The key was let go while the microphone was still being opened: nothing was heard, and it says so.
  if (hold && !holding) finishListening('release');
}

/**
 * Records the microphone's stream (WebM/Opus where the browser has it) and measures how loud it is (an AnalyserNode),
 * looked at every 100 ms. Throws, with the microphone let go of, when either cannot be set up.
 */
function record(stream, { hold = false } = {}) {
  // A listening that began for a held key: the quiet never ends it, only the key let go (or 30 s). Chosen per listening, here.
  const timing = hold ? createVoiceTiming({ quietMs: Infinity, nothingMs: Infinity, maxMs: HOLD_MAX_MS }) : createVoiceTiming();
  const rec = { stream, chunks: [], bytes: 0, timing, startedAt: performance.now(), recent: [0, 0], flushing: [] };
  // Early writing down (voice-early.js): after a short pause what was recorded so far is written down at once; if the
  // listening then ends with only quiet, those words are used and nothing waits for a second writing down.
  rec.early = createEarly({ snapshot: () => snapshotOf(rec), transcribe: (audio, mime) => window.buddy.transcribe(audio, mime) });
  try {
    rec.context = new AudioContext();
    rec.analyser = rec.context.createAnalyser();
    rec.analyser.fftSize = 2048;
    rec.samples = new Float32Array(rec.analyser.fftSize);
    rec.context.createMediaStreamSource(stream).connect(rec.analyser);
    const type = MediaRecorder.isTypeSupported(RECORDING_TYPE) ? { mimeType: RECORDING_TYPE } : {};
    rec.recorder = new MediaRecorder(stream, type);
    rec.recorder.addEventListener('dataavailable', (e) => {
      if (e.data.size) {
        rec.chunks.push(e.data);
        rec.bytes += e.data.size;
      }
      for (const done of rec.flushing.splice(0)) done(); // a snapshot asked for what the recorder had so far
    });
    rec.stopped = new Promise((resolve) => rec.recorder.addEventListener('stop', resolve, { once: true }));
    rec.recorder.addEventListener('error', () => {
      if (listen !== rec) return;
      cancelListening();
      showSendError(VOICE_WORDS.micFailed);
    });
    rec.recorder.start(SLICE_MS);
  } catch (err) {
    release(rec);
    throw err;
  }
  // The microphone went away (unplugged): what was said so far is sent, as when they stop talking.
  for (const track of stream.getAudioTracks()) {
    track.addEventListener('ended', () => {
      if (listen === rec) finishListening('mic-lost');
    });
  }
  rec.timer = setTimeout(() => look(rec), LEVEL_EVERY_MS);
  return rec;
}

/** Every 100 ms while listening: how loud it is, for the timing, the bars and main; and whether it has ended. */
function look(rec) {
  if (listen !== rec) return;
  // Hidden for a moment (see the visibilitychange below): the recorder is paused, and nothing of this time is measured.
  if (rec.recorder.state === 'paused') {
    rec.timer = setTimeout(() => look(rec), LEVEL_EVERY_MS);
    return;
  }
  rec.analyser.getFloatTimeDomainData(rec.samples);
  const level = levelOf(rec.samples);
  window.buddy.voiceLevel(level);
  drawBars([rec.recent[0] * 0.8, level, rec.recent[1] * 0.65]); // the newest in the middle, so that they ripple
  rec.recent = [level, rec.recent[0]];
  const now = performance.now() - rec.startedAt;
  rec.early.feed(level, now);
  let end = rec.timing.feed(level, now);
  if (end === 'listen' && rec.bytes >= MAX_RECORDING_BYTES) end = 'too-long';
  // The next look is set once this one is done, so the level goes to main at most 10 times a second.
  if (end === 'listen') rec.timer = setTimeout(() => look(rec), LEVEL_EVERY_MS);
  else finishListening(end); // 'done' and 'too-long' send what was said; 'nothing' (or noise alone) ends quietly
}

/**
 * The recording so far, for the early writing down: the recorder is asked for what it holds, and the chunks so far
 * (a start of the very recording that goes on, so what is sent is the same kind of WebM as the whole one) are sent as
 * { audio, mime }. Null when the listening is over, or the recording is too long to send.
 */
async function snapshotOf(rec) {
  // Never while the panel is hidden or in Claude mode: what was sent early has left the Mac even if the listening is cancelled.
  if (document.hidden || mode === 'claude') return null;
  if (listen !== rec || !rec.recorder || rec.recorder.state !== 'recording' || rec.bytes >= MAX_RECORDING_BYTES) return null;
  await new Promise((resolve) => {
    rec.flushing.push(resolve);
    setTimeout(resolve, 500); // a recorder that does not answer is not waited for
    try {
      rec.recorder.requestData();
    } catch {
      resolve();
    }
  });
  const mime = recordingMime(rec.recorder.mimeType);
  const audio = await base64Of(new Blob(rec.chunks.slice(), { type: mime }));
  return audio ? { audio, mime } : null;
}

/** The three bars' heights, from a dot (0.2) to full (1); the square root lets a quiet voice move them too. */
function drawBars(levels) {
  const bars = $('voice-bars').children;
  levels.forEach((level, i) => {
    const height = Math.min(1, Math.max(0.2, Math.sqrt(level / FULL_BARS_LEVEL)));
    bars[i].style.setProperty('--level', height.toFixed(2));
  });
}

/** Lets go of the microphone: the timer and the recording stop, every track is stopped, the AudioContext closed. */
function release(rec) {
  clearTimeout(rec.timer);
  if (rec.recorder && rec.recorder.state !== 'inactive') rec.recorder.stop();
  for (const track of rec.stream.getTracks()) track.stop();
  if (rec.context && rec.context.state !== 'closed') rec.context.close().catch(() => {});
}

/** The recording as plain base64 (no "data:…;base64," in front); '' when there is none or it cannot be read. */
function base64Of(blob) {
  return new Promise((resolve) => {
    if (!blob.size) return resolve('');
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      const comma = url.indexOf(',');
      resolve(comma < 0 ? '' : url.slice(comma + 1));
    };
    reader.onerror = () => resolve('');
    reader.readAsDataURL(blob);
  });
}

/**
 * Listening has ended, and `why` says how (voice-early.js endOf): by itself ('done', 'too-long', 'nothing'), 🎤 tapped
 * ('tap') or the held key let go ('release'), or the panel hidden or opened again meanwhile. The microphone is let go of
 * at once. What was said is never silently dropped: it is written down, put in the box and sent as if ↩ had been pressed
 * (only the person's own cancel, in cancelListening, drops it), and a tap or release with nothing heard says so.
 * The early words (written down while the person paused) are the answer when only quiet came after them: nothing is
 * sent to be written down a second time. Otherwise the whole recording is written down, as always.
 */
async function finishListening(why) {
  const rec = listen;
  if (!rec) return;
  const turn = voiceTurn;
  listen = null;
  holding = false;
  // One more look at how loud it is now: a word said since the last look (a quick tap) drops the early words.
  try {
    rec.analyser.getFloatTimeDomainData(rec.samples);
    rec.early.feed(levelOf(rec.samples), performance.now() - rec.startedAt);
  } catch { /* the page is going away */ }
  const verdict = endOf(why, { heardVoice: rec.timing.heardVoice(), heardAny: rec.timing.heardAny() });
  release(rec);
  window.buddy.listening(false);
  if (!verdict.send) {
    rec.early.cancel();
    setVoice('idle');
    if (verdict.say === 'nothing') showSendError(VOICE_WORDS.notCaught);
    else if (verdict.say === 'mic') showSendError(VOICE_WORDS.micFailed);
    return;
  }

  setVoice('writing');
  // The early words if they are back (nothing is written down again). If the early run is still on its way, the whole
  // recording is written down at the same time and whichever is good first is used; with no early run, the whole recording.
  const whole = async () => {
    await rec.stopped; // the recorder has handed over the last of the recording
    const mime = recordingMime(rec.recorder.mimeType);
    const audio = await base64Of(new Blob(rec.chunks, { type: mime }));
    if (!audio) return { ok: true, text: '' }; // no recording came of it: nothing was caught
    try {
      return await window.buddy.transcribe(audio, mime);
    } catch {
      return { ok: false, error: { message: VOICE_WORDS.notWritten } };
    }
  };
  const r = await resolveWords(rec.early, whole);
  if (turn !== voiceTurn) return; // stopped while it was being written down: nothing is sent
  // Hidden meanwhile (a click away): the words are still sent, spoken, so Buddy answers aloud and the chat has them. A panel
  // that was closed on purpose cancelled this listening before (main: panel:cancel-listening).
  setVoice('idle');
  if (!r.ok) return showSendError(r.error.message); // the server's own words (voice is busy, not set up, …)
  const words = typeof r.text === 'string' ? r.text.trim() : '';
  if (!words) return showSendError(VOICE_WORDS.notCaught);
  const typed = $('box').value.trimEnd();
  $('box').value = typed ? `${typed} ${words}` : words;
  // One message at a time: while the buddy is still answering, the words wait in the box, to send once it has.
  if (state.busy || sending) {
    updateSend();
    return showSendError(VOICE_WORDS.wait);
  }
  send({ spoken: !typed }); // words only by voice: Buddy answers out loud
}

/**
 * Stops listening, or writing down what was said, and nothing of it is sent: 🎤, typing, ↩, Esc, ✕, the panel hidden
 * or opened again. The microphone is let go of.
 */
function cancelListening() {
  holding = false;
  if (voice === 'idle') return;
  voiceTurn += 1;
  const rec = listen;
  listen = null;
  if (rec) {
    rec.early.cancel(); // the early words are thrown away with the rest, and are never sent
    release(rec);
    window.buddy.listening(false);
  }
  setVoice('idle');
}

// 🎤 starts listening. Tapped again while it listens, it is the person saying they are done: what was said is written
// down and sent (it is never thrown away). While the microphone is still being opened, or what was said is being written
// down, it drops that (and does not listen).
$('mic').addEventListener('click', () => {
  window.buddy.hush(); // the person's own turn: Buddy stops asking and listening first
  if (voice === 'listening') return finishListening('tap');
  if (voice !== 'idle') return cancelListening();
  startListening();
});
// The hold-to-talk key (Settings → General, main: key-watch.js) went down or came up: it listens while the key is held,
// and sends at once when it is let go.
window.buddy.onHold?.((phase) => {
  if (phase === 'start') {
    holding = true;
    if (voice === 'idle') startListening({ hold: true });
  } else if (phase === 'end') {
    holding = false;
    if (voice === 'listening') finishListening('release');
  } else if (phase === 'spoiled') {
    // Another key or a click while the key was held: it was held for something else. Nothing said yet, nothing sent.
    if (voice === 'starting' || (voice === 'listening' && !listen.timing.heardAny())) cancelListening();
  } else {
    cancelListening(); // 'cancel': the hold was lost (sleep, the screen locked, a new helper): not "done"
  }
});
// Main closed the panel on purpose (the shortcut, a click on the buddy, Buddy off, Settings): what was being said is dropped.
window.buddy.onCancelListening?.(() => cancelListening());
// The panel went hidden. When Buddy closed it on purpose (the shortcut, a click on the buddy, Buddy turned off, Settings), main
// says so first (panel:cancel-listening) and the listening is cancelled, nothing sent. A hide with no such word is a click
// somewhere else: what was said is written down and sent as a spoken message (never in Claude mode, where it would be typed
// into a terminal). The recording is paused the moment the page is hidden, so nothing said or heard afterwards is in it. The
// system can say "hidden" late, though: macOS may tell the page about a brief hide of Buddy's own only once main has shown the
// panel again, with "shown" just after. So the listening ends only when the page is still hidden a moment later, and a
// recording paused for a hide that was already over goes on. (Shown again, the panel always comes with a new opening, which
// cancels a listening from before it.)
document.addEventListener('visibilitychange', () => {
  const rec = listen;
  if (!document.hidden) {
    // Back again (a hide that was already over): the recording goes on.
    if (rec && rec.recorder.state === 'paused') rec.recorder.resume();
    return;
  }
  // From the moment it is hidden nothing more is recorded: what was said before is what is sent.
  if (rec && rec.recorder.state === 'recording') rec.recorder.pause();
  window.buddy.claudeClose(); // Claude mode stops reading while the panel is away, and opens its session again after
  stopTicking();
  const opening = generation;
  setTimeout(() => {
    if (!document.hidden || opening !== generation) return;
    holding = false;
    // Hidden for good. Main says when it closed the panel on purpose (it cancels first), so this is a click away: what was
    // said is not thrown away, it goes on as a spoken message. Never in Claude mode: that would type into a terminal.
    if (voice === 'listening' && mode !== 'claude') finishListening('hidden');
    else if (voice === 'listening' || voice === 'starting') cancelListening();
  }, HIDDEN_SETTLE_MS);
});
// The page going away.
window.addEventListener('pagehide', cancelListening);

/* ---- Claude mode: a Claude Code session from the terminal, and the box typing into it ---- */

const CLAUDE_STATUS = { working: 'working…', waiting: 'waiting for you', done: 'done', failed: 'hit a problem', idle: 'idle' };
const CLAUDE_WORDS = {
  placeholder: (name) => `Message Claude in ${name}…`,
  noTalk: "Buddy can't type into this terminal: what you send is copied, to paste there.",
  noTalkThere: "Buddy can't type into this terminal on that computer, so what you send there may not arrive.",
  waiting: (device) => `Waiting for ${device || 'your other computer'}…`,
  typed: '✅ Sent to the terminal',
  effortSet: (name) => `Effort set to ${name}. It works from your next message.`,
  modelSet: (name) => `Model set to ${name}. It works from your next message.`,
};

/** Shows the chat or Claude mode: the Claude button, the views, the box's words and the header. */
function applyMode() {
  const on = mode === 'claude';
  $('claude-mode').setAttribute('aria-pressed', String(on));
  document.querySelector('.panel').classList.toggle('cli', on); // black, white and monospace, as Claude Code's terminal
  show($('chat'), !on);
  show($('claude-view'), on);
  show($('notice'), !on && Boolean(state?.notice));
  show($('selection'), !on && Boolean(state?.selection));
  show($('claude-pick'), on && !claude.session);
  show($('claude-session'), on && Boolean(claude.session));
  $('box').placeholder = on && claude.session ? CLAUDE_WORDS.placeholder(claude.session.title || claude.session.name) : boxPlaceholder(voice, on ? null : state, PLACEHOLDERS[voice]);
  if (!on || !claude.session) show($('claude-suggest'), false);
  if (state) $('where').textContent = whereLine(state, on);
  drawInstinct();
  updateSend();
}

/** The sessions running now, to pick one. */
async function claudeList() {
  claude.session = null;
  claude.asked = null;
  window.buddy.claudeClose();
  stopTicking();
  applyMode();
  show($('claude-pick-error'), false);
  const r = await window.buddy.claudeSessions();
  if (mode !== 'claude' || claude.session) return; // left, or a session opened meanwhile
  const list = r.ok ? r.sessions : [];
  $('claude-sessions').replaceChildren(...list.map((s) => {
    const li = make('li');
    const b = make('button');
    b.type = 'button';
    // The session's title, as its terminal tab shows it ("Fix the login bug"), over its short name and, for a session
    // on another of the person's computers (shared through Buddy's server), which one.
    const name = make('span', 'name', s.title || s.name);
    const under = [s.title ? s.name : '', s.remote && s.device ? `on ${s.device}` : ''].filter(Boolean).join(' · ');
    if (under) name.append(make('span', 'device', under));
    b.append(name, make('span', `status-chip ${s.status}`, CLAUDE_STATUS[s.status] || s.status));
    b.addEventListener('click', () => claudeOpen(s.id));
    li.append(b);
    return li;
  }));
  show($('claude-none'), r.ok && list.length === 0);
  if (!r.ok) {
    $('claude-pick-error').textContent = r.error.message;
    show($('claude-pick-error'), true);
  }
}

/** Open a session: it shows as it is now, and claude-state brings what changes. */
async function claudeOpen(id) {
  claude.asked = id;
  const r = await window.buddy.claudeOpen(id);
  if (mode !== 'claude' || claude.asked !== id) return;
  if (!r.ok) {
    await claudeList();
    $('claude-pick-error').textContent = r.error.message;
    show($('claude-pick-error'), true);
    return;
  }
  claude.newest = 0;
  claude.open.clear();
  claude.notes = [];
  claude.picker = null;
  drawClaude(r.session, { scroll: true });
  box.focus();
}

/** The panel opened again in Claude mode: the session shown before opens again, or the list. */
function claudeReopen() {
  if (claude.session) claudeOpen(claude.session.id);
  else claudeList();
}

/** A line's words with Claude's **bold** and `code` (ClaudeCli.inline), into `p`. */
function cliSpans(p, line) {
  for (const part of cliInline(line)) {
    p.append(part.bold ? make('strong', '', part.s) : part.code ? make('code', '', part.s) : document.createTextNode(part.s));
  }
  return p;
}

/** How many characters of the session's font fit across where a reply's words go (for a table's width). */
function cliColumns() {
  const list = $('claude-items');
  const probe = make('span', 'cl-probe', '0000000000');
  list.append(probe);
  const char = probe.getBoundingClientRect().width / 10 || 7;
  probe.remove();
  // The list's width, less its padding and the ● column beside a reply.
  const room = list.clientWidth - 24 - char * 2 - 8;
  return Math.max(20, Math.floor(room / char));
}

/**
 * Claude's markdown as the terminal shows it (ClaudeCli.blocks): lines with their bold and code, headings, lists, code,
 * and tables drawn with box lines that fit the panel's width.
 */
function cliText(text, className = '') {
  const body = make('div', `cl-text ${className}`.trim());
  for (const block of cliBlocks(text)) {
    switch (block.type) {
      case 'heading':
        body.append(make('p', 'cl-heading', block.text));
        break;
      case 'bullet': {
        const p = make('p', 'cl-bullet');
        p.style.paddingLeft = `${block.depth * 2}ch`;
        p.append(make('span', 'cl-marker', `${block.marker} `));
        body.append(cliSpans(p, block.text));
        break;
      }
      case 'code':
        body.append(make('pre', 'cl-code', block.lines.join('\n')));
        break;
      case 'table':
        body.append(make('pre', 'cl-table', tableLines(block.header, block.rows, cliColumns()).join('\n')));
        break;
      case 'blank':
        body.append(make('p', 'blank'));
        break;
      default:
        body.append(cliSpans(make('p'), block.text));
    }
  }
  return body;
}

/** A row that unfolds when clicked (folded tools, Claude's thinking): its head, and what shows when it is open. */
function foldable(li, row, head, body) {
  const open = claude.open.has(`${row.type}:${row.id}`);
  const b = make('button', 'cl-fold');
  b.type = 'button';
  b.setAttribute('aria-expanded', String(open));
  b.append(...head);
  b.addEventListener('click', () => {
    const key = `${row.type}:${row.id}`;
    if (claude.open.has(key)) claude.open.delete(key);
    else claude.open.add(key);
    drawClaude(claude.session);
  });
  li.append(b);
  if (open) li.append(body());
}

/** A tool as the terminal shows it: ● Update(src/main.js), and under it ⎿ what it gave back. */
function cliTool(row) {
  const li = make('li', `cl-tool${row.error ? ' error' : ''}`);
  const head = make('p', 'cl-call');
  head.append(make('span', 'cl-dot', '●'), make('strong', '', row.name));
  if (row.arg) head.append(document.createTextNode(`(${row.arg})`));
  li.append(head);
  for (const result of row.results) {
    const out = make('div', `cl-out${result.error ? ' error' : ''}`);
    out.append(make('span', 'cl-elbow', '⎿'), cliText(result.text));
    li.append(out);
  }
  return li;
}

/** One row of the session, as Claude Code's terminal draws it (ClaudeCli.rows says which). */
function cliRow(row) {
  switch (row.type) {
    case 'you': {
      const li = make('li', 'cl-you');
      li.append(make('span', 'cl-prompt', '❯'), cliText(row.text));
      return li;
    }
    case 'claude': {
      const li = make('li', 'cl-claude');
      li.append(make('span', 'cl-dot', '●'), cliText(row.text));
      return li;
    }
    case 'thinking': {
      const li = make('li', 'cl-thinking');
      foldable(li, row, [make('span', 'cl-mark', '∴'), make('em', '', 'Thinking…')], () => cliText(row.text, 'cl-thought'));
      return li;
    }
    case 'tool':
      return cliTool(row);
    case 'summary': {
      const li = make('li', `cl-summary${row.error ? ' error' : ''}`);
      foldable(li, row, [document.createTextNode(row.text)], () => {
        const inner = make('ol', 'cl-inner');
        inner.append(...row.tools.map(cliTool));
        return inner;
      });
      return li;
    }
    default: {
      const li = make('li', `cl-event${row.error ? ' error' : ''}`);
      li.append(make('span', 'cl-elbow', '⎿'), make('p', '', row.text));
      return li;
    }
  }
}

/** While Claude works: the terminal's spinner and a verb, the same one for the whole turn ("✻ Pondering…"). */
function cliWorking(items) {
  const asked = [...items].reverse().find((item) => item?.kind === 'you');
  const li = make('li', 'cl-working');
  li.append(make('span', 'cl-spin', ''), make('span', '', workingVerb(asked?.id ?? 0)));
  return li;
}

/**
 * The workers Claude started (ClaudeCli.workerList), as the CLI draws them: a row each for the running ones (what it is,
 * and under it what it does now), and the ones that ended folded into one line.
 */
function cliWorkers(session) {
  const view = workerList(session.workers, Date.now());
  const line = (w) => {
    const li = make('li', `cl-worker ${w.status}`);
    li.dataset.worker = w.id;
    const body = make('div', 'cl-wbody');
    body.append(make('p', 'cl-head', w.head));
    if (w.activity) body.append(make('p', 'cl-act', w.activity));
    body.append(make('p', 'cl-tail', w.tail));
    li.append(make('span', 'cl-dot', w.status === 'running' ? '◯' : w.status === 'done' ? '●' : '✗'), body);
    return li;
  };
  const rows = view.running.map(line);
  if (view.more) rows.push(make('li', 'cl-worker cl-more', `+${view.more} more running`));
  if (!view.ended.length) return rows;
  if (view.unfolded) return [...rows, ...view.ended.map(line)];
  const li = make('li', 'cl-workers');
  foldable(li, { type: 'workers', id: 0 }, [make('span', 'cl-mark', '⏺'), document.createTextNode(view.summary)], () => {
    const inner = make('ol', 'cl-inner');
    inner.append(...view.ended.map(line));
    return inner;
  });
  return [...rows, li];
}

/** While a worker runs, its time moves every second: only the worker rows' words change, so a selection survives. */
function keepTicking(session) {
  const running = Array.isArray(session.workers) && session.workers.some((w) => w.status === 'running');
  if (running && !claude.tick && !document.hidden) {
    claude.tick = setInterval(() => {
      if (document.hidden || mode !== 'claude' || !claude.session) return stopTicking();
      const view = workerList(claude.session.workers, Date.now());
      for (const w of [...view.running, ...view.ended]) {
        const row = document.querySelector(`#claude-items [data-worker="${CSS.escape(w.id)}"]`);
        for (const [selector, text] of [['.cl-act', w.activity], ['.cl-tail', w.tail]]) {
          const p = row?.querySelector(selector);
          if (p && p.textContent !== text) p.textContent = text;
        }
      }
    }, 1000);
  } else if (!running) {
    stopTicking();
  }
}

/** The clock for the workers stops (the panel is hidden, Claude mode is left, or no worker runs). */
function stopTicking() {
  if (claude.tick) clearInterval(claude.tick);
  claude.tick = null;
}

/** An answer to a slash command, at the end of the session. */
function note(text) {
  claude.notes.push({ id: claude.nextNote++, text });
  drawClaude(claude.session, { scroll: true });
}

function cliNote(n) {
  const li = make('li', 'cl-event');
  const words = make('div', 'cl-said');
  words.append(make('p', '', n.text));
  li.append(make('span', 'cl-elbow', '⎿'), words);
  return li;
}

/** The /model picker, as Claude Code draws it: the models, ✔ on the current one, then the effort levels. */
function cliPicker(p) {
  const li = make('li', 'cl-picker');
  li.append(make('p', 'cl-picker-title', 'Select model'));
  const list = make('ul', 'cl-models');
  p.rows.forEach((row, i) => {
    const b = make('button', `cl-model${i === p.index ? ' on' : ''}`);
    b.type = 'button';
    b.append(
      make('span', 'cl-cursor', i === p.index ? '❯' : ''),
      make('span', 'cl-label', `${i + 1}. ${row.label}`),
      make('span', 'cl-tick', row.alias === p.current ? '✔' : ''),
      make('span', 'cl-desc', row.name ? `${row.name} · ${row.hint}` : row.hint),
    );
    b.addEventListener('click', () => {
      claude.picker = pickerPick(p, { model: row.alias });
      drawClaude(claude.session);
      box.focus();
    });
    const item = make('li');
    item.append(b);
    list.append(item);
  });
  li.append(list);
  const levels = make('div', `cl-efforts${p.focus === 'effort' ? ' on' : ''}`);
  levels.append(make('span', 'cl-effort-title', 'Effort'));
  for (const level of EFFORTS) {
    const b = make('button', `cl-effort${level === p.effort ? ' on' : ''}`, EFFORT_LABELS[level]);
    b.type = 'button';
    b.addEventListener('click', () => {
      claude.picker = pickerPick(p, { effort: level });
      drawClaude(claude.session);
      box.focus();
    });
    levels.append(b);
  }
  li.append(levels);
  const foot = make('div', 'cl-picker-foot');
  const apply = make('button', 'btn small', 'Apply');
  apply.type = 'button';
  apply.addEventListener('click', applyPicker);
  foot.append(make('span', 'cl-dim', '↑↓ model · ←→ effort · Enter applies · Esc closes'), apply);
  li.append(foot);
  return li;
}

/** The session: its bar and its items. The list stays where the person reads, unless they were at the bottom. */
function drawClaude(session, { scroll = false } = {}) {
  if (!session) return;
  claude.session = session;
  applyMode();
  const named = session.title || session.name;
  $('claude-name').textContent = session.remote && session.device ? `${named} · on ${session.device}` : named;
  $('claude-name').title = session.title ? `${session.title} (${session.name})` : session.name; // the whole of it, on hover
  const chip = $('claude-status');
  chip.className = `status-chip ${session.status}`;
  chip.textContent = CLAUDE_STATUS[session.status] || session.status;
  const list = $('claude-items');
  const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  const items = Array.isArray(session.items) ? session.items : [];
  const rows = cliRows(items).map(cliRow);
  rows.push(...cliWorkers(session));
  if (session.status === 'working') rows.push(cliWorking(items));
  if (session.status === 'waiting') rows.push(make('li', 'cl-waiting', '⏵ Claude is waiting for you in the terminal'));
  if (session.waiting) rows.push(make('li', 'cl-note', CLAUDE_WORDS.waiting(session.device)));
  if (!session.canTalk) rows.push(make('li', 'cl-note', session.remote ? CLAUDE_WORDS.noTalkThere : CLAUDE_WORDS.noTalk));
  rows.push(...claude.notes.map(cliNote));
  if (claude.picker) rows.push(cliPicker(claude.picker));
  list.replaceChildren(...rows);
  const newest = items.length ? items[items.length - 1].id : 0;
  if (scroll || (atBottom && newest !== claude.newest)) list.scrollTop = list.scrollHeight;
  claude.newest = newest;
  const line = statusLine(session.stats);
  $('claude-line').textContent = line;
  show($('claude-line'), Boolean(line));
  keepTicking(session);
}

/** The box's words go to the session's terminal, with Enter. Where Buddy cannot type there, they are copied. */
async function talkToClaude() {
  const text = $('box').value.trim();
  if (!claude.session || claude.talking || !text) return;
  showSendError('');
  claude.picker = null; // sending something else puts the picker away
  const cmd = command(text);
  if (cmd?.known) { // Buddy's own commands; any other / command goes to Claude Code as typed
    $('box').value = '';
    showSuggest();
    updateSend();
    return runCommand(cmd);
  }
  claude.talking = true;
  $('box').value = '';
  updateSend();
  let r;
  try {
    r = await window.buddy.claudeTalk(claude.session.id, text);
  } finally {
    claude.talking = false;
    updateSend();
  }
  if (!r.ok) {
    if (!$('box').value) $('box').value = text;
    showSendError(r.error.message);
  } else if (!r.typed) {
    showSendError(r.message);
  }
  updateSend();
}

/** A slash command from the box (ClaudeCli.command): answered here, or done in the session's terminal by main. */
async function runCommand(cmd) {
  if (!claude.session || claude.talking) return;
  if (cmd.name === 'help') return note(helpLines().join('\n'));
  if (cmd.name === 'cost') return note(costLines(claude.session).join('\n'));
  if ((cmd.name === 'model' || cmd.name === 'effort') && !cmd.arg) return openPicker(cmd.name === 'effort' ? 'effort' : 'model');
  if (cmd.name === 'effort' && !EFFORTS.includes(cmd.arg)) return note(noSuchEffort(cmd.arg));
  claude.picker = null;
  const id = claude.session.id;
  claude.talking = true;
  updateSend();
  let r;
  try {
    if (cmd.name === 'model') r = await window.buddy.claudeModel(id, cmd.arg);
    else if (cmd.name === 'effort') r = await window.buddy.claudeEffort(id, cmd.arg);
    else if (cmd.name === 'stop') r = await window.buddy.claudeStop(id);
    else r = await window.buddy.claudeClear(id);
  } finally {
    claude.talking = false;
    updateSend();
  }
  if (mode !== 'claude' || claude.session?.id !== id) return; // left meanwhile
  if (!r.ok) return cmd.name === 'model' || cmd.name === 'effort' ? note(r.error.message) : showSendError(r.error.message); // a bad name is answered like /help
  if (r.typed === false && r.message) showSendError(r.message); // copied, to paste in the terminal
  if (cmd.name === 'model') note(CLAUDE_WORDS.modelSet(r.model === 'default' ? 'Default' : MODEL_LABELS[r.model] || r.model));
  if (cmd.name === 'effort') note(CLAUDE_WORDS.effortSet(EFFORT_LABELS[r.effort] || r.effort));
  // /clear: main looks for the new session in the background and sends it as a state (onClaudeState); the box stays free.
  if (cmd.name === 'clear' && r.typed && !r.searching) claudeList(); // a session on another computer: back to the list
}

/** /model and /effort alone: the picker opens at the end of the session, on the current model and effort. */
async function openPicker(focus) {
  const id = claude.session?.id;
  const prefs = await window.buddy.claudePrefs(id);
  if (mode !== 'claude' || !claude.session || claude.session.id !== id) return; // left or changed session meanwhile
  claude.picker = pickerOpen({
    stats: claude.session.stats, savedModel: prefs.ok ? prefs.model : null, savedEffort: prefs.ok ? prefs.effort : null, focus,
  });
  drawClaude(claude.session, { scroll: true });
}

/** Enter on the picker: /model and /effort typed for what was chosen (main copies both together where it cannot type), one note. */
async function applyPicker() {
  const p = claude.picker;
  if (!p || !claude.session || claude.talking) return;
  const id = claude.session.id;
  const { commands, note: words } = pickerApply(p);
  claude.picker = null;
  if (!commands.length) return note(words);
  claude.talking = true;
  updateSend();
  let r;
  try {
    r = await window.buddy.claudePick(id, Object.fromEntries(commands.map((c) => [c.name, c.arg])));
  } finally {
    claude.talking = false;
    updateSend();
  }
  if (mode !== 'claude' || claude.session?.id !== id) return;
  if (!r.ok) return note(r.error.message);
  if (r.typed === false && r.message) showSendError(r.message); // copied, to paste in the terminal
  note(words);
}

/** The picker's keys, while the box is empty: ↑↓ the model, ←→ the effort, Enter applies, Esc closes. True when used. */
function pickerKey(e) {
  if (!claude.picker || box.value || e.isComposing) return false;
  const move = { ArrowUp: () => pickerMove(claude.picker, -1), ArrowDown: () => pickerMove(claude.picker, 1),
    ArrowLeft: () => pickerEffort(claude.picker, -1), ArrowRight: () => pickerEffort(claude.picker, 1) }[e.key];
  if (move) claude.picker = move();
  else if (e.key === 'Escape') claude.picker = null;
  else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.stopPropagation(); applyPicker(); return true; }
  else return false;
  e.preventDefault();
  e.stopPropagation(); // Esc closes the picker, not the panel
  drawClaude(claude.session);
  return true;
}

/** While the box holds "/" and part of a command's name: the commands it could be, above the box. */
function showSuggest() {
  const list = mode === 'claude' && claude.session ? suggestions(box.value) : [];
  $('claude-suggest').replaceChildren(...list.map((c) => {
    const b = make('button', 'cl-suggestion');
    b.type = 'button';
    b.append(make('strong', '', `/${c.name}`), document.createTextNode(`  ${c.hint}`));
    b.addEventListener('mousedown', (e) => e.preventDefault()); // the box keeps the focus
    b.addEventListener('click', () => {
      box.value = `/${c.name}`;
      showSuggest();
      updateSend();
      box.focus();
    });
    const li = make('li');
    li.append(b);
    return li;
  }));
  show($('claude-suggest'), list.length > 0);
}

$('claude-mode').addEventListener('click', () => {
  cancelListening();
  showSendError('');
  if (mode === 'claude') {
    leaveClaude();
    if (state) render({ scroll: true });
  } else {
    if (instinctOf(state).on) window.buddy.instinctMode(false); // Claude mode and Instinct mode are never on together
    mode = 'claude';
    claudeList();
  }
  box.focus();
});
// The "Instinct" button: what is typed goes to Instinct (except quick things) until it is pressed again. The state that
// follows draws it; turning it on leaves Claude mode first.
$('instinct-mode').addEventListener('click', async () => {
  cancelListening();
  showSendError('');
  const on = !instinctOf(state).on;
  if (on && mode === 'claude') {
    leaveClaude();
    if (state) render({ scroll: true });
  }
  box.focus();
  try {
    await window.buddy.instinctMode(on);
  } catch (err) {
    console.error('[buddy] could not change Instinct mode', err);
  }
});
// Clawd clicked in the notch: Claude mode, on the session it shows when there is one (or the list).
window.buddy.onClaudeShow((id) => {
  cancelListening();
  showSendError('');
  if (instinctOf(state).on) window.buddy.instinctMode(false); // Claude mode and Instinct mode are never on together
  mode = 'claude';
  if (typeof id === 'string' && id) claudeOpen(id);
  else claudeList();
  box.focus();
});
$('claude-back').addEventListener('click', () => claudeList());
$('claude-again').addEventListener('click', () => claudeList());
window.buddy.onClaudeState(async (session) => {
  if (mode !== 'claude' || !session || !claude.session) return;
  if (session.from === claude.session.id) { // /clear: the new session of that terminal replaces the one shown
    claude.asked = session.id;
    claude.newest = 0;
    claude.open.clear();
    claude.notes = [];
    claude.picker = null;
    return drawClaude(session, { scroll: true });
  }
  if (session.id !== claude.session.id) return;
  if (!session.gone) return drawClaude(session);
  // The session ended on its computer, or that computer stopped sharing: back to the list, which says why.
  await claudeList();
  $('claude-pick-error').textContent = session.message;
  show($('claude-pick-error'), true);
});

/* ---- The panel's size: the grip in its corner, and the header's ⤢ ---- */

const grip = $('grip');
const SIZE_WORDS = { small: { glyph: '⤢', title: 'Bigger', label: 'Make the panel bigger' }, big: { glyph: '⤡', title: 'Smaller', label: 'Make the panel smaller' } };

/** Main says where the grip goes (away from the buddy) and whether the panel is big (⤢ then makes it smaller). */
window.buddy.onLayout(({ grip: side, big }) => {
  grip.className = `grip ${['left', 'right', 'both'].includes(side) ? side : 'right'}`;
  const words = big ? SIZE_WORDS.big : SIZE_WORDS.small;
  $('size').textContent = words.glyph;
  $('size').title = words.title;
  $('size').setAttribute('aria-label', words.label);
});
$('size').addEventListener('click', () => window.buddy.toggleSize());

// The grip follows the pointer on the screen (screenX/Y), since the window moves under it as it grows. The drag is
// followed on the whole page and ends on any release: the window resizing under the pointer can take its capture away.
let resizingPointer = null;
grip.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  resizingPointer = e.pointerId;
  try {
    grip.setPointerCapture(e.pointerId);
  } catch {
    // followed on the page all the same
  }
  window.buddy.resizeStart({ x: e.screenX, y: e.screenY });
});
document.addEventListener('pointermove', (e) => {
  if (e.pointerId === resizingPointer) window.buddy.resizeMove({ x: e.screenX, y: e.screenY });
});
const endResize = (e) => {
  if (e.pointerId !== resizingPointer) return;
  resizingPointer = null;
  window.buddy.resizeEnd();
};
document.addEventListener('pointerup', endResize);
document.addEventListener('pointercancel', endResize);

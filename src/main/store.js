'use strict';

/**
 * Buddy's settings: one small JSON file in the app's data folder. Writes go to
 * a temporary file first and are renamed into place, so a crash mid-write
 * never leaves a half-written file behind.
 */

const fs = require('node:fs');
const path = require('node:path');
const { defaultShortcut } = require('./platform');

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']; // Claude Code's effort levels

const DEFAULTS = Object.freeze({
  onboarded: false,
  buddyOn: false,
  buddyId: 'boy-1',
  buddyName: '',
  size: 'medium',
  shortcut: defaultShortcut,
  provider: 'anthropic',
  models: {},
  claudeEffort: null, // the effort last picked for Claude Code in the panel (claude/mode.js), one of EFFORTS
  positions: {},
  lastDisplayId: null,
  cloud: null, // this person's free-mode settings as the server last gave them (src/main/cloud.js)
  checkForUpdates: true, // look for a newer Buddy on GitHub at launch and every hour (src/main/updates.js)
  lastUpdateCheck: 0, // when that last worked, in ms
  lastRunVersion: null, // the version that ran last, so the first launch after an update is known
  memory: [], // what Buddy knows about the person, as [{ id, text, at }] oldest first (src/main/memory.js)
  learnFromChats: true, // Settings → Memory's "Learn about me from chats": off, a chat saves nothing new
  memoryOutbox: [], // the changes to `memory` that Buddy's server has not taken yet (shared/memory-sync.js)
  memoryUid: null, // the account `memory` is kept with (src/main/memory-sync.js): null until it first synced
  listenOnOpen: false, // Settings → General's "Listen when the panel opens": off, the panel listens only after 🎤
  holdToTalkOn: false, // Settings → General's "Hold to talk": hold one key to talk, let go to send; off until the person turns it on (src/main/hold-to-talk.js, Mac only)
  holdKey: 'RightOption', // the key held for it, one of modifier-tap.js HOLD_KEYS (never the tap shortcut's key)
  wakeOn: false, // Settings → General's "Listen for Hey <name>": off until the person turns it on (src/main/wake.js)
  wakeFollowOn: true, // Settings → General's "Keep listening after I answer": after a spoken answer Buddy listens on for 2 minutes with no wake phrase (src/main/wake.js, needs the keyword spotter)
  myVoiceOn: false, // Settings → General's "Only my voice": on once the voice is learned (src/main/my-voice.js). Only the on/off is here; the voice itself is a file of its own and never in this store
  voiceName: null, // Settings → General's "Buddy's voice": a voice's name, or null for Automatic, the best English one (src/main/voices.js)
  naturalVoiceOn: true, // Settings → General's "Natural voice": Buddy speaks with Kokoro, downloaded once, instead of the system voice (src/main/natural-voice.js)
  naturalFailure: null, // { at, kind } when the natural voice's download failed ('checksum' is never tried again by itself, the rest after a day): so that a restart does not start 350 MB over
  naturalVoice: 'af_heart', // which natural voice (shared/tts-model.js TTS_VOICES): Heart
  tagOn: true, // Settings → General's "Fix where I type": "@buddy" after text, anywhere (src/main/tag.js)
  agentOn: true, // Settings → Permissions' "Use my Mac for me": Buddy may click and type in apps when asked (src/main/agent/runner.js)
  fastBrain: 'auto', // Settings → AI's "Fast answers": 'auto' = while Claude Code is picked and a Gemini (or Claude API, OpenAI) key is saved, voice, chat and screen jobs use that quick AI; 'off' = Claude Code answers them (src/main/ai.js)
  lowerSoundOn: true, // Settings → General's "Lower other sound while I listen": the Mac's volume goes to a quarter while Buddy listens to a request, if something plays (src/main/duck.js)
  duckRestore: null, // the volume to put back while the sound is lowered (so that a crash cannot leave it low); never set from Settings
  agentAgreed: false, // the person said yes to the first job's question (runner.js); never set from Settings
  instinctMode: false, // Instinct mode (the panel's "Instinct" button, Settings → Instinct): what is typed or said goes to Instinct, except quick things (src/main/actions.js)
  instinctSending: null, // 'allowed' once macOS let Buddy control Messages (a send or Allow went through), so Settings → Instinct shows the step done after a restart; cleared when macOS says no (src/main/instinct.js)
  instinctHandle: null, // a manual override of Instinct's handle in Messages (src/main/instinct.js); nothing writes it, and Settings does not show it
  home: 'notch', // Settings → Buddy's "Where Buddy lives": 'notch' (on a Mac with one) or 'floating' (src/main/home.js)
  notchLook: 'face', // Settings → Buddy's "In the notch": Buddy's 'face' or two 'eyes' (src/main/notch-window.js)
  projects: [], // the folders Claude Code may work in, as [{ path, name }] (src/main/claude/projects.js)
  lastProject: null, // the path of the project the chat last worked in, or null
  panelSize: null, // the size the person made the panel (panel-window.js): null for the size it first opens at
  watchClaudeCode: false, // Settings → Claude Code's "Show me what Claude Code is doing" (src/main/claude/watch.js)
  shareClaudeToPhone: false, // Settings → Claude Code's "Show my sessions on my other devices" (src/main/claude/share.js)
  deviceId: null, // this computer, to the person's other devices (claude/share.js thisDevice): made on first use
  claudeHookPort: null, // the port Claude Code's hooks post to, picked on the first watch and kept (49152–65535)
  claudeHookToken: null, // 16 random bytes as hex, part of the hooks' URL, so only Claude Code's hooks are heard
});

function writeAtomic(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

function createStore({ file }) {
  let data = structuredClone(DEFAULTS);
  try {
    data = { ...data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch {
    // First run, or an unreadable file: start from the defaults.
  }
  // An earlier build kept the effort inside `models`, which Settings → AI then refused to save: it moves to its own key.
  if (data.models && Object.hasOwn(data.models, 'claude-code-effort')) {
    const { 'claude-code-effort': old, ...models } = data.models;
    data = { ...data, models, claudeEffort: EFFORTS.includes(data.claudeEffort) ? data.claudeEffort : EFFORTS.includes(old) ? old : null };
  }
  if (!EFFORTS.includes(data.claudeEffort)) data.claudeEffort = null;

  return {
    get: (key) => data[key],
    all: () => structuredClone(data),
    set(patch) {
      data = { ...data, ...patch };
      writeAtomic(file, JSON.stringify(data, null, 2));
      return structuredClone(data);
    },
  };
}

module.exports = { createStore, DEFAULTS, EFFORTS, writeAtomic };

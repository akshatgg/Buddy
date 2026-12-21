'use strict';

/** IPC for the Settings and Welcome windows. */

const { BuddyError } = require('../../../shared/errors');
const { PROVIDERS, PROVIDER_IDS, getProvider, providerForKey } = require('../../../shared/providers');
const { AI_TIMEOUT_MS } = require('../ai');
const { SIZES } = require('../geometry');
const { guarded } = require('./result');
const { aiSection } = require('../free-state');
const { isTap, tapKeys } = require('../../renderer/common/shortcut-keys');
const { holdKeysFor } = require('../modifier-tap');
const { cleanFact } = require('../../../shared/memory-rules');
const { WAKE_LINES } = require('../../../shared/voice-words');
const { MY_VOICE_LINES, setupPhrase } = require('../../../shared/my-voice');
const { shownName, SPELLING_HINT } = require('../wake');
const { rankVoices, bestVoice, voiceLabel, shortName } = require('../voices');
const { TTS_VOICES, isTtsVoice, ttsVoice } = require('../../../shared/tts-model');
const { PROVIDER_ID: CLAUDE_ID, MODELS: CLAUDE_MODELS, MODEL_LABELS, GET_URL } = require('../claude/find');

const SETTABLE = ['buddyId', 'buddyName', 'size', 'shortcut', 'provider', 'models', 'listenOnOpen', 'tagOn', 'agentOn', 'fastBrain', 'lowerSoundOn', 'wakeOn', 'wakeFollowOn', 'home', 'notchLook', 'voiceName', 'naturalVoiceOn', 'naturalVoice', 'holdToTalkOn', 'holdKey', 'instinctMode'];
// How the keys hold to talk can use are named to the person (the Mac's key caps; Windows' are in the Settings page).
const HOLD_KEY_NAMES = { RightOption: 'Right ⌥', RightCommand: 'Right ⌘', RightControl: 'Right ⌃', Fn: 'fn' };
const HOMES = ['notch', 'floating']; // where Buddy lives (src/main/home.js)
const { LOOKS } = require('../notch-window'); // how Buddy shows in the notch
const NAME_MAX = 24;
const PERMISSION_PANES = {
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  screenRecording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
};
// Settings → Instinct: the page where a person gets Instinct, and the two System Settings panes its rows send to.
const INSTINCT_URL = 'https://instinct.com/';
const INSTINCT_PANES = ['instinct_automation', 'instinct_disk'];
// An API key is printable ASCII with no spaces. Smart quotes, a zero-width space or a second
// line that came along with the paste make the request fail, and that failure looks just
// like having no internet.
const KEY_SHAPE = /^[\x21-\x7e]+$/;
// Settings → Memory refuses a fact in the same words, whether it is empty, too long or a secret (memory-rules.js).
const CANT_SAVE = "I can't save that. Passwords, PINs, OTPs and long numbers are never saved.";
// Claude Code on this computer is the fifth AI choice (the brain spec §3): it has no key, so a key is never saved or
// cleared for it, and its models are its own four names.
const NO_KEY_NEEDED = "Claude Code doesn't use a key.";

/** True when `name` is one of the object's own names. "constructor" and "__proto__" are not. */
const isOwnName = (object, name) => typeof name === 'string' && Object.hasOwn(object, name);

/** True for { ... } as a page sends it: not null, an array, a string or a number. */
const isPlainObject = (value) => Object.prototype.toString.call(value) === '[object Object]';

/** The model to use after a key is saved: keep the user's pick if the key can use it. */
function chooseModel(available, fallbackModels, current) {
  if (current && available.includes(current)) return current;
  return available.includes(fallbackModels[0]) ? fallbackModels[0] : available[0];
}

/** The { providerId: model name } a page asks to save, copied, if it is well formed. Claude Code's must be one of its aliases. */
function checkModels(models) {
  const wellFormed = isPlainObject(models) && Object.entries(models).every(([id, model]) => (
    id === CLAUDE_ID
      ? CLAUDE_MODELS.includes(model)
      : PROVIDER_IDS.includes(id) && typeof model === 'string' && model.trim() !== ''
  ));
  if (!wellFormed) throw new BuddyError('bad_request', 'Those model choices are not valid.');
  return { ...models };
}

/** The permission a page named, if it is one of ours. */
function checkPermission(which) {
  if (!isOwnName(PERMISSION_PANES, which)) throw new BuddyError('bad_request', 'Unknown permission.');
  return which;
}

function registerSettingsIpc({
  ipcMain, windows, store, secrets, ai, characters, helper, buddy, power, shortcut, keyWatch, onFinishOnboarding, shell,
  // Hold to talk (hold-to-talk.js): told when its switch or key changes.
  holdToTalk = null,
  account, cloud, canSignIn, version,
  // What Buddy knows about the person (memory.js), for Settings → Memory, and its sync with the account (memory-sync.js).
  memory, memorySync = null,
  // The microphone as macOS sees it (ipc/panel.js createMicrophone), for Settings → Permissions.
  microphone,
  // Claude Code on this computer (claude/find.js): its status is the fifth AI choice's "key".
  find,
  // True on the first launch after an update (updates.js firstLaunchOfNewVersion): the Permissions page says why macOS
  // asks again.
  justUpdated = false,
  platform = process.platform,
  // Where Buddy lives (home.js), for Settings → Buddy's "Where Buddy lives": without it, no notch is offered.
  home,
  // Buddy where you type (tag.js): told when its switch or the buddy's name changes.
  tagWatch = null,
  // "Hey <name>" (wake.js): the ear's listening for the buddy's name; null where there is none (Windows).
  wake = null,
  // "Only my voice" (my-voice.js); null where there is none (Windows).
  myVoice = null,
  // Buddy's voice (talk-back.js): lists the voices on this Mac and speaks a line; null where Buddy does not speak (Windows).
  talkBack = null,
  // Buddy's natural voice (natural-voice.js): its switch's words, the model download, the worker; null where there is none.
  natural = null,
  // "Ask Instinct" (instinct.js) for Settings → Instinct: null where there is none (Windows). `onInstinctMode` tells the open panel
  // that Instinct mode was changed here.
  instinct = null,
  onInstinctMode = () => {},
}) {
  let wakeTesting = false; // "Test it" is listening now
  // The model download's progress, its end or failure (which also turns the switch off): the open Settings follows live.
  wake?.onChange?.(() => windows.send('settings', 'wake:changed', { wakeOn: store.get('wakeOn') === true, wake: wakeSection(store.get('buddyName')) }));
  const myVoiceChanged = () => windows.send('settings', 'myvoice:changed', { myVoice: myVoiceSection() });
  // The natural voice's download shows its percent, its end or failure live.
  natural?.onChange?.(() => windows.send('settings', 'naturalvoice:changed', { naturalVoice: natural.section() }));
  // The Settings and Welcome windows only: the Admin window has calls of its own (ipc/admin.js).
  const handle = guarded(ipcMain, (webContents) => windows.owns(webContents, 'settings') || windows.owns(webContents, 'onboarding'));
  // Finishing the Welcome is for the Welcome window only: the Settings window has no business doing it.
  const handleWelcome = guarded(ipcMain, (webContents) => windows.owns(webContents, 'onboarding'));
  // Letting go of the shortcut and taking it back is for the Settings window only: main.js gives the shortcut back
  // when a Settings window closes, and for no other window, so a pause from another one would never be undone.
  const handleSettings = guarded(ipcMain, (webContents) => windows.owns(webContents, 'settings'));
  // Electron is loaded only when a page asks to open something, so these handlers can be
  // tested in plain Node by passing a `shell` of their own.
  const openExternal = (url) => (shell || require('electron').shell).openExternal(url);

  /**
   * Take `accelerator` as the shortcut; false when it cannot be used. While Buddy is on it is
   * compared with the shortcut that is registered now, not the saved one, so saving again retries
   * one that failed at launch. While Buddy is off its shortcut is let go: the new one is only
   * checked (registered, then let go at once), so the user still hears when it is taken. It is
   * registered for real when Buddy is turned on. A key tapped on its own ("Tap:RightOption") is never another app's, so
   * then it is only checked for being well formed: registering it would switch the helper on and off for nothing.
   */
  function useShortcut(accelerator) {
    if (power.isOn()) return accelerator === shortcut.current() || shortcut.register(accelerator);
    if (isTap(accelerator)) return tapKeys(accelerator) !== null;
    if (!shortcut.register(accelerator)) return false;
    shortcut.unregister();
    return true;
  }

  /** The fifth AI choice: Claude Code on this computer, which has no key; signed in counts as one. */
  function claudeChoice(status) {
    return {
      id: CLAUDE_ID,
      label: 'Claude Code on this computer',
      keyUrl: GET_URL,
      fallbackModels: CLAUDE_MODELS,
      modelLabels: MODEL_LABELS,
      hasKey: status.loggedIn === true,
      needsKey: false,
      status,
      line: find.line(status),
    };
  }

  /** The "Hey <name>" row: whether it listens, why not, and the lines worded for the name (the page has no shared/). */
  function wakeSection(buddyName) {
    const state = wake?.state() ?? { on: false, line: null };
    const name = shownName(buddyName); // the same (at most) three words that are listened for
    const heard = wake?.nameHeard?.(buddyName) ?? true; // "Hey <name>" wakes it too, not only "Hey Buddy"
    return {
      on: state.on === true,
      line: state.line ?? null,
      testing: wakeTesting,
      label: WAKE_LINES.label(name, heard),
      privacy: WAKE_LINES.privacy(name, heard),
      heard: WAKE_LINES.heard,
      sayNow: WAKE_LINES.sayNow(name, heard),
      notHeard: WAKE_LINES.notHeard(name, heard),
      hint: state.hint ?? SPELLING_HINT, // under the switch while it listens
      percent: state.percent ?? null, // the model download, while it runs
    };
  }

  /** The "Only my voice" row under the wake row: its words and where it stands. Null where there is none (a PC whose build could not load its engine). */
  function myVoiceSection() {
    if (!myVoice) return null;
    const state = myVoice.state();
    return {
      label: MY_VOICE_LINES.label,
      about: MY_VOICE_LINES.about,
      redo: MY_VOICE_LINES.redo,
      notYou: MY_VOICE_LINES.notYou,
      on: state.on === true,
      line: state.line ?? null,
      tone: state.tone ?? null,
      setting: state.setting === true,
      percent: state.percent ?? null, // the model download, while it runs
    };
  }

  async function snapshot() {
    const settings = store.all();
    delete settings.positions;
    delete settings.lastDisplayId;
    delete settings.naturalFailure; // the page gets `naturalVoice` (what it means)
    delete settings.myVoiceOn; // the page gets `myVoice` (the voice itself is never in the settings)
    delete settings.cloud; // the server's free-mode settings: the page gets what they mean, in `ai`
    // What Buddy knows about the person, and its switch: the Memory section asks for them (settings:memory).
    delete settings.memory;
    delete settings.learnFromChats;
    const user = account.user();
    const claude = await find.status(); // kept for a minute (find.js): a page waits on claude once, not on every call
    return {
      settings,
      // 'darwin' or 'win32': the pages leave out what the system does not have (Windows asks for no permissions).
      platform,
      buddyOn: power.isOn(),
      characters: characters.list,
      providers: PROVIDER_IDS.map((id) => ({
        id,
        label: PROVIDERS[id].label,
        keyUrl: PROVIDERS[id].keyUrl,
        fallbackModels: PROVIDERS[id].fallbackModels,
        hasKey: secrets.has(id),
        needsKey: true,
      })).concat(claudeChoice(claude)),
      account: user ? { signedIn: true, email: user.email, name: user.name, photo: user.photo || '' } : { signedIn: false },
      canSignIn,
      version,
      justUpdated,
      ai: aiSection(user ? cloud.last() : null), // free-mode settings apply only to someone signed in
      // Where Buddy lives, and whether a notch screen is on now: the choice is offered only then.
      home: settings.home,
      hasNotch: Boolean(home?.hasNotch()),
      wake: wakeSection(settings.buddyName),
      myVoice: myVoiceSection(),
      naturalVoice: natural ? natural.section() : null,
    };
  }

  handle('settings:get', () => snapshot());

  handle('settings:set', async (patch = {}) => {
    if (!isPlainObject(patch)) throw new BuddyError('bad_request', 'Those settings are not valid.');
    const changes = {};
    for (const key of SETTABLE) if (Object.hasOwn(patch, key)) changes[key] = patch[key];
    if (Object.hasOwn(changes, 'size') && !isOwnName(SIZES, changes.size)) throw new BuddyError('bad_request', 'Unknown size.');
    if (Object.hasOwn(changes, 'home') && !HOMES.includes(changes.home)) throw new BuddyError('bad_request', 'Unknown home.');
    if (Object.hasOwn(changes, 'notchLook') && !LOOKS.includes(changes.notchLook)) throw new BuddyError('bad_request', 'Unknown look.');
    if (Object.hasOwn(changes, 'buddyId') && !characters.list.some((c) => c.id === changes.buddyId)) {
      throw new BuddyError('bad_request', 'Unknown buddy.');
    }
    if (Object.hasOwn(changes, 'provider') && changes.provider !== CLAUDE_ID) getProvider(changes.provider);
    if (Object.hasOwn(changes, 'models')) changes.models = checkModels(changes.models);
    if (Object.hasOwn(changes, 'listenOnOpen') && typeof changes.listenOnOpen !== 'boolean') {
      throw new BuddyError('bad_request', 'Listen when the panel opens must be on or off.');
    }
    if (Object.hasOwn(changes, 'tagOn') && typeof changes.tagOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Fix where I type must be on or off.');
    }
    if (Object.hasOwn(changes, 'agentOn') && typeof changes.agentOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Use my Mac for me must be on or off.');
    }
    if (Object.hasOwn(changes, 'lowerSoundOn') && typeof changes.lowerSoundOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Lower other sound must be on or off.');
    }
    if (Object.hasOwn(changes, 'instinctMode') && typeof changes.instinctMode !== 'boolean') {
      throw new BuddyError('bad_request', 'Instinct mode must be on or off.');
    }
    if (Object.hasOwn(changes, 'fastBrain') && !['auto', 'off'].includes(changes.fastBrain)) {
      throw new BuddyError('bad_request', 'Fast answers must be on or off.');
    }
    if (Object.hasOwn(changes, 'voiceName') && changes.voiceName !== null && (typeof changes.voiceName !== 'string' || !changes.voiceName || changes.voiceName.length > 100)) {
      throw new BuddyError('bad_request', 'That voice is not valid.');
    }
    if (Object.hasOwn(changes, 'naturalVoiceOn') && typeof changes.naturalVoiceOn !== 'boolean') {
      throw new BuddyError('bad_request', 'The natural voice must be on or off.');
    }
    if (Object.hasOwn(changes, 'naturalVoice') && !isTtsVoice(changes.naturalVoice)) {
      throw new BuddyError('bad_request', 'That voice is not valid.');
    }
    if (Object.hasOwn(changes, 'wakeOn') && typeof changes.wakeOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Listen for the name must be on or off.');
    }
    if (Object.hasOwn(changes, 'wakeFollowOn') && typeof changes.wakeFollowOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Keep listening must be on or off.');
    }
    if (Object.hasOwn(changes, 'holdToTalkOn') && typeof changes.holdToTalkOn !== 'boolean') {
      throw new BuddyError('bad_request', 'Hold to talk must be on or off.');
    }
    if (Object.hasOwn(changes, 'holdKey') && !holdKeysFor(platform).includes(changes.holdKey)) {
      throw new BuddyError('bad_request', 'That key cannot be held to talk.');
    }
    // One key is never both: the key held to talk is not the key tapped to open the panel.
    {
      const holdOn = Object.hasOwn(changes, 'holdToTalkOn') ? changes.holdToTalkOn : store.get('holdToTalkOn') === true;
      const holdKey = Object.hasOwn(changes, 'holdKey') ? changes.holdKey : store.get('holdKey');
      const tapped = Object.hasOwn(changes, 'shortcut') ? String(changes.shortcut).trim() : store.get('shortcut');
      if (holdOn && isTap(tapped) && (tapKeys(tapped) || []).includes(holdKey)) {
        const name = HOLD_KEY_NAMES[holdKey] || holdKey;
        throw new BuddyError('shortcut_taken', Object.hasOwn(changes, 'shortcut')
          ? `${name} is the key you hold to talk. Try another shortcut, or pick another key for hold to talk.`
          : `${name} is your tap shortcut. Pick another key for hold to talk, or change the shortcut first.`);
      }
    }
    if (changes.wakeOn === true) {
      // The microphone is asked for first (macOS asks once); refused, or signed out, it stays off and says so.
      if (await microphone.ask() !== 'granted') {
        store.set({ wakeOn: false });
        throw new BuddyError('no_microphone', 'Allow the microphone in Settings.');
      }
      if (!account.isSignedIn()) {
        store.set({ wakeOn: false });
        throw new BuddyError('signed_out', WAKE_LINES.signIn);
      }
    }
    if (Object.hasOwn(changes, 'buddyName')) {
      const name = String(changes.buddyName || '').trim().slice(0, NAME_MAX);
      changes.buddyName = name || characters.get(changes.buddyId ?? store.get('buddyId')).defaultName;
    }
    // Last, so that a refused patch changes nothing: registering a shortcut is the one step
    // that throwing afterwards would not undo.
    if (Object.hasOwn(changes, 'shortcut')) {
      changes.shortcut = String(changes.shortcut).trim();
      if (!useShortcut(changes.shortcut)) {
        throw new BuddyError('shortcut_taken', `"${changes.shortcut}" can't be used. Try another one.`);
      }
    }
    const before = store.all();
    store.set(changes);
    if (Object.hasOwn(changes, 'holdToTalkOn') || Object.hasOwn(changes, 'holdKey')) holdToTalk?.refresh(); // the key watch listens for the new key, or none
    if (changes.wakeOn === false || Object.hasOwn(changes, 'buddyName')) myVoice?.cancel(); // a setup waits on the loop
    if (Object.hasOwn(changes, 'wakeOn') || Object.hasOwn(changes, 'wakeFollowOn') || Object.hasOwn(changes, 'buddyName')) wake?.refresh(); // the ear listens, or not, for the new name
    if (Object.hasOwn(changes, 'naturalVoiceOn')) {
      if (changes.naturalVoiceOn) { // on: asked for again, so a failed download is tried at once (while Buddy is on; else when it turns on)
        natural?.forgetFailure();
        if (power.isOn()) natural?.getModel(); // the model is downloaded in the background; until then the system voice speaks
      } else natural?.sleep(); // off: the worker (about 400 MB) goes; the model stays, so that switching back on is at once
    }
    if (changes.naturalVoice && changes.naturalVoice !== before.naturalVoice) natural?.fill?.(); // the lines Buddy always says, in the new voice
    if (Object.hasOwn(changes, 'instinctMode')) onInstinctMode(); // an open panel shows the mode (and its box) as it is now
    tagWatch?.refresh(); // "Fix where I type" turned on or off, or the buddy renamed: the tag's names follow
    if (changes.size && changes.size !== before.size) buddy.resize();
    if (changes.buddyId && changes.buddyId !== before.buddyId) buddy.reloadModel();
    if (changes.home && changes.home !== before.home && home) await home.refresh(); // Buddy moves house
    if (changes.notchLook && changes.notchLook !== before.notchLook) home?.restyle();
    return snapshot();
  });

  // "Test it": listens for the phrase for 10 s and answers how many times it was heard. One at a time.
  handleSettings('settings:wake-test', async () => {
    if (!wake || wakeTesting) return { count: 0 };
    wakeTesting = true;
    try {
      return { count: await wake.test(() => windows.send('settings', 'wake:heard'), () => windows.send('settings', 'wake:not-you', { line: MY_VOICE_LINES.notYou })) };
    } finally {
      wakeTesting = false;
    }
  });

  // "Only my voice": learns the voice from takes of the wake phrase (five), keeping it on this device. Each line goes to the
  // page as it comes; the answer is the last one. Only while the wake is on and listening, since the takes come from it.
  handleSettings('settings:my-voice-setup', async () => {
    if (!myVoice) return { ok: false, line: '' };
    const buddyName = store.get('buddyName');
    const listening = wake?.state();
    if (store.get('wakeOn') !== true || !listening?.on) {
      return { ok: false, line: listening?.line ?? `Turn on "Hey ${shownName(buddyName)}" first.` };
    }
    // "Hey <name>" when the model can hear the name, else "Hey Buddy" (the same phrases the loop listens for).
    const heard = wake?.nameHeard?.(buddyName) ?? false;
    const result = await myVoice.setup({
      name: heard ? shownName(buddyName) : 'Buddy',
      phrase: heard ? setupPhrase(buddyName, []) : 'hey buddy',
      onLine: (line, tone) => windows.send('settings', 'myvoice:line', { line, tone: tone ?? null }),
    });
    myVoiceChanged();
    return result;
  });

  handleSettings('settings:my-voice-off', async () => {
    myVoice?.off();
    myVoiceChanged();
    return { myVoice: myVoiceSection() };
  });

  // Settings → General's "Buddy's voice": with the natural voice on, Buddy's natural voices (ids are what is saved); else the English
  // voices on this Mac, best first, the chosen one only while it is still there.
  handleSettings('settings:voices', async () => {
    if (natural && store.get('naturalVoiceOn') !== false) {
      return {
        available: true,
        natural: true,
        automatic: null,
        options: TTS_VOICES.map((voice) => ({ name: voice.id, label: voice.label })),
        chosen: ttsVoice(store.get('naturalVoice')).id,
      };
    }
    if (!talkBack?.voices) return { available: false, options: [], automatic: null, chosen: null };
    const all = await talkBack.voices();
    const ranked = rankVoices(all);
    const best = bestVoice(all);
    const chosen = store.get('voiceName');
    return {
      available: true,
      automatic: best ? shortName(best) : null,
      options: ranked.map((voice) => ({ name: voice.name, label: voiceLabel(voice) })),
      chosen: ranked.some((voice) => voice.name === chosen) ? chosen : null, // gone from this Mac: Automatic, silently
    };
  });

  // "Play": says a line with the voice picked in the list (not saved yet); null is the saved one (Automatic for a system voice).
  handleSettings('settings:voice-play', async (voiceName = null) => {
    if (!talkBack) return {};
    if (voiceName !== null && (typeof voiceName !== 'string' || !voiceName || voiceName.length > 100)) throw new BuddyError('bad_request', 'That voice is not valid.');
    await talkBack.say(`Hi, I'm ${shownName(store.get('buddyName'))}. This is how I sound.`, voiceName);
    return {};
  });

  handle('settings:save-key', async (providerId, key) => {
    if (providerId === CLAUDE_ID) throw new BuddyError('bad_request', NO_KEY_NEEDED);
    getProvider(providerId); // an unknown name is refused before anything else is looked at
    const apiKey = typeof key === 'string' ? key.trim() : '';
    if (!apiKey) throw new BuddyError('bad_request', 'Paste your key first.');
    if (!KEY_SHAPE.test(apiKey)) {
      throw new BuddyError('bad_key', "That doesn't look like an API key. Copy only the key and paste it again.");
    }
    // A key says by how it starts which AI it is for. If that is not the AI that was asked for, the key is
    // that AI's: it is checked there, kept there, and Buddy switches to it. A key that starts like none of
    // them is checked with the AI that was asked for.
    const ownerId = providerForKey(apiKey) ?? providerId;
    const switched = ownerId !== providerId;
    const provider = getProvider(ownerId);
    let live = null;
    try {
      live = await provider.listModels({ apiKey, signal: AbortSignal.timeout(AI_TIMEOUT_MS) });
    } catch (err) {
      // A wrong key is refused; being offline is not the key's fault.
      if (err.code !== 'network') throw err;
    }
    // From here the key is kept: before this, a refused key or a check that ran out of time has changed
    // nothing, and the chosen AI is still the one it was. The key is saved first, so that a Mac with no
    // keychain does not end up switched to an AI it has no key for.
    secrets.set(ownerId, apiKey);
    const models = live && live.length ? live : provider.fallbackModels;
    const model = chooseModel(models, provider.fallbackModels, store.get('models')[ownerId]);
    const changes = { models: { ...store.get('models'), [ownerId]: model } };
    if (switched) changes.provider = ownerId;
    store.set(changes);
    // verified: the provider answered, so the key is known to work (false: saved but not checked).
    const answer = { ...(await snapshot()), models, verified: live !== null };
    if (switched) answer.switchedFrom = providerId;
    return answer;
  });

  handle('settings:clear-key', (providerId) => {
    if (providerId === CLAUDE_ID) throw new BuddyError('bad_request', NO_KEY_NEEDED);
    getProvider(providerId);
    secrets.clear(providerId);
    return snapshot();
  });

  handle('settings:models', async (providerId) => {
    if (providerId === CLAUDE_ID) return { models: CLAUDE_MODELS };
    getProvider(providerId);
    return { models: await ai.listModels(providerId, { signal: AbortSignal.timeout(AI_TIMEOUT_MS) }) };
  });

  handle('settings:buddy-on', (on) => {
    power.setOn(Boolean(on));
    return snapshot();
  });

  // Accessibility and Screen Recording are the helper's to ask about; the microphone is Buddy's own (Electron asks
  // macOS). Windows does not ask per app, and has no Permissions section.
  handle('permissions:get', async () => ({ ...(await helper.call('permissions')), microphone: microphone.status() }));

  handle('permissions:request', async (which) => {
    const name = checkPermission(which);
    // macOS asks about the microphone only once: after that, the answer is how it stands, and the switch is in System
    // Settings (permissions:open).
    if (name === 'microphone') return { microphone: await microphone.ask() };
    return helper.call(name === 'screenRecording' ? 'requestScreenRecording' : 'requestAccessibility');
  });

  handle('permissions:open', async (which) => {
    await openExternal(PERMISSION_PANES[checkPermission(which)]);
  });

  handle('settings:open-url', async (url) => {
    // Only the providers' own "get a key" pages, and Instinct's own page, may be opened from here.
    if (url !== INSTINCT_URL && !PROVIDER_IDS.some((id) => PROVIDERS[id].keyUrl === url)) throw new BuddyError('not_allowed', 'Not allowed.');
    await openExternal(url);
  });

  /**
   * Fetch this person's free-mode settings again. A failure is logged (by kind) and handed back, not thrown: the page
   * shows the last known settings, and only a caller that must know why it failed looks at what comes back.
   */
  async function refreshFree() {
    try {
      await cloud.settings({ force: true });
      return null;
    } catch (err) {
      console.warn('[buddy] could not fetch the free settings:', err.code || err.name);
      return err;
    }
  }

  handle('account:sign-in', async () => {
    await account.signIn();
    const failure = await refreshFree();
    // The server can turn a new sign-in down: cloud.js then signs the person out, and the fetch fails. That is not a
    // sign-in that worked, so it is not answered as one.
    if (!account.isSignedIn()) {
      throw new BuddyError('signed_out', failure instanceof BuddyError ? failure.message : "Sign-in didn't finish. Try again.");
    }
    return snapshot();
  });

  handle('account:sign-out', () => {
    account.signOut();
    return snapshot();
  });

  handle('settings:refresh', async () => {
    if (account.isSignedIn()) await refreshFree();
    return snapshot();
  });

  handleWelcome('onboarding:finish', (choice = {}) => {
    if (!isPlainObject(choice)) throw new BuddyError('bad_request', 'Those choices are not valid.');
    if (!account.isSignedIn()) throw new BuddyError('signed_out', 'Sign in with Google first.');
    const buddyId = characters.list.some((c) => c.id === choice.buddyId) ? choice.buddyId : characters.list[0].id;
    const buddyName = String(choice.buddyName || '').trim().slice(0, NAME_MAX) || characters.get(buddyId).defaultName;
    store.set({ buddyId, buddyName, onboarded: true });
    onFinishOnboarding();
  });

  /**
   * Recording is over: taps open the panel again, and the saved shortcut is registered again while Buddy is on (after
   * a recording, or when Settings closes). If another app took it while it was let go, that is logged (as main.js does
   * when Buddy starts) and nothing else happens.
   */
  function resumeShortcut() {
    const saved = store.get('shortcut');
    if (power.isOn() && shortcut.current() !== saved && !shortcut.register(saved)) {
      console.warn('[buddy] could not take the shortcut back');
    }
    // The recording ends only now that the saved shortcut is back, so that again there is no gap in hearing a key
    // tapped on its own (see shortcut:pause).
    keyWatch.stopRecording();
  }

  // While the Settings page records a new shortcut, Buddy lets go of its own, so that pressing the current one is
  // heard by the page instead of opening the panel. A key tapped on its own is heard by the Mac helper instead (the
  // page does not see fn or Caps Lock), and each tap is sent to the page.
  handleSettings('shortcut:pause', () => {
    // The recording starts first, then the shortcut goes, so that there is no gap in hearing a key tapped on its own:
    // with nothing to listen for in between, the helper would be switched off and on again. Taps go to the recording,
    // so none opens the panel meanwhile.
    keyWatch.startRecording((value) => windows.send('settings', 'shortcut:tap', value));
    shortcut.unregister();
    return {};
  });

  handleSettings('shortcut:resume', () => {
    resumeShortcut();
    return {};
  });

  // Settings → Instinct: whether Instinct is connected (Messages can be read, its chat is there, Buddy may control Messages),
  // the Allow click (which makes macOS ask once, and sends nothing), and the System Settings panes. Every answer has the status.
  const instinctStatus = async () => ({ available: true, ...(await instinct.status()) });

  handleSettings('instinct:status', async () => (instinct ? instinctStatus() : { available: false }));

  // `{ recheck: true }` is Check again: it asks macOS again, but never opens System Settings (only the Allow button does).
  handleSettings('instinct:allow-sending', async (opts) => {
    if (!instinct) return { available: false };
    const recheck = isPlainObject(opts) && opts.recheck === true;
    const { problem } = await instinct.allowSending();
    if (problem === 'denied' && !recheck) { // macOS said no: its Automation list is where to switch Buddy on (anything else is not about Automation)
      try {
        await instinct.openPrivacy('instinct_automation');
      } catch (err) {
        console.warn('[buddy] could not open System Settings:', err.code || err.name);
      }
    }
    return { ...(await instinctStatus()), problem }; // the page says why when Messages did not answer ('no_answer')
  });

  handleSettings('instinct:open-privacy', async (code) => {
    if (!INSTINCT_PANES.includes(code)) throw new BuddyError('bad_request', 'Unknown permission.');
    await instinct?.openPrivacy(code);
    return {};
  });

  // Settings → Memory: the facts, oldest first, and "Learn about me from chats". Every call answers both, so the page
  // shows what is kept now. For the Settings window only: the Welcome has no Memory section.
  const memoryState = () => ({ facts: memory.list(), learning: memory.learning() });

  handleSettings('settings:memory', () => {
    memorySync?.sync(); // what the person's other devices learnt meanwhile follows on 'memory:changed'
    return memoryState();
  });

  handleSettings('settings:memory-add', (text) => {
    const fact = cleanFact(text);
    if (!fact) throw new BuddyError('bad_request', CANT_SAVE);
    // Typed in by the person, so it is kept with learning off too.
    if (!memory.add(fact, { source: 'settings' })) throw new BuddyError('bad_request', 'I already know that.');
    return memoryState();
  });

  handleSettings('settings:memory-remove', (id) => {
    memory.remove(id); // gone already (forgotten in another way meanwhile): the answer shows what is left
    return memoryState();
  });

  handleSettings('settings:memory-clear', () => {
    memory.clear();
    return memoryState();
  });

  handleSettings('settings:memory-learning', (on) => {
    if (typeof on !== 'boolean') throw new BuddyError('bad_request', 'Learning from chats must be on or off.');
    memory.setLearning(on);
    return memoryState();
  });

  return { resumeShortcut, myVoiceChanged };
}

module.exports = { registerSettingsIpc, chooseModel };

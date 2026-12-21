'use strict';

/**
 * Buddy's main process. start() builds everything and hands back the pieces,
 * so the end-to-end test (test/e2e/smoke.js) can drive the real app with fakes
 * in place of the parts that touch the system.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, execFileSync, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const {
  app, BrowserWindow, clipboard, dialog, globalShortcut: systemShortcut, ipcMain, powerMonitor, safeStorage, screen, shell, systemPreferences,
  utilityProcess,
  MessageChannelMain,
} = require('electron');
const { createStore } = require('./store');
const { createMemory } = require('./memory');
const { createMemorySync } = require('./memory-sync');
const { createSecrets } = require('./secrets');
const { loadCloudConfig } = require('./cloud-config');
const { createAccount } = require('./account');
const { createCloud } = require('./cloud');
const { createAi } = require('./ai');
const { Helper } = require('./helper');
const { loadCharacters } = require('./characters');
const { createBuddyWindow } = require('./buddy-window');
const { createSleep } = require('./sleep');
const { createFeelings } = require('./feelings');
const { createBubbleWindow } = require('./bubble-window');
const { createNotchWindow } = require('./notch-window');
const { createHome } = require('./home');
const { createPanelWindow } = require('./panel-window');
const { createEarWindow } = require('./ear-window');
const { createLock } = require('./lock');
const { createTalkBack } = require('./talk-back');
const { createWake } = require('./wake');
const { createHoldToTalk } = require('./hold-to-talk');
const { createQuitGuard, silenceOnQuit } = require('./quit');
const { createVoiceModel } = require('./voice-model');
const { createSpeakerModel } = require('./speaker-model');
const { createVoiceCheck } = require('./voice-check');
const { createHearingModel } = require('./hearing-model');
const { createHearing } = require('./hearing');
const { createTtsModel } = require('./tts-model');
const { createTts } = require('./tts');
const { createNaturalVoice } = require('./natural-voice');
const { createLineCache } = require('./line-cache');
const { FIXED_LINES } = require('./fixed-lines');
const { TTS_MODEL } = require('../../shared/tts-model');
const { createMyVoice } = require('./my-voice');
const { createSettingsWindows } = require('./settings-windows');
const { installAppMenu } = require('./app-menu');
const { createActions } = require('./actions');
const { createQuick } = require('./quick');
const { createMail } = require('./mail');
const { createInstinct } = require('./instinct');
const { createApps, appDirs, ownBundle, createSpotlight } = require('./apps');
const { createMacHands } = require('./agent/mac-hands');
const { createWindowsHands } = require('./agent/windows-hands');
const { createWindowsApps } = require('./windows-apps');
const { createWindowsSystem } = require('./windows-system');
const { createDuck, systemAudioPlaying } = require('./duck');
const { createShield } = require('./shield');
const { createAgentRunner } = require('./agent/runner');
const { sendKeyFor, undoKey } = require('./send-keys');
const { createTray, updateMenuState } = require('./tray');
const { createPower, loginItemsFor } = require('./power');
const { createShortcut } = require('./shortcut');
const { createKeyWatch } = require('./key-watch');
const { registerBuddyIpc } = require('./ipc/buddy');
const { registerNotchIpc } = require('./ipc/notch');
const { registerPanelIpc, createMicrophone } = require('./ipc/panel');
const { registerSettingsIpc } = require('./ipc/settings');
const { registerAdminIpc } = require('./ipc/admin');
const { registerUpdatesIpc } = require('./ipc/updates');
const { registerClaudeIpc } = require('./ipc/claude');
const { createFind } = require('./claude/find');
const { createProjects } = require('./claude/projects');
const { createJobs } = require('./claude/job');
const { createHooks } = require('./claude/hooks');
const { createWatch } = require('./claude/watch');
const { createLive } = require('./claude/live');
const { createTerminal } = require('./claude/terminal');
const { createClaudeMode } = require('./claude/mode');
const { createShare, thisDevice } = require('./claude/share');
const { createTagWatch } = require('./tag');
const { createUpdater, installTarget, firstLaunchOfNewVersion, resetMacPermissions } = require('./updates');
const { helperFile, windows: onWindows } = require('./platform');

// Buddy's own version, from the app's package.json (which is packed into the built app). Not app.getVersion(): when
// Electron runs a script (the end-to-end test) there is no app package.json for it to read, and it answers Electron's.
const VERSION = require('../../package.json').version;
const NATURAL_START_MS = 15000; // the natural voice's model is got this long after launch

function helperPath() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'bin', helperFile)
    : path.join(__dirname, '..', '..', 'bin', helperFile);
}

/**
 * Whether this PC's build can run "only my voice": the voice check's engine (sherpa-onnx, a native addon with its own
 * Windows package). Without it the row is hidden and the wake still works. The Mac's is always packed.
 */
function voiceEngineThere() {
  if (process.platform !== 'win32') return true;
  try {
    require.resolve('sherpa-onnx-node/package.json');
    require.resolve('sherpa-onnx-win-x64/package.json');
    return true;
  } catch {
    return false;
  }
}

/** A window's handle as a number (on Windows, its HWND), or null when there is no window. */
function windowHandle(win) {
  if (!win || win.isDestroyed()) return null;
  const handle = win.getNativeWindowHandle();
  return handle.length >= 8 ? Number(handle.readBigUInt64LE(0)) : handle.readUInt32LE(0);
}

async function start(options = {}) {
  if (options.singleInstance !== false && !app.requestSingleInstanceLock()) {
    app.quit();
    return null;
  }
  // Windows names the login item by this id and gives Buddy's windows to it; the installer's shortcut carries the same
  // one (appId in electron-builder.config.js).
  if (onWindows) app.setAppUserModelId('com.akshatgg.buddy');
  await app.whenReady();
  if (app.dock) app.dock.hide();
  app.on('window-all-closed', () => {}); // a menu bar (or tray) app: closing windows must not quit it
  // A quit that finishes even when a window is made while it closes them (quit.js): Update now must install.
  const quit = createQuitGuard({ app });

  const userData = app.getPath('userData');
  const store = createStore({ file: path.join(userData, 'settings.json') });
  // What Buddy knows about the person (memory.js), kept in the settings file: the panel's chat learns it, Settings shows it.
  const memory = createMemory({ store });
  const secrets = createSecrets({ file: path.join(userData, 'keys.json'), safeStorage });
  // The end-to-end test passes its own account and server, so that it never signs in to Google or calls the real
  // server, and its own cloud.json values, so that it does not depend on this Mac's.
  const cloudConfig = options.cloudConfig === undefined ? loadCloudConfig() : options.cloudConfig;
  const account = options.account || createAccount({
    file: path.join(userData, 'account.json'),
    safeStorage,
    config: cloudConfig,
    openBrowser: (url) => shell.openExternal(url),
  });
  const cloud = options.cloud || createCloud({ config: cloudConfig, account, store });
  // What Buddy knows about the person, kept with their account too, while they are signed in (memory-sync.js).
  const memorySync = createMemorySync({ memory, store, account, cloud });
  const find = createFind(); // Claude Code on this computer, for Settings → Claude Code and the Claude Code pieces
  // The folders Claude Code may work in (Settings → Claude Code), and the jobs the chat runs in them (claude/job.js).
  const projects = createProjects({ store });
  const jobs = createJobs({ find, projects });
  // Buddy watches Claude Code (claude/watch.js) through hooks in Claude Code's settings file (claude/hooks.js). The
  // end-to-end test passes its own file, so that it never touches the person's real ~/.claude/settings.json.
  const hooks = createHooks({ find, home: app.getPath('home'), file: options.claudeSettingsFile });
  const ai = createAi({ store, secrets, cloud, account, find, dataDir: userData });
  const helper = options.helper || new Helper({ binPath: helperPath() });
  helper.start();
  // Whether macOS lets Buddy use the microphone, for the panel's voice ('unknown' on Windows, which does not ask per
  // app). The end-to-end test passes its own systemPreferences, so that it never asks this Mac.
  const microphone = createMicrophone({ systemPreferences: options.systemPreferences || systemPreferences });
  // The end-to-end test passes its own, so that it never grabs the person's real shortcut.
  const globalShortcut = options.globalShortcut || systemShortcut;

  const characters = loadCharacters();
  let tray = null;
  const floating = createBuddyWindow({
    store,
    screen,
    animate: options.animate !== false,
    onGiveUp: () => tray?.refresh(), // the page crashed again and again, and the window is gone: the menu must say so
  });
  // A click on a speech bubble's words opens the chat it is about (onBubbleClick, below): it only opens, never closes.
  const bubble = createBubbleWindow({
    ipcMain, cursor: () => screen.getCursorScreenPoint(), onClick: () => { bubble.hide(); onBubbleClick(); },
    onButton: (name, token) => agentRunner?.button(name, token), // a job's Stop / Yes / No / Go on; the token says which question
  });
  // Buddy as the rest of main sees it: in the notch (on a Mac with one) or the floating buddy, whichever is in use.
  const notch = createNotchWindow({ screen, look: () => store.get('notchLook') }); // the face or the eyes (Settings)
  const buddy = createHome({ floating, notch, bubble, store, helper, screen });
  helper.on('started', () => buddy.refresh()); // a helper that was down or slow at launch: ask again
  // The buddy's sleep (sleep.js): drowsy after a minute without use, asleep after two. Its own moods go straight to the
  // buddy, as they are not uses. The end-to-end test passes its own timer (options.sleep), to make the count quick.
  const sleep = createSleep({ onMood: (name) => buddy.mood(name), ...options.sleep });
  // What the app tells the buddy (feelings.js): every mood is a use; the panel and the voice hold the countdown. A
  // listening that stops while the answer to a message is still on its way goes back to thinking.
  const feelings = createFeelings({ buddy, sleep, busy: () => actions.state().busy });
  // Buddy's ear (ear-window.js): a hidden window, made when something first speaks or listens. Its page has the microphone.
  const voiceModel = createVoiceModel({ dir: path.join(userData, 'voice-model') });
  // Buddy's sharper ears (hearing.js): "Hey Buddy" heard by a keyword spotter in a process of its own, when its model is
  // there; wake.js falls back to the Vosk model above when it is not, or when the worker keeps failing.
  const hearingModel = createHearingModel({ dir: path.join(userData, 'hearing-model') });
  const hearing = createHearing({
    fork: (p, args) => utilityProcess.fork(p, args, { serviceName: 'Buddy hearing' }),
    MessageChannelMain,
    model: hearingModel,
  });
  quit.onQuit(() => hearing.stop());
  // The end-to-end test passes `ear: null`, so that no ear window (and so no microphone) is ever made.
  const ear = options.ear !== undefined ? options.ear : createEarWindow({ BrowserWindow, ipcMain, model: voiceModel, hearing });
  // As Buddy quits the ear's window goes, and the wake loop would ask for it again (wake.js 'gone'): no new one then.
  quit.onQuit(() => ear?.quit?.());
  // Buddy's natural voice (natural-voice.js): Kokoro in a process of its own (tts.js), its model downloaded in the background once
  // (tts-model.js). While it is off, not there yet or given up, the system voice speaks as it always did.
  const ttsModel = createTtsModel({ dir: path.join(userData, 'tts-model') });
  const tts = createTts({
    fork: (p, args) => utilityProcess.fork(p, args, { serviceName: 'Buddy voice' }),
    model: ttsModel,
  });
  const natural = options.natural !== undefined ? options.natural : ear
    ? createNaturalVoice({
      ear, tts, model: ttsModel, enabled: () => store.get('naturalVoiceOn') !== false, voice: () => store.get('naturalVoice'),
      cache: createLineCache({ dir: path.join(userData, 'tts-cache'), model: TTS_MODEL.name }), fixedLines: FIXED_LINES,
      failures: { get: () => store.get('naturalFailure'), set: (value) => store.set({ naturalFailure: value }) },
    })
    : null;
  tts.onGiveUp(() => console.warn('[buddy] the natural voice stopped working twice in a minute: the system voice is used until Buddy restarts'));
  quit.onQuit(() => tts.close());
  // Claude Code is started ahead of the next question (claude/run.js): as Buddy hears its name, and as it starts.
  ear?.on?.('woke', () => { ai.warm?.(); natural?.warm(); }); // the voice is loaded before "Yes?" is said
  quit.onQuit(() => ai.close?.());
  ai.warm?.();
  const lock = createLock({ powerMonitor });
  // Spoken chats (the ear page is web technology only: speechSynthesis and the vosk WASM model, on the Mac and Windows). The
  // server writes down an answer the model cannot hear;
  // `actions` is read lazily, as it is made below. The end-to-end test passes `talkBack: null`, so that it never opens an ear or speaks (only an undefined option builds the real one).
  const rawTalkBack = options.talkBack !== undefined ? options.talkBack
    : ear
      ? createTalkBack({ ear, model: voiceModel, natural, voiceName: () => store.get('voiceName'), transcribe: (audio, mime) => actions.transcribe(audio, mime).then((r) => r.text) })
      : null;
  // "Hey <name>" (wake.js): the ear listens for it while the switch is on. A spoken turn of Buddy's own (say, hear, listen)
  // pauses it, and it goes on a moment after, so that Buddy's voice is never heard as the phrase. Without an ear (the
  // end-to-end test) there is none.
  const wakeWanted = Boolean(rawTalkBack && ear && options.wake !== null);
  // "Only my voice" (my-voice.js): after a wake, the phrase's own audio is checked against the owner's voice, in a process of
  // its own (voice-check.js), before anything is written down or sent. It is made where the wake is, and gets the wake
  // (to collect the setup's takes) through a late binding, as the wake gets it.
  const voiceCheckWanted = wakeWanted && (options.voiceEngine !== undefined ? options.voiceEngine : voiceEngineThere());
  const speakerModel = voiceCheckWanted ? createSpeakerModel({ dir: path.join(userData, 'voice-model') }) : null;
  const voiceCheck = voiceCheckWanted
    ? createVoiceCheck({
      fork: (p, args) => utilityProcess.fork(p, args, { serviceName: 'Buddy voice check' }),
      modelPath: () => (speakerModel.ready() ? speakerModel.path() : null),
    })
    : null;
  const myVoice = voiceCheckWanted
    ? createMyVoice({
      store, file: path.join(userData, 'my-voice.json'), model: speakerModel, check: voiceCheck,
      wake: { clips: (phrase, fn) => wake.clips(phrase, fn) },
      onChange: () => settingsIpc?.myVoiceChanged(), // the download's percent shows live
    })
    : null;
  let agentRunner = null; // the computer agent (agent/runner.js), made once ui exists; Mac and Windows
  // Other sound is lowered while Buddy listens to a request (Settings → General), and put back exactly: the Mac's volume only.
  // A volume that a crash left lowered is put back now, and quitting puts it back at once.
  const duck = process.platform === 'darwin'
    ? createDuck({
      osascript: (args) => promisify(options.execFile || execFile)('osascript', args, { timeout: 5000 }),
      osascriptSync: options.execFile ? null : (args) => execFileSync('osascript', args, { encoding: 'utf8', timeout: 3000 }),
      playing: systemAudioPlaying(promisify(options.execFile || execFile)),
      store,
    })
    : null;
  duck?.recover();
  quit.onQuit(() => duck?.restoreSync());
  const wake = wakeWanted
    ? createWake({
      store, ear, model: voiceModel, hearing, hearingModel, lock, microphone, power: { isOn: () => power.isOn() }, account, cloud, powerMonitor, myVoice, duck,
      agent: { running: () => agentRunner?.running() === true, stop: (reason) => agentRunner?.stop(reason) },
      actions: { transcribe: (...a) => actions.transcribe(...a), voice: (words, options) => actions.voice(words, options) }, talkBack: rawTalkBack,
      // Buddy's face for a wake (feelings.js) and its own lines in the speech bubble (bubble-window.js speak).
      feel: {
        listening: (on) => feelings.listening(on),
        mood: (name) => actions.mood(name), // through actions.js, which keeps track of the last mood
        bubble: (text) => { // not over an open panel: its chat has the words, and a click there would be a click on the chat
          if (ui.isPanelVisible()) return;
          buddy.speak(text);
          buddy.speakDone();
        },
      },
      busy: () => actions.state().busy === true, // the chat is still answering: "Hey <name>" says so instead of dropping the request
    })
    : null;
  const turned = (run) => async (...args) => {
    wake?.turn(true);
    try {
      return await run(...args);
    } finally {
      setTimeout(() => wake?.turn(false), 1000);
    }
  };
  const talkBack = rawTalkBack && wake
    ? { ...rawTalkBack, say: turned(rawTalkBack.say), hear: turned(rawTalkBack.hear), listen: turned(rawTalkBack.listen) }
    : rawTalkBack;
  const panel = createPanelWindow({
    isEar: (webContents) => Boolean(ear?.window()) && !ear.window().isDestroyed() && webContents === ear.window().webContents,
    store, // the size the person made the panel
    // Its page crashed or did not load, or its window was closed: a listening there is over, and the page cannot say so.
    onGone: () => ui.listening(false),
    // While the panel is open the buddy does not fall asleep or fidget, however the panel opens and closes.
    onVisible: (visible) => {
      if (visible) bubble.hide(); // the chat is on screen: the speech bubble's words are in it
      if (visible) natural?.warm(); // a spoken answer may come: the voice is loaded before it
      feelings.panel(visible);
      if (visible) memorySync.syncIfStale(); // facts another device learnt meanwhile, for this chat
    },
  });
  const windows = createSettingsWindows({ app });
  const openSettings = (section) => windows.open('settings', section ? { section } : undefined);
  // Settings → Memory follows each change to what Buddy knows about the person.
  memory.onChange((list) => windows.send('settings', 'memory:changed', list));

  // Update now (updates.js, ipc/updates.js). Only Buddy as installed updates itself: a development run, a trial run
  // (BUDDY_USER_DATA, index.js) and a copy outside the install folder only say where the new version is, and the first
  // two never check by itself (updates.js installTarget).
  let updatesIpc = null;
  const target = installTarget({ platform: process.platform, packaged: app.isPackaged, trial: options.trial === true, execPath: process.execPath });
  const updater = createUpdater({
    currentVersion: VERSION,
    platform: target.platform,
    fetchImpl: (...args) => fetch(...args),
    downloadDir: path.join(app.getPath('temp'), 'buddy-updates'),
    getSettings: () => store.all(),
    patchSettings: (patch) => store.set(patch),
    bundle: target.bundle,
    spawn,
    runCommand: promisify(execFile),
    onChange(state) {
      updatesIpc?.stateChanged(state);
      windows.send('settings', 'updates:changed', state);
      tray?.refresh();
    },
  });
  // The first launch after an update: on the Mac, macOS asks for the permissions again (see the end of start()).
  const justUpdated = firstLaunchOfNewVersion(store, VERSION);
  installAppMenu({ windows }); // Edit keys in the text boxes, Cmd+W for Settings, Welcome and Admin, and no Cmd+Q (none on Windows)

  // What actions.js (and, for voice, ipc/panel.js) does with the panel, the bubble and the buddy.
  let claudeSession = null; // the Claude Code session Clawd shows in the notch, opened by a click on it (onClaude)
  const ui = {
    showPanel: (state) => panel.show(state, buddy.panelAt()),
    panelState: (state) => panel.send('panel:state', state),
    hidePanel() {
      panel.hide(); // on purpose: a listening there is cancelled, not sent (panel-window.js)
      ui.listening(false); // a listening ends with the panel (the page says so too, a moment later)
    },
    isPanelVisible: () => panel.isVisible(),
    panelJustClosed: () => panel.justClosed(),
    panelHiddenAt: () => panel.hiddenAt(),
    panelWindowHandle: () => windowHandle(panel.window()), // for the helper on Windows (actions.js)
    openSettings: (section) => {
      panel.send('panel:cancel-listening'); // Settings takes the focus, which hides the panel: what was said is not sent
      openSettings(section);
    },
    bubble: (text) => buddy.say(text),
    // A hands-free answer while the panel is hidden (actions.js quiet chat): its words in the speech bubble, held while
    // Buddy speaks (null keeps what is up), and gone a few seconds after.
    speech: (text, buttons, token) => buddy.speak(text, buttons, token),
    speechDone: () => buddy.speakDone(),
    status(value) { // Claude Code's status beside Buddy in the notch (claude/watch.js), and the session a click opens
      claudeSession = value?.session ?? null;
      buddy.status(value);
    },
    mood: (name) => feelings.mood(name), // a use: it wakes a sleeping buddy, and the sleep countdown starts again
    // For the buddy's feelings, which have their own design: when the panel listens (listening(on), from its page; and
    // false when main hides the panel or its page is gone) and how loud the person speaks (voiceLevel(0..1), about 10
    // times a second). The buddy listens meanwhile, and its ear rims glow with the voice (feelings.js).
    listening: (on, from) => {
      feelings.listening(on);
      if (from !== 'ear') wake?.panelListening(on); // the panel's own 🎤; the ear's listening during a question is not
    },
    voiceLevel: (level) => feelings.voiceLevel(level),
    // Open folder on a finished job: the folder in the Finder (the Explorer on Windows).
    openFolder: (folder) => shell.openPath(folder),
  };
  const spotlight = process.platform === 'darwin' ? createSpotlight({ execFile: options.execFile || execFile }) : null;
  const macApps = process.platform === 'darwin'
    ? createApps({ dirs: appDirs(app.getPath('home')), openPath: (p) => shell.openPath(p), own: ownBundle(app.getPath('exe')), spotlight })
    : null;
  if (spotlight) spotlight(); // warm the app list in the background (it answers at once with what it knows)
  const macHands = process.platform === 'darwin' && !options.noAgent
    ? createMacHands({ helper, apps: macApps, shell, spawn, home: app.getPath('home') })
    : null;
  // The PC: the Start menu's apps (read through the helper, kept in the background), the same hands for the agent, and what
  // instant commands do that the Mac does with AppleScript (windows-system.js). Buddy's own windows are shielded from
  // the pictures a job takes (shield.js): the helper cannot do that from outside.
  const onPc = process.platform === 'win32';
  const windowsApps = onPc ? createWindowsApps({ helper }) : null;
  // The shell takes a second or more to list the apps, and the helper does one command at a time: not in the first moments of Buddy's start.
  const warmApps = () => setTimeout(() => windowsApps.warm(), 5000).unref?.();
  if (windowsApps) warmApps();
  if (windowsApps) helper.on('started', warmApps); // a new helper has a list of its own to read
  const windowsHands = onPc && !options.noAgent
    ? createWindowsHands({ helper, apps: windowsApps, shell, spawn, home: app.getPath('home') })
    : null;
  const windowsSystem = onPc ? createWindowsSystem({ helper, execFile: promisify(options.execFile || execFile), spawn }) : null;
  const shield = createShield({ app, BrowserWindow });
  if (onPc) ui.shield = (on) => shield.set(on);
  const hands = macHands || windowsHands; // what the agent, the quick commands and "what is this?" use
  agentRunner = hands
    ? createAgentRunner({
      ai, helper, talkBack, ui, store, memory, myVoice,
      lock, // lock.js: locked() before each act, and onLocked (powerMonitor 'lock-screen') stops a running job at once
      freeGrid: () => cloud.last()?.agentGrid === true, // the free AI is Gemini: jobs point on its 0-1000 grid
      hands, // its `platform` says which: 'mac' or 'windows'
      userName: () => (account.user()?.name || '').trim().split(/\s+/)[0],
      onChange: () => tray?.refresh(),
    })
    : null;
  helper.on('esc', () => agentRunner?.stop('esc'));
  helper.on('took_over', (e) => {
    // What looked like the person's own key or click, for the log: never which key.
    if (agentRunner?.running()) console.log(`[buddy] agent: took over by a ${e?.kind || 'key or click'} (${e?.from || '?'}; ${e?.app || '?'})`);
    agentRunner?.tookOver();
  });
  silenceOnQuit(ui, () => quit.quitting()); // a job stopped by the quit says nothing and opens no window
  quit.onQuit(() => agentRunner?.stop('quit'));
  const runOsascript = promisify(options.execFile || execFile);
  // A new mail, ready to send: Gmail in the browser when a browser opens mail links, else the Mac's mail app.
  const mail = createMail({ openUrl: (u) => shell.openExternal(u), handler: () => app.getApplicationNameForProtocol('mailto:') });
  const quick = createQuick({
    apps: macApps || windowsApps,
    windows: windowsSystem,
    openUrl: (u) => shell.openExternal(u),
    osascript: (args) => runOsascript('osascript', args, { timeout: 5000 }),
    execFile: (file, args) => runOsascript(file, args, { timeout: 5000 }),
    fetchText: async (url, { timeoutMs } = {}) => {
      const res = await fetch(url, {
        signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          'Accept-Language': 'en',
        },
      });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      return res.text();
    },
    system: process.platform,
    buddyName: () => String(store.get('buddyName') ?? ''),
    // Scroll, keys, typing and a click at the pointer in the app in front (spec §10): through the agent's hands and risk checks.
    hands,
    click: (args) => helper.call('click', args),
    hitTest: (args) => helper.call('hitTest', args),
    scroll: (args) => helper.call('scroll', args),
    // The helper's points are the whole desktop's pixels; Windows' pointer comes in scaled ones (Electron's DIP).
    pointer: () => (onPc ? screen.dipToScreenPoint(screen.getCursorScreenPoint()) : screen.getCursorScreenPoint()),
  });
  // "Ask Instinct" (Mac): sends through Messages and reads Instinct's answers from its database, which needs Full Disk
  // Access. Made lazily: nothing is opened until the person asks Instinct something. A test passes its own (or null).
  const messagesFolder = path.join(os.homedir(), 'Library', 'Messages');
  const instinct = options.instinct !== undefined ? options.instinct : process.platform === 'darwin' ? createInstinct({
    openDb: () => new (require('node:sqlite').DatabaseSync)(path.join(messagesFolder, 'chat.db'), { readOnly: true }),
    // A first send waits on macOS's "Buddy wants to control Messages" question: a minute to answer it.
    osascript: (args) => runOsascript('osascript', args, { timeout: 60_000 }),
    watchFolder: (dir, fn) => {
      const w = fs.watch(dir, (_event, name) => fn(name));
      w.on('error', () => {});
      return () => w.close();
    },
    folder: messagesFolder,
    store,
    openUrl: (u) => shell.openExternal(u),
    warmVoice: () => natural?.warm(),
    onWorking: (working) => buddy.instinct(working), // Instinct's logo turns beside Buddy while it works
  }) : null;
  quit.onQuit(() => instinct?.stop());
  const actions = createActions({
    helper,
    ai,
    // The end-to-end test passes its own, so that it never reads or overwrites the person's real clipboard.
    clipboard: options.clipboard || clipboard,
    store,
    memory,
    sendKeyFor,
    undoKey,
    // Buddy's server writes down what was said into the panel, for someone signed in.
    cloud,
    signedIn: () => account.isSignedIn(),
    // Whether the panel may listen: voice is on for this person (the server has a Groq key, and they are not blocked),
    // "Listen when the panel opens" (Settings → General), and the microphone.
    voice: () => ({
      on: account.isSignedIn() && cloud.last()?.voiceOn === true && cloud.last()?.blocked !== true,
      auto: store.get('listenOnOpen') === true,
      mic: microphone.status(),
    }),
    // The panel greets the person by their first name, and the AI knows it.
    userName: () => (account.user()?.name || '').trim().split(/\s+/)[0],
    powerOn: () => power.isOn(), // read lazily: power is made after the actions
    ui,
    talkBack, // Buddy's voice for a spoken chat (null on Windows)
    lock, // whether the Mac is locked, for a send or call that waits for the unlock
    jobs, // Claude Code jobs in the person's projects
    // "Open Safari": the Mac's apps, opened as the Finder would. Windows has none (yet).
    apps: macApps || windowsApps,
    quick,
    mail,
    instinct, // "ask Instinct …" (Mac)
    instinctMode: () => store.get('instinctMode') === true, // Instinct mode: what is typed or said goes to Instinct
    setInstinctMode: (on) => store.set({ instinctMode: on }),
    agent: agentRunner,
    eyes: hands, // "what is this?" sees the whole screen and reads its text
  });
  // The chat's own moods win over Claude Code's: chatBusy says a chat answer is in flight. While Buddy is off the
  // switch is only saved (active), and power's onChange starts the watcher when Buddy is turned on.
  // Claude mode (claude/mode.js): the panel shows a Claude Code session from the terminal, and types into it. Its
  // sessions come from Claude Code's config folder (~/.claude, or CLAUDE_CONFIG_DIR) and from every hook event heard.
  // The end-to-end test passes its own folder and terminal, so that it never reads real sessions or types anywhere.
  const claudeDirs = options.claudeDirs
    || [path.join(app.getPath('home'), '.claude'), ...(process.env.CLAUDE_CONFIG_DIR ? [process.env.CLAUDE_CONFIG_DIR] : [])];
  const live = createLive({ configDirs: () => claudeDirs });
  const terminal = options.terminal || createTerminal();
  const device = thisDevice({ store }); // this computer, to the person's other devices (claude/share.js)
  const claudeMode = createClaudeMode({
    live,
    terminal,
    // The sessions the person's other computers share, through Buddy's server, for someone signed in.
    remote: {
      available: () => account.isSignedIn(),
      look: (sessionId) => cloud.remoteLook(sessionId, device.id),
      send: (sessionId, text) => cloud.remoteSend(sessionId, text),
      stop: () => cloud.remoteStop(),
    },
    clipboard: options.clipboard || clipboard,
    send: (session) => panel.send('panel:claude-state', session),
    // A model picked with /model in Claude mode is Buddy's Claude Code model from then on (Settings → AI shows it).
    // Default is Claude Code's own choice: there is nothing of Buddy's to keep for it.
    saveModel: (alias) => {
      if (alias !== 'default') store.set({ models: { ...(store.get('models') || {}), 'claude-code': alias } });
    },
    saveEffort: (level) => store.set({ claudeEffort: level }),
    prefs: () => ({ model: store.get('models')?.['claude-code'] || 'default' }),
  });
  const watch = createWatch({
    store, find, hooks, ui, chatBusy: () => actions.state().busy === true, active: () => power.isOn(), onEvent: (event) => live.hear(event),
  });
  // Claude mode on the phone (claude/share.js): with its switch on, signed in and Buddy on, the sessions running here
  // are shared with the person's phone through Buddy's server.
  const share = createShare({
    store, cloud, live, terminal, device, signedIn: () => account.isSignedIn(), active: () => power.isOn(),
  });
  // Buddy where you type (tag.js): "@buddy" after text in any app, rewritten in place, while Buddy is on.
  const tagWatch = createTagWatch({ helper, ai, store, ui, active: () => power.isOn() });
  const startWatch = () => {
    share.start();
    memorySync.sync(); // what the person's other devices learnt while Buddy was off
    tagWatch.refresh();
    wake?.refresh();
    if (store.get('watchClaudeCode') !== true) return;
    watch.start().catch((err) => console.warn('[buddy] could not watch Claude Code:', err.message));
  };
  const onBubbleClick = () => {
    if (!power.isOn()) return;
    actions.open().catch((err) => console.error('[buddy] could not open the panel', err));
  };
  const onCall = () => {
    // The shortcut is let go while Buddy is off. This is the second guard, for a press that was already on its way.
    if (!power.isOn()) return;
    actions.toggle().catch((err) => console.error('[buddy] could not open the panel', err));
  };

  // The shortcut is taken only while Buddy is on: it opens the panel, and the panel reads the person's selection. A key
  // tapped on its own ("Tap:RightOption") is heard through the helper; any other shortcut is registered with the system.
  const keyWatch = createKeyWatch({ helper, onPress: onCall });
  const shortcut = createShortcut({ globalShortcut, keyWatch, onPress: onCall });
  // Hold to talk (hold-to-talk.js): a key held on its own listens in the panel, and sends when it is let go; off until Settings turns it on.
  const holdToTalk = createHoldToTalk({ store, keyWatch, power: { isOn: () => power.isOn() }, actions, panel, powerMonitor });
  function takeShortcut() {
    const accelerator = store.get('shortcut');
    if (!shortcut.register(accelerator)) console.warn(`[buddy] could not register the shortcut ${accelerator}`);
  }

  const power = createPower({
    store,
    // None in a development run, which would register Electron.app; the end-to-end test passes its own.
    loginItems: options.loginItems || loginItemsFor(app),
    onChange(on) {
      if (on) {
        takeShortcut();
        holdToTalk.refresh();
        buddy.show();
        feelings.mood('wave'); // a use, like every mood: a buddy that fell asleep while it was off wakes up to wave
        startWatch();
        natural?.getModel(); // the download only; the worker is loaded by the first wake, line or panel
      } else {
        shortcut.unregister();
        holdToTalk.refresh(); // Buddy is off: no key is listened for
        // Through actions, as closing the panel does: the chat ends, and an answer still on its way does nothing.
        actions.dismiss().catch((err) => console.error('[buddy] could not close the panel', err));
        watch.stop(); // the buddy goes idle if Claude Code had moved it
        instinct?.stop(); // nothing is read from Messages while Buddy is off
        share.stop();
        tagWatch.stop();
        wake?.refresh(); // Buddy is off: the ear lets go
        natural?.sleep(); // and the voice (about 400 MB) goes
        buddy.hide();
      }
      tray.refresh();
    },
  });

  // "Admin…" is in the menu for the admin only: the server says who that is (and refuses the admin's calls to
  // anyone else, whatever the menu shows).
  const trayState = () => ({
    buddyOn: power.isOn(),
    visible: buddy.isVisible(),
    isAdmin: account.isSignedIn() && cloud.last()?.isAdmin === true,
    update: updateMenuState(updater.state()),
    agentRunning: agentRunner?.running() === true,
  });
  tray = createTray({
    getState: trayState,
    handlers: {
      setVisible(visible) {
        if (visible) buddy.show();
        else buddy.hide();
        tray.refresh();
      },
      openSettings,
      openAdmin: () => windows.open('admin'),
      setBuddyOn: (on) => power.setOn(on),
      updateNow: () => updatesIpc.updateNow(),
      stopJob: () => agentRunner?.stop('person'),
      quit: () => app.quit(),
    },
  });

  // Whenever the person changes (signed out, or someone else signed in), their free-mode settings are forgotten, so
  // that the next person does not inherit them (or the admin's menu). Signing out also closes the Admin window.
  let uid = account.user()?.uid ?? null;
  account.onChange(() => {
    const current = account.user()?.uid ?? null;
    if (current !== uid) {
      uid = current;
      cloud.forget();
      memorySync.sync(); // someone signed in: what this computer knows joins their account's, or takes it
    }
    if (!account.isSignedIn()) windows.close('admin');
    if (account.isSignedIn()) share.start();
    else share.stop();
    wake?.refresh();
    tray.refresh();
  });
  cloud.onChange(() => {
    tray.refresh();
    wake?.refresh(); // voice turned on or off for this person
  });
  // Where Clawd walks with the buddy while Claude Code works: the admin's choice, from Buddy's server; on the head for
  // someone signed out.
  const clawdLook = () => buddy.clawdLook(account.isSignedIn() ? cloud.last()?.clawdLook : null);
  clawdLook();
  cloud.onChange(clawdLook);

  registerBuddyIpc({
    // An open panel moves with the buddy as it is dragged, and to the edge it snaps to.
    ipcMain, buddy, characters, store, onClick: onCall, sleep, onMove: () => panel.follow(buddy.panelAt()),
  });
  // A click on Clawd in the notch: the panel opens (if it is not open) in Claude mode, on the session Clawd shows.
  const onClaude = async () => {
    if (!power.isOn()) return;
    try {
      if (!panel.isVisible()) await actions.open();
      panel.send('panel:claude-show', claudeSession);
    } catch (err) {
      console.error('[buddy] could not open Claude mode', err);
    }
  };
  registerNotchIpc({ ipcMain, notch: buddy.notchWindow(), onClick: onCall, onClaude, sleep, characters, store });
  registerPanelIpc({
    ipcMain, panel, actions, openSettings, microphone, ui, shell, askAccessibility: () => helper.call('requestAccessibility'), claudeMode,
  });
  const settingsIpc = registerSettingsIpc({
    ipcMain, windows, store, secrets, ai, characters, helper, buddy, power, shortcut, keyWatch, holdToTalk, tagWatch, wake, myVoice, talkBack, natural,
    account, cloud, memory, memorySync, microphone, canSignIn: Boolean(cloudConfig),
    instinct, // Settings → Instinct (Mac): status, Allow, and Instinct mode
    onInstinctMode: () => actions.refresh(), // an open panel follows Instinct mode as Settings changed it
    home: buddy, // Settings → Buddy → Where Buddy lives: whether there is a notch, and moving Buddy when it changes
    find, // Claude Code on this computer: the fifth AI choice, with no key
    version: VERSION,
    justUpdated,
    onFinishOnboarding() {
      windows.close('onboarding');
      buddy.reloadModel();
      power.setOn(true);
    },
  });
  // Settings lets go of the shortcut while it records a new one: a recording cut short by closing Settings gives it back.
  windows.onClosed((kind) => {
    if (kind === 'settings') {
      settingsIpc.resumeShortcut();
      myVoice?.cancel(); // a voice setup waits on the Settings page that is gone
    }
  });
  registerAdminIpc({ ipcMain, windows, cloud });
  registerClaudeIpc({
    ipcMain, allowed: (webContents) => windows.owns(webContents, 'settings') || windows.owns(webContents, 'onboarding'),
    find, watch, share, projects, dialog, openExternal: (url) => shell.openExternal(url),
  });
  updatesIpc = registerUpdatesIpc({
    ipcMain,
    electron: { app, shell, dialog },
    getUpdater: () => updater,
    allowed: (webContents) => windows.owns(webContents, 'settings'),
    store,
    // While the panel is open, a finished download does not restart Buddy under the person: Update now waits.
    isBusy: () => panel.isVisible(),
  });

  app.on('second-instance', () => openSettings()); // Electron passes the event first: it must not become a section
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    helper.stop();
    jobs.stopAll();
    voiceCheck?.close();
    tts.close();
  });

  powerMonitor.on('lock-screen', () => buddy.pause(true));
  powerMonitor.on('unlock-screen', () => {
    if (buddy.isVisible()) buddy.pause(false);
  });
  // A screen that came or went: the notch may have gone with the lid, or come back (home.js).
  screen.on('display-added', () => buddy.refresh());
  screen.on('display-removed', () => {
    buddy.reclamp();
    buddy.refresh();
  });
  // A screen whose size, scale or work area changed: the notch may be elsewhere now, or gone (home.js).
  screen.on('display-metrics-changed', (_event, _display, changed) => {
    buddy.reclamp();
    if (changed.includes('bounds') || changed.includes('scaleFactor') || changed.includes('workArea')) buddy.refresh();
  });

  // This person's free-mode settings, fetched once at launch, so that Settings and the menu are up to date.
  if (account.isSignedIn()) {
    cloud.settings({ force: true }).catch((err) => console.warn('[buddy] could not fetch the free settings:', err.code || err.name));
  }

  await buddy.refresh(); // where Buddy lives, before it is first shown
  if (store.get('onboarded')) {
    power.syncAtLaunch();
    if (power.isOn()) {
      takeShortcut();
      buddy.show();
      feelings.mood('wave');
      startWatch();
      // The natural voice's model is got in the background a little after launch, so that starting is not slowed. The worker (400 MB)
      // is not loaded for it: the first wake, spoken line or open panel does that.
      setTimeout(() => natural?.getModel(), NATURAL_START_MS).unref?.();
    }
    // Nobody can use Buddy signed out: Settings has the Sign in button.
    if (!account.isSignedIn()) openSettings();
  } else {
    windows.open('onboarding');
  }
  tray.refresh();

  // After an update on the Mac, Buddy keeps its permissions when both versions are signed with its own certificate
  // (build/afterPack.js). When they are gone (the update came from a build signed otherwise, an ad-hoc one: to macOS a
  // new app), their old entries are cleared, as they would show as on and do nothing, and Settings opens on them and
  // says why.
  if (justUpdated && process.platform === 'darwin' && store.get('onboarded')) {
    helper.call('permissions').then(async (granted) => {
      if (granted?.accessibility) return;
      const run = require('node:util').promisify(require('node:child_process').execFile);
      await resetMacPermissions(run).catch((err) => console.warn('[buddy] could not clear the old permissions:', err.code || err.name));
      openSettings('permissions');
    }).catch((err) => console.warn('[buddy] could not check the permissions after the update:', err.code || err.name));
  }
  if (target.platform !== 'development') updatesIpc.launchCheck();

  return {
    store, secrets, memory, account, cloud, ai, helper, characters, buddy, bubble, ear, panel, windows, actions, power, tray, trayState, shortcut, updater,
    home: buddy, // the same object as buddy, by the name the e2e checks for the notch use
    projects, jobs, find, live, // Claude Code (src/main/claude)
  };
}

module.exports = { start };

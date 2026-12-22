'use strict';

/**
 * IPC for the panel. Every answer is { ok: true, ... } or { ok: false, error }. The chat lives in actions.js, which
 * sends the page the whole state on 'panel:open' and 'panel:state': the page only sends what the person types and
 * the buttons they press. For voice (docs/superpowers/plans/2026-10-08-buddy-voice.md, V2) the page records and works
 * out when the person has finished; here macOS is asked for the microphone, the recording goes to Buddy's server to be
 * written down, and the buddy hears when the page listens and how loud the person speaks.
 */

const { guarded } = require('./result');
const { sectionFor } = require('../actions');

// Where Windows turns the microphone on and off for apps (it does not ask per app, as macOS does).
const WINDOWS_MICROPHONE = 'ms-settings:privacy-microphone';
// Where macOS lets apps read and paste text in other apps (the same page as Settings → Permissions → Allow).
const MAC_ACCESSIBILITY = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';

/**
 * How Windows' privacy switch for the microphone stands, as V2 has it. Windows never asks per app, so an answer that
 * it has not decided, or none at all (an older Windows, a failure), is 'unknown': the page then tries, and recording
 * shows whether it may.
 */
function windowsMicrophone(systemPreferences) {
  let status;
  try {
    status = systemPreferences.getMediaAccessStatus('microphone');
  } catch {
    return 'unknown';
  }
  return ['granted', 'denied', 'restricted'].includes(status) ? status : 'unknown';
}

/**
 * The microphone as the system sees it. On the Mac, whether macOS lets Buddy use it: 'granted', 'denied',
 * 'not-determined' (never asked yet) or 'restricted' (the Mac's owner decides). On Windows, its privacy switch for
 * desktop apps ('granted', 'denied', 'restricted' or 'unknown'), which it never asks the person about per app.
 * Elsewhere 'unknown'. `systemPreferences` is Electron's (the end-to-end test passes its own).
 */
function createMicrophone({ systemPreferences, platform = process.platform }) {
  const mac = platform === 'darwin';
  const status = () => {
    if (mac) return systemPreferences.getMediaAccessStatus('microphone');
    return platform === 'win32' ? windowsMicrophone(systemPreferences) : 'unknown';
  };
  return {
    status,
    /**
     * How it stands once macOS has asked the person, if it never has: it asks only once, and after that the switch is
     * in System Settings.
     */
    async ask() {
      if (mac && status() === 'not-determined') await systemPreferences.askForMediaAccess('microphone');
      return status();
    },
  };
}

/**
 * `microphone` is createMicrophone()'s; `ui` has the buddy's two voice hooks, listening(on) and voiceLevel(0..1)
 * (main.js). `askAccessibility` has the helper ask macOS, which puts Buddy in the Accessibility list. `claudeMode` is
 * claude/mode.js's: the panel's Claude mode. `shell` opens Windows' Settings and macOS's System Settings; Electron's is
 * loaded only when none is given, so that these handlers can be tested in plain Node.
 */
function registerPanelIpc({
  ipcMain, panel, actions, openSettings, microphone, ui, askAccessibility, claudeMode, shell, platform = process.platform,
}) {
  const fromPanel = (webContents) => webContents === panel.window()?.webContents;
  const handle = guarded(ipcMain, fromPanel);
  const openExternal = (url) => (shell || require('electron').shell).openExternal(url);

  // Answers once the answer is in (or it failed, which then shows in the chat).
  handle('panel:send', (message, options) => actions.send(typeof message === 'string' ? message : '', { spoken: options?.spoken === true }));
  handle('panel:act', (id, button) => actions.act(id, button));
  handle('panel:drop-selection', () => actions.dropSelection());
  // Instinct mode (the panel's "Instinct" button): what is typed goes to Instinct, except quick things. Only true turns it on.
  handle('panel:instinct-mode', (on) => actions.instinctMode(on === true));

  // Claude mode: the sessions running now, one of them shown (its changes follow on 'panel:claude-state'), and what the
  // person sends typed into its terminal. Closing it, or the panel, stops the reading.
  handle('panel:claude-sessions', () => claudeMode.sessions());
  handle('panel:claude-open', (id) => claudeMode.open(id));
  handle('panel:claude-talk', (id, text) => claudeMode.talk(id, typeof text === 'string' ? text : ''));
  // Claude mode's slash commands that act on the session: /model <alias> (only text), /stop and /clear.
  handle('panel:claude-model', (id, alias) => claudeMode.model(id, typeof alias === 'string' ? alias : ''));
  handle('panel:claude-effort', (id, level) => claudeMode.effort(id, typeof level === 'string' ? level : ''));
  // The picker: the model Buddy has kept and the effort picked for this session, and its Enter (words only: a model and a level).
  handle('panel:claude-prefs', (id) => claudeMode.prefs(typeof id === 'string' ? id : ''));
  handle('panel:claude-pick', (id, choice) => claudeMode.pick(
    typeof id === 'string' ? id : '',
    { model: typeof choice?.model === 'string' ? choice.model : undefined, effort: typeof choice?.effort === 'string' ? choice.effort : undefined },
  ));
  handle('panel:claude-stop', (id) => claudeMode.stop(id));
  handle('panel:claude-clear', (id) => claudeMode.clear(id));
  ipcMain.on('panel:claude-close', (event) => {
    if (fromPanel(event.sender)) claudeMode.close();
  });

  // Before it records, the page asks for the microphone: the first time, macOS asks the person.
  // macOS's question takes the focus from the panel, which stays open meanwhile (panel-window.js whileHeld).
  handle('panel:mic-access', async () => ({ mic: await panel.whileHeld(() => microphone.ask()) }));
  // What was said, written down by Buddy's server: { text }. The page sends the words as a message of its own.
  handle('panel:transcribe', (audio, mime) => actions.transcribe(audio, mime));

  // For the buddy's feelings: while the page listens, and how loud the person speaks (the page sends it about 10 times
  // a second). A level that is not a number is let go; any other is kept between 0 and 1.
  ipcMain.on('panel:listening', (event, on) => {
    if (fromPanel(event.sender)) ui.listening(Boolean(on));
  });
  // The person pressed the panel's 🎤 or typed in its box: Buddy stops asking and listening first (a late yes presses nothing).
  ipcMain.on('panel:hush', (event) => {
    if (fromPanel(event.sender)) actions.hushVoice();
  });
  // The panel's Stop button while a job runs.
  ipcMain.on('panel:stop-job', (event) => {
    if (fromPanel(event.sender)) actions.stopJob();
  });
  ipcMain.on('panel:voice-level', (event, level) => {
    if (!fromPanel(event.sender) || typeof level !== 'number' || Number.isNaN(level)) return;
    ui.voiceLevel(Math.min(1, Math.max(0, level)));
  });

  // The panel's size: its grip dragged (where the pointer is on the screen), and the header's ⤢.
  const point = (p) => (Number.isFinite(p?.x) && Number.isFinite(p?.y) ? { x: p.x, y: p.y } : null);
  ipcMain.on('panel:resize-start', (event, p) => {
    if (fromPanel(event.sender) && point(p)) panel.resizeStart(point(p));
  });
  ipcMain.on('panel:resize-move', (event, p) => {
    if (fromPanel(event.sender) && point(p)) panel.resizeMove(point(p));
  });
  ipcMain.on('panel:resize-end', (event) => {
    if (fromPanel(event.sender)) panel.resizeEnd();
  });
  ipcMain.on('panel:size-toggle', (event) => {
    if (fromPanel(event.sender)) panel.toggleSize();
  });

  ipcMain.on('panel:close', (event) => {
    // Through actions, which ends the chat and on Windows also hands the keyboard back to the app it was opened from.
    if (fromPanel(event.sender)) actions.dismiss().catch((err) => console.error('[buddy] could not close the panel', err));
  });
  ipcMain.on('panel:open-settings', (event, code) => {
    if (!fromPanel(event.sender)) return;
    panel.hide();
    if (code === 'no_accessibility' && platform === 'darwin') {
      // Straight to macOS's Accessibility page, as Settings → Permissions → Allow does: macOS is asked first, so that
      // Buddy is in the list there to switch on.
      Promise.resolve()
        .then(() => askAccessibility?.())
        .catch((err) => console.warn('[buddy] could not ask for Accessibility:', err.code))
        .then(() => openExternal(MAC_ACCESSIBILITY))
        .catch((err) => console.error('[buddy] could not open System Settings', err));
    } else if (code !== 'no_microphone') {
      openSettings(sectionFor(code));
    } else if (platform === 'win32') {
      // The microphone's switch on Windows is in Windows' own Settings: Buddy's has nothing to show for it.
      Promise.resolve(openExternal(WINDOWS_MICROPHONE)).catch((err) => console.error("[buddy] could not open Windows' Settings", err));
    } else {
      openSettings('permissions'); // the Microphone row, with Allow
    }
  });
}

module.exports = { registerPanelIpc, createMicrophone };

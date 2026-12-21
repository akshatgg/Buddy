'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('buddy', {
  // The whole chat: on a new opening (or a resumed chat), and after every change.
  onOpen: (fn) => ipcRenderer.on('panel:open', (_event, state) => fn(state)),
  onState: (fn) => ipcRenderer.on('panel:state', (_event, state) => fn(state)),
  send: (message, options) => ipcRenderer.invoke('panel:send', message, options),
  act: (id, button) => ipcRenderer.invoke('panel:act', id, button),
  dropSelection: () => ipcRenderer.invoke('panel:drop-selection'),
  // Instinct mode (the "Instinct" button): on or off; the state that follows says whether it is on.
  instinctMode: (on) => ipcRenderer.invoke('panel:instinct-mode', on === true),
  close: () => ipcRenderer.send('panel:close'),
  // The panel's size: its grip dragged (the pointer's place on the screen), the header's ⤢, and where the grip goes.
  resizeStart: (point) => ipcRenderer.send('panel:resize-start', point),
  resizeMove: (point) => ipcRenderer.send('panel:resize-move', point),
  resizeEnd: () => ipcRenderer.send('panel:resize-end'),
  toggleSize: () => ipcRenderer.send('panel:size-toggle'),
  onLayout: (fn) => ipcRenderer.on('panel:layout', (_event, layout) => fn(layout)),
  openSettings: (code) => ipcRenderer.send('panel:open-settings', typeof code === 'string' ? code : undefined),
  // Voice: may the panel use the microphone (on the Mac this asks macOS the first time), write down a recording
  // (base64) through Buddy's server, and tell main when the panel listens and how loud the voice is (0 to 1).
  micAccess: () => ipcRenderer.invoke('panel:mic-access'),
  transcribe: (audio, mime) => ipcRenderer.invoke('panel:transcribe', audio, mime),
  listening: (on) => ipcRenderer.send('panel:listening', Boolean(on)),
  hush: () => ipcRenderer.send('panel:hush'),
  // Hold to talk (Settings → General): the chosen key went down ('start') or was let go ('end'); main alone sends it.
  onHold: (fn) => ipcRenderer.on('panel:hold', (_event, phase) => fn(['start', 'end', 'cancel', 'spoiled'].includes(phase) ? phase : 'cancel')),
  // Main closed the panel on purpose (the shortcut, a click on the buddy, Buddy off, Settings): a listening is cancelled, not sent.
  onCancelListening: (fn) => ipcRenderer.on('panel:cancel-listening', () => fn()),
  stopJob: () => ipcRenderer.send('panel:stop-job'),
  voiceLevel: (level) => ipcRenderer.send('panel:voice-level', level),
  // Claude mode: the Claude Code sessions running now, one of them shown as it goes, and words typed into its terminal.
  claudeSessions: () => ipcRenderer.invoke('panel:claude-sessions'),
  claudeOpen: (id) => ipcRenderer.invoke('panel:claude-open', id),
  claudeTalk: (id, text) => ipcRenderer.invoke('panel:claude-talk', id, text),
  claudeModel: (id, alias) => ipcRenderer.invoke('panel:claude-model', id, alias),
  claudeEffort: (id, level) => ipcRenderer.invoke('panel:claude-effort', id, level),
  claudePrefs: (id) => ipcRenderer.invoke('panel:claude-prefs', id),
  claudePick: (id, choice) => ipcRenderer.invoke('panel:claude-pick', id, choice),
  claudeStop: (id) => ipcRenderer.invoke('panel:claude-stop', id),
  claudeClear: (id) => ipcRenderer.invoke('panel:claude-clear', id),
  claudeClose: () => ipcRenderer.send('panel:claude-close'),
  onClaudeState: (fn) => ipcRenderer.on('panel:claude-state', (_event, session) => fn(session)),
  // Clawd was clicked in the notch: Claude mode, on this session (or the list, for null).
  onClaudeShow: (fn) => ipcRenderer.on('panel:claude-show', (_event, id) => fn(id)),
});

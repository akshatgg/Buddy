'use strict';
/* global window */

const { contextBridge, ipcRenderer } = require('electron');

// The wake loop's message comes with a port to the hearing worker (hearing.js) when there is one. A port cannot cross the context
// bridge, so the message is handed to the page the way Electron's message-port guide does: as one message of its own window, ports
// and all, which the page listens to (ear.js). Port and args are never apart, so they cannot be paired with each other wrongly.
ipcRenderer.on('ear:wake', (event, args) => {
  window.postMessage({ buddyEarWake: true, args }, '*', event && event.ports ? [...event.ports] : []);
});

// Only the main process sends to this page (ipcRenderer.on hears main alone); the page answers main alone.
contextBridge.exposeInMainWorld('ear', {
  onDo: (fn) => ipcRenderer.on('ear:do', (_event, msg) => fn(msg)),
  onStop: (fn) => ipcRenderer.on('ear:stop', () => fn()),
  // The natural voice's sound, chunk by chunk as main has it made (natural-play.js).
  onPcm: (fn) => ipcRenderer.on('ear:pcm', (_event, msg) => fn(msg)),
  // `phrase`: the wake phrase's own audio (base64 PCM16) for "Only my voice", or null. `asks`: nothing followed the phrase, so main says "Yes?" and then asks for the request (listen).
  // `engine`: 'kws' (the hearing worker's keyword spotter) or 'vosk', which heard it: main logs that, nothing of the words.
  woke: (msg) => ipcRenderer.send('ear:woke', { phrase: typeof msg?.phrase === 'string' ? msg.phrase : null, asks: msg?.asks === true, engine: msg?.engine === 'kws' ? 'kws' : 'vosk' }),
  // A voice began a request in conversation mode (no phrase came before it): main lowers other sound while it listens.
  started: () => ipcRenderer.send('ear:started'),
  // `text`: the request was already written down early (voice-early.js), so no `audio` follows it.
  // `follow`: heard in conversation mode, with no wake phrase before it (`phrase` is then the start of the request itself, for "Only my voice").
  // `short`: a follow-up with little voice (hearing-rules FOLLOW.shortMinMs to minSpeechMs): main acts on it only if it is a goodbye or an instant command.
  request: (audio, phrase, text, follow, short) => ipcRenderer.send('ear:request', { audio, phrase, text: typeof text === 'string' ? text : null, ...(follow === true ? { follow: true } : {}), ...(follow === true && short === true ? { short: true } : {}) }),
  // Conversation mode is turned on or off while the loop runs (no restart).
  onFollow: (fn) => ipcRenderer.on('ear:follow', (_event, on) => fn(on === true)),
  // Writes down a recording so far (base64 WAV) before the request has ended: main answers { ok, text } once its checks pass.
  early: (audio, phrase) => ipcRenderer.invoke('ear:early', { audio, phrase: typeof phrase === 'string' ? phrase : null }),
  // The page's port to the hearing worker took sound but never answered: main treats the worker as crashed.
  hearingDead: () => ipcRenderer.send('ear:hearing-dead'),
  done: (id, result) => ipcRenderer.send('ear:done', { id, result }),
  model: () => ipcRenderer.invoke('ear:model'),
});

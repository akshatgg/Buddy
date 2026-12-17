'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only the main process sends to this page (ipcRenderer.on hears main alone); the page answers main alone.
contextBridge.exposeInMainWorld('ear', {
  onDo: (fn) => ipcRenderer.on('ear:do', (_event, msg) => fn(msg)),
  onStop: (fn) => ipcRenderer.on('ear:stop', () => fn()),
  onWake: (fn) => ipcRenderer.on('ear:wake', (_event, msg) => fn(msg)),
  // `phrase`: the wake phrase's own audio (base64 PCM16) for "Only my voice", or null. `asks`: nothing followed the phrase, so main says "Yes?" and then asks for the request (listen).
  woke: (msg) => ipcRenderer.send('ear:woke', { phrase: typeof msg?.phrase === 'string' ? msg.phrase : null, asks: msg?.asks === true }),
  // `text`: the request was already written down early (voice-early.js), so no `audio` follows it.
  request: (audio, phrase, text) => ipcRenderer.send('ear:request', { audio, phrase, text: typeof text === 'string' ? text : null }),
  // Writes down a recording so far (base64 WAV) before the request has ended: main answers { ok, text } once its checks pass.
  early: (audio, phrase) => ipcRenderer.invoke('ear:early', { audio, phrase: typeof phrase === 'string' ? phrase : null }),
  done: (id, result) => ipcRenderer.send('ear:done', { id, result }),
  model: () => ipcRenderer.invoke('ear:model'),
});

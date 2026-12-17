// Made by tools/sync-web-app.js from shared/voice-model.js. Do not edit: run `npm run sync:web-app`.
const module = { exports: {} };
const require = (name) => ({  })[name];
(function () {
'use strict';

/**
 * Buddy's ears: the small Indian-English Vosk model (Apache 2.0, from alphacephei.com), not in the installers. Each app
 * downloads it from Buddy's own GitHub release the first time it needs it, and keeps it only when its SHA-256 is this
 * one. Android takes the zip, the Mac the .tar.gz (vosk-browser reads that). tools/pack-voice-model.js makes both.
 */
const BASE = 'https://github.com/akshatgg/Buddy/releases/download/voice-model-1';
const VOICE_MODEL = {
  name: 'vosk-model-small-en-in-0.4',
  tag: 'voice-model-1',
  zip: { url: `${BASE}/vosk-model-small-en-in-0.4.zip`, sha256: '20663dcac4d5cb783a579c54d98339344a688e4ec6e1b4a4b059fd1235454cc7', bytes: 37573330 },
  tgz: { url: `${BASE}/vosk-model-small-en-in-0.4.tar.gz`, sha256: '3d3fc1bcc93f458fd87e683a2f8c42f82aaba5a7fd7733ae65e7ea5395597016', bytes: 37562490 },
  // Words the app's grammar uses that this model does not know (printed by tools/pack-voice-model.js): an answer with one
  // of them is also sent to the server. Both apps drop them from the grammar.
  missing: ['nahi', 'bhej', 'bhejo', 'bhejdo', 'bhejna', 'bhejiye', 'karo', 'kar', 'aarav', 'priya'],
};
module.exports = { VOICE_MODEL };
})();
export const { VOICE_MODEL } = module.exports;

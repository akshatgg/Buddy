// Made by tools/sync-web-app.js from shared/keys.js. Do not edit: run `npm run sync:web-app`.
const module = { exports: {} };
const require = (name) => ({  })[name];
(function () {
'use strict';

/** The keys and modifier names Buddy may press (the Mac hands, the safety rules and the instant commands' "press cmd t"). */

// Every key name a step may press (the hands refuse any other); an unknown name asks.
const KEY_NAMES = Object.freeze([
  ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''), ...Array.from({ length: 20 }, (_, i) => `f${i + 1}`),
  'enter', 'return', 'kp_enter', 'tab', 'space', 'escape', 'esc', 'backspace', 'delete', 'up', 'down', 'left', 'right', 'home', 'end',
  'pageup', 'pagedown', 'page up', 'page down', '-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`',
]);
const KEY_MODIFIERS = ['cmd', 'command', 'ctrl', 'control', 'alt', 'option', 'opt', 'shift', 'fn'];

module.exports = { KEY_NAMES, KEY_MODIFIERS };
})();
export const { KEY_NAMES, KEY_MODIFIERS } = module.exports;

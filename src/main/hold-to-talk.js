'use strict';

/**
 * Hold to talk (Freefall's push to talk): while one modifier key is held on its own (Right Option by default), Buddy listens;
 * let go, and what was said is sent at once, with no quiet wait. An option in Settings → General, off until the person turns
 * it on, on the Mac only (the helper hears the keys: key-watch.js, modifier-tap.js).
 *
 * It uses the panel's own listening, so the 🎤, the bars, the early writing down and every rule about words never being
 * dropped are the same: a hold opens the panel if it is not open, tells its page the key went down ('start'), and tells it
 * when it came up ('end'), that it was lost or cancelled ('cancel'), or that something else was pressed ('spoiled'). The page listens until then, however quiet. Both are sent in order, one after the other, so a
 * hold that ends while the panel is still opening still reaches the page after its start.
 */

const { holdKeysFor } = require('./modifier-tap');

const DEFAULT_KEY = 'RightOption';
const DEFAULT_KEY_WIN = 'RightControl';

function createHoldToTalk({ store, keyWatch, power, actions, panel, powerMonitor = null, platform = process.platform }) {
  const holdKeys = holdKeysFor(platform);
  const defaultKey = platform === 'win32' ? DEFAULT_KEY_WIN : DEFAULT_KEY;
  let queue = Promise.resolve();
  let skipped = false; // the hold that is going on was not taken up (the panel could not be opened for it)
  const step = (work) => {
    queue = queue.then(work).catch((err) => console.warn('[buddy] hold to talk:', err?.code || err?.message));
  };

  function onStart() {
    // The second guards: a press already on its way as Buddy went off, and Buddy working in the person's app (the panel is
    // hidden on purpose, and opening it would put the keyboard in the panel) or a job running.
    skipped = !power.isOn() || !actions.canOpen();
    if (skipped) return;
    step(async () => {
      if (!panel.isVisible()) await actions.open();
      panel.send('panel:hold', 'start');
    });
  }

  // The key came up ('release': send what was said at once) or the hold was lost ('lost': a new helper, sleep, the screen
  // locked, a shortcut being recorded): then nothing is sent, as a key that might still be down is no one saying "done".
  function onEnd(why) {
    if (skipped) {
      skipped = false;
      return;
    }
    step(async () => panel.send('panel:hold', why === 'release' ? 'end' : 'cancel'));
  }

  // Something else was pressed while the key was held (a click, another key): the page cancels if nothing was said yet.
  function onSpoil() {
    if (!skipped) step(async () => panel.send('panel:hold', 'spoiled'));
  }

  // The Mac goes to sleep or locks: a key held then is not known to be held any more.
  powerMonitor?.on('suspend', () => keyWatch.resetHold());
  powerMonitor?.on('lock-screen', () => keyWatch.resetHold());

  /** Brings the key watch in line with Settings and whether Buddy is on. Says whether a hold is being listened for. */
  function refresh() {
    const key = holdKeys.includes(store.get('holdKey')) ? store.get('holdKey') : defaultKey;
    if (store.get('holdToTalkOn') !== true || !power.isOn()) {
      keyWatch.setHold(null);
      return false;
    }
    if (keyWatch.setHold({ key, onStart, onEnd, onSpoil })) return true;
    console.warn(`[buddy] ${key} cannot be held to talk (it is the tap shortcut, or this system has no key watch)`);
    keyWatch.setHold(null);
    return false;
  }

  return { refresh };
}

module.exports = { createHoldToTalk, DEFAULT_KEY, DEFAULT_KEY_WIN };

'use strict';

/**
 * Hold to talk (Freefall's push to talk): while one modifier key is held on its own (Right Option by default), Buddy listens;
 * let go, and what was said is sent at once, with no quiet wait. An option in Settings → General, off until the person turns
 * it on, on the Mac only (the helper hears the keys: key-watch.js, modifier-tap.js).
 *
 * It uses the panel's own listening, so the 🎤, the bars, the early writing down and every rule about words never being
 * dropped are the same: a hold opens the panel if it is not open, tells its page the key went down ('start'), and tells it
 * when it came up ('end'). The page listens until then, however quiet. Both are sent in order, one after the other, so a
 * hold that ends while the panel is still opening still reaches the page after its start.
 */

const { HOLD_KEYS } = require('./modifier-tap');

const DEFAULT_KEY = 'RightOption';

function createHoldToTalk({ store, keyWatch, power, actions, panel }) {
  let queue = Promise.resolve();
  const step = (work) => {
    queue = queue.then(work).catch((err) => console.warn('[buddy] hold to talk:', err?.code || err?.message));
  };

  function onStart() {
    if (!power.isOn()) return; // the second guard, for a press that was already on its way as Buddy went off
    step(async () => {
      if (!panel.isVisible()) await actions.open();
      panel.send('panel:hold', 'start');
    });
  }

  function onEnd() {
    step(async () => panel.send('panel:hold', 'end'));
  }

  /** Brings the key watch in line with Settings and whether Buddy is on. Says whether a hold is being listened for. */
  function refresh() {
    const key = HOLD_KEYS.includes(store.get('holdKey')) ? store.get('holdKey') : DEFAULT_KEY;
    if (store.get('holdToTalkOn') !== true || !power.isOn()) {
      keyWatch.setHold(null);
      return false;
    }
    if (keyWatch.setHold({ key, onStart, onEnd })) return true;
    console.warn(`[buddy] ${key} cannot be held to talk (it is the tap shortcut, or this system has no key watch)`);
    keyWatch.setHold(null);
    return false;
  }

  return { refresh };
}

module.exports = { createHoldToTalk, DEFAULT_KEY };

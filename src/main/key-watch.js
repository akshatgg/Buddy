'use strict';

/**
 * Hears a single-key shortcut ("Tap:RightOption"). The Mac helper reports the modifier keys only while Buddy needs
 * them: while such a shortcut is Buddy's, and while Settings records a new one. The reports go through a tap detector
 * (modifier-tap.js): a tap of the shortcut opens the panel, and while Settings records, every tap goes to Settings
 * instead. A helper that restarts is told again; one that cannot listen (Buddy has no Accessibility yet) is asked again
 * every 10 seconds, so that the shortcut starts working once the permission is given. So is one that did not answer in
 * time: it may still carry the call out later, so until it answers it is not known whether it listens.
 */

const { tapKeys, tapValue } = require('../renderer/common/shortcut-keys');
const { createTapDetector, createHoldDetector, holdKeysFor } = require('./modifier-tap');

const RETRY_MS = 10_000;

/**
 * Any other system (Linux, the tests): no key watch at all, so nothing is asked of the helper, a "Tap:" shortcut is
 * refused, and Settings records keys pressed together only.
 */
const NO_KEY_WATCH = Object.freeze({
  setShortcut: (value) => value === null,
  setHold: (hold) => hold === null,
  holdConflict: () => false,
  resetHold() {},
  startRecording() {},
  stopRecording() {},
});

function createKeyWatch({ helper, onPress, later = setTimeout, cancelLater = clearTimeout, retryMs = RETRY_MS, platform = process.platform }) {
  // The Mac hears a key tapped on its own and held; Windows (its helper reports the same events, InputWatch.cs) only a key
  // held to talk: a "Tap:" shortcut is refused there, since Windows has its own shortcuts for single keys.
  if (platform !== 'darwin' && platform !== 'win32') return NO_KEY_WATCH;
  const canTap = platform === 'darwin';
  const holdKeys = holdKeysFor(platform);
  const detector = createTapDetector();
  let shortcut = null; // the tap that opens the panel, or null
  let hold = null; // hold to talk: { key, detector } while one is wanted, or null
  let recorder = null; // while Settings records a shortcut: where the taps go
  let listening = false; // does the helper listen? true or false as it said; null when a call ran out of time (not known)
  let telling = null; // the helper is being told; this settles once it has been
  let again = false; // what the helper should do changed while it was being told
  let retry = null; // the timer that asks again after the helper could not listen
  let failed = false; // the helper could not listen, and the log says so: it is not said again until it has worked

  const wanted = () => Boolean(shortcut || recorder || hold);
  // The hold key is never also the tap shortcut's: while it is, the hold is switched off (Settings refuses the pair; this is the second guard).
  const conflicts = (key) => key !== null && (tapKeys(shortcut) || []).includes(key);

  async function tell() {
    do {
      again = false;
      const want = wanted();
      if (want === listening) continue;
      try {
        await helper.call('watchKeys', { on: want });
        listening = want;
        failed = false;
        stopAskingAgain(); // it answered
      } catch (err) {
        // A call that ran out of time may still be carried out when the helper catches up: it may listen or not, and
        // only an answer will say. Any other failure: it could not listen, or could not be told to stop, and either way
        // it is not listening for Buddy.
        const unknown = err.code === 'timeout';
        listening = unknown ? null : false;
        // Nothing wanted any more (it changed while the helper was being told): nothing to log, and nothing to ask again
        // unless it is not known what the helper does: then it is asked again whatever is wanted by then.
        const stillWanted = want && wanted();
        if (stillWanted) {
          // One line for as long as it keeps failing, not one every 10 seconds.
          if (!failed) console.warn('[buddy] could not listen for the shortcut key:', err.code);
          failed = true;
        }
        if (stillWanted || unknown) askAgainLater();
      }
    } while (again);
  }

  /** Have the helper listen, or not, as Buddy now needs. Asked again while it is being told, it is told again after. */
  function sync() {
    // With nothing wanted there is nothing to ask again later. (A helper that may still be listening is told to stop below,
    // and asked again if that runs out of time too.)
    if (!wanted()) stopAskingAgain();
    if (telling) {
      again = true;
      return telling;
    }
    telling = tell().finally(() => {
      telling = null;
      // The loop looked at `again` for the last time before this ran: a change made in between would never be told.
      if (again) sync();
    });
    return telling;
  }

  function stopAskingAgain() {
    if (retry === null) return;
    cancelLater(retry);
    retry = null;
  }

  function askAgainLater() {
    if (retry !== null) return;
    retry = later(() => {
      retry = null;
      sync();
    }, retryMs);
  }

  helper.on('keys', (event) => {
    if (event.kind === 'lost') {
      // The helper could not make its tap again (after Accessibility came back): it no longer listens, whatever it was
      // told, so it is told again, and asked again later if that fails too.
      listening = false;
      detector.reset();
      hold?.detector.reset(); // a key held when the helper lost its tap is not known to be held any more
      sync();
      return;
    }
    if (hold) {
      // Not while Settings records a shortcut, and not for a key that is the tap shortcut too.
      if (recorder || conflicts(hold.key)) hold.detector.reset();
      else hold.detector.feed(event);
    }
    const tap = detector.feed(event);
    if (!tap) return;
    if (recorder) recorder(tap);
    else if (tap === shortcut) onPress();
  });
  // A new helper does not listen, whatever the last one was told.
  helper.on('started', () => {
    listening = false;
    detector.reset();
    hold?.detector.reset();
    sync();
  });

  return {
    /** Make `value` ("Tap:…") the shortcut, or none with null. False, changing nothing, when it is not a well-formed one. */
    setShortcut(value) {
      if (value === null) {
        shortcut = null;
      } else {
        if (!canTap) return false;
        const keys = tapKeys(value);
        if (!keys) return false;
        shortcut = tapValue(keys);
      }
      detector.reset();
      sync();
      return true;
    },
    /**
     * Hold to talk: `{ key, onStart, onEnd, onSpoil }` ('RightOption', …; modifier-tap.js HOLD_KEYS) listens for that key held on its
     * own, or none with null. False, changing nothing, for a key that cannot be held to talk or that is part of the tap
     * shortcut (one key is never both).
     */
    setHold(value) {
      if (value === null) {
        hold?.detector.reset();
        hold = null;
        sync();
        return true;
      }
      if (!value || !holdKeys.includes(value.key) || conflicts(value.key)) return false;
      hold?.detector.reset();
      hold = {
        key: value.key,
        detector: createHoldDetector({ key: value.key, onStart: value.onStart, onEnd: value.onEnd, onSpoil: value.onSpoil, later, cancelLater }),
      };
      sync();
      return true;
    },
    /** The Mac is going to sleep or locking: a key held for hold to talk is not known to be held any more (ends as lost). */
    resetHold() {
      hold?.detector.reset();
    },
    /** Whether the tap shortcut uses this key, so that it cannot be the hold key. */
    holdConflict: (key) => conflicts(key),
    /** While Settings records a shortcut: every tap goes to onTap, and none opens the panel. */
    startRecording(onTap) {
      if (!canTap) return; // no tap is heard, so nothing is recorded
      recorder = onTap;
      detector.reset();
      hold?.detector.reset(); // a hold going on ends; none starts while a shortcut is recorded
      sync();
    },
    stopRecording() {
      if (!recorder) return;
      recorder = null;
      detector.reset();
      sync();
    },
  };
}

module.exports = { createKeyWatch, RETRY_MS };

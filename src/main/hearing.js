'use strict';

/**
 * The main side of Buddy's sharper ears: starts and stops the hearing worker (hearing-worker.js, a utilityProcess that holds
 * the keyword spotter and the voice detector, about 30 MB), and hands the ear page one end of a MessageChannel to it,
 * so the page's microphone audio goes straight to the worker and never through here. The worker is wanted only while the
 * wake loop listens. If it crashes (or says its model would not load) it is started again; a second failure within a
 * minute and it is given up for this run: available() is false and the wake loop goes back to Vosk until Buddy restarts.
 *
 * `fork(workerPath, args)` returns { postMessage(msg, transfer), on('message' | 'exit', fn), kill() } (main passes
 * utilityProcess.fork); `model` is createHearingModel(...); `MessageChannelMain` is Electron's.
 */

const path = require('node:path');
const { WAKE_KWS } = require('../../shared/hearing-rules');

const WORKER = path.join(__dirname, 'hearing-worker.js');
const GIVE_UP_MS = 60000; // a second failure this soon after the one before is "it will not work"

function createHearing({ fork, MessageChannelMain, model, now = Date.now }) {
  let child = null;
  let keywords = null; // what the worker is wanted to listen for, null when it is not wanted
  let names = []; // the one-word phrases the recognizer in it listens for (hearing-names.js)
  let sentKeywords = null; // what the running worker was last told (keywords and names, as one key)
  let lastFailure = null; // when the last worker failed
  let gaveUp = false;
  const restartListeners = [];
  const failListeners = [];

  function launch() {
    const paths = model.paths();
    if (!paths) return false;
    let kid;
    try {
      kid = fork(WORKER, [JSON.stringify(paths)]);
    } catch (err) {
      console.warn('[buddy] hearing:', err?.message);
      return false;
    }
    child = kid;
    sentKeywords = null;
    kid.on('message', (m) => {
      if (child !== kid || !m || m.type !== 'error') return;
      console.warn('[buddy] hearing:', m.what);
      failed(kid);
    });
    kid.on('exit', () => {
      if (child === kid) failed(kid, true);
    });
    return true;
  }

  const keyOf = () => (keywords === null ? null : JSON.stringify([keywords, names]));
  function tell() {
    if (!child || keywords === null || keyOf() === sentKeywords) return;
    sentKeywords = keyOf();
    child.postMessage({ type: 'start', keywords, kws: WAKE_KWS, names });
  }

  /** The worker `kid` went or said it cannot work: a new one, or (a second failure within a minute) none for good. */
  function failed(kid, exited = false) {
    child = null;
    sentKeywords = null;
    if (!exited) {
      try { kid.kill(); } catch { /* already gone */ }
    }
    const at = now();
    const soon = lastFailure !== null && at - lastFailure < GIVE_UP_MS;
    lastFailure = at;
    if (keywords === null) return;
    if (!soon && launch()) {
      tell();
      for (const fn of restartListeners) fn();
      return;
    }
    gaveUp = true;
    keywords = null;
    for (const fn of failListeners) fn();
  }

  return {
    /** The model is there and the worker has not been given up. */
    available: () => !gaveUp && model.ready(),
    running: () => child !== null,
    /** Wants the worker to listen for these keywords (shared/wake-tokens.js keywordsText) and the one-word `names` (labels): started, or told the new ones. */
    start(text, oneWords = []) {
      if (gaveUp || !model.ready()) return false;
      keywords = String(text);
      names = Array.isArray(oneWords) ? oneWords.map(String) : [];
      if (!child && !launch()) {
        keywords = null;
        gaveUp = true;
        for (const fn of failListeners) fn();
        return false;
      }
      tell();
      return true;
    },
    stop() {
      keywords = null;
      sentKeywords = null;
      const old = child;
      child = null;
      if (old) {
        try { old.kill(); } catch { /* already gone */ }
      }
    },
    /** The page heard nothing from its port (the worker is stuck or gone): the same as a crash. */
    broken() {
      if (child) failed(child);
    },
    /** A new channel to the worker: the page gets this end (null when there is no worker), the worker the other. */
    portForPage() {
      if (!child) return null;
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: 'port' }, [port1]);
      return port2;
    },
    /** `fn()` after a crashed worker was started again: pages need new ports. */
    onRestart: (fn) => { restartListeners.push(fn); },
    /** `fn()` when the worker is given up for this run. */
    onFail: (fn) => { failListeners.push(fn); },
  };
}

module.exports = { createHearing };

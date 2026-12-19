'use strict';

const { BuddyError } = require('../../shared/errors');
const { WAKE_FLOOR, REQUEST, WAKE_LINES, VOICE_LINES, wakePhrase, wakePhrases, wakeNameHeard } = require('../../shared/voice-words');
const { keywordsText, labelOf } = require('../../shared/wake-tokens');
const { wakeSpotPhrases, FOLLOW, isStopPhrase, stripWake, hasLetters, isHallucination } = require('../../shared/hearing-rules');
const { echoesPrompt } = require('../../shared/prompt-echo');
const { shortFollowAllowed } = require('../../shared/follow-short');

/**
 * "Hey <name>" on the Mac: the ear window listens for the phrase all the time, on the device (nothing leaves the Mac before
 * it). This decides when it may listen (shouldListen), tells the ear page the phrases ("Hey Buddy", "Buddy", and the name's two when the model can hear it), and sends what is said after a wake
 * the same way the panel's 🎤 does: written down, then a spoken chat in the panel (actions.voice). Any card that comes of it
 * is still asked aloud and needs its yes. It pauses while the Mac is locked or asleep, while the panel records, and while a
 * spoken turn runs; it resumes after. Buddy's face listens from its "Yes?" until the request is in, and thinks while it is
 * written down (`feel`); its own lines (busy, no internet, nothing made out) also show in the speech bubble.
 */

const TEST_MS = 10000; // "Test it" listens this long
const NO_INTERNET = ['network', 'timeout'];
const YES_SETTLE_MS = 120; // quiet after "Yes?" before the request is listened to (its tail is cancelled by the echo canceller; was 250)
// A little more patience mid-sentence on the Mac than Android's 1200 ms: 1.5 s of quiet ends a request, or 1 s when the words written
// down early are a finished sentence.
const MAC_REQUEST = { ...REQUEST, quietMs: 1500, completeQuietMs: 1000 };
const MIC_LINE = 'Allow the microphone in Settings.';
const BUSY_LINE = "I'm still on the last one. Ask me again in a moment.";
// vosk-browser 0.0.8 has no call to ask whether the model knows a word, so a name the model does not know is only caught by the
// static list (model.missing). Such a name is not a reason to stop: "Hey Buddy" still wakes it. Under the switch, Settings says what to do when Test it does not hear the person.
const SPELLING_HINT = WAKE_LINES.spellingHint;

// One line per step of the way from the phrase to the answer, in ms: numbers only, never words or sound.
function timing(what, since) {
  console.log(`[buddy] wake-timing: ${what} ${Math.max(0, Date.now() - since)}ms`);
}

const isOneWord = (phrase) => String(phrase).trim().split(/\s+/).length === 1;

/** The name as shown and said: the same (at most) three words that are listened for. */
function shownName(name) {
  const full = String(name ?? '').trim();
  const phrase = wakePhrase(full);
  if (!phrase) return full;
  const words = phrase.split(' ').slice(1);
  const tokens = full.split(/\s+/);
  if (tokens.length <= 3 && tokens.every((w) => /^\p{L}+$/u.test(w))) return full;
  return words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** Whether the ear may listen now. Every rule must hold. */
function shouldListen({ wakeOn, buddyOn, signedIn, voiceOn, mic, modelReady, locked, asleep, panelListening, turn }) {
  return Boolean(wakeOn && buddyOn && signedIn && voiceOn && mic === 'granted' && modelReady
    && !locked && !asleep && !panelListening && !turn);
}

function createWake({
  store, ear, model, lock, microphone, power, account, cloud, powerMonitor, actions, talkBack, testMs = TEST_MS, busy = () => false, onChange = null,
  myVoice = null, // "Only my voice" (my-voice.js): when on, a wake counts only when its phrase clip is the owner's
  agent = null, // the computer agent's runner (agent/runner.js): a wake while a job runs stops it
  feel = null, // the face and the speech bubble (main.js): { listening(on), mood(name), bubble(text) }
  hearing = null, // "Hey Buddy" heard by a keyword spotter (hearing.js), in a process of its own; Vosk listens when it cannot
  hearingModel = null, // its model (hearing-model.js): fetched in the background when it is not there
  duck = null, // lowers the Mac's other sound while a request is listened to (duck.js): { lower(), restore() }
}) {
  let panel = false; // the panel's 🎤 records
  let turns = 0; // spoken turns running (a say, hear or listen of Buddy's own)
  let asking = false; // the "Yes?" flow runs (voice check, say, listen, written down): other wakes and requests wait it out
  let asleep = false;
  let locked = false;
  let sent = null; // what the ear page was last told: null (not listening) or the phrases it listens for, joined
  let testing = null; // { count, finish } while "Test it" runs
  let clipping = null; // { phrase, onClip } while "Only my voice" setup collects takes of the phrase (clips())
  let modelFailed = false;
  // Conversation mode: after a wake-started request is answered (and Buddy has finished speaking) Buddy keeps listening for
  // FOLLOW.windowMs, and a voice with no wake phrase is a request. `conv`: a conversation is on; `windowOpen`: the quiet after
  // an answer, with the page listening for voice; `followSent`: what the page and the face were last told.
  let conv = false;
  let windowOpen = false;
  let followSent = false;
  let handling = 0; // requests being written down or answered (handle())
  let settleTimer = null;
  let windowTimer = null;
  let wokeAt = 0; // when the page said it heard the phrase (for the timing lines)
  let requestAt = 0; // when the request came in
  let spotting = false; // the keyword spotter is the one listening (only it sees voice with no phrase)
  let percent = 0; // the model download, while it runs
  const listeners = onChange ? [onChange] : [];
  const changed = () => { for (const fn of listeners) fn(stateOf()); }; // Settings follows the download and the switch live

  // Other sound (music, a video) is lowered while a request is listened to and put back before anything is said or answered.
  const lowerSound = () => Promise.resolve(duck?.lower?.()).catch(() => {});
  const raiseSound = () => Promise.resolve(duck?.restore?.()).catch(() => {});

  const name = () => String(store.get('buddyName') ?? '').trim();
  const followEnabled = () => store.get('wakeFollowOn') !== false; // Settings: "Keep listening after I answer", on unless turned off
  // The spotter splits any name into word pieces, so it can hear every one; Vosk's grammar only knows the words in its model.
  const hearingOn = () => Boolean(hearing && hearing.available());
  const phrasesFor = (spotter) => (spotter ? wakeSpotPhrases(name()) : wakePhrases(name(), [...model.missing()]));
  // Whether "Hey <name>" wakes it too. The spotter hears any name its word-piece vocabulary can write (a name with a letter it
  // lacks is left out of the keywords); Vosk hears the names its model knows.
  const nameHeardFor = (n) => {
    if (!hearingOn()) return wakeNameHeard(n, [...model.missing()]);
    const list = wakePhrases(n, []);
    return list.length > 1 && keywordsText(list).kept.includes(list[0]);
  };
  const nameHeard = () => nameHeardFor(name());
  // A name the model can't hear (not Buddy itself): only a hint, "Hey Buddy" still works.
  const nameHint = () => name() !== '' && wakePhrase(name()) !== 'hey buddy' && !nameHeard();
  const signedIn = () => account.isSignedIn();
  const voiceOn = () => signedIn() && cloud.last()?.voiceOn === true && cloud.last()?.blocked !== true;

  const inputs = () => ({
    wakeOn: store.get('wakeOn') === true,
    buddyOn: power.isOn(),
    signedIn: signedIn(),
    voiceOn: voiceOn(),
    mic: microphone.status(),
    modelReady: model.ready() || hearingOn(), // either engine can listen
    locked,
    asleep,
    panelListening: panel,
    turn: turns > 0,
  });

  /** Why it is not listening (a line for Settings), or null when the person did not ask for it. */
  function reason(i) {
    if (!i.wakeOn) return null;
    if (!i.signedIn) return WAKE_LINES.signIn;
    if (i.mic !== 'granted') return MIC_LINE;
    if (!i.modelReady) return modelFailed ? WAKE_LINES.earsFailed : WAKE_LINES.gettingEars;
    return null;
  }

  function getModel() {
    if (model.ready() || !model.ensure) return;
    modelFailed = false;
    percent = 0;
    Promise.resolve(model.ensure({
      onProgress: (p) => { if (p !== percent) { percent = p; changed(); } },
    })).then(() => { modelFailed = false; apply(); changed(); }, (err) => {
      // Like Android: the switch goes off, the line says the ears failed, and turning it on again tries again.
      modelFailed = true;
      console.warn('[buddy] voice model:', err?.code || err?.message);
      store.set({ wakeOn: false });
      apply();
      changed();
    });
  }

  // The hearing model and, when the spotter is the one listening, the Vosk model too (the yes/no answers use it), are fetched
  // in the background: a failure changes nothing, the other engine listens (or the answers are sent to the server).
  const triedAt = { hearing: 0, vosk: 0 };
  const RETRY_MS = 600000;
  function fetchQuietly(which, m, then) {
    if (!m || !m.ensure || m.ready() || Date.now() - triedAt[which] < RETRY_MS) return;
    triedAt[which] = Date.now();
    Promise.resolve(m.ensure({})).then(() => then?.(), (err) => console.warn(`[buddy] ${which} model:`, err?.code || err?.message));
  }

  /** Brings the ear page in line with the rules: it listens for the phrase, or it does not. */
  function apply() {
    const i = inputs();
    // A lock, sleep, Buddy off, signing out or the switch off ends the conversation (a turn or the panel only pauses it).
    if (conv && !shouldListen({ ...i, panelListening: false, turn: false })) {
      conv = false;
      windowOpen = false;
      clearTimeout(settleTimer);
      clearTimeout(windowTimer);
    }
    let want = null;
    let spotter = false; // the keyword spotter listens (else Vosk)
    // The worker takes about a second to load, so it stays up through a spoken turn and the panel's listening (the page just
    // pauses) and goes only when the loop could not listen anyway: Buddy off, locked, asleep, signed out, no microphone, no switch.
    let keywords = null;
    let names = []; // the one-word phrases ("max", "buddy"): the recognizer in the worker hears them, the spotter the others
    if (hearingOn() && shouldListen({ ...i, panelListening: false, turn: false })) {
      const phrases = clipping ? [clipping.phrase] : phrasesFor(true);
      names = phrases.filter(isOneWord);
      keywords = keywordsText(phrases.filter((p) => !isOneWord(p)));
      if (!keywords.kept.length || !hearing.start(keywords.text, names.map((n) => labelOf(n)))) keywords = null;
    }
    if (!keywords) hearing?.stop(); // the worker holds about 30 MB
    if (shouldListen(i)) {
      if (keywords) {
        want = [...keywords.kept, ...names];
        spotter = true;
      } else {
        want = clipping ? [clipping.phrase] : phrasesFor(false);
      }
    }
    spotting = Boolean(keywords); // the worker is up (it stays through a turn: the page just pauses)
    if (conv && windowOpen && (!spotting || !followEnabled())) { windowOpen = false; clearTimeout(windowTimer); } // only the spotter hears a voice with no phrase
    // The window stays through every pause, sleep too: waking from sleep must not send the 37 MB model to a new page.
    ear.keep(Boolean(want || (i.wakeOn && i.signedIn && i.mic === 'granted' && i.modelReady)));
    // Told before the wake args: a loop that starts again with them has it in them.
    const follow = Boolean(want && spotter && conv && windowOpen);
    if (follow !== followSent) {
      followSent = follow;
      ear.follow?.(follow);
      feel?.listening(follow); // Buddy's face listens while the window is open
    }
    const key = want ? `${spotter ? 'kws' : 'vosk'}:${want.join('|')}` : null;
    if (key === sent) return;
    sent = key;
    if (!key) raiseSound(); // the loop stopped (Buddy speaking or answering, off, locked, asleep): the sound is back before anything is said
    if (want && myVoice?.on()) myVoice.warm?.(); // the first check should not wait for the engine to load
    const testOnly = testing !== null || clipping !== null;
    ear.wake(want ? { phrases: want, floor: WAKE_FLOOR, request: MAC_REQUEST, ...(spotter && followEnabled() && !testOnly ? { followCfg: FOLLOW } : {}), testOnly } : null);
    if (!want && !i.wakeOn && !turns) ear.close?.();
  }

  function refresh() {
    locked = Boolean(lock?.locked());
    if (conv && !followEnabled()) endConversation();
    const i = inputs();
    if (i.wakeOn && i.signedIn && i.mic === 'granted') {
      if (!i.modelReady) getModel();
      else if (hearingOn()) fetchQuietly('vosk', model);
      fetchQuietly('hearing', hearingModel, () => { apply(); changed(); }); // arrives later: the loop moves to the spotter
    }
    apply();
  }

  powerMonitor.on('lock-screen', () => { locked = true; apply(); });
  powerMonitor.on('unlock-screen', () => { locked = false; apply(); });
  powerMonitor.on('suspend', () => { asleep = true; apply(); });
  powerMonitor.on('resume', () => { asleep = false; apply(); });

  /** A line of the loop's own: in the speech bubble, and said. Never rejects. */
  async function tell(line) {
    feel?.bubble(line);
    await raiseSound(); // Buddy's own voice needs the speakers
    await Promise.resolve(talkBack?.say(line)).catch(() => {});
  }

  // Only my voice is checked once for a phrase, whether the check is asked for by the early writing down or by the request.
  let voiceCheck = null; // { phrase, answer } of the last check
  function voiceAllows(phrase) {
    if (!myVoice?.on()) return Promise.resolve(true);
    if (voiceCheck && voiceCheck.phrase === phrase) return voiceCheck.answer;
    const answer = Promise.resolve(myVoice.allows(phrase));
    voiceCheck = { phrase, answer };
    return answer;
  }

  /** Whether Buddy is on and the Mac is awake and unlocked: nothing is written down or acted on otherwise, whatever the ear sends. */
  const awake = () => power.isOn() && !locked && !asleep && !lock?.locked();

  /**
   * Whether a request that is still being spoken may be written down early: the same rules `allowed()` applies to a request,
   * but it only answers (nothing is said, no job is stopped): a request that would be refused is not sent anywhere early,
   * as it would not be sent at the end. The "Yes?" flow has been through `allowed()` before its listening begins.
   */
  async function mayWriteEarly(phrase) {
    if (!awake()) return false;
    if (asking) return true;
    if (clipping || testing || store.get('wakeOn') !== true || agent?.running() || turns > 0 || busy()) return false;
    return voiceAllows(phrase);
  }

  /** Only my voice, then the busy line: whether a wake may go on to a request. Anyone else gets silence, the busy get the busy line. */
  async function allowed(phrase) {
    if (!awake()) return false; // a request that arrives after Buddy went off, or the screen locked, is dropped
    if (clipping || testing) return false; // a test, or setting up Only my voice, never acts on what follows
    if (store.get('wakeOn') !== true) return false;
    // A job is running (the computer agent): "Hey <name>" stops it at once, whatever follows and whosever voice it is
    // (a stop is safe for anyone to ask; spec §10). Nothing is written down.
    if (agent?.running()) {
      agent.stop('voice');
      endConversation(); // a stopped job ends the conversation: back to waiting for the phrase
      return false;
    }
    // Only my voice: anyone else gets silence -- not transcribed, not sent anywhere, not even the busy line.
    if (!(await voiceAllows(phrase))) return false;
    // A spoken turn or the chat is busy: nothing is sent to be written down, and the person is told, not ignored.
    if (turns > 0 || busy()) {
      await tell(BUSY_LINE);
      return false;
    }
    return true;
  }

  // ---- conversation mode ----
  // Whether the quiet after an answer may open now: the spotter listens, nothing speaks, nothing is being answered, no job runs.
  const canFollow = () => conv && followEnabled() && spotting && turns === 0 && !panel && !asking && handling === 0
    && !busy() && !agent?.running() && awake() && shouldListen({ ...inputs(), turn: false });

  function pauseFollow() {
    windowOpen = false;
    clearTimeout(settleTimer);
    clearTimeout(windowTimer);
    apply();
  }

  function endConversation() {
    conv = false;
    pauseFollow();
  }

  /** The window opens `delay` ms from now, if nothing speaks or is being answered by then. */
  function scheduleFollow(delay) {
    if (!conv) return;
    clearTimeout(settleTimer);
    const open = () => {
      if (!canFollow() || windowOpen) return;
      windowOpen = true;
      clearTimeout(windowTimer);
      windowTimer = setTimeout(endConversation, FOLLOW.windowMs); // 2 minutes with no voice: back to waiting for the phrase
      apply();
    };
    if (delay <= 0) open();
    else settleTimer = setTimeout(open, delay);
  }

  async function onRequest(msg) {
    await raiseSound(); // the request is recorded: the sound is back before it is answered (and before "volume down" runs)
    requestAt = Date.now();
    if (asking) return;
    if (msg?.follow) return onFollowRequest(msg);
    if (await allowed(msg?.phrase)) await handle(msg && msg.audio, msg && msg.text);
  }

  // A voice with no wake phrase, in the quiet after an answer. Anything that is not clearly for Buddy is ignored without a word
  // (no busy line, no "didn't catch that"): it was heard without being called. The quiet then goes on, up to its own end.
  async function onFollowRequest(msg) {
    if (!windowOpen || !conv || handling > 0) return; // a request from before the window closed
    pauseFollow();
    handling += 1;
    try {
      if (!awake() || busy() || turns > 0 || agent?.running() || clipping || testing || store.get('wakeOn') !== true) return;
      if (!(await voiceAllows(msg.phrase))) return; // someone else: silence
      await handle(msg.audio, msg.text, { follow: true, short: msg.short === true });
    } finally {
      handling -= 1;
      scheduleFollow(FOLLOW.settleMs);
    }
  }

  // The phrase came with nothing after it: say "Yes?", then listen for the request the same way (the ear page leaves the
  // listening to this, so that the line is never in the recording). The voice check and the busy line come first.
  async function onAsk(msg) {
    if (asking) return; // one "Yes?" at a time: a second wake while it runs is ignored, silently
    asking = true;
    pauseFollow(); // the phrase was said in the quiet after an answer: this "Yes?" flow takes over
    try {
      if (!(await allowed(msg?.phrase))) return;
      let r = await askedAndHeard();
      // The name said again for the request ("Hey Max" ... "Hey Max"): it listens once more, without a second "Yes?".
      for (let again = 0; r; again++) {
        const out = await handle(r.audio, r.text);
        if (out !== 'name-only' || again >= 1) break;
        r = await askedAndHeard({ yes: false });
      }
    } catch (err) {
      console.warn('[buddy] wake:', err?.code || err?.message);
    } finally {
      asking = false;
      scheduleFollow(FOLLOW.settleMs);
    }
  }

  // "Yes?", then the request, with Buddy's listening face from the "Yes?" until the request is in. Null when listening
  // may not go on: the ear page is gone, or Wake went off / the screen locked / the panel records meanwhile (then any
  // audio is dropped, not written down).
  async function askedAndHeard({ yes = true } = {}) {
    feel?.listening(true);
    try {
      if (yes) {
        if (wokeAt) timing('wake -> "Yes?" asked for', wokeAt); // the voice check and the checks before it
        const said = await talkBack.say(WAKE_LINES.yes);
        if (said?.gone || !mayListen()) return null;
      } else if (!mayListen()) return null;
      lowerSound(); // Buddy has finished speaking: the music goes down while the person answers
      const r = await ear.call('listen', { ...MAC_REQUEST, settleMs: YES_SETTLE_MS, early: true });
      requestAt = Date.now();
      return mayListen() ? r || {} : null;
    } finally {
      feel?.listening(false);
      await raiseSound(); // however it ended
    }
  }

  // Whether listening is still allowed between the steps of "Yes?" (the turn rule aside: the say and the listen are Buddy's own turn).
  const mayListen = () => shouldListen({ ...inputs(), turn: false });

  // `early`: the words, when the ear page had them written down while the person paused (then there is no audio): they are
  // used as they are, once, and nothing is written down a second time.
  async function handle(audio, early = null, { follow = false, short = false } = {}) {
    if (!audio && !early) return; // nothing said: stay quiet, the person just says "Hey <name>" again
    feel?.mood('thinking'); // written down, then answered (actions.js takes the face over from there)
    if (!follow) { handling += 1; pauseFollow(); }
    const began = requestAt || Date.now();
    try {
      const heard = early ? String(early).trim() : String((await actions.transcribe(audio, 'audio/wav')).text ?? '').trim();
      const words = echoesPrompt(heard) ? '' : heard; // the prompt written back on near-silence was never said
      timing(early ? 'request -> words (written down early)' : 'request -> words', began);
      if (!words || !hasLetters(words)) { // nothing, or only a "." (what Whisper writes for a silence)
        feel?.mood('idle');
        if (!follow) feel?.bubble(VOICE_LINES.didntCatch); // shown, not said: the person just says "Hey <name>" again
        return;
      }
      const said = stripWake(words, name());
      // A development run only, and only when asked for (BUDDY_DEBUG_WORDS=1): what was written down, to tune the rules. Never in the app.
      if (process.env.BUDDY_DEBUG_WORDS === '1' && !require('electron').app?.isPackaged) console.log('[buddy] debug words:', JSON.stringify(words), follow ? '(follow-up)' : '');
      if (!said) { // only the name again: no request
        feel?.mood('idle');
        return 'name-only';
      }
      // "Thanks", "nothing", "bas karo": the conversation is over, and Buddy says nothing more (and asks no AI), whether
      // it was said after "Yes?", as a follow-up or after "Hey <name>".
      if (isStopPhrase(said, name())) {
        feel?.mood('idle');
        endConversation();
        return;
      }
      // Whisper's words for near-silence ("you", "Indeed, hi.") in a follow-up: nobody spoke to Buddy. The window stays as it is.
      if (follow && isHallucination(said)) {
        feel?.mood('idle');
        return;
      }
      // A short follow-up (little voice: FOLLOW.shortMinMs to minSpeechMs) is a goodbye (above) or an instant command, nothing else:
      // "thanks", "pause", "next" are real, but a cough or a click that Whisper wrote words for is the same length. The window stays as it is.
      if (follow && short && !shortFollowAllowed(said, [name()])) {
        feel?.mood('idle');
        return;
      }
      const asked = Date.now();
      const r = await actions.voice(said, follow ? { follow: true } : undefined); // a follow-up has no wake word: Buddy checks it was meant for it
      if (r && r.ignored) { // side talk: nothing was said or shown, and the window stays as it is
        feel?.mood('idle');
        return;
      }
      timing('words -> answer', asked);
      if (r && r.busy) await tell(BUSY_LINE); // the chat got busy while the words were written down: its face stays as it is
      else conv = true; // answered: Buddy listens on for a while after it has spoken it
    } catch (err) {
      console.warn('[buddy] wake:', err?.code || err?.message);
      feel?.mood('sad');
      if (NO_INTERNET.includes(err?.code)) await tell(VOICE_LINES.noInternet);
      else if (err instanceof BuddyError && err.message) feel?.bubble(err.message); // any other error of ours, shown as the chat would
    } finally {
      if (!follow) {
        handling -= 1;
        scheduleFollow(FOLLOW.settleMs);
      }
    }
  }

  // The worker that failed twice in a minute is given up for this run: Vosk takes the loop over (the model it needs is fetched).
  hearing?.onFail?.(() => {
    sent = undefined; // what the page was told is no longer true, whether it listened or not
    refresh();
    changed();
  });

  ear.on('woke', async (msg) => {
    wokeAt = Date.now();
    if (msg?.engine) console.log('[buddy] wake heard by', msg.engine); // which engine, never the words or the sound
    if (clipping) {
      clipping.onClip(msg?.phrase ?? null); // setup takes the phrase's own audio, one take per wake
      return;
    }
    const t = testing;
    if (!t) {
      // "Hey <name>, ..." with the request in the same breath: the sound goes down now, and back when the request comes in.
      if (!msg?.asks && store.get('wakeOn') === true && !agent?.running() && turns === 0 && !busy()) lowerSound();
      if (msg?.asks && store.get('wakeOn') === true && talkBack) await onAsk(msg);
      return;
    }
    if (myVoice?.on() && !(await myVoice.allows(msg?.phrase))) {
      if (testing === t) t.onNotYou?.(); // not after Test it has finished
      return;
    }
    if (testing !== t) return; // the test ended while the voice was checked
    t.count += 1;
    t.onHeard?.(t.count);
  });
  ear.on('request', onRequest);
  // A voice began a request in the quiet after an answer (no phrase): the sound goes down for it.
  ear.on('started', () => {
    if (conv && windowOpen && !agent?.running() && turns === 0 && !busy()) lowerSound();
  });
  // A request still being spoken, written down early (the ear page: voice-early.js). The words go back to the page, never
  // anywhere else: only the request itself, once it ends, sends them on.
  ear.on('early', async (msg) => {
    try {
      if (!msg?.audio || !(await mayWriteEarly(msg.phrase))) return { ok: false };
      const r = await actions.transcribe(msg.audio, 'audio/wav');
      return { ok: true, text: String(r?.text ?? '') };
    } catch {
      return { ok: false }; // the whole recording is written down at the end, and any error is said then
    }
  });
  // The ear's page crashed or was closed under the loop: ask for it again a little later (not at once: a page that will not load would loop).
  ear.on('gone', () => {
    raiseSound();
    sent = null;
    setTimeout(apply, 5000);
  });

  return {
    refresh,
    /** Whether "Hey <name>" wakes it besides "Hey Buddy" (for the copy in Settings). */
    nameHeard: (n) => nameHeardFor(n ?? name()),
    panelListening(on) {
      panel = Boolean(on);
      if (panel) pauseFollow();
      else scheduleFollow(FOLLOW.settleMs);
      apply();
    },
    /** A spoken turn (Buddy's say, hear or listen) begins or ends: the loop waits for it. */
    turn(on) {
      turns = Math.max(0, turns + (on ? 1 : -1));
      if (turns > 0) pauseFollow();
      else scheduleFollow(0); // Buddy has finished speaking (main waits a second after the last line: the echo guard)
      apply();
    },
    /**
     * While "Only my voice" is set up: the ear listens for `phrase` alone, in test mode, and `onClip(base64 PCM16 | null)`
     * gets the phrase's own audio at each wake. It never takes a request. Answers stop(). The loop must be able to listen.
     */
    clips(phrase, onClip) {
      const mine = { phrase, onClip };
      clipping = mine;
      sent = null;
      apply();
      return () => {
        if (clipping !== mine) return;
        clipping = null;
        sent = null;
        apply();
      };
    },
    /**
     * Listens for the phrases for 10 s and answers how many times it was heard; `onHeard(n)` hears each one as it comes.
     * With "Only my voice" on, a wake counts only when it is the owner's; `onNotYou()` hears each one that was not.
     */
    test(onHeard, onNotYou) {
      if (clipping || !shouldListen(inputs()) || testing) return Promise.resolve(0);
      return new Promise((resolve) => {
        testing = { count: 0, onHeard, onNotYou };
        sent = null;
        apply();
        setTimeout(() => {
          const count = testing.count;
          testing = null;
          sent = null;
          apply();
          resolve(count);
        }, testMs);
      });
    },
    /** Settings hears each change of the state (the download's progress, its end or failure, the switch turned off). */
    onChange(fn) {
      listeners.push(fn);
    },
    state: stateOf,
  };

  function stateOf() {
    const i = inputs();
    if (!i.wakeOn) return { on: false, line: modelFailed && !model.ready() ? WAKE_LINES.earsFailed : null };
    const why = reason(i);
    if (!why) {
      const line = WAKE_LINES.listening(shownName(name()), nameHeard());
      return nameHint() ? { on: true, line, hint: WAKE_LINES.cantListen(shownName(name())) } : { on: true, line };
    }
    return !i.modelReady && !modelFailed ? { on: false, line: why, percent } : { on: false, line: why };
  }
}

module.exports = { createWake, shouldListen, shownName, SPELLING_HINT, BUSY_LINE };

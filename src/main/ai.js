'use strict';

/**
 * Answers one panel action, by one of three routes (Phase 2 spec §5, "Routing"; the Claude Code brain spec §4):
 *   free        -- Buddy's server answers with the admin's key (src/main/cloud.js);
 *   own         -- the user's own key, straight to the provider they picked (Phase 1);
 *   claude-code -- Claude Code on this computer, signed in to the person's own plan (src/main/claude/run.js).
 * Which one comes from the server's free-mode settings for this person; Claude Code, when it is picked and signed in,
 * counts as an own key in every rule. Nobody uses any route without signing in.
 * `ask(action, input, { signal, onText })`: with an `onText` function the own-key and Claude Code routes hand over the
 * answer's text as it is written (each piece, in order) and still answer with the whole thing; the free route answers
 * whole and never calls `onText`. Without it, every route answers whole, as it always did.
 */

const { BuddyError } = require('../../shared/errors');
const prompts = require('../../shared/prompts');
const providerRegistry = require('../../shared/providers');
const { PROVIDER_ID: CLAUDE_ID, MODELS: CLAUDE_MODELS, DEFAULT_MODEL: CLAUDE_DEFAULT } = require('./claude/find');
const { createRun, claudeError } = require('./claude/run');
const { agentPrompt, AGENT_MAX_TOKENS } = require('../../shared/agent/prompt');
const { rankOf, atLeastOk } = require('../../shared/agent/limits');

const { MAX_TOKENS } = prompts;
// How long a person waits for the AI (an answer, or a check of their key) before it is given up on.
const AI_TIMEOUT_MS = 60_000;

// "Fast answers" (Settings → AI): while Claude Code is the chosen AI, a chat step (voice or panel) and a computer-agent
// step go to a quick API model instead, when a key for one is saved. Claude Code keeps everything else (Claude mode,
// code jobs, "Fix where I type", Check). The first of these with a key is used; no first text in FAST_FIRST_TOKEN_MS
// and the request goes to Claude Code instead, once.
const FAST_PROVIDERS = ['gemini', 'anthropic', 'openai'];
const FAST_ACTIONS = ['chat', 'agent'];
const FAST_FIRST_TOKEN_MS = 8000;
// Measured (tools/measure-ai.js, 3 rounds, Dec 2026): Gemini flash-lite answers a chat in ~0.6 s to the first text, Claude Code (Opus)
// in ~1.0 s, Gemini flash (least thinking) in ~3.2 s; for a screen job step with a screenshot flash ~2.8 s, Claude Code ~3.4 s, and
// flash-lite ~0.9 s but it ranks 'weak' for using a computer. So a chat goes to flash-lite, a job to the person's saved Gemini model.
const GEMINI_CHAT_MODEL = 'gemini-flash-lite-latest';

// What the server says when it will not answer for free; the settings are fetched again after each.
const FREE_REFUSALS = ['free_limit', 'free_off', 'blocked', 'free_no_agent'];

/** The server answers whole: `onText` (for the routes that stream) is not part of what it is given. */
function withoutText(options) {
  if (!('onText' in options)) return options;
  const rest = { ...options };
  delete rest.onText;
  return rest;
}

const signedOut = () => new BuddyError('signed_out', 'Sign in to use Buddy.');
// With no finder (older callers, and tests of the other routes), Claude Code is simply not there.
const NO_CLAUDE = Object.freeze({ installed: false, loggedIn: false });

/**
 * `find` is claude/find.js's finder and `dataDir` Buddy's data folder, for the Claude Code route; `run` replaces the
 * runner built from them (tests pass a fake).
 */
function createAi({
  store, secrets, cloud, account, providers = providerRegistry, fetchImpl, find = null, dataDir = null,
  run = find && createRun({ find, dataDir, timeoutMs: AI_TIMEOUT_MS }),
  // One line per request: the route and the first text's time, never the text (tests pass their own).
  log = (line) => console.log(line), fastFirstTokenMs = FAST_FIRST_TOKEN_MS,
}) {
  const usingClaude = () => store.get('provider') === CLAUDE_ID;
  // Claude Code's status as find.js keeps it: asked again after a minute, never a wait of more than 10 s.
  const claudeStatus = () => (find ? find.status() : Promise.resolve(NO_CLAUDE));

  function modelFor(providerId) {
    if (providerId === CLAUDE_ID) {
      const saved = store.get('models')?.[CLAUDE_ID];
      return CLAUDE_MODELS.includes(saved) ? saved : CLAUDE_DEFAULT;
    }
    const provider = providers.getProvider(providerId);
    return store.get('models')?.[providerId] || provider.fallbackModels[0];
  }

  /** The person's own way to an answer: a key saved for the AI they picked, or Claude Code picked and signed in. */
  async function hasOwn() {
    if (usingClaude()) return (await claudeStatus()).loggedIn === true;
    return secrets.has(store.get('provider'));
  }

  /** A Check's and a chat's answers come back read (prompts.parseCheck, parseChat). */
  function parsed(action, out) {
    if (action === 'check') return { ...out, check: prompts.parseCheck(out.text) };
    if (action === 'chat') return { ...out, chat: prompts.parseChat(out.text) };
    return out;
  }

  /** The prompt of any action: an agent step's comes from shared/agent/prompt.js (prompts.js must not require it). */
  const promptFor = (action, input) => (action === 'agent' ? agentPrompt(input) : prompts.buildPrompt(action, input));
  const maxTokensFor = (action) => (action === 'agent' ? AGENT_MAX_TOKENS : MAX_TOKENS);

  /** Claude Code on this computer: one `claude -p` a request (claude/run.js). Every one of its models reads images. */
  async function askClaude(action, input, { signal, onText } = {}) {
    const status = await claudeStatus();
    if (!status.installed) throw claudeError('no_claude');
    if (!status.loggedIn) throw claudeError('claude_signed_out');
    const prompt = promptFor(action, input);
    // `onText` goes along only when the caller wants the answer as it is written.
    const streaming = typeof onText === 'function' ? { onText } : {};
    return parsed(action, await run.runPrompt({ ...prompt, model: modelFor(CLAUDE_ID), signal, ...streaming }));
  }


  /**
   * The quick AI that answers `action` in place of Claude Code, or null: only while Claude Code is the chosen AI, the
   * switch (Settings → AI) is not off, the action is a chat or an agent step, and a key is saved for one of
   * FAST_PROVIDERS (Gemini first). Its model: for a chat Gemini flash-lite; for a job Gemini's saved model (default
   * gemini-flash-latest); for the others their quick one.
   * A request with a picture goes only to a model that reads pictures.
   */
  function fastTarget(action, input = null) {
    if (!usingClaude() || store.get('fastBrain') === 'off' || !FAST_ACTIONS.includes(action)) return null;
    const providerId = FAST_PROVIDERS.find((id) => secrets.has(id));
    if (!providerId) return null;
    const provider = providers.getProvider(providerId);
    const model = providerId !== 'gemini' ? provider.fallbackModels[0] : action === 'chat' ? GEMINI_CHAT_MODEL : modelFor(providerId);
    if (input?.image && !provider.isVisionModel(model)) return null;
    return { providerId, provider, model };
  }

  /** The line a request leaves in the log: its route and when its first text came (`-` when it was not watched). */
  function logRequest(action, route, started, first) {
    try {
      log(`[buddy] ai: action=${action} route=${route} firstTokenMs=${first === null ? '-' : first} totalMs=${Date.now() - started}`);
    } catch { /* a log that fails never fails a request */ }
  }

  /**
   * A chat or agent step on the quick AI. Read as it is written, so the first text can be timed: with none after
   * `fastFirstTokenMs`, or an error before any, Claude Code answers instead (once). After text has been handed over
   * an error is the request's: the agent already acts on what it read, so an answer cannot start again.
   */
  async function askFast(target, action, input, options) {
    const { signal, onText } = options;
    const { providerId, provider, model } = target;
    const apiKey = secrets.get(providerId);
    const prompt = promptFor(action, input);
    const started = Date.now();
    let first = null;
    const slow = new AbortController();
    const timer = setTimeout(() => slow.abort(), fastFirstTokenMs);
    const request = {
      apiKey, model, ...prompt, maxTokens: maxTokensFor(action), fetchImpl, thinking: 'min', // the quick route: the least thinking the model takes (Gemini)
      signal: signal ? AbortSignal.any([signal, slow.signal]) : slow.signal,
    };
    try {
      const out = typeof provider.stream === 'function'
        ? await provider.stream({
          ...request,
          onText: (chunk) => {
            if (first === null) {
              first = Date.now() - started;
              clearTimeout(timer);
            }
            if (typeof onText === 'function') onText(chunk);
          },
        })
        : await provider.complete(request);
      if (first === null) first = Date.now() - started;
      logRequest(action, `${providerId}-fast`, started, first);
      return parsed(action, out);
    } catch (err) {
      if (signal?.aborted || first !== null) throw err;
      logRequest(action, `${providerId}-fast-failed(${slow.signal.aborted ? 'slow' : err.code || 'error'})`, started, null);
      return askClaudeLogged(action, input, options);
    } finally {
      clearTimeout(timer);
    }
  }

  /** askClaude(), with its line in the log. */
  async function askClaudeLogged(action, input, options = {}) {
    const started = Date.now();
    let first = null;
    const wrapped = typeof options.onText === 'function'
      ? { ...options, onText: (chunk) => { if (first === null) first = Date.now() - started; options.onText(chunk); } }
      : options;
    try {
      return await askClaude(action, input, wrapped);
    } finally {
      logRequest(action, 'claude-code', started, first);
    }
  }

  /** The user's own key, straight to their provider (Phase 1's route); or Claude Code, when that is what they picked. */
  async function askOwn(action, input, options = {}) {
    if (usingClaude()) {
      const target = fastTarget(action, input);
      return target ? askFast(target, action, input, options) : askClaudeLogged(action, input, options);
    }
    const { signal, onText } = options;
    const providerId = store.get('provider');
    const provider = providers.getProvider(providerId);
    const apiKey = secrets.get(providerId);
    if (!apiKey) throw new BuddyError('no_key', 'Add your API key in Settings first.');
    const prompt = promptFor(action, input);
    const model = modelFor(providerId);
    if (prompt.image && !provider.isVisionModel(model)) {
      throw new BuddyError('no_vision', "This model can't read screenshots. Pick another in Settings.");
    }
    const request = { apiKey, model, ...prompt, maxTokens: maxTokensFor(action), fetchImpl, signal };
    // Streamed when the caller wants the text as it is written and the provider can; else whole, as before.
    const out = typeof onText === 'function' && typeof provider.stream === 'function'
      ? await provider.stream({ ...request, onText })
      : await provider.complete(request);
    return parsed(action, out);
  }

  /**
   * The server would not answer for free: carry on with the user's own key (or Claude Code) where the admin allows it.
   * `own` is whether they have one (hasOwn(), decided before the server was asked). When the settings cannot be fetched
   * again, the ones from before the request decide, unless the person has been signed out meanwhile.
   */
  async function afterRefusal(err, before, own, action, input, options) {
    const fresh = await cloud.settings({ force: true }).catch((fetchErr) => {
      if (fetchErr.code === 'signed_out') throw fetchErr;
      return null;
    });
    // Signed out while the settings were being fetched again, which then comes back with none (signing out forgets
    // them): nobody uses either route without signing in, and the settings from before the request must not decide.
    if (!account.isSignedIn()) throw signedOut();
    const now = fresh || before;
    if (err.code === 'free_off') {
      if (!now.freeOn) return askOwn(action, input, options);
      throw err;
    }
    if (now.allowOwnKey && own) return askOwn(action, input, options);
    if (err.code === 'free_limit' && now.allowOwnKey) {
      const limit = now.limit ?? before.limit;
      const used = limit ? `today's ${limit} free requests` : "today's free requests";
      throw new BuddyError('need_key', `You've used ${used}. Add your own key in Settings to keep going, or wait until midnight.`);
    }
    throw err;
  }

  async function ask(action, input, options = {}) {
    // A job's step must not hang for ever on a stuck provider or server: the caller's signal, plus a timeout.
    if (action === 'agent' && options.signal) options = { ...options, signal: AbortSignal.any([options.signal, AbortSignal.timeout(AI_TIMEOUT_MS)]) };
    if (!account.isSignedIn()) throw signedOut();
    const free = await cloud.settings();
    // Signed out while the settings were being fetched: signing out forgets them, so the fetch comes back with none,
    // which is not "the server was never reached" (nor a reason to use either route).
    if (!account.isSignedIn()) throw signedOut();
    const own = await hasOwn();
    if (!free) {
      // The server has never been reached: the user's own key, when there is one.
      if (own) return askOwn(action, input, options);
      throw new BuddyError('network', "Couldn't reach Buddy's server. Check your internet.");
    }
    if (!free.freeOn) return askOwn(action, input, options);
    if (free.blocked) {
      if (free.allowOwnKey && own) return askOwn(action, input, options);
      throw new BuddyError('blocked', 'Your free access is paused.');
    }
    // Today's free requests are used up and the admin lets this person go on with their own key: the server would only
    // refuse (and the settings be fetched again), so the own key answers at once.
    const usedUp = free.limitMode === 'daily' && free.limit !== null && free.usedToday >= free.limit;
    if (usedUp && free.allowOwnKey && own) return askOwn(action, input, options);
    // Free mode's AI ranks too low to use a computer (the server would answer free_no_agent): the person's own AI does
    // the job when the admin allows it, without the round trip.
    if (action === 'agent' && !atLeastOk(free.agentRank || 'weak') && free.allowOwnKey && own) return askOwn(action, input, options);
    promptFor(action, input); // input that is not valid is refused here, without a call to the server
    try {
      return await cloud.ask(action, input, withoutText(options));
    } catch (err) {
      // A chat step whose picture the free AI cannot read goes again with the text only.
      if (action === 'chat' && input.image && err.code === 'free_no_vision') {
        return { ...(await ask(action, { ...input, image: undefined }, options)), imageDropped: true };
      }
      if (!FREE_REFUSALS.includes(err.code) && !(action === 'agent' && err.code === 'free_no_vision')) throw err;
      return afterRefusal(err, free, own, action, input, options);
    }
  }

  /**
   * Which AI an agent job would use (the same choice ask() makes), with its rank for using a computer and whether it
   * reads screenshots: for the warning before a job and the job's limits (shared/agent/limits.js).
   */
  async function brainInfo() {
    if (!account.isSignedIn()) return { route: null, reason: 'signed_out' };
    const free = await cloud.settings();
    if (!account.isSignedIn()) return { route: null, reason: 'signed_out' };
    const own = await hasOwn();
    const ownInfo = () => {
      const providerId = store.get('provider');
      const model = modelFor(providerId);
      // The job's steps go to the quick AI (askOwn): its rank and its pictures are the job's.
      const fast = providerId === CLAUDE_ID ? fastTarget('agent') : null;
      if (fast) {
        return { route: 'own', provider: fast.providerId, model: fast.model, label: fast.provider.label || fast.providerId, rank: rankOf(fast.providerId, fast.model), vision: fast.provider.isVisionModel(fast.model) };
      }
      if (providerId === CLAUDE_ID) return { route: 'claude-code', provider: CLAUDE_ID, model, label: 'Claude Code', rank: rankOf(CLAUDE_ID, model), vision: true };
      const provider = providers.getProvider(providerId);
      return { route: 'own', provider: providerId, model, label: provider.label || providerId, rank: rankOf(providerId, model), vision: provider.isVisionModel(model) };
    };
    // The same choices ask() makes; where ask() would throw, there is no route.
    if (!free) return own ? ownInfo() : { route: null, reason: 'network' };
    if (!free.freeOn) return own ? ownInfo() : { route: null, reason: 'no_key' };
    const ownAllowed = Boolean(free.allowOwnKey && own);
    if (free.blocked) return ownAllowed ? ownInfo() : { route: null, reason: 'blocked' };
    const usedUp = free.limitMode === 'daily' && free.limit !== null && free.usedToday >= free.limit;
    const rank = free.agentRank || 'weak';
    if ((usedUp || !atLeastOk(rank)) && ownAllowed) return ownInfo();
    return { route: 'free', provider: 'free', model: '', label: "Buddy's free AI", rank, vision: free.agentVision === true };
  }

  /**
   * Whether the AI that would answer the chat reads screenshots (ask()'s route for a chat step). True when the free
   * server may (a refusal then sends the step again with the text only); false when it surely cannot.
   */
  async function chatVision() {
    if (!account.isSignedIn()) return true;
    const free = await cloud.settings().catch(() => null);
    const own = await hasOwn();
    const ownVision = () => {
      const providerId = store.get('provider');
      return providerId === CLAUDE_ID ? true : providers.getProvider(providerId).isVisionModel(modelFor(providerId));
    };
    if (!free) return own ? ownVision() : true;
    if (!free.freeOn) return ownVision();
    const usedUp = free.limitMode === 'daily' && free.limit !== null && free.usedToday >= free.limit;
    if (free.blocked || (usedUp && free.allowOwnKey)) return own && free.allowOwnKey ? ownVision() : true;
    return true;
  }

  /** Models for a provider: the live list for the saved key, else the fallback list. Claude Code's are its own names. */
  async function listModels(providerId, { signal } = {}) {
    if (providerId === CLAUDE_ID) return CLAUDE_MODELS;
    const provider = providers.getProvider(providerId);
    const apiKey = secrets.get(providerId);
    if (!apiKey) return provider.fallbackModels;
    const live = await provider.listModels({ apiKey, fetchImpl, signal });
    return live.length ? live : provider.fallbackModels;
  }

  /** Pre-warm Claude Code for the chat prompt when Claude Code is selected; best-effort and never throws. */
  function warm() {
    try {
      if (!usingClaude() || !run?.warm || fastTarget('chat')) return; // a chat the quick AI answers needs no waiting Claude Code
      const { system } = prompts.buildPrompt('chat', { message: 'x' });
      run.warm({ system, model: modelFor(CLAUDE_ID) });
    } catch {
      // Warming is best-effort: never throw.
    }
  }

  return { ask, chatVision, listModels, modelFor, brainInfo, warm, close: () => run?.close?.() }; // close: the waiting Claude Code process goes with Buddy
}

module.exports = { createAi, MAX_TOKENS, AI_TIMEOUT_MS };

# Better ears Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** "Hey Buddy" is spotted by sherpa-onnx's keyword spotter with Silero VAD (Mac + Windows Electron), falling back to today's Vosk loop when the new engine cannot run.

**Architecture:** The ear page keeps owning the microphone. Its 16 kHz PCM goes through a MessagePort to a utilityProcess (hearing-worker.js) that runs `KeywordSpotter` + `Vad` from sherpa-onnx-node 1.13.8 and answers spots and voice flags. Pure decisions live in shared/ (tested in Node); main wires ports, the model download and fallbacks.

**Tech Stack:** Electron 44, sherpa-onnx-node 1.13.8 (already a dependency, asarUnpacked), node:test, eslint.

Spec: `docs/superpowers/specs/2026-12-18-better-ears-design.md` (read it first).

## Global Constraints

- Branch `better-ears`, worktree `~/projects/buddy-ears` (node_modules is a symlink to ../buddy-fast/node_modules: it has sherpa-onnx-node 1.13.8 and electron 44.5.1). Never touch other worktrees.
- No `Co-Authored-By`, "Generated with Claude Code" or any AI attribution in commits, files or PRs.
- Do not push, do not publish releases, do not run `npm run deploy:*`.
- `npm test` (eslint + node --test) must pass after every task. Comments in the repo's style: plain sentences saying what and why.
- Keep the Vosk wake path working unchanged when the hearing engine is unavailable.
- Dev model folder (unpacked, already made): `/private/tmp/claude-501/-Users-akshat-projects-buddy/edc5f8ed-4cfb-4c74-b35f-bcb18be590b3/scratchpad/hearing-model` (encoder/decoder/joiner int8 onnx, tokens.txt, silero_vad.onnx). Integration tests read it from `BUDDY_HEARING_MODEL_DIR` and are skipped when unset.
- Clip generator for integration tests: `say -v <Voice> -o out.wav --data-format=LEI16@16000 "<text>"` (macOS only; skip when `say` is missing).
- Tuned numbers (do not change without measurement): keywordsThreshold 0.1, keywordsScore 2.5, numTrailingBlanks 1, maxActivePaths 4.

---

### Task 1: Keyword pieces (shared/wake-tokens.js)

**Files:** Create `shared/wake-tokens.js`, `test/wake-tokens.test.js`. Uses committed `shared/wake-vocab.json` and `test/fixtures/wake-pieces.json`.

**Interfaces — Produces:**
- `piecesOf(text, vocab = DEFAULT_VOCAB) → string[] | null` — uppercase the text, split on whitespace, prefix each word with `▁` (U+2581) and run sentencepiece UNIGRAM Viterbi: the segmentation of the whole `▁WORD` string (words are independent) maximising the sum of piece scores, using only pieces in the vocab (skip `<blk>`, `<sos/eos>`, `<unk>`). If some character cannot be covered, return null. Ties: prefer fewer pieces, then the one sentencepiece would pick (verify against the fixture; all 360 must match).
- `keywordLine(phrase, vocab) → string | null` — `"▁HE Y ▁BU D D Y @hey_buddy"` (the `@` label is the phrase lowercased with spaces → `_`).
- `keywordsText(phrases, vocab) → { text, kept: string[] }` — one line per phrase that could be split.

- [ ] Write the failing test: every fixture case equals `piecesOf(key)`; `keywordLine('hey buddy')` exact string; `piecesOf('héllo')` is null; `keywordsText(['hey buddy','buddy','hey ☃'])` keeps two.
- [ ] Run `node --test test/wake-tokens.test.js` → fails (module missing).
- [ ] Implement (DP over character positions; vocab loaded once into a Map).
- [ ] Tests pass; `npm test` passes. Commit `feat(ears): split wake phrases into the keyword model's word pieces`.

### Task 2: The rules (shared/hearing-rules.js)

**Files:** Create `shared/hearing-rules.js`, `test/hearing-rules.test.js`.

**Produces:**
- `WAKE_KWS = { threshold: 0.1, score: 2.5, trailingBlanks: 1, maxActivePaths: 4 }`, `WAKE_QUIET_BEFORE_MS = 500`, `FOLLOW_WINDOW_MS = 700`, `VAD = { threshold: 0.5, minSilence: 0.25, minSpeech: 0.1, window: 512 }`.
- `labelOf(phrase)` / `phraseOfLabel(label, phrases)` — `"hey buddy"` ↔ `"hey_buddy"`.
- `wakeFromSpot(spot, phrases, speechBefore)` — `spot = { keyword, startSample, endSample }`; `speechBefore(fromSample, toSample) → boolean` asks the VAD history. Returns null when the label is not one of `phrases`, or the phrase is one word and there was speech in `[startSample - WAKE_QUIET_BEFORE_MS*16, startSample)`. Else `{ phrase, fromSample: endSample, phraseFrom: startSample, phraseTo: endSample }`.
- `createVadHistory(maxSamples)` — records `{ from, to, speech }` windows; `speechIn(from, to)`; `speechSince(sample)`; drops windows older than maxSamples behind the newest.
- `followDecision(history, fromSample, nowSample)` → `'follows'` (speech within FOLLOW_WINDOW_MS after fromSample), `'asks'` (FOLLOW_WINDOW_MS passed with no speech), or `'wait'`.

- [ ] Tests first (one-word rule both ways, two-word phrase ignores speech before, label mapping, history trimming, follow decision three ways), see fail, implement, pass, `npm test`, commit `feat(ears): the wake rules for spotted phrases and voice flags`.

### Task 3: The model files (shared/hearing-model.js, tools/pack-hearing-model.js, src/main/hearing-model.js)

**Files:** Create the three + `test/hearing-model.test.js`. Read `shared/voice-model.js`, `src/main/voice-model.js`, `shared/my-voice.js` (SPEAKER_MODEL) and `tools/pack-speaker-model.js` first and follow their patterns exactly (download to a temp file, sha256 + bytes check, unpack the tar.gz, atomic rename, progress callback).

**Produces:**
- `HEARING_MODEL = { name: 'hearing-model-1', tag: 'hearing-model-1', file: 'hearing-model-1.tar.gz', url: 'https://github.com/akshatgg/Buddy/releases/download/hearing-model-1/hearing-model-1.tar.gz', sha256: null, bytes: null, files: { encoder, decoder, joiner, tokens, vad } }` — sha256/bytes are filled by the owner after packing (tools prints them); while null, `ensure()` refuses to download (a clear error 'not_published') and only the dev override works.
- `tools/pack-hearing-model.js` — downloads the two upstream files (spec URLs), extracts the five files (use `tar -xjf` via child_process for the .bz2), writes `LICENSE-NOTES.txt`, makes `release/hearing-model/hearing-model-1.tar.gz` (files at the archive root), prints sha256, bytes and `gh release create hearing-model-1 … --title "Buddy's sharper ears (hearing model)"`. Never runs gh itself.
- `createHearingModel({ dir, env = process.env, fetch, spec })` → `{ ready(): boolean, paths(): {encoder,decoder,joiner,tokens,vad} | null, ensure({ onProgress }): Promise<void> }`. `BUDDY_HEARING_MODEL_DIR` (if set and all five files exist) wins and is ready at once.

- [ ] Tests first with a fake fetch and a tiny tar.gz built in the test (see how test/voice-model.test.js does it), env override, missing files → not ready, sha mismatch rejected. Implement. `npm test`. Commit `feat(ears): the hearing model: pack tool, download and the dev folder`.

### Task 4: The worker (src/main/hearing-worker.js)

**Files:** Create `src/main/hearing-worker.js`, `test/hearing-worker.test.js`.

Structure like `src/main/voice-check-worker.js`: export a `makeEars({ paths, sherpa })` factory (testable with a fake sherpa) and only wire `process.parentPort` when running as a utilityProcess. The ear page's port arrives as `event.ports[0]` on a `{ type: 'port' }` message from main; PCM comes over that port, control (`start`/`stop`) over parentPort or the port (accept both).

**Behaviour:**
- `start { keywords: text, kws: WAKE_KWS }`: write the keywords text to a temp file (KeywordSpotter 1.13.8 takes `keywordsFile`), build `new sherpa.KeywordSpotter({ featConfig: { sampleRate: 16000, featureDim: 80 }, modelConfig: { transducer: {encoder, decoder, joiner}, tokens, numThreads: 1, provider: 'cpu', debug: 0 }, keywordsFile, keywordsThreshold, keywordsScore, numTrailingBlanks, maxActivePaths })` and `new sherpa.Vad({ sileroVad: { model: vad, threshold, minSilenceDuration, minSpeechDuration, windowSize: 512 }, sampleRate: 16000, numThreads: 1, debug: false }, 30)`. A new start replaces the old ones (new phrases). Load failure → `{ type: 'error', what: 'load' }`.
- `pcm { from, samples }` (Int16Array or its buffer; 16 kHz): convert to Float32; feed the KWS stream and decode while ready; on `result.keyword` post `{ type: 'spot', keyword, startSample, endSample }` and `reset` the stream. **Verify empirically** how `start_time` and `timestamps` behave after `reset` (in the probe, the first result had start_time 0 and timestamps in seconds since the stream began): compute `startSample` from the first token time and `endSample` from the samples fed so far at detection (the detection fires right after the phrase). Feed the VAD in 512-sample windows and post `{ type: 'vad', from, to, speech: vad.isDetected() }` per window (batch several windows into one message per pcm chunk to keep messages few).
- Never log audio or text; errors only as `{ type: 'error', what }`.

- [ ] Unit tests with a fake sherpa (spot math, VAD batching, restart on new start, load error). Integration test (skipped without `BUDDY_HEARING_MODEL_DIR` or `say`): real sherpa-onnx-node in plain Node over clips of 4 voices × ("hey buddy", "hey buddy, open youtube on chrome") and 4 × ("hey daddy", "hello everybody", "hey baby", "he is a body builder"), padded with 0.5 s silence before and 1 s after: ≥ 7/8 spots on positives, 0 on negatives; `endSample` of "hey buddy" within ±0.3 s of where the phrase audio ends. Commit `feat(ears): the hearing worker: keyword spotting and voice flags off the main process`.

### Task 5: Main side (src/main/hearing.js) and the port into the ear page

**Files:** Create `src/main/hearing.js`, `test/hearing.test.js`. Modify `src/main/main.js` (create it next to the voice check: `fork: (p, args) => utilityProcess.fork(p, args, { serviceName: 'Buddy hearing' })`, `MessageChannelMain`), `src/main/ear-window.js` (send the page its port after each load: `win.webContents.postMessage('ear:hearing', null, [port])`; a page made again after a crash gets a new port), `src/preload/ear.js` (receive the port: `ipcRenderer.on('ear:hearing', (e) => …e.ports[0]…)` and expose `window.ear.onHearing(fn)` handing the page a MessagePort-like object; check how contextIsolation is set and expose only what is needed: `postMessage(msg, transfer)` and `onmessage`).

**Produces:** `createHearing({ fork, MessageChannelMain, model, now = Date.now })` → `{ available(): boolean, portForPage(): MessagePortMain | null, start(keywordsText), stop(), onFail(fn) }`. Worker restarted after an exit; after two exits within 60 s `available()` is false until Buddy restarts (Vosk takes over). The worker is started only while the wake loop wants to listen and stopped when it stops (it holds ~30 MB).

- [ ] Tests with fakes (fork, channel), then implement, wire main.js/ear-window.js/preload, `npm test`, commit `feat(ears): main starts the hearing worker and hands the ear page its port`.

### Task 6: The wake loop uses it (ear.js, ear-core.js, wake.js)

**Files:** Modify `src/renderer/ear/ear.js`, `src/renderer/ear/ear-core.js` (+ its test), `src/main/wake.js` (+ `test/wake.test.js`), `shared/voice-words.js` if a line changes. The page cannot load shared/ CommonJS: like EarCore's existing "copies of voice-words.js" with a test that checks they match, copy only the small numbers it needs (FOLLOW_WINDOW_MS, WAKE_QUIET_BEFORE_MS) and the decision helpers into EarCore with a test asserting equality with shared/hearing-rules.js.

**Behaviour in startWake when a hearing port is there (else today's code, untouched):**
- Each mic chunk: `keeper.add(pcm16)` as now, and post `{ type: 'pcm', from: keeper.total_before_add, samples }` to the port (transfer the buffer of a copy).
- VAD messages fill a vad history (EarCore copy of createVadHistory).
- A `spot`: `wakeFromSpot` with the history; if null ignore. Else the phrase clip for Only my voice = `keeper.from(phraseFrom)` up to `phraseTo` (as today via EarCore.phraseSpan-like padding; reuse the existing pad numbers) and wait for `followDecision`: `'follows'` → start the request exactly as today's `woke.follows` path (request from `fromSample`; already-kept audio replayed into timing/early as today); `'asks'` → `window.ear.woke({ phrase, asks: true })` and a fresh listen, as today. testOnly → `window.ear.woke(...)` only.
- During a request, VoiceTiming and `early.feed` get `1` for windows the VAD marked speech and `0` otherwise (fall back to the RMS level for a window with no VAD answer within 300 ms).
- Send main `{ engine: 'kws' | 'vosk' }` with `woke` so wake.js can log which engine heard (no audio, no words).
- `wake.js`: phrases = `wakePhrases(name, [])` (every name hearable) when `hearing.available()` and the hearing model is ready; else today's `[...model.missing()]` filtering. `modelReady` input = hearing model ready OR Vosk model ready (the Vosk model is still fetched for yes/no answers as today). Start/stop the hearing worker in `apply()` alongside `ear.wake(...)`, passing `keywordsText(phrases).text`. "Test it" in Settings works with either engine.

- [ ] Tests first for the EarCore additions and wake.js changes, implement, `npm test`, commit `feat(ears): "Hey Buddy" heard by the keyword spotter, with Vosk as the fallback`.

### Task 7: Run it for real

- [ ] `cd ~/projects/buddy-ears && BUDDY_HEARING_MODEL_DIR=<dev folder> env -u ANTHROPIC_API_KEY npx electron .` must start with no errors in the log; the hearing worker process appears (`ps aux | grep "Buddy hearing"`). Copy `cloud.json` from `~/projects/buddy` if the free route says not_set_up (it is gitignored). Stop it after the check; the owner tests by voice.
- [ ] Final `npm test`; commit anything left.

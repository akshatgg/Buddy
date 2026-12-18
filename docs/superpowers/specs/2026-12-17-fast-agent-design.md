# Fast and accurate agent: Freefall's tricks in Buddy (design, Part 1 of 5)

Date: 2026-12-17. Mac first (Electron `src/`, Swift helper `src/native/BuddyHelper.swift`), shared agent core
(`shared/agent/`), server (`web/`). Builds on the computer agent (spec `2026-10-18-computer-agent-design.md`, PR #67).

Owner's words: "Buddy can do everything Freefall can do, in a perfect manner, with good accuracy, and as fast. If I
call him, he listens and does it easily." Freefall is `github.com/akshatgg/freefall` (MIT, a fork of
`walidboulanouar/freefall`): a macOS voice and screen agent with a Python brain and a Swift app.

## 1. Decisions the owner made (2026-12-17)

- **Copy Freefall's tricks into Buddy's own agent.** Do not bundle Freefall's Python brain or its app (a second app,
  Python on the user's Mac, the same permissions asked twice, a second safety system).
- **Five parts, in this order:** 1 fast and accurate agent (this spec), 2 Claude Code and Buddy (one Buddy MCP server:
  `claude mcp add buddy` drives Buddy, and Buddy's own Claude Code jobs run as one session instead of one `claude -p`
  per step), 3 Guide mode, 4 Live mode, 5 extras. Mac first, then Windows.
- **All four picked pieces go in Part 1:** many steps per AI call, smart wait and checks, a shorter screen list, more
  instant commands.
- **It must work well with a Gemini key too.**
- **Voice:** "Hey Buddy, do X" must start the work fast and just do it.

## 2. What is slow or inaccurate today (v1.4.9)

| Today | Effect |
|---|---|
| One AI call per step (`shared/agent/loop.js`), each with a ~200-character "thought" | A 6-step job is 6 round trips of 1.5 to 5 s |
| A fixed 400 ms pause after each act (`mac-hands.js` `SETTLE_MS`), 1.2 s after a link | Too long for most steps, too short for a page load |
| Any new look makes every element id stale (`BuddyHelper.swift` `axRef`: `gen == axTreeGen`) | Steps cannot be chained on one look |
| No check that a click did anything, that typed text landed, or that "done" is true | The AI believes a step worked when it did not |
| Up to 600 elements, in tree order, up to 24,000 characters | A big prompt is slow and buries the right button |
| `typeText` brings the app to the front and posts key events; `click_at` moves the real mouse | It takes over the Mac; a stray key can land in the wrong place |
| A spoken "do" request: a kind-AI call, then Buddy says "Theek hai!" in full, then the job starts | 2 to 4 s before anything happens |

## 3. Goals and non-goals

**Goals**

1. Fewer AI calls per job: the AI answers with **up to 5 steps** and Buddy runs them in order.
2. With the person's own key or Claude Code, the first step runs **while the AI is still writing** the rest.
3. Steps are checked: the right element (stale check), a visible change (no-change check), text that really landed
   (typing check), and a "done" made after a fresh look (done check).
4. A shorter, clearer screen for the AI: open pop-ups first, controls next, 150 controls at most, plus the visible
   text.
5. Typing and clicks by point work inside the app through Accessibility where possible, without taking the mouse or
   the front window.
6. A Gemini key works well: Gemini clicks on its own 0-1000 grid.
7. More instant commands with no AI.
8. A spoken job starts sooner.
9. Every job logs its timings (never its content), so the gain can be measured.

**Non-goals (this part)**

- No second "decision" AI (Freefall's fast yes/no model): it would need a second key. The checks here are made by the
  device, and the done check reuses the person's AI.
- No streaming on the free route through Buddy's server (the reply comes whole, still with many steps). Streaming
  there can come later.
- No Claude Code MCP server (Part 2), Guide mode (Part 3), Live mode or acting while the person is still talking
  (Part 4), app notes, routines, or a Background/Drive switch (Part 5).
- No Windows hands (the Windows agent is its own sub-project; the shared loop changes here are ready for it).
- No change to what needs a yes, to password rules, to stop, or to the limits per rank (only how steps are counted,
  §5.5).

## 4. What the person sees

- "Hey Buddy, open YouTube and search lofi." Buddy answers "Theek hai!" **while** it already looks at the screen. The
  bubble shows each step as it happens ("Opening YouTube…", "Searching lofi…"). Two or three steps go by per AI
  answer, so a job takes about half the time it took before.
- A step that does not work is not hidden: the AI is told and tries another way, as before.
- "Scroll down", "next tab", "zoom in", "go back", "press cmd+t", "type hello", "click", "again" run at once with no AI.
- Nothing new to set up. The "Using your Mac" switch and the first-job question stay as they are.

## 5. The step protocol, version 2

### 5.1 The reply: one to five lines

The AI replies with **1 to 5 lines; each line is one JSON object**, one step:

```
{"say": "Opening YouTube…", "action": {"type": "open_url", "url": "https://www.youtube.com"}}
```

```
{"say": "Searching lofi…", "action": {"type": "click", "id": "e14"}}
{"action": {"type": "type", "text": "lofi"}}
{"action": {"type": "keys", "combo": "enter"}}
```

- `say` is optional (60 characters at most); the bubble shows the last `say`. `risky` stays as in version 1.
  `thought` is no longer asked for (fewer words to write: faster); one sent anyway is ignored.
- The reader (`parseSteps` in `shared/agent/actions.js`) first tries the whole reply as one JSON object (a version 1
  reply, or one step written over several lines). Otherwise it reads line by line: blank lines, code fences and prose
  lines are skipped; a JSON line that is not a valid step ends the batch there and is reported back as before. More
  than 5 steps: the rest are dropped.
- Each step keeps all of version 1's validation (`parseStep`) unchanged.

### 5.2 The prompt rules (added to `SYSTEM_AGENT`)

- "Start with the most useful step at once; speed matters."
- "Write only the next steps you are sure of, at most 5, then stop. You get a fresh look after them."
- "End your reply after a step that changes the screen a lot: opening an app, a link, a file or settings, loading a
  page, opening a dialog or a menu."
- "Ids stay valid for the steps of this reply only if what they name is still there; if an element changed, Buddy
  stops and shows you the new screen."
- "Use done only for what you can see is finished on the screen now."

### 5.3 What ends a batch (decided in code, not left to the AI)

The steps after one of these are dropped, and Buddy looks again:

1. `open_app`, `open_url`, `open_file`, `open_settings`, `menu`, `look`, `zoom`, `wait`, `ask_user`, `handover`.
2. A step marked risky, by the AI or by `riskOf` (it is asked about as today, then the batch ends after it).
3. A step that failed, was refused or was declined, or a stale element (§6.1).
4. A click, key, pick or toggle after which the screen changed a lot: a new window, sheet or dialog, another app in
   front, another window title, or more than a third of the element list changed.
5. A step with no visible change (§7.1).
6. A stop, a pause (the person took over) or a limit.

`done` and `stuck` end the batch as before (see §7.2 for the done check).

### 5.4 Server and older apps

- The app sends `format: 2` in an agent step's input. The server (`web/lib/handlers.js`, through the shared
  `agentPrompt`) builds the version 2 prompt only then; an older app gets version 1, unchanged.
- An older server (not yet deployed) ignores `format` and answers one step; the version 2 reader takes that as a batch
  of one. So the order of release does not matter.
- `AGENT_MAX_TOKENS` goes from 600 to 800 for version 2.

### 5.5 Counting

- `limits.maxSteps` keeps counting **AI calls** (turns), as today.
- A new `maxActions` per job is 3 × `maxSteps`: the acts that ran. The limit message stays "I couldn't finish in N
  steps."
- The repeat check (the same act on the same screen three times) and the three-failures check stay, counted per act.

## 6. Hands: the Swift helper and `mac-hands.js`

### 6.1 Element ids that survive a new look, with a check before acting

- The helper keeps the **last 8 looks** (`gen` → refs), not only the newest. For each element it keeps a snapshot:
  role, name (title, description, placeholder: not the value, so typing does not make a field stale), frame, pid.
- Right before `axAct` acts on `{gen, id}`, it reads the element again. It refuses with `stale_id` if: the gen is
  older than the last 8, the element is gone, the pid differs, the role or name changed, or the frame moved more than
  2 points.
- A stale step ends the batch (§5.3) and the AI gets the new screen with the note "That element changed; here is the
  screen now."

### 6.2 Settle: wait for the screen, not the clock

A new helper call `settle {pid, timeoutMs: 1500, quietMs: 150}`:

- Watches the app with an AXObserver (focused element, value, title, window created, element destroyed, layout and
  selection changes). When Screen Recording is allowed, it also compares a tiny grey picture (about 64 × 40) of the
  app's front window every 80 ms.
- Returns when something changed and then stayed quiet for `quietMs`, or at `timeoutMs`:
  `{changed: true|false, ms}`.
- Replaces `SETTLE_MS` after clicks, keys, picks, toggles and `click_at`, and the fixed waits after `open_url` and
  `open_file` (with a 4 s timeout for those, since a page load is slower). `type`, `set_value` and `focus` do not
  settle (the typing check, §6.3, covers them).

### 6.3 Typing that stays in the app, and is checked

A new helper call `insertText {pid, gen?, id?, text}` replaces `typeText` for the agent's `type`:

1. The target is element `id` (focused first) or the focused element. A password field is refused, as today.
2. If the target is a text role, Buddy inserts the text through Accessibility (`AXSelectedText`: at the caret, or
   over the selection), **without bringing the app to the front**, then reads the value back every 10 ms for up to
   500 ms until the text is there (tolerant of no-break spaces and of the empty-value quirk of Electron apps).
3. If Accessibility cannot insert, it falls back to today's key events (app in front) and reads back when the field
   can be read.
4. If the read-back shows the text did not land: the step fails with "The text didn't go in." It is **never retried
   on its own**, so text is never typed twice.

`set_value` (replace the whole text) reads back after setting and fails with "I couldn't replace that text." when the
value is not exactly the new text.

### 6.4 Clicks by point inside the app first

`click_at` first asks Accessibility what is at that point in the target app (hit test, even under another window),
walks up at most 4 parents, and presses a pressable element or focuses a text one. Only when nothing there can be
pressed does it post a real mouse click, as today. A right or double click always posts real mouse events.

### 6.5 Zoom

A new action `zoom {x, y, w, h}` (in the last picture's pixels, or the grid for Gemini, §8) takes a fresh picture of
just that part of the screen at full detail, up to 4 × larger, at most 1024 pixels on its long edge. It ends the
batch; the next turn gets that picture, and `click_at` then uses **its** pixels (the hands' point map already follows
the last picture). It counts as a screenshot toward `maxShots`.

## 7. Checks

### 7.1 No visible change

After `click`, `click_at`, `keys` (Enter, Space, Return), `pick` and `toggle`, `settle` reports whether anything
changed. When nothing did, the step counts as done but the batch ends and the AI is told: "No change on the screen
after <step>. Check the target, or try another control." Two of these in a row on the same element count as a
failure.

### 7.2 The done check

- A `done` that comes **first** in a reply (the AI decided it on the screen it just saw) is accepted, unless the last
  act had no visible change: then it is refused once with "Your last step changed nothing; look again before done."
- A `done` that comes **after acts in the same reply** is not taken at once: the acts run, Buddy looks again, and the
  next turn says "You said done after acting without seeing the result. Here is the screen now: reply done again if it
  is finished, or go on." That costs one more AI call only in this case.

### 7.3 Feedback in the next turn

The log the AI reads gets each act's status (`ok`, `ok, no change`, `stale`, `failed: …`, `declined`), as today plus
the new ones, and the batch's dropped steps as one line: "(2 more steps not run: the screen changed)".

## 8. Gemini

- When the brain is Gemini (own Gemini key; or the free route when the server's AI is Gemini, which the server now
  says in its settings as `agentGrid: true`), the prompt says: "Points are on a 0-1000 grid over the picture: x from
  0 (left) to 1000 (right), y from 0 (top) to 1000 (bottom)."
- The app sends `coords: 'grid'` in the input, and converts every point (`click_at`, `drag`, `zoom`) to the picture's
  pixels before the safety check, the stale check or the hands see it. Values outside 0-1000 are refused as a bad
  reply.
- The screen list's centre points (§9) are given in grid units too.

## 9. The screen the AI reads, version 2 (`formatScreen`)

```
App: Safari
Window: YouTube
Focused: e14
Dialog: (none)
Controls:
e31 button "Sign in" (in open menu) @1180,62
e14 searchfield "Search" value="lofi" focused @640,58
e15 button "Search" @760,58
e20 link "Lofi Girl - beats to relax" @420,300
…
Text on screen:
Lofi Girl · 1.2M watching · lofi hip hop radio 📚 beats to relax/study to …
… 230 more controls hidden; scroll or look
```

- **Controls**, at most 150: elements inside an open sheet, dialog, menu or popover first (tagged `(in open menu)`,
  `(in dialog)`), then enabled controls, then disabled ones, each group in reading order (top to bottom in 8-point
  bands, then left to right). Lists keep their 30-row cap. An unnamed control shows its nearest named parent
  (`(in "Toolbar")`). Names and values are cut to 60 characters.
- `@x,y` is the centre in the attached picture's pixels (or grid units) and is only shown when a picture comes with
  the turn.
- **Text on screen**, at most 3,000 characters: static text and headings in reading order, repeats removed, never a
  password field.
- Controls are: button, link, text field, text area, search field, combo box, checkbox, switch, radio, pop-up, menu
  button, menu item, tab, row, cell, slider, incrementor, disclosure.
- The helper still reads up to 600 elements; only the list shown to the AI is shorter. Version 1 apps and the server
  for version 1 keep the old format.

## 10. More instant commands (`src/main/quick.js`)

Added to the existing open, search, volume and media commands. They run with no AI, by voice or typed, on the app the
person is using (`helper.lastApp`), and go through the agent's hands and `riskOf`, so the same asks and refusals hold:

| Said or typed | Does |
|---|---|
| scroll up / down [a bit / a lot / N] | scrolls the front window |
| next tab, previous tab | `ctrl+tab`, `ctrl+shift+tab` |
| zoom in, zoom out | `cmd+=`, `cmd+-` |
| go back, go forward, reload, new tab, find X (browser in front only) | `cmd+[`, `cmd+]`, `cmd+r`, `cmd+t`, `cmd+f` then type X |
| undo | `cmd+z` |
| press cmd+t, press enter | the key (lock, log out and force quit keys are refused) |
| type hello, type "see you at 5" | types into the focused field (not a password field) |
| click, double click, right click | at the mouse pointer |
| again, a little more | repeats the last scroll (or half of it), within 15 s |

A request that reads like a task ("and", "then", "to", a comma between two asks) is not an instant command and goes
to the AI, as in Freefall.

## 11. Voice: say it, and it starts

For a spoken request:

1. Instant commands first (as today), so they run before any AI call.
2. While the kind-AI call decides what the request is, Buddy already reads the screen of the app in use (elements
   only, no picture; never a password app, as today; nothing leaves the Mac unless a job starts). A job that starts
   within 5 s uses that first look instead of reading again.
3. Buddy's short answer ("Theek hai!") is said **while** the job starts, not before.
4. With the person's own key or Claude Code, the first step acts while the AI still writes the rest (§12).

## 12. Streaming the AI's answer

- Own key (Anthropic, OpenAI-compatible, Gemini): each provider in `shared/providers/` gets a `stream` call next to
  `complete`, which hands over the text as it arrives and returns the whole text at the end.
- Claude Code: `claude/run.js` already reads `stream-json`; it hands over text deltas the same way.
- The loop reads complete lines as they arrive and queues each step. One runner takes them in order, checks each
  (risk, stale), acts and settles. A step that ends the batch aborts the rest of the stream, which also saves tokens.
- The free route through Buddy's server answers whole, as today.
- A stop aborts the stream at once, as it aborts a call today.

## 13. Safety (unchanged rules, new paths)

- Every step of a batch is checked on its own by `riskOf` before it acts, with the risk context read for that step.
  A yes is for one step only, as today.
- A risky step always ends the batch: no step after an asked one runs on a screen the AI has not seen.
- Keys and clicks by point still read the screen again right before acting (`tryAct`), so the stale check and the
  risk check see what is really there.
- Instant commands go through `riskOf` too ("press enter" on a Send button asks first).
- Typing through Accessibility keeps the password-field refusal and the password-app refusal.
- The new texts the AI reads (no-change notes, the done-check note) are Buddy's own words, never screen text.

## 14. Timing log

Each job writes one line to Buddy's main log when it ends: route, rank, turns, acts, dropped steps, total ms, ms
waiting for the first line of each turn, ms for whole replies, ms acting, ms settling, and how it ended. Never the job
text, screen text, pictures or replies. This is how before and after are compared.

## 15. Testing

- **Unit (node --test):** `parseSteps` (one object, lines, fences, prose, too many, a bad line in the middle);
  batch enders; the done check; no-change and stale feedback; counting (`maxSteps`, `maxActions`); grid conversion
  and refusal; `formatScreen` version 2 (layer first, reading order, the 150 cap, `@` only with a picture, the text
  block, password fields); the instant command matcher (each row of §10, and task-like requests going to the AI); the
  version 1 path unchanged (existing tests stay green).
- **Streaming:** a fake provider that sends text in odd chunks (a line split across chunks, two lines in one chunk);
  the first step acts before the stream ends; a batch ender aborts the stream.
- **Server:** `format: 2` builds the new prompt, no format builds the old one; `agentGrid` in the settings.
- **Helper:** `tools/helper-smoke.js` and `tools/agent-hands-smoke.js` get cases for `settle`, `insertText` read-back,
  the stale check after a window moves, and the AX hit test of `click_at`.
- **By hand, on the owner's Mac (before release):** the same three jobs on v1.4.9 and on this build, with the same
  model, comparing the timing lines: "open YouTube and search lofi", "turn on dark mode", "make a folder Trip on my
  Desktop and a note in it called plan". Plus one job with a Gemini key, one spoken job, and each instant command.
- **Target:** at least 40% fewer AI calls and at least 30% less time per job than v1.4.9, with no new wrong clicks.

## 16. Files

| File | Change |
|---|---|
| `shared/agent/actions.js` | `parseSteps`, `zoom` action, batch-ender list |
| `shared/agent/prompt.js` | version 2 system prompt and user turn, `formatScreen` version 2, grid text, `format`/`coords` input |
| `shared/agent/loop.js` | batches, streaming queue, done check, no-change and stale handling, `maxActions`, timings |
| `shared/agent/limits.js` | `maxActions` |
| `shared/providers/*.js` | `stream` |
| `src/main/agent/mac-hands.js` | `settle`, `insertText`, AX `click_at`, `zoom`, grid conversion, element snapshots |
| `src/main/agent/runner.js` | streaming brain, voice first look, timing line |
| `src/main/ai.js`, `src/main/claude/run.js` | a streaming ask for agent steps; `coords` from the route |
| `src/main/cloud.js` | reads `agentGrid` from the server's settings |
| `src/main/actions.js` | say "Theek hai" while the job starts; hand over the first look |
| `src/main/quick.js` | the instant commands of §10 |
| `src/native/BuddyHelper.swift` | last 8 looks + snapshots + stale check, `settle`, `insertText`, AX hit test, region screenshot |
| `web/lib/handlers.js` | `format: 2`, `agentGrid`; `web/shared` re-synced with `tools/sync-web-shared.js` |
| `test/*` | the tests of §15 |

## 17. Later parts (not this spec)

2. **Claude Code and Buddy:** a Buddy MCP server (look, act, run a job, stop), the same safety; usable from Claude
   Code, Gemini CLI, Codex or Cursor; Buddy's own Claude Code jobs as one long session.
3. **Guide mode:** "How do I…?" Buddy flies to the right place, points, circles or draws an arrow, and never clicks.
4. **Live mode:** always listening and watching with a realtime AI; acting while the person is still talking.
5. **Extras:** notes for one app, routines replayed with no AI, a Background/Drive switch (acting with the real mouse
   or not at all), local speech-to-text choices.

# The fast agent on every platform: Windows, Android and iPhone (design)

Date: 2026-12-18. Branch `plat-shared` (worktree `~/projects/buddy-plat-shared`), based on `fast-agent` (Mac PR #70).
Builds on the Mac fast agent (`2026-12-17-fast-agent-design.md`) and the computer agent
(`2026-10-18-computer-agent-design.md`, §6.6 Windows and §6.7 Android). Three tracks are built at the same time, so
every contract between tasks is written out here.

## 1. Decisions the owner made (2026-12-18)

- **All three platforms at once.** Windows (Electron + C# helper), Android (Kotlin, `android/`), iPhone (web app,
  `web/public/app`).
- **Android gets FULL phone control:** an agent through a widened AccessibilityService. Android is sideloaded from
  GitHub, never from Google Play. Google Play does not allow an AccessibilityService that runs other apps for the user
  unless it is an accessibility tool. The owner accepts that risk (§6.10).
- **iPhone cannot control other apps** (an iOS rule). It gets faster voice and chat, spoken answers, and link hand-offs.
- Unchanged everywhere: what needs a yes, the password rules, Stop, and the limits per rank (shared code).

## 2. Where each platform stands (v1.4.9 + PR #70)

| | Mac | Windows | Android | iPhone |
|---|---|---|---|---|
| Agent ("do it") | yes | none: `main.js:316-328` makes hands and runner on darwin only | none: `do` shows `ON_THE_MAC` (`PanelModel.kt:111,675`) | none: `do` shows `ELSEWHERE.do` |
| Hands | Swift helper: `axTree`, `axAct`, `settle`, `insertText`, … | C# helper with 13 commands; UIA for the focused field only | `LookService`: box, @buddy, WhatsApp Send/call only | – |
| Instant commands | all (`quick.js`) | open site and search only; app, quit, volume, media and UI commands return null | none local; open, calls and WhatsApp go through the AI | none |
| Panel 🎤 | early writing down | early writing down | MediaRecorder file, no auto-end, no early | MediaRecorder + auto-end; words go into the box only |
| Talk back, wake, only my voice, hold to talk | yes | darwin-gated (`main.js:174-182`, `key-watch.js:16-31`) | wake (Vosk) + `SpeechEnd`; whole WAV sent | answers never spoken |
| Streaming answers | own key + Claude Code | (shared, comes with the agent) | none in the Kotlin providers | – |

## 3. Goals and non-goals

**Goals**

1. A single instant-command parser in `shared/`, used as it is by Mac, Windows and the iPhone, and by Android through
   a Kotlin port that is checked against the same cases.
2. Windows: the whole fast agent (version 2 steps, checks, streaming, Gemini grid), instant commands, and voice
   (talk back, wake, only my voice, hold to talk).
3. Android: the fast agent through Accessibility (tree, acts, gestures, screenshots), instant commands, early writing
   down, an auto-ending 🎤, and streaming with an own key.
4. iPhone: spoken words sent on their own, early writing down, spoken answers, and link hand-offs.

**Non-goals**

- No iPhone app control, no "Hey Buddy" wake on iPhone (iOS gives a web app no background microphone).
- No `menu` action on Windows; no `run`, `files`, `keys` or `open_file` on Android.
- No Claude Code MCP, Guide or Live mode (fast-agent spec Parts 2-5).
- No Google Play listing for Android.
- No new risk classes. The same rules get platform lists (§4.4).

## 4. Shared pieces (`shared/`, `tools/`)

### 4.1 The instant-command parser (`shared/quick-parse.js`)

The PARSE half of `src/main/quick.js` moves to `shared/quick-parse.js`. It is free of DOM, Node and platform code.
`quick.js` stays the Mac and Windows executor. `shared/keys.js` holds `KEY_NAMES` and `KEY_MODIFIERS`, which
`shared/agent/safety.js` and the parser both require. `shared/quick-cases.js` holds the cases. All three are being
built on this branch now (task S1).

**Exports (the contract):** `parseQuick(text, names)`, `parseCommands(text, names)` (added in S2), `parseCleaned`,
`parseType`, `cleanPhrase`, `normalize`, `siteFor`, `searchUrl`, `clampVolume`, `SITES`, `MULTI_SPLIT_RE`,
`NOT_IN_A_CHAIN`, `KEY_NAMES`, `KEY_MODIFIERS`. Its only `require` is `./keys` (so `tools/sync-web-app.js` can turn
it into an ES module).

**`parseCommands(text, names = [])` → `Command[] | null`**. This is the parsing that today sits inside `quick.js`
`tryText`, moved over without the "can this platform run it" part:

```
s = cleanPhrase(text, names); if (!s) return null
single = parseCleaned(s) || parseType(text, names); if (single) return [single]
parts = s.split(MULTI_SPLIT_RE).map(trim); if (parts.length < 2 || parts.length > 4 || parts.some(empty)) return null
first = parseCleaned(parts[0]); if (!first || NOT_IN_A_CHAIN.has(first.kind)) return null
each later part: cmd = parseCleaned(p) || (first.kind === 'open' ? parseCleaned(`open ${p}`) : null)
                 if (!cmd || NOT_IN_A_CHAIN.has(cmd.kind)) return null
return [first, ...rest]
```

Every executor runs the list in order. If **any** command cannot run on that platform (its resolver answers null), the
whole request goes to the AI, as today. One that fails while running stops the chain and its line is shown.

**Command shapes** (exactly as `quick-cases.js` `helpers` build them):

| kind | fields |
|---|---|
| `open` | `target`, `orPlay?` (true: "play X" where X may be an app) |
| `quit` | `target` |
| `search` | `where`: `google` \| `youtube` \| `spotify`; `query`; `play?`; `browser?` ("play X on chrome") |
| `volume` | `change`: `up` \| `down` \| `mute` \| `unmute` \| `set`; `level?` (0-100) |
| `media` | `change`: `pause` \| `play` \| `next` \| `previous` |
| `ui` | `act: 'scroll'`, `dir`, `amount` · `act: 'keys'`, `combo` (Mac combo, e.g. `cmd+t`), `browser?`, `pressed?`, `refused?` · `act: 'find'`, `query`, `browser: true` · `act: 'click'`, `button`, `count` · `act: 'type'`, `text` |
| `again` | `half` |

**Cases are exported** so every platform parses the same way:

- `tools/sync-android-shared.js` writes `android/app/src/test/resources/quick-cases.json`. It holds every case with
  its expected result, `SITES`, the key names, `MULTI_SPLIT_RE` (source and flags), `NOT_IN_A_CHAIN`, and (from S2)
  `chains`: `parseCommands` cases. The Kotlin test fails on any case that differs.
- `tools/sync-web-app.js` copies `shared/keys.js` and `shared/quick-parse.js` (as `commonjs`) into
  `web/public/app/shared/`. The iPhone runs the JS itself. `test/web-app-sync.test.js` already fails when the copy is
  out of date.

### 4.2 Which commands each platform runs

"–" means the resolver answers null, so the AI takes the request.

| kind | Mac | Windows | Android | iPhone |
|---|---|---|---|---|
| `open` app | app index | Start-menu apps (`apps`, `shell:AppsFolder`) | `AppOpener` (Apps.kt) | – |
| `open` site (`siteFor`) | default browser | default browser | `ACTION_VIEW` | link (§7.4) |
| `quit` | AppleScript quit | helper `quitApp` (WM_CLOSE) | – | – |
| `search` google | browser | browser | `ACTION_VIEW` of `searchUrl` | link |
| `search` youtube | first video (fetch) else results | same | same (OkHttp fetch) → `watch?v=` URL; the YouTube app takes it | results link (no fetch: CORS) |
| `search` spotify | `spotify:search:` if the app is there, else web | same (protocol registered = app in `apps`) | `spotify:search:` if installed, else web | `open.spotify.com/search/` link |
| `browser` field | that browser | helper `openUrlIn` | `setPackage` (Chrome, Edge, Firefox, Brave) if installed, else default | ignored |
| `volume` | AppleScript | helper `volume` | `AudioManager` `STREAM_MUSIC` | – |
| `media` | AppleScript (Spotify, Music) | helper `media` (VK_MEDIA_*) | `AudioManager.dispatchMediaKeyEvent` | – |
| `ui` scroll | hands | hands | `PhoneHands` scroll on the front app | – |
| `ui` keys | hands | hands; `cmd`→`ctrl`, `cmd+[`/`cmd+]` → `alt+left`/`alt+right` | only `cmd+[` (go back) → global BACK; else – | – |
| `ui` find, click | hands | hands (`hitTest` at the pointer) | – | – |
| `ui` type | `insertText` | `insertText` | `PhoneHands` type | – |
| `again` | last scroll/volume/media, 15 s | same | same | – |

Calls and WhatsApp are not parser kinds. On Android they keep going through the AI and its confirmation cards.

### 4.3 The agent core for more than the Mac (`shared/agent/`)

**Abilities per platform** (`actions.js`). `ABILITIES = { mac, windows, android }` replaces `MAC_ABILITIES`, which
stays exported as `ABILITIES.mac` so nothing breaks:

| | abilities |
|---|---|
| mac | today's list, in today's order (unchanged) |
| windows | mac's list without `menu` |
| android | `open_app`, `open_url`, `open_settings`, `type`, `click`, `long_press`, `set_value`, `toggle`, `pick`, `scroll`, `focus`, `click_at`, `swipe`, `zoom`, `back`, `home`, `recents`, `notifications_shade`, `quick_settings`, `look`, `wait`, `handover`, `ask_user`, `done`, `stuck` |

**New action types**, added at the END of `ACTION_TYPES` so the Mac prompt does not change:

| type | fields | notes |
|---|---|---|
| `swipe` | `from`, `to` (points) | a 300 ms swipe; needs a picture, like `drag` (`NEEDS_PICTURE`) |
| `long_press` | `id` | an element (ACTION_LONG_CLICK) |
| `back`, `home`, `recents`, `notifications_shade`, `quick_settings` | – | global actions |

- `BATCH_ENDERS` adds `back`, `home`, `recents`, `notifications_shade`, `quick_settings`.
- `loop.js` `CHANGE_CHECKED` adds `long_press` and `swipe`.
- `safety.js` `SAFE_TYPES` adds the five global actions. `long_press` is judged like `click`; `swipe` like `drag`.
- `describe()` gets lines for `swipe` and `long_press`.
- On Android, `click_at` takes `double` (two taps 100 ms apart) and `right` (a 600 ms long press).

**The prompt per platform** (`prompt.js`). `SYSTEM_AGENT(platform, opts)` lists only `ABILITIES[platform]`, and
the "Prefer, in this order" sentence names only actions in that list. For `mac` the text must stay **byte for byte
the same** in all four forms (v1 and v2, pixels and grid); a snapshot test guards it. Per-platform wording is in a
`HOW_BY_PLATFORM` override map:

| action | windows | android |
|---|---|---|
| `open_app` | example "Notepad" | example "WhatsApp" |
| `open_settings` | its page list (§5.6) | its page list (§6.5) |
| `keys` | modifiers ctrl, alt, shift (no cmd, no fn) | – |
| `run` | "runs one PowerShell command in the home folder… Never as administrator." | – |
| `open_file`, `files` | example paths `~/Downloads/a.pdf` (Buddy maps `~` to the user folder) | – |
| `click_at` | – | "taps a point…; double, or right for a long press" |
| new phone actions | – | one line each |

The server needs nothing new: it passes `platform` to `agentPrompt` already (`web/lib/handlers.js:180`).
`web/shared` is synced again (`tools/sync-web-shared.js`) and deploys on merge. An older server lists every action;
the device refuses one it cannot do ("This device cannot do X"), so the order of release does not matter.

### 4.4 Safety per platform (`shared/agent/platform-rules.js`, `safety.js`)

`riskOf(action, ctx)` reads `ctx.platform` (`'mac'` by default). Each set of hands puts it in its `riskContext`:
`mac-hands` does not need to change, `windows-hands` sets `'windows'`, and `PhoneHands` sets `'android'`. The
platform lists live in `platform-rules.js`:

| list | how it is used | mac (today) | windows | android |
|---|---|---|---|---|
| password apps | **union** of all platforms (`isPasswordApp(app)` keeps its signature) | bundle ids | lower-case exe: `1password.exe`, `bitwarden.exe`, `keepass.exe`, `keepassxc.exe`, `lastpass.exe`, `dashlane.exe`, `enpass.exe`, `nordpass.exe`, `proton pass.exe`, `roboform.exe`, `keeper password manager.exe` | `com.x8bit.bitwarden`, `com.agilebits.onepassword`, `com.lastpass.lpandroid`, `com.dashlane`, `keepass2android.keepass2android`, `keepass2android.keepass2android_nonet`, `com.kunzisoft.keepass.free`, `com.kunzisoft.keepass.libre`, `com.nordpass.android.app.password.manager`, `proton.android.pass`, `com.callpod.android_apps.keeper`, `com.siber.roboform` |
| terminals | union | today's | `Front.cs` terminal list, lower-cased (`windowsterminal.exe`, `powershell.exe`, `pwsh.exe`, `cmd.exe`, `conhost.exe`, …) + `code.exe`, `cursor.exe` | – |
| messaging apps | union | today's | `whatsapp.exe`, `telegram.exe`, `slack.exe`, `discord.exe`, `ms-teams.exe`, `outlook.exe`, `olk.exe` | `com.whatsapp`, `com.whatsapp.w4b`, `org.telegram.messenger`, `com.google.android.apps.messaging`, `com.samsung.android.messaging`, `com.instagram.android`, `com.facebook.orca`, `com.Slack`, `com.discord`, `com.google.android.gm`, `com.microsoft.office.outlook`, `com.snapchat.android`, `com.twitter.android`, `com.linkedin.android`, `com.microsoft.teams`, `com.google.android.apps.dynamite` |
| settings apps | per platform | today's | `systemsettings.exe` | `com.android.settings`, `com.google.android.permissioncontroller`, `com.android.systemui` (comfort toggles stay safe) |
| install apps | per platform | today's | `winstore.app.exe`, `msiexec.exe`, `appinstaller.exe` | `com.android.vending`, `com.google.android.packageinstaller`, `com.android.packageinstaller` |
| pay apps (new) | android only: in these apps every click, toggle, pick, click_at, swipe and type asks ("it may pay") | – | – | `com.google.android.apps.nbu.paisa.user`, `net.one97.paytm`, `com.phonepe.app`, `in.org.npci.upiapp`, `in.amazon.mShop.android.shopping` |
| installer / runnable files | per platform | today's | `exe msi msix msixbundle appx appxbundle appinstaller bat cmd com ps1 psm1 vbs vbe js jse wsf wsh hta reg lnk url scr pif cpl msc inf jar iso img vhd vhdx` | – |
| system dirs (writes ask) | per platform | today's | `/[a-z]/(windows|program files|program files (x86)|programdata)` and a drive root | – |
| hidden dirs (read/write asks) | per platform | dot paths, `~/Library` | dot paths, `~/appdata` | – |
| secret paths (never) | union | today's | adds `appdata/(local|roaming)/microsoft/(credentials|protect|vault)`, `ntuser.dat`, `windows/system32/config/(sam|system|security)`, Chromium `login data` (already) | – |
| safe link schemes | per platform | today's | `http`, `https`, `mailto`, `ms-settings` | `http`, `https`, `mailto`, `geo` (and `tel`, `sms` ask, as on the Mac) |
| settings never | union | today's | + "windows security", "virus & threat", "tamper protection", "user account control" | + "install unknown apps", "unknown sources", "play protect", "usb debugging", "accessibility" when the name holds "buddy" (already) |
| key rules | per platform | today's | `alt+f4` asks ("Close this window?"); `ctrl+alt+delete` and `ctrl+shift+esc` never | – |

**Windows paths: the "view" contract.** `windows-hands.canonical()` gives `riskOf` POSIX-style paths, so `normPath`
and every path rule work unchanged:

- the user folder → `~`; a path under it → `~/a/b`, with forward slashes, case kept;
- any other path → `/<drive letter, lower case>/rest`, e.g. `C:\Windows\x` → `/c/Windows/x`;
- UNC paths `\\srv\share\x` → `//srv/share/x`, which counts as outside home (asks).

**PowerShell `commandRisk` (`platform: 'windows'`):**

- **Never:** `Format-Volume`, `Clear-Disk`, `Initialize-Disk`, `Remove-Partition`, `diskpart`, `format X:`,
  `bcdedit`, `cipher /w`, `vssadmin delete`, `wbadmin delete`, `Set-ExecutionPolicy (Unrestricted|Bypass)`,
  `-EncodedCommand` and `-enc`, `Start-Process … -Verb RunAs`, `runas`, `reg delete HKLM`, `Remove-Item … HKLM:`,
  `Set-MpPreference -Disable*`, `Add-MpPreference -Exclusion*`, `netsh advfirewall set … state off`,
  `Set-NetFirewallProfile … -Enabled False`, `takeown`, `icacls … /grant Everyone`, `cmdkey /list`, `vaultcmd`,
  a download piped into `iex` or `Invoke-Expression`, and `Remove-Item`, `rd /s`, `rmdir /s` or `del /s` aimed at
  `C:\`, `~`, `$HOME`, `$env:USERPROFILE`, `C:\Windows` or `C:\Users`. Secret paths are never, as on the Mac.
- **Safe** only when both hold:
  - every `|` segment starts with a read-only command (case-insensitive): `Get-ChildItem`/`ls`/`dir`/`gci`,
    `Get-Content`/`cat`/`type`/`gc`, `Get-Location`/`pwd`, `Get-Date`, `Get-Item`, `Test-Path`, `Resolve-Path`,
    `Select-String`/`sls`, `Measure-Object`, `Get-Process`/`ps`, `Get-Volume`, `Get-PSDrive`, `Get-ComputerInfo`,
    `Sort-Object`, `Select-Object`, `Format-List`, `Format-Table`, `Write-Output`/`echo`, `whoami`, `hostname`,
    `where.exe`;
  - outside quotes there is none of `; & $ \` { } < > ( ) @`, and no argument is a hidden, secret or relative path.
- **Everything else asks**, with the whole command in the question (`fullAsk`).

### 4.5 What is exported for the ports

| file | made by | holds |
|---|---|---|
| `android/.../assets/shared.json` → new `agent` block | `sync-android-shared.js` | `system`: `{pixels, grid}` = `SYSTEM_AGENT('android', {format: 2, coords})`; `maxTokens` (v2); `limits` (`AGENT_LIMITS`); `stepLimits`; `ranks`; `actionsPerStep`; `abilities` (android); `batchEnders`; `changeChecked`; `needsPicture`; `loopLines`; `feedback`; `whyDropped`; `runnerLines` (phone wording); `settingsPages` (android) |
| `android/.../test/resources/agent-cases.json` | same | `parseSteps` (text, grid → steps, dropped, error); `stepReader` (chunks → events); `riskOf` (android abilities only); `formatScreen` (v2, pixels and grid); `agentUser` (input → the user text of `agentPrompt`); `limits` (`rankOf`, `limitsFor`, `warningFor`, `maxActionsOf`); `grid` (`gridToPixels`, `gridError`); `loop` (scripted jobs, below) |
| `android/.../test/resources/early-cases.json` | same | `createEarlyGate` feeds (level, ms → result, valid), `endOf` table, `resolveWords` orderings (which answer wins) |
| `android/.../test/resources/quick-cases.json` | same (S1) | §4.1 |
| `web/public/app/shared/` | `sync-web-app.js` | `keys.js`, `quick-parse.js`, `voice-early.js` (script, `VoiceEarly`), `voice-words.js` + `voice-model.js` (commonjs), `voices.js` (from `src/main/voices.js`) |

**Scripted jobs (`loop` cases).** `tools/agent-script.js` runs `createAgentJob` with fakes. Each case is
`{name, goal, limits, vision, coords, brain: [reply per turn], observations: [served in order, the last repeats],
acts: [act result per call], gate: {ask: [...], askUser: [...], handover: [...]}}`. It records
`expect: {turns: [{log, note, step, lastOutput}], acted: [action], asked: [question], end, line}` (no timings). The
Kotlin `AgentLoopTest` replays the same fakes and must record the same. Cases cover:

- a 3-step batch;
- a batch ender (and its dropped steps);
- a stale id;
- no change, twice;
- done first, and done after acts;
- a risky step asked yes, and asked no;
- a bad line in the middle;
- the `maxSteps` and `maxActions` limits;
- the three-fails and same-thing-three-times stops;
- a pause (took over) and "go on";
- a password app.

`npm test` fails while any exported file is out of date (`test/android-shared.test.js`, `test/web-app-sync.test.js`).

## 5. Windows

### 5.1 Helper commands (C#, `src/native/windows/`)

The helper uses the **Swift command names and JSON shapes**, so that `helper.js` timeouts, the runner and `quick.js`
call the same names on both systems. Coordinates are physical pixels of the virtual screen: the helper is
per-monitor DPI aware (`Native.BecomeDpiAware`), and UIA and SendInput both work in those pixels. They play the part
of the Mac's "points".

Every acting command checks two things first:

- **Admin apps.** If `Front.RunsAboveUs(pid)`, the command fails with `elevated`: "This app runs as administrator, so
  I can't control it."
- **The secure desktop.** If the input desktop is not `Default` (UAC, the lock screen), it fails with
  `secure_desktop`.

| cmd | args | result | notes |
|---|---|---|---|
| `axTree` | `pid`, `maxNodes` = 600 (≤ 2000), `maxDepth` = 25 (≤ 40) | `{gen, title, nodes, focused, secureFocused, truncated}`. Node: `{id: "e<n>", role, subrole, name, value?, secure?, disabled?, selected?, frame: {x, y, width, height}, depth}` | the pid's front window (`Front.WindowFor`), plus windows it owns (dialogs) and open menus of the same pid, which are walked **first**. Walks with UIA `ControlViewWalker` and a `CacheRequest`; 5 s deadline → `truncated`. `role` = UIA ControlType programmatic name without `ControlType.` (`Button`, `Edit`, `Document`, …). `subrole` = ClassName. `name` = Name, else HelpText. `value` (≤ 300) = ValuePattern.Value, or `"1"`/`"0"` for Toggle/SelectionItem state; **never** when IsPassword (`secure: true` instead). Offscreen and zero-size nodes skipped. Unnamed Pane/Group/Custom nodes with one child are flattened (as Swift `flattenRoles`). Keeps the **last 8 looks** (gen → elements + snapshots). An elevated pid → error `elevated` |
| `axAct` | `pid`, `gen`, `id`, `op`: `press` \| `setValue` \| `focus` \| `toggle` \| `pick`, `value?` | `{ok, verified?}` (`setValue`: true / false / null, as Swift) | stale check first (below). `press`: Invoke → Toggle → SelectionItem.Select → ExpandCollapse.Expand → else a click at the centre (app brought forward). `setValue`: ValuePattern.SetValue, read back ≤ 500 ms; `not_set` when it stayed as it was. `toggle`: Toggle until the state matches `value`. `pick`: a ComboBox/menu is expanded, the child ListItem/MenuItem whose name matches `value` gets Select or Invoke; else a child TabItem/ListItem by name; `no_option` otherwise. Patterns act **without** bringing the app forward. Errors as Swift: `stale_id`, `secure_field`, `not_settable`, `not_set`, `focus_failed`, `press_failed`, `no_option` |
| `hitTest` | `x`, `y` | `{pid, role, subrole, name, secure, ancestors: [{role, name}] (≤ 4)}` | UIA `ElementFromPoint` |
| `click` | `x`, `y`, `right?`, `count?`, `pid?` | `{ok, via: 'uia' \| 'mouse', role?}` | a plain left single click with `pid`: `ElementFromPoint`, then up ≤ 4 parents of that pid for Invoke/Toggle/SelectionItem → the pattern (`via: 'uia'`). Otherwise SendInput, absolute, normalised to the virtual desktop. `secure_field` if the point is over a password field. Records the before-state for `settle` |
| `drag` | `from`, `to` | `{ok}` | SendInput: down, 10 moves 20 ms apart, up |
| `scroll` | `x`, `y`, `dir` | `{ok}` | move to the point, 2 wheel notches (`WHEEL_DELTA` × 2); HWHEEL for left/right |
| `keys` | `pid`, `combo` | `{ok}` | any `KEY_NAMES` key with modifiers: `cmd`/`command`/`ctrl`/`control` → Ctrl, `alt`/`option`/`opt` → Alt, `shift`; `fn` → `bad_request`. Letters through `VkKeyScanEx` in the front window's layout. Brings the pid forward (`Front.EnsureFront`, else `not_frontmost`). `secure_field` when the focused field is a password, unless the key is a bare enter/tab/esc. Waits for the person's keys to be up (as `PressWith`) |
| `insertText` | `pid`, `text`, `gen?`, `id?` | `{via: 'value' \| 'keys', verified: true \| false \| null}`; error `not_inserted` | §5.3 |
| `typeText` | `pid`, `text` | `{ok}` | the keys path of `insertText` only (parity with Swift) |
| `screenshotScreen` | `pid?`, `maxEdge` = 1280 (320-1568), `excludeExes?` | `{image, width, height, origin: {x, y}, pointsPerPixel}` | the monitor of the pid's front window (`MonitorFromWindow`), else the primary. GDI BitBlt with CAPTUREBLT; windows marked `WDA_EXCLUDEFROMCAPTURE` are left out by Windows. Each visible top-level window of an `excludeExes` process is filled black. No cursor. JPEG quality 70, base64 |
| `screenshotRegion` | `x`, `y`, `w`, `h`, `maxEdge` = 1024 (64-1568), `pid?`, `excludeExes?` | same as above | enlarged at most 4 times |
| `settle` | `pid`, `timeoutMs` = 1500 (50-10000), `quietMs` = 150 (10-3000) | `{changed, ms, signals: ['winevent'?, 'pixels'?]}` | §5.3. Runs on **its own worker thread** (as Swift's `settleQueue`): other commands are not held up |
| `watchStop` | `on` | `{on}`; events `{"event": "esc"}`, `{"event": "took_over"}` | low-level keyboard and mouse hooks on their own thread (as `TypeWatch`). Only real input counts: no `LLKHF_INJECTED` / `LLMHF_INJECTED`. A real Esc → `esc`. Any other real key while the foreground is not Buddy's → `took_over`. A real button down outside Buddy's windows (`OwnerPid`) → `took_over` |
| `watchKeys` | `on` | `{watching}`; events `{"event": "keys", "kind": "mod", "key", "down", "t"}`, `{"event": "keys", "kind": "other"}`, `{"event": "keys", "kind": "lost"}` | real input only. `key` is one of `LeftControl`, `RightControl`, `LeftShift`, `RightShift`, `LeftAlt`, `RightAlt`. `other` = any other real key down, or a mouse button, while a modifier is held. `t` = `GetTickCount64` ms |
| `apps` | – | `{apps: [{name, aumid}]}` | `Shell.Application` `NameSpace("shell:AppsFolder").Items()` (Name, Path = AppUserModelID), late-bound COM. Includes Store apps |
| `openUrlIn` | `browser`: `chrome` \| `edge` \| `firefox` \| `brave` \| `opera` \| `vivaldi`; `url` (http/https only) | `{ok}`; error `no_app` | the exe from `App Paths` (HKCU, then HKLM: `chrome.exe`, `msedge.exe`, `firefox.exe`, `brave.exe`, `opera.exe`, `vivaldi.exe`), started with the URL as its one argument |
| `volume` | `change`, `level?` | `{level, muted}` | `up`/`down`: VK_VOLUME_UP/DOWN six times (12 points; Windows shows its flyout). `mute`/`unmute`: VK_VOLUME_MUTE only if the state differs. `set`: `IAudioEndpointVolume.SetMasterVolumeLevelScalar` (COM, default render device). State read through the same interface |
| `media` | `change` | `{ok}` | `pause` and `play` both send VK_MEDIA_PLAY_PAUSE (Windows has no separate keys: a known limit). `next`: VK_MEDIA_NEXT_TRACK. `previous`: VK_MEDIA_PREV_TRACK |
| `quitApp` | `pid` | `{closed: n}`; error `protected` | WM_CLOSE posted to each visible top-level window of the pid. Refuses Buddy's own pid and `explorer.exe` |

`helper.js` `DEFAULT_TIMEOUTS` adds `apps: 10_000`; the rest use the existing entries or `default`.

### 5.2 The element tree: roles and the stale check

**Roles** (`windows-hands.js` `UIA_ROLES`, ControlType → Buddy's role names, which `formatScreen` v2 knows):

| UIA | role |
|---|---|
| Button, SplitButton | button |
| Hyperlink | link |
| Edit | textfield (password-field when `secure`) |
| Document | textarea if it has an editable Value; otherwise webarea |
| CheckBox | checkbox (switch when ClassName is `ToggleSwitch`) |
| RadioButton | radio |
| ComboBox | combobox if it has an editable Value; otherwise popup |
| List, Tree, DataGrid/Table | list, outline, table |
| ListItem, TreeItem, DataItem | row |
| Tab, TabItem | tabs, tab |
| Menu, MenuBar, MenuItem | menu, menubar, menuitem |
| Slider, Spinner | slider, incrementor |
| Text, Image, ToolBar | text, image, toolbar |
| Header, HeaderItem | column |
| Window | dialog when it is owned by another window or is modal; otherwise window |
| Pane, Group, Custom, others | group |

**Stale check** (before `axAct`, `insertText` with an id, and the hands' `elementAt`). The gen must be one of the last
8. The element is read live, and the check fails if:

- it is gone (`ElementNotAvailableException`);
- its RuntimeId differs;
- its ProcessId differs;
- its ControlType differs;
- its Name differs;
- its rectangle's top-left moved more than 3 px (an empty rectangle on one side only counts as moved).

The error is `stale_id` with the reason, worded as in Swift.

### 5.3 Typing, settle and the before-state

**`insertText`** (fast-agent spec §6.3; never retried, so text is never typed twice):

1. The target is element `{gen, id}` (stale-checked) or the focused element of `pid`. IsPassword → `secure_field`.
2. If the target has a ValuePattern that is not read-only and its Value is `""`, Buddy calls `SetValue(text)` without
   bringing the app forward. It reads back for ≤ 500 ms; if the text is there → `{via: 'value', verified: true}`.
3. Otherwise Buddy brings the app forward, calls SetFocus on the target, and types with SendInput
   `KEYEVENTF_UNICODE` in chunks of ≤ 20 UTF-16 units, 12 ms apart. A new line is Shift+Enter. The password check runs
   before each chunk.
4. Read-back for ≤ 500 ms: the text is there → true; the value changed but does not hold it → false; it is readable
   and unchanged → `not_inserted`; it cannot be read → null.

**Before-state.** `axAct` press/toggle/pick, `click`, `keys`, `drag` and `scroll` record what `settle` compares to:
the foreground window, the focused RuntimeId, the window title, the pid's top-level window count, and a 64 × 40 grey
thumbnail of the foreground window.

**`settle`.**

- A WinEvent hook (`WINEVENT_OUTOFCONTEXT`, filtered to the pid) runs on a thread with its own message loop for the
  wait. It listens for: OBJECT_CREATE, OBJECT_DESTROY, OBJECT_SHOW, OBJECT_HIDE, NAMECHANGE, VALUECHANGE,
  STATECHANGE, SELECTION, FOCUS, REORDER, SYSTEM_FOREGROUND, MENUSTART, MENUEND, DIALOGSTART and DIALOGEND.
  LOCATIONCHANGE is not used (the caret floods it).
- The thumbnail is compared every 80 ms.
- Anything that differs from the before-state also counts as a change.
- It returns once something changed and then stayed quiet for `quietMs`, or at `timeoutMs`. `signals` names what
  really watched.

### 5.4 `src/main/agent/windows-hands.js`

`createWindowsHands({ helper, apps, shell, spawn, home, fsp, sleep, now })` returns the **same interface as
`mac-hands`**: `{ look, observe, act, exists, elementAt, canonical, riskContext }`. It follows `mac-hands.js` line for
line, with these differences:

| part | Windows |
|---|---|
| app | `{name, id: bundleId.toLowerCase(), pid}` from `helper.lastApp` (the exe name; `Front.cs` already resolves UWP apps behind ApplicationFrameHost) |
| observe | as Mac, with `UIA_ROLES`. An `elevated` or `secure_desktop` error is **thrown** as a `BuddyError` (a stopper): the job ends with its line ("This app runs as administrator, so I can't control it." / "Windows is asking for permission. Answer it yourself, then ask me again.") |
| screenshot | `excludeExes: WINDOWS_PASSWORD_EXES`; the same `map` (origin, pointsPerPixel) and zoom handling |
| `riskContext` | adds `platform: 'windows'` |
| paths | `~` and `~/x` → `home\x`; relative → under home; `C:\…` and `C:/…` absolute. `canonical()` gives the view of §4.4 |
| `run` | `spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + cmd], {cwd: home, windowsHide: true})`, 30 s; a stop or the timeout kills the tree with `taskkill /PID <pid> /T /F` (no process groups on Windows); output cut as Mac |
| `files` | `fs` + `shell.trashItem` (Recycle Bin). `find` is a bounded walk in Node (depth 6, 30 hits, 5 s), never a shell |
| `open_url` | http, https, mailto |
| `open_settings` | `shell.openExternal('ms-settings:' + page)` (§5.6), then wait for "Settings" in front |
| `open_app` | `apps.find(name)` → `apps.open(app.path)` (`explorer.exe shell:AppsFolder\<AUMID>`) |
| `keys` | `winCombo(combo)` (exported): `cmd`→`ctrl`, `option`/`opt`→`alt`, `cmd+[`/`cmd+]` → `alt+left`/`alt+right`; then the `KEY_NAMES` check |
| `type` | `insertText`, as Mac |
| settle | the same constants as Mac (`SETTLE_AFTER`, 4 s after a link or file) |

`src/main/windows-apps.js`: `createWindowsApps({ helper, spawn })` → `{ find(name), open(path), list() }`. It has
the same answers as `apps.js` (`findApp` with `pickChat` and the shared alias table). `app = {name, path:
'shell:AppsFolder\\' + aumid}`. The list is cached for 10 min and warmed at start. `open(path)` spawns
`explorer.exe <path>` and answers a problem string or null, as `shell.openPath` does.

### 5.5 Wiring (Electron main)

| where | change |
|---|---|
| `main.js` | on win32: `windowsApps`, `windowsHands`, and `createAgentRunner({ platform: 'windows', hands: windowsHands, … })` (the `noAgent` option kept). `eyes` = `windowsHands`. `esc` and `took_over` listeners as on the Mac |
| `runner.js` | new option `platform` = `'mac'`. Abilities = `ABILITIES[platform]`. `agentInput` sends `platform`. `RUNNER_LINES` wording by platform ("your Mac" / "your PC"; Windows has no Accessibility line, since `permissions` is always true). On win32 it calls `ui.shield(true)` at job start and `ui.shield(false)` at the end: `setContentProtection(true)` on the buddy, bubble and panel windows, so screenshots leave them out |
| `actions.js` | `canOpen` on win32 too (Windows apps). The `finish()` elsewhere rule drops `open` for win32 (`call`, `calls`, `notifs` stay elsewhere). `canDo` already follows `agent` |
| `quick.js` (executor) | on win32: `open` → `windowsApps`; `quit` → `quitApp` (protected: Buddy, File Explorer); `volume` → helper `volume`; `media` → helper `media`; `ui` → `windowsHands` (combos through `winCombo`; `alt+f4` and `ctrl+shift+esc` refused); `browser` → `openUrlIn`. The `system === 'win32'` early returns go |
| Settings (`settings.js`) | on Windows show `agent-row` ("Use my PC for me") and the Permissions nav with only that row; show `hold-row`, `wake-row`, `myvoice-row` (§5.7) |

### 5.6 Windows settings pages (`WINDOWS_SETTINGS_PAGES`)

`appearance` → `colors`, `wifi` → `network-wifi`, `bluetooth` → `bluetooth`, `sound` → `sound`, `display` →
`display`, `notifications` → `notifications`, `privacy` → `privacy`, `battery` → `batterysaver`, `network` →
`network-status`, `focus` → `quiethours`, `keyboard` → `keyboard`, `general` → `""` (the home page), `desktop` →
`personalization-background`, `update` → `windowsupdate`, `apps` → `appsfeatures`, `mouse` → `mousetouchpad`,
`power` → `powersleep`, `date` → `dateandtime`, `language` → `regionlanguage`.

### 5.7 Voice on Windows

- **Talk back and wake:** drop the darwin test at `main.js:177` (it becomes `ear ? createTalkBack(…) : null`). The ear
  window, Vosk (`vosk-browser`) and `speechSynthesis` are not tied to the platform. `voices.js` ranks by language, so
  Windows' `en-IN` voices (Heera, Ravi) come first.
- **Only my voice:** `sherpa-onnx-win-x64@1.13.8` goes in `optionalDependencies` and `overrides`, and in
  `electron-builder.config.js` `asarUnpack`. If the Windows build cannot load it, `myVoice` is null on win32 and its
  row is hidden; wake still works.
- **Hold to talk:**
  - `key-watch.js` returns a real watcher on win32 for **hold only**. A `Tap:` shortcut stays refused on Windows.
  - The helper's `mod` events go through `src/main/win-keys.js`. It keeps the set of held keys and sends `modifier-tap`
    Mac-shaped events: `{kind: 'flags', keyCode, flags, t}`, using `MODIFIERS`' codes and bits (RightControl → 62,
    RightShift → 60, RightAlt → 61). `other` and `lost` pass through. `createHoldDetector` is unchanged.
  - `HOLD_KEYS_WIN = ['RightControl', 'RightShift', 'RightAlt']`. The default is **RightControl**. RightAlt is
    offered with the line "AltGr types letters on some keyboards".
  - Labels: "Right Ctrl", "Right Shift", "Right Alt".

### 5.8 Limits (said, not hidden)

- **Admin apps:** a non-admin Buddy cannot drive an app run as administrator (UIPI). The job ends with the line above.
- **UAC and the lock screen** are on the secure desktop: the job ends (`secure_desktop`). The person answers it.
- **Custom-drawn apps** (games, some Electron or Java apps, remote desktops) give a poor or empty tree. The screenshot
  path (`click_at`, `zoom`, Gemini grid) is used, as on the Mac. Chromium builds its UIA tree on the first request, so
  the first look at a browser can be thin; the AI's `look` covers it.
- `media` play and pause are one toggle.
- No compiler on the owner's Mac: CI compiles and smoke-tests the helper (§8).

## 6. Android

### 6.1 LookService, widened (`bubble/LookService.kt`)

It keeps its four jobs and adds the agent's hands. Everything runs on the service's main thread. `PhoneHands` calls it
through `withContext(Dispatchers.Main)`.

| function | does |
|---|---|
| `agentTree(maxNodes = 600): AgentTree` | `AgentTree(gen, pkg, label, title, nodes, focused, secureFocused, truncated, keyboardUp)`. Node: `AgentNode(id = "e<n>", role, name, value?, secure, disabled, selected, checked?, frame: Rect (screen px), depth, scrollable, editable)`. From `windows` (interactive windows; the flag is already set): the active app's windows, a dialog-sized app window first (role `dialog`), the system window when the shade is open. The IME window is skipped but sets `keyboardUp`. Buddy's own package and `TYPE_ACCESSIBILITY_OVERLAY` are skipped. `name` = contentDescription, else text (not for editable fields), else hintText. `value` = text of an editable field (not when `isShowingHintText`), **never** when `isPassword` (`secure`). Invisible (`!isVisibleToUser`) and zero-size nodes are skipped; unnamed non-clickable layouts with one child are flattened. Keeps the **last 8 looks** (gen → node copies + snapshots) |
| `agentAct(gen, id, op, value?): ActResult` | stale check first (below). `press`: ACTION_CLICK on the node or its nearest clickable parent (≤ 4), else a tap gesture at its centre. `longPress`: ACTION_LONG_CLICK, else a 600 ms press. `setValue`: ACTION_SET_TEXT, read back ≤ 500 ms (`not_set` / `verified`). `focus`: ACTION_FOCUS, then ACTION_CLICK on an editable field (keyboard up). `toggle`: click until `isChecked == value`. `pick`: a Spinner is clicked, Buddy waits ≤ 1 s for the popup window, then clicks the item whose text matches; for tabs and lists, the child named `value`; `no_option` otherwise. `scroll`: ACTION_SCROLL_FORWARD/BACKWARD (or the API 23 directional actions) on the node, or on the biggest scrollable node of the window. Errors use the Mac codes (`stale_id`, `secure_field`, `not_set`, `no_option`, `press_failed`) |
| `insertText(gen?, id?, text): Inserted` | the node or the focused input (`findFocus(FOCUS_INPUT)`). A password → `secure_field`. The new text is the old text (hint left out) with `text` at the selection (`textSelectionStart/End`). Sent with ACTION_SET_TEXT, then ACTION_SET_SELECTION to the end of what went in. Read back ≤ 500 ms → `verified` true / false / null. Never retried. Reuses `typing/TextEdit.kt` |
| `gesture(kind, from, to?)` | `dispatchGesture`: tap 50 ms, double tap (two taps 100 ms apart), long press 600 ms, swipe 300 ms. Suspends until the callback; cancelled → `failed` |
| `global(action)` | `performGlobalAction`: BACK, HOME, RECENTS, NOTIFICATIONS, QUICK_SETTINGS |
| `screenshot(maxEdge = 1280): Shot?` | API 30+: `takeScreenshot(DEFAULT_DISPLAY)`, HardwareBuffer → Bitmap, scaled, JPEG 70, base64. `Shot(image, width, height, origin = (0, 0), pointsPerPixel = screen px / picture px)`. The head and bubble are hidden first (`BubbleBus.hideForShot(true)`, one frame), then shown again. Android allows one shot per ~333 ms, so `ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT` is retried once after 350 ms. API 26-29: `capture/ScreenCapture.kt` (MediaProjection), asked once per job |
| `settle(pkg, timeoutMs, quietMs = 150): Settled(changed, ms)` | counts WINDOW_CONTENT_CHANGED, WINDOW_STATE_CHANGED, WINDOWS_CHANGED, VIEW_SCROLLED and VIEW_FOCUSED events for `pkg` after the act; the same rule as the Mac |
| `onTookOver` (a flow) | VIEW_CLICKED, VIEW_LONG_CLICKED or VIEW_TEXT_CHANGED from another package, while **no act of Buddy's is in flight** and more than 700 ms after the last one settled. VIEW_SCROLLED does not count (feeds scroll themselves). A phone has no Esc |

**Stale check** (last 8 gens). Before an act, `node.refresh()`. The check fails if:

- the refresh fails (gone);
- the package or window id differs (another app);
- the className differs (its kind changed);
- the name differs (its name changed);
- the bounds' top-left moved more than 8 px (it moved).

The error is `stale_id`.

**Roles** (className → role, in `agent/AgentNodes.kt`, pure and tested):

| className | role |
|---|---|
| Button, ImageButton, MaterialButton | button |
| EditText | textfield; textarea when multi-line; password-field when isPassword |
| CheckBox | checkbox |
| Switch, SwitchCompat, SwitchMaterial, ToggleButton | switch |
| RadioButton | radio |
| Spinner | popup |
| SeekBar | slider |
| TextView | text (button when clickable) |
| ImageView | image (button when clickable) |
| RecyclerView, ListView, GridView | list |
| collection items | row |
| TabWidget, TabLayout | tabs; their items are tab |
| WebView | webarea |
| `android.view.View` | button when clickable, else group |
| anything else | group |

### 6.2 `look_service.xml` and the disclosure

```xml
android:accessibilityEventTypes="typeViewFocused|typeViewTextChanged|typeViewTextSelectionChanged|typeWindowStateChanged|typeWindowContentChanged|typeViewClicked|typeViewLongClicked|typeViewScrolled|typeWindowsChanged"
android:accessibilityFlags="flagRetrieveInteractiveWindows|flagReportViewIds"
android:canPerformGestures="true"
android:canTakeScreenshot="true"
android:canRetrieveWindowContent="true"
android:isAccessibilityTool="false"
```

`isAccessibilityTool` stays false: Buddy is not an accessibility tool, and saying so would be untrue. The KDoc in
`LookService.kt` ("It does four things, and nothing else") and the XML comment are rewritten.

New `look_service_description` (also the in-app disclosure):

> "Buddy uses Android's Accessibility to see where the box you are typing in is, to read or fill that box when you
> ask, and to spot @buddy when Fix where I type is on. When "Use my phone for me" is on and you ask Buddy to do
> something, Buddy also reads the screen, takes screenshots, and taps, swipes and types in your apps for you, until the
> job is done or you stop it. It always asks before sending, paying, deleting or changing settings, and never types
> passwords or opens password apps. What it reads goes only to your AI, with your request, and nothing is kept."

`com.akshatgg.buddy.ui.common.Permissions` shows this text before it opens Android's Accessibility settings.

### 6.3 The Kotlin agent core (`agent/`), checked against the exported cases

| file | port of | checked by |
|---|---|---|
| `agent/Actions.kt` | `actions.js`: `parseStep`, `parseSteps`, `StepReader` (streamed), `describe`, limits | `agent-cases.json` `parseSteps`, `stepReader` |
| `agent/Grid.kt` | `grid.js` | `grid` |
| `agent/Limits.kt` | `limits.js`: `rankOf`, `limitsFor`, `warningFor`, `maxActionsOf` (ranks from `shared.json`) | `limits` |
| `agent/Safety.kt` | `safety.js` `riskOf` for android abilities only (element, typed, url, settings, password, pay rules; lists from `platform-rules.js` via `shared.json`) | `riskOf` |
| `agent/AgentPrompt.kt` | `formatScreen` v2 + the user text of `agentPrompt`; the system text comes whole from `shared.json` | `formatScreen`, `agentUser` |
| `agent/AgentLoop.kt` | `loop.js` version 2: batches, enders, stale / no change / done checks, asks, limits, pause, timings | `loop` (scripted jobs) |

The Kotlin agent ports only version 2: the phone has no version 1 users.

### 6.4 Brain, hands, runner

- **`ai/Router.kt`.**
  - `brainInfo(): BrainInfo(route, provider, model, label, rank, vision)` follows `ai.js` `brainInfo`, including the
    free route's `agentRank` / `agentVision` from `FreeSettings`, which adds those fields and `agentGrid`.
  - `agentStep(input: AgentInput, onText: ((String) -> Unit)?): String`. With an own key: `provider.complete` (or
    `stream`, A8) with `system = shared.agent.system[coords]`, `user = AgentPrompt.user(input)`, `image`, and
    `maxTokens = shared.agent.maxTokens`. On the free route: `CloudClient.agent(input)`.
  - Free-route refusals go through `afterRefusal` as today.
- **`cloud/CloudClient.kt` `agent(input)`:** `POST /api/ask` with `{action: 'agent', goal, log, lastOutput, note, step,
  maxSteps, jobId, platform: 'android', format: 2, coords, screen, image?, imageSize?, userName, facts}`. These are
  the same keys as the Mac's `agentInput`.
- **`agent/PhoneHands.kt`** implements the loop's hands:
  - `observe(screenshot)` → `agentTree` + `screenshot`, as the Mac observation.
  - `act` does Buddy's own risk check (as `mac-hands.act`) and runs:
    - `open_app` through `AppOpener`;
    - `open_url` through ACTION_VIEW (http, https, mailto, geo, tel, sms);
    - `open_settings` through `Settings.ACTION_*` (§6.5);
    - element acts through `agentAct`; `type` through `insertText`;
    - `click_at`, `swipe` and `zoom` through gestures and the shot map;
    - global actions through `global`;
    - then `settle` (the Mac's `SETTLE_AFTER` table; 4 s after open_app and open_url).
  - `canonical` = the action itself. `riskContext` adds `platform: 'android'`. `elementAt` uses frames. Password apps
    are refused (`isPasswordApp`).
- **`agent/PhoneAgent.kt`** (the runner, a port of the parts of `runner.js` that matter):
  - Checks the switch `AppSettings.agentOn` ("Use my phone for me", Settings, off by default) and asks the first-job
    question (`agentAgreed`).
  - Asks `brainInfo`: no route → its line; free and weak → the `freeWeak` line; a `warningFor` → a yes / no.
  - Runs `AgentLoop`. The bubble shows each step with **Stop**.
  - A risky step is asked in the bubble with **Yes / No**, and in a spoken job out loud too: `TalkBack` + `Ears.hear`
    with `YES_VERB`. With "only my voice" on, a spoken yes to a risky step does not count, as on the Mac.
  - `ask_user` and `handover` wait for typed or spoken words, as on the Mac.
  - Logs one timing line (Logcat, no content).
- **Stop:** the bubble's Stop, a tap on the head, the foreground notification's new **Stop** action, "Hey Buddy,
  stop" (`WakeListener` keeps listening during a job; `stopHeard`), and the screen turning off
  (`ACTION_SCREEN_OFF`, like the Mac's lock).
- **The chat:** `AskInput.canDo = true` when the switch is on. `PanelModel` `do` → `PhoneAgent.start(goal, spoken)`,
  and the panel steps aside (it hides; the head moves to the screen edge). With the switch off it says "Turn on Use
  my phone for me in Settings." instead of `ON_THE_MAC`. `HandsFree` requests take the same path.

### 6.5 Android settings pages

`wifi` → `ACTION_WIFI_SETTINGS`, `bluetooth` → `ACTION_BLUETOOTH_SETTINGS`, `sound` → `ACTION_SOUND_SETTINGS`,
`display` and `appearance` → `ACTION_DISPLAY_SETTINGS`, `notifications` → `ACTION_APP_NOTIFICATION_SETTINGS` for
Buddy, else `ACTION_SETTINGS`, `privacy` → `ACTION_PRIVACY_SETTINGS`, `battery` → `ACTION_BATTERY_SAVER_SETTINGS`,
`network` → `ACTION_WIRELESS_SETTINGS`, `location` → `ACTION_LOCATION_SOURCE_SETTINGS`, `apps` →
`ACTION_APPLICATION_SETTINGS`, `airplane` → `ACTION_AIRPLANE_MODE_SETTINGS`, `date` → `ACTION_DATE_SETTINGS`,
`language` → `ACTION_LOCALE_SETTINGS`, `storage` → `ACTION_INTERNAL_STORAGE_SETTINGS`, `general` →
`ACTION_SETTINGS`. The list goes to the prompt through `shared.json` `agent.settingsPages`.

### 6.6 Instant commands on Android

- **`ai/QuickParse.kt`** is a Kotlin port of `shared/quick-parse.js`, including `parseCommands`. `SITES`, the key
  names and `MULTI_SPLIT_RE` are read from `quick-cases.json` constants (copied into `shared.json` `quick`). It is
  checked against **every** case in `quick-cases.json`.
- **`apps/PhoneQuick.kt`** holds the executors (§4.2 Android column):
  - `open` → `AppOpener`; a site → ACTION_VIEW.
  - `search` → the URL (`searchUrl`), or for YouTube play, the first video found with OkHttp (2.5 s) as the Mac does.
  - `spotify` → `spotify:search:` when `com.spotify.music` is installed.
  - `volume`:
    - `adjustStreamVolume(STREAM_MUSIC, ADJUST_RAISE / LOWER, FLAG_SHOW_UI)`, repeated `max(1, round(0.12 × max))`
      times;
    - `set N` → `setStreamVolume(round(N / 100 × max))`;
    - `mute` / `unmute` → `ADJUST_MUTE` / `ADJUST_UNMUTE`.
  - `media` → `dispatchMediaKeyEvent` down + up with `KEYCODE_MEDIA_PAUSE` / `PLAY` / `NEXT` / `PREVIOUS`. Android has
    separate play and pause keys.
  - `ui` scroll and type → `PhoneHands`, with `riskOf`. `cmd+[` → `global(BACK)`.
  - `again` → the last scroll, volume or media (15 s).
- They run in `PanelModel.send` and `HandsFree.request` **before** the AI, with the same event lines as the Mac
  ("✅ Volume up"). Calls and WhatsApp messages keep going through the AI and their cards.

### 6.7 Voice on Android

- **`voice/VoiceEarly.kt`** is a port of `voice-early.js` (`EarlyGate`, `endOf`, `resolveWords`), checked against
  `early-cases.json`.
  - In `WakeListener.takeRequest` and `Ears.request`, every chunk's level feeds the gate. On `start`, Buddy sends the
    WAV of the `PcmKeeper` so far to `/api/transcribe` in parallel (at most 1 run). At the end, `resolveWords` picks
    the early words or the whole recording, as on the Mac.
  - `HandsFree.request` takes the words instead of a WAV.
- **Panel 🎤:**
  - It moves from `MediaRecorderRecorder` to `AudioRecordSource` + `SpeechEnd` (auto-end after 1.5 s of quiet,
    8 s of nothing, 55 s at most, since a 16 kHz WAV stays under the server's 2 MB) + `VoiceEarly`.
  - The level drives the existing bars.
  - **Tapping 🎤 while it listens ends it and sends the words** (`endOf('tap')`). The words go into the chat as a sent
    message, not into the box.

### 6.8 Streaming (own key)

Worth it for an own key: with batches the first step acts about 1 s sooner. `Provider.stream(apiKey, model, prompt,
maxTokens, onText): Output` comes next to `complete`:

- Anthropic: SSE `content_block_delta`.
- OpenAI-compatible: SSE `choices[0].delta.content`.
- Gemini: `streamGenerateContent?alt=sse`.

`AgentLoop` feeds `onText` into `StepReader` and starts acting on the first full line. A batch ender cancels the call.
The free route answers whole, as on the Mac. This is the last Android task (A8). Nothing waits on it.

### 6.9 What is the same as the Mac

The step protocol (version 2), the batch enders, every check, the risk rules (through `Safety.kt` and the cases), the
limits per rank, the Gemini grid, and never logging content.

### 6.10 The Play policy risk

Google Play allows AccessibilityService only for accessibility tools, with strict rules for anything else. Buddy is
installed from GitHub releases (`android-v<version>`), not Play. Two things follow:

- Android 13+ greys out a sideloaded app's Accessibility switch until "Allow restricted settings" is chosen in App
  info. Today's `LookService` already needs this, and the welcome steps already say so.
- Play Protect may warn about the APK. The release notes say how to go on.

If Buddy ever goes to Play, the agent must be a separate build without the widened service.

## 7. iPhone (web app, `web/public/app`)

### 7.1 Spoken words are sent

If the box was empty when 🎤 started, the words are **sent at once** (`chat.send`). If something was typed, the words
are added after it as today, and nothing is sent. `voice.js` remembers `boxWasEmpty` at start; `chat.js` gets
`sendWords(text)`.

### 7.2 Early writing down

- `voice.js` feeds each level into `VoiceEarly.createEarly` (synced from the Mac panel). On `start`, it calls
  `recorder.requestData()` and sends a Blob of **all chunks so far** (same `mimeType`) to `/api/transcribe`, at most
  one run. At the end, `resolveWords(early, full)`.
- **Risk:** Safari's `audio/mp4` is fragmented MP4. The chunks so far start with the init segment, so the partial file
  should decode, but this is not proven.
  - Any failure or empty early answer falls back to the whole recording (which `resolveWords` already does).
  - A flag `EARLY_ON_SAFARI` (default **on**) lets the owner turn it off after the by-hand check if Safari's partial
    blobs do not decode.

### 7.3 Spoken answers

- `speechSynthesis` is **unlocked on the first tap of 🎤**: inside the tap, `speak(new SpeechSynthesisUtterance(' '))`
  with volume 0. iOS lets a page speak later only after a speak inside a user gesture.
- Answers to **spoken** requests are said with `spokenLines(items)` (from `shared/voice-words.js`, synced). The voice
  is chosen by `voices.js` ranking: `en-IN` first, e.g. Rishi or Veena.
- Typed requests are not spoken. A new 🎤 tap stops the speaking.
- A Settings switch "Speak answers" is on by default.

### 7.4 Link hand-offs

Two sources:

1. **Instant**, from `parseCommands(text, [buddyName])` before the server call. Only these run: `open` of a site
   (`siteFor`), and `search` (google, youtube results, spotify web). Any other kind in the list → the whole request
   goes to the server, as today.
2. **From the AI's answer** (`chat-core.js answerItem`):

| reply | hand-off |
|---|---|
| `open` with a site (`siteFor(reply.app)`) | that site |
| `open` of an app | `ELSEWHERE.open`, as today |
| `message` | `https://wa.me/?text=<text>`, or `https://wa.me/<digits>?text=` when `to` is a phone number. Line: "Your message is ready in WhatsApp. Pick the chat there." |
| `call` with a phone number in `name` | `tel:<digits>` |
| `call` without a number | `ELSEWHERE.phoneCall` / `whatsAppCall`, as today |
| `do` | `ELSEWHERE.do`, as today |

The chat request adds `canOpen: true` and `canMessage: true` (the `shared/prompts.js` flags), so the AI answers with
those kinds.

**The gesture rule.** iOS opens another app or a new page only inside a tap.

- **Typed request with an instant hand-off:** the parse runs inside the send handler, and `window.open(url,
  '_blank')` is called in that same task. If it returns null (blocked), the link card stays.
- **Spoken request, or a hand-off from an AI answer** (both are async): a **link item** `{type: 'link', text, url,
  label}` appears with one big button ("Open YouTube", "Open WhatsApp", "Call 98765 43210"). The tap opens it. When
  answers are spoken, it also says "Tap to open YouTube."
- `tel:` and `wa.me` always go through the item, so the person sees the number or text first.

## 8. Testing

**Unit (node --test), shared and Windows Node:**

- The parser: every family in `quick-cases.js`, and `parseCommands` chains (2-4 parts, `open` continuation, a `ui`
  part sends the request to the AI).
- `SYSTEM_AGENT('mac', …)` snapshot unchanged in 4 forms; the Windows and Android prompts list only their abilities
  and their wording; the new actions parse; android abilities refuse `run`.
- Safety for Windows: the path view; installer extensions; PowerShell never, read-only and ask cases; `alt+f4`;
  `isPasswordApp` for exe names. Safety for Android: pay apps, settings never, password packages.
- `windows-hands` with a fake helper: roles, paths (`~`, `C:\`, UNC, rename relative), `run` (fake spawn, timeout →
  taskkill), `winCombo`, settings pages, the `elevated` and `secure_desktop` throws, the screenshot map and zoom,
  `insertText` results.
- `windows-apps`: `find` and `open`. `win-keys` → `createHoldDetector` start, release, spoil, lost.
- `quick.js` on win32 with a fake helper: volume, media, quit (protected), `openUrlIn`, `ui` through hands.
- The runner with `platform: 'windows'`: input `platform`, lines, abilities, `shield`.
- The sync files are up to date (`android-shared`, `web-app-sync`).
- iPhone: `chat-core` link items (each row of §7.4); `canOpen`/`canMessage` in the request; `voice` auto-send only
  when the box was empty; the `speak` chooser; `VoiceEarly` wiring with a fake recorder.

**CI (`.github/workflows/ci.yml`, job `windows-helper` on `windows-2022`):** build (as today), then
`node tools/helper-smoke-win.js`. It runs `bin/buddy-helper.exe` and checks:

- `ping` and `apps` (not empty);
- Notepad is started: `axTree` finds its Edit, `insertText "hello"` → verified, `axAct` focus, `keys ctrl+a`,
  `settle` → changed;
- `screenshotScreen` → a JPEG;
- `watchStop` on/off;
- `volume` read (skipped if there is no audio device);
- `quitApp` closes Notepad.

The owner cannot compile C# on the Mac, so this is the proof that the helper works.

**Android (gradle `testDebugUnitTest`):**

- `QuickParseTest` (quick-cases), `AgentActionsTest`, `AgentSafetyTest`, `AgentPromptTest`, `LimitsTest`, `GridTest`
  (agent-cases), `AgentLoopTest` (scripted jobs), `VoiceEarlyTest` (early-cases).
- `AgentNodesTest`: roles, stale compare and trimming, on a fake node interface.
- `PhoneQuickTest` (fake AudioManager / launcher); `RouterTest` agent routes; `ProvidersTest` streams (SSE in odd
  chunks).

**By hand: the owner, on each device, before release.**

| device | checks |
|---|---|
| Windows PC | Install the CI build. Jobs: "open notepad and type hello", "turn on dark mode", "make a folder Trip on my Desktop and a note in it called plan", "open YouTube and search lofi" (Edge and Chrome). Notepad run as administrator → the admin line. A UAC prompt → the job ends. Esc stops; touching the mouse pauses; "go on" continues. A screenshot never shows Buddy. Bitwarden → refused. Instant: volume up, volume 40, mute, pause, next, "open spotify", "open chrome and play kesariya" (opens in Chrome), scroll down, next tab, zoom in, go back, "press ctrl t", "type hello", click. Voice: "Hey Buddy" + a spoken job, talk back, only my voice, hold Right Ctrl |
| Android 11+ phone | Install the APK from GitHub. Allow restricted settings; turn the service on; read the new disclosure. "Use my phone for me" on. Jobs: "open YouTube and search lofi", "turn on dark mode", "open Settings and turn on Bluetooth" (asks or not, per the comfort rule). Stop by head tap, the notification, and "Hey Buddy stop". Touch the screen mid-job → paused. A screenshot has no head. GPay → every tap asks. Instant: volume up, volume 40, pause, next, "open whatsapp", "play kesariya on youtube", "google weather". Voice: wake + a request (early words), 🎤 auto-end, tap 🎤 sends |
| Android 8-10 phone (if one is at hand) | the MediaProjection dialog once per job, then the same as above |
| iPhone (Home Screen app) | Say "what's the time" → sent and spoken. Say "open youtube" → card → tap → YouTube. Type "play lofi on youtube" → opens at once. "message Priya I'm late" → WhatsApp with the text; pick the chat. "call 9876543210" → the call prompt. Early words: compare the time to the answer with `EARLY_ON_SAFARI` on and off |

**Targets:** the Windows fast agent matches the Mac's §15 target on the same three jobs. Android jobs finish in at
most 2 times the Mac's AI calls for the same job. No new wrong taps.

## 9. Files

**Shared**

| file | change |
|---|---|
| `shared/keys.js` (new) | `KEY_NAMES`, `KEY_MODIFIERS` (S1) |
| `shared/quick-parse.js` (new) | the parser (S1), `parseCommands` (S2) |
| `shared/quick-cases.js` (new) | cases (S1), chains (S2) |
| `src/main/quick.js` | parse half removed (S1); executor uses `parseCommands` (S2); win32 executors (W6) |
| `shared/agent/actions.js` | `ABILITIES`, new actions, enders, `describe` |
| `shared/agent/prompt.js` | abilities filter, `HOW_BY_PLATFORM`, platform pages |
| `shared/agent/loop.js` | `CHANGE_CHECKED`, `NEEDS_PICTURE` for `swipe` |
| `shared/agent/platform-rules.js` (new) | §4.4 lists, PowerShell rules |
| `shared/agent/safety.js` | `ctx.platform`, per-platform lists, Windows `commandRisk`, pay apps |
| `tools/agent-script.js` (new) | scripted-job runner for the loop cases |
| `tools/sync-android-shared.js` | `quick-cases.json` (S1), `agent` block, `agent-cases.json`, `early-cases.json` |
| `tools/sync-web-app.js` | `keys.js`, `quick-parse.js`, `voice-early.js`, `voice-words.js`, `voice-model.js`, `voices.js` |
| `web/shared/*` | re-synced (`tools/sync-web-shared.js`) |
| `test/*` | §8 shared tests |

**Windows**

| file | change |
|---|---|
| `src/native/windows/Program.cs` | routes for every new command; `settle` on a second worker |
| `src/native/windows/UiTree.cs` (new) | `axTree`, looks cache, stale check, `hitTest` |
| `src/native/windows/UiAct.cs` (new) | `axAct` |
| `src/native/windows/Input.cs` (new) | `click`, `drag`, `scroll`, `keys`, `insertText`, `typeText`, before-state |
| `src/native/windows/Shots.cs` (new) | `screenshotScreen`, `screenshotRegion` |
| `src/native/windows/Settle.cs` (new) | `settle` |
| `src/native/windows/StopWatch.cs` (new) | `watchStop` |
| `src/native/windows/KeyWatch.cs` (new) | `watchKeys` |
| `src/native/windows/SystemCmds.cs` (new) | `apps`, `openUrlIn`, `volume`, `media`, `quitApp` |
| `src/native/windows/Native.cs` | the P/Invokes these need |
| `src/main/agent/windows-hands.js` (new) | §5.4 |
| `src/main/windows-apps.js` (new) | the Start-menu app list |
| `src/main/win-keys.js` (new) | `mod` events → Mac-shaped flags |
| `src/main/main.js` | win32 hands, runner, eyes, talk back, wake, `shield` |
| `src/main/agent/runner.js` | `platform`, abilities, lines, `shield` |
| `src/main/actions.js` | `canOpen` and the elsewhere rule on win32 |
| `src/main/key-watch.js`, `src/main/modifier-tap.js` | hold on win32, `HOLD_KEYS_WIN` |
| `src/main/helper.js` | timeouts |
| `src/renderer/settings/*` | Windows rows (agent, hold keys, wake, only my voice) |
| `package.json`, `electron-builder.config.js` | `sherpa-onnx-win-x64` |
| `tools/helper-smoke-win.js` (new), `.github/workflows/ci.yml` | the CI smoke |

**Android** (`android/app/src/`)

| file | change |
|---|---|
| `main/res/xml/look_service.xml`, `main/res/values/strings.xml` | flags, events, disclosure |
| `main/.../bubble/LookService.kt` | §6.1 functions, took-over, KDoc |
| `main/.../agent/AgentNodes.kt` (new) | roles, snapshots, stale compare (pure) |
| `main/.../agent/{Actions,Grid,Limits,Safety,AgentPrompt,AgentLoop}.kt` (new) | §6.3 |
| `main/.../agent/PhoneHands.kt`, `agent/PhoneAgent.kt` (new) | §6.4 |
| `main/.../ai/Router.kt`, `cloud/CloudClient.kt`, `cloud/FreeSettings.kt` | `brainInfo`, `agentStep`, `agent()`, agent fields |
| `main/.../ai/Prompts.kt` | `AskInput.canDo` |
| `main/.../core/Shared.kt` | reads `agent` and `quick` from `shared.json` |
| `main/.../ui/panel/PanelModel.kt`, `voice/HandsFree.kt` | `do` → job; instant commands first; spoken words |
| `main/.../bubble/BubbleService.kt`, `BubbleBus.kt`, `SpeechBubble.kt` | Stop / Yes / No / Go on buttons, `hideForShot`, notification Stop |
| `main/.../store/AppSettings.kt`, `ui/settings/*` | `agentOn`, `agentAgreed`, the switch |
| `main/.../ai/QuickParse.kt`, `apps/PhoneQuick.kt` (new) | §6.6 |
| `main/.../voice/VoiceEarly.kt` (new), `WakeListener.kt`, `Ears.kt`, `MicButton.kt`, `Recorder.kt` | §6.7 |
| `main/.../ai/providers/*.kt` | `stream` (A8) |
| `test/...` + `test/resources/{agent,early,quick}-cases.json` | §8 |

**iPhone** (`web/public/app/`)

| file | change |
|---|---|
| `voice.js` | `boxWasEmpty`, early run, unlock speech |
| `chat.js` | `sendWords`, the link item and its button |
| `chat-core.js` | instant hand-offs, reply hand-offs, `canOpen`/`canMessage`, `link` items |
| `speak.js` (new) | `speechSynthesis`, voice choice, `spokenLines` |
| `settings.js` | "Speak answers" |
| `app.js` | wiring |
| `shared/` | re-synced (S3) |

## 10. Tasks per track

Each task can be tested on its own and lands as its own commit (or PR). "Needs" names the contract it builds against;
a builder may start once the contract is written here, using fakes, before the other task lands.

**Parallel work:**

- **Windows and Android share no files.** The W and A tracks run fully in parallel.
- **Android and iPhone both depend on the shared parser** (S1-S3).
- **Windows needs S4-S5** only for W5 and W6.
- Inside S: S4 (actions and prompt) and S5 (safety) are separate files and run in parallel. S6 comes after both.
- The C# tasks W1-W4 share only `Program.cs`. W1 adds every route with stubs that throw `HelperError("not_built",
  …)`, then W2-W4 fill their own files in parallel.

### Shared (S)

1. **S1 Parser move** (in progress on this branch). `shared/keys.js`, `quick-parse.js`, `quick-cases.js`; `quick.js`
   imports them; `quick-cases.json` export. *Gives:* the exports of §4.1. *Test:* every existing quick test green,
   and the cases.
2. **S2 `parseCommands`.** Move the chain parsing out of `quick.js tryText`; `quick.js` uses it; chain cases in
   `quick-cases.js` and `chains` in `quick-cases.json`. *Needs:* S1.
3. **S3 Web and phone exports.** `sync-web-app.js` copies the files of §4.5; `sync-android-shared.js` adds the `quick`
   constants to `shared.json`. *Needs:* S1. Then S2 again for chains.
4. **S4 Agent core for all platforms.** `ABILITIES`, the new actions, enders, `CHANGE_CHECKED`, `NEEDS_PICTURE`,
   `describe`, the prompt filter + `HOW_BY_PLATFORM` + page lists; the Mac snapshot test; `web/shared` re-synced.
   *Gives:* `ABILITIES.windows` / `ABILITIES.android`, `SYSTEM_AGENT(platform)`.
5. **S5 Safety per platform.** `platform-rules.js`, `ctx.platform`, Windows paths view, PowerShell `commandRisk`,
   Android lists, pay apps; tests. *Gives:* `riskOf(action, {platform})`.
6. **S6 Android agent exports.** The `shared.json` `agent` block, `agent-cases.json`, `tools/agent-script.js` + loop
   scenarios, `early-cases.json`. *Needs:* S4, S5.

### Windows (W)

1. **W1 C# tree and act.** Program routes (all new commands, stubs), `UiTree.cs` (`axTree`, looks cache, stale check,
   `hitTest`), `UiAct.cs` (`axAct`). CI compiles; the smoke covers `axTree`. *Gives:* §5.1 rows `axTree`, `axAct`,
   `hitTest`.
2. **W2 C# input.** `Input.cs`: `click`, `drag`, `scroll`, `keys`, `insertText`, `typeText`, before-state; `elevated`
   and `secure_desktop` checks. *Needs:* W1 routes.
3. **W3 C# eyes and settle.** `Shots.cs`, `Settle.cs` (own worker thread). *Needs:* W1 routes, W2's before-state type
   (agree on a `BeforeState` class in W1's stubs).
4. **W4 C# watchers and system.** `StopWatch.cs`, `KeyWatch.cs`, `SystemCmds.cs` (`apps`, `openUrlIn`, `volume`,
   `media`, `quitApp`); the full `tools/helper-smoke-win.js` in CI. *Needs:* W1 routes.
5. **W5 `windows-hands.js` and `windows-apps.js`.** Node, tested with a fake helper that answers §5.1 shapes.
   *Needs:* the §5.1 contract (not the C# code), S4 (`ABILITIES.windows`), S5 (`platform: 'windows'` rules).
6. **W6 Wiring.** `main.js`, `runner.js` (`platform`, lines, `shield`), `actions.js`, the `quick.js` win32 executors,
   `helper.js` timeouts, Settings agent row. *Needs:* W5, S2.
7. **W7 Voice.** Talk back and wake on win32, `sherpa-onnx-win-x64` (or hide only my voice), `win-keys.js`,
   `key-watch.js` hold on win32, `HOLD_KEYS_WIN`, Settings rows. *Needs:* the `watchKeys` contract (W4 for the real
   thing).
8. **W8 By hand** on the owner's PC (§8), after W1-W7.

### Android (A)

1. **A1 Kotlin core port.** `Actions.kt`, `Grid.kt`, `Limits.kt`, `Safety.kt`, `AgentPrompt.kt` + tests. *Needs:* S6
   for the case files; the code can start from the JS at once.
2. **A2 `AgentLoop.kt`** + `AgentLoopTest` against the scripted jobs. *Needs:* A1, S6.
3. **A3 LookService widened.** §6.1 functions, `AgentNodes.kt` (pure, tested), took-over, `look_service.xml`,
   disclosure strings and KDoc, `BubbleBus.hideForShot`. *Gives:* the §6.1 signatures. No dependency on A1/A2.
4. **A4 Brain and hands.** `Router.brainInfo` / `agentStep`, `CloudClient.agent`, `FreeSettings` fields,
   `PhoneHands.kt`, settings pages. *Needs:* A3 signatures, A1 (risk, prompt).
5. **A5 Runner and UI.** `PhoneAgent.kt`, the switch and consent, bubble buttons, notification Stop, wake "stop",
   screen-off stop, `PanelModel` `do`, `AskInput.canDo`, `HandsFree`. *Needs:* A2, A4.
6. **A6 Instant commands.** `QuickParse.kt` (quick-cases), `PhoneQuick.kt`, before the AI in `PanelModel` and
   `HandsFree`. *Needs:* S1-S3; the `ui` scroll/type rows need A4 (they can land as null until then).
7. **A7 Voice.** `VoiceEarly.kt` (early-cases), `WakeListener` / `Ears.request` early runs, panel 🎤 on
   `AudioRecordSource` + `SpeechEnd`, tap 🎤 sends. *Needs:* S6's `early-cases.json`. Otherwise independent of A1-A6.
8. **A8 Streaming.** `Provider.stream` for the three providers; `agentStep` with `onText`; `StepReader` feeding in
   `AgentLoop`. *Needs:* A2, A4.
9. **A9 By hand** on the owner's phone (§8).

### iPhone (I)

1. **I1 Send and speak.** Auto-send when the box was empty, `speak.js` (unlock on the first 🎤 tap, `spokenLines`,
   voice choice), "Speak answers" setting. *Needs:* S3 (`voice-words.js`, `voices.js` synced).
2. **I2 Early writing down.** `VoiceEarly` in `voice.js` with the chunks-so-far Blob, `EARLY_ON_SAFARI`. *Needs:* S3
   (`voice-early.js` synced).
3. **I3 Link hand-offs.** Instant (`parseCommands`) and reply hand-offs, `link` items, the gesture rule,
   `canOpen`/`canMessage`. *Needs:* S2, S3.
4. **I4 By hand** on the owner's iPhone (§8).

## 11. Risks and open points

| risk | what happens |
|---|---|
| Safari partial mp4 does not decode | the early run fails and the whole recording is used; `EARLY_ON_SAFARI` is turned off |
| Changed AccessibilityService capabilities after an update | Android may switch the service off. Buddy's existing "turn Buddy on" prompt shows; the by-hand check confirms |
| `sherpa-onnx-win-x64` does not package | "only my voice" is hidden on Windows; wake still works |
| UIA trees in Chromium/Electron apps are thin at first | `look` and the screenshot path; the done check catches false "done" |
| Took-over on Android is a guess from events | only clicks, long clicks and typed text count; the person can always say stop |
| `media` play/pause is a toggle on Windows | said here; the AI path is not used for it |
| An older server lists actions a device cannot do | the device refuses that step ("This device cannot do X") and the AI tries again |

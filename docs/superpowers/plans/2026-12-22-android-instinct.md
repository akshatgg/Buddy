# Ask Instinct on Android: implementation plan

**Goal.** On the Android app, "ask Instinct …" (and Instinct mode) sends the request to the person's Instinct chat, and Instinct's answers come back into Buddy's chat, spoken when the request was spoken, with Instinct's logo turning on the head while Instinct works. It should behave like the Mac (`instinct` branch: tasks 1-8) wherever Android allows.

**Architecture.** There is one process-wide `InstinctHub` in `AppGraph`.
- **Reading.** `BuddyNotifications` hands it the notifications of Instinct's conversation only. It reads them as `MessagingStyle`, de-duplicated, and keeps that notification's reply action in memory.
- **Sending.** `InstinctSender` tries three ways, in order:
  1. the held reply action (`RemoteInput`): nothing on screen moves;
  2. opening the chat with the text filled in (`smsto:` for the SMS app, `tg://resolve` for Telegram) and pressing Send through `LookService` (`InstinctChatScreen`, modelled on `WhatsAppScreen`);
  3. a plain line telling the person what to do.
- **Chat.** `PanelModel` (both the panel's and the hands-free chat's) routes the words with the Kotlin port of `shared/instinct-parse.js`. It shows a new `InstinctSaid` item, which never reaches `historyBefore`, and registers as the hub's listener. A chat opened later is seeded from the hub's recent lines.
- **Head.** `BubbleService` collects `hub.working` into a spinning badge on `HeadView`.

**Global constraints**
- Work on branch `android-instinct`, from `master` after `android-ears` and `instinct` are merged. Use its own worktree (e.g. `~/projects/buddy-android-instinct`). Never touch another session's worktree. Ask before changing a shared file other than the ones named here (`tools/sync-android-shared.js`, `test/android-shared.test.js`, the new `shared/instinct-cases.js`).
- Commit with exactly `git -c user.name="akshatgg" -c user.email="akshatg9636@gmail.com" commit -m "<type>(android): …"`. Use plain conventional messages, with no co-author or tool lines. Stage files by name.
- `npm test` and `cd android && ./gradlew :app:testDebugUnitTest` stay green after every task.
- After any change under `shared/`, run `npm run sync:web` and `npm run sync:android`, and commit the copies. `web/shared` and the Android JSON (`android/app/src/main/assets/shared.json` and `android/app/src/test/resources/*-cases.json`) must match `shared/`. `test/android-shared.test.js` fails otherwise.
- **No real sends.** Run nothing that sends a message: no `adb` run that presses Send in the real Instinct chat, and no `tools/try-instinct.js`. Never log message text. Logs are fixed lines only, as in `BuddyNotifications`.
- **Privacy.**
  - Only Instinct's conversation is read for this: the matcher runs before anything is kept.
  - Messages, reply actions and the conversation stay in memory.
  - The only things saved (local `AppSettings`, `allowBackup=false`) are `instinctApp`, `instinctTelegram` and `instinctMode`.
  - Nothing goes to Buddy's server, and Instinct items never go to the AI. Facts cannot be learned from them, because only AI replies add facts.
- **Regex portability.** On a phone, `java.util.regex` is ICU-based, so `\w`, `\b` and `\s` there differ from the JVM that runs the tests and from JavaScript. The ports must never use `\w`, `\b`, `\s` or `$`. Instead:
  - spell `[A-Za-z0-9_]` for `\w`;
  - use `JsText.SPACE_CLASS` for `\s`;
  - use explicit lookarounds for `\b` (as `MemoryRules.BOUNDARY` does);
  - use `\z` for JavaScript's `$`.
- Existing Android texts that promise what Buddy reads must stay true and alike: `look_service_description`, `look_service.xml`'s comment, the `LookService` KDoc, and the `BuddyNotifications` KDoc. Task 4 and Task 2 update them.

## Feasibility findings (read before building)

1. **The listener keeps text only.**
   - `BuddyNotifications.notifOf()` keeps a `Notif(key, app, title, text, at)`: `EXTRA_TEXT` (else `EXTRA_BIG_TEXT`) on one line, cut to 200 characters.
   - It does not keep the `Notification`, its actions or `PendingIntent`s, and it does not read `MessagingStyle`.
   - Instinct needs a second, separate path from the same `onNotificationPosted`, with full text, every message, and the reply action. `NotifStore` stays as it is: it serves "who messaged me?".
2. **Android versions.** `minSdk 26`, `targetSdk 36`, `compileSdk 37`. Everything used exists at 26, with these exceptions:
   - `Notification.Action.semanticAction` (`SEMANTIC_ACTION_REPLY`) needs 28. Below that, the reply is the action with a free-form `RemoteInput`.
   - `PendingIntent.isMutable()` needs 31. Below 31 every `PendingIntent` takes fill-ins. From 31, a reply action must be `FLAG_MUTABLE` to carry the text, so an immutable one is skipped, never sent empty.
   - `RemoteInput.setResultsSource` needs 28.
   - `ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS` needs 30, and `openSettingsFor("no_notifs")` already falls back.
   - From Android 13, Notification access is a "restricted setting" for a sideloaded app, like Accessibility. The existing `UnlockHelp` text applies to it too.
3. **A held reply action after its notification is gone.**
   - **What is known.** A `PendingIntent` stays sendable until its app cancels it, its app is updated or force-stopped, or the phone restarts. `send()` then throws `CanceledException`.
   - **The risk.** Whether the app still delivers it to the right conversation is up to each app. An app that reuses one request code with `FLAG_UPDATE_CURRENT` would point the held intent at another conversation. That means sending Instinct's text to a friend.
   - **The plan.** The held action is dropped in `onNotificationRemoved` for its key. It is used only while its notification is still posted, which is as safe as the person tapping Reply. Otherwise the sender falls back to opening the chat.
   - **Expected loop.** Each Instinct answer posts a fresh notification with a fresh action. After the first exchange the fast path is the usual one, until the person swipes or opens Instinct's notification.
4. **No notification while the chat is on screen.** Google Messages and Telegram do not post one for the conversation the person is looking at.
   - After the open-the-chat path presses Send, Buddy presses Home (`GLOBAL_ACTION_HOME`) so the answer arrives as a notification.
   - If the person keeps the Instinct chat open themselves, Buddy cannot read the answer. RCS messages are not in Android's SMS provider, and Telegram and Signal have no readable store. This is stated in Settings.
   - A muted conversation, or Messages' notifications turned off, also means nothing to read.
5. **Opening the chat with text.**
   - The SMS app: `ACTION_SENDTO smsto:+16283048827` with `sms_body`, sent to the default SMS app's package (`Telephony.Sms.getDefaultSmsPackage`).
   - Telegram documents `tg://resolve?domain=<username>&text=<draft>` ("UTF-8 text to pre-enter into the text input bar, if the user can write in the chat"; core.telegram.org/api/links). It prepends a space to a text that starts with "@", and the box comparison trims that space.
   - Signal and Instinct's own app have no "chat with text" link. They work only through the reply action, else the line.
   - **Cost.** Auto-pressing Send in the SMS app could send a paid international SMS (a US number) if the phone falls back from RCS. Auto-press happens only after the person picks the app in Settings → Instinct; before that the chat opens filled in and they press Send.
6. **Only a real phone can check** (none is connected). Each item is marked **[device]** in the tasks:
   - the title or number Instinct's chat shows in each app's notification;
   - whether those notifications carry a (mutable) reply action, and what the app does to its notification after a reply;
   - each app's view ids and Send descriptions;
   - whether a notification comes while Buddy's panel covers the chat;
   - whether `MessagingStyle` timestamps stay the same when the app re-posts;
   - RCS versus SMS to the US number;
   - how the badge looks.
   Confirm ids with `adb shell uiautomator dump` on an open chat, typing nothing, sending nothing.

## File structure

| Path (repo-relative) | New / changed | What |
|---|---|---|
| `shared/instinct-cases.js` | new | The words the ports are checked on: parse texts with names, mode texts, under-way texts and spoken texts. Inputs only; the answers are computed by the JS. |
| `tools/sync-android-shared.js` | changed | `INSTINCT_TO` and `buildInstinctCases()` write `android/app/src/test/resources/instinct-cases.json`. |
| `test/android-shared.test.js` | changed | That file is up to date, and its answers are what the JS answers. |
| `android/app/src/test/resources/instinct-cases.json` | new (generated) | |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctParse.kt` | new | Port of `parseInstinct` / `parseInstinctMode` / `capitalize`. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctWords.kt` | new | `looksUnderWay`, `spokenReply`, `FILE_LINE`, and every line Buddy shows or says about Instinct. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctMatch.kt` | new | Which notification and which chat title is Instinct's. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctInbox.kt` | new | `InstinctPost`, `PostMessage`, and the de-duplication. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctNotifications.kt` | new | Android adapter: `StatusBarNotification` → `InstinctPost` and `ReplyHandle` (`MessagingStyle`, reply capture and send). |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctSender.kt` | new | The three ways in order; `InstinctApps`, `InstinctScreen`, `InstinctSent`. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctChatScreen.kt` | new | The chat reader and Send-button finder, generic over the node. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctHub.kt` | new | Watch, working, conversation, listener routing, held reply. |
| `android/app/src/main/java/com/akshatgg/buddy/instinct/AndroidInstinct.kt` | new | `PhoneInstinctApps` (intents) and `ServiceInstinctScreen` (through `LookService`). |
| `android/app/src/main/java/com/akshatgg/buddy/bubble/InstinctBadgeView.kt` | new | The round logo that turns. |
| `android/app/src/main/res/drawable-nodpi/instinct_logo.png` | new | Copy of `src/renderer/common/instinct-logo.png` (64×64). |
| `android/app/src/main/java/com/akshatgg/buddy/notify/BuddyNotifications.kt` | changed | Also feeds the hub; KDoc. |
| `android/app/src/main/java/com/akshatgg/buddy/bubble/LookService.kt` | changed | `instinctChat`, `pressInstinctSend`, `leaveApp`; KDoc. |
| `android/app/src/main/res/xml/look_service.xml`, `android/app/src/main/res/values/strings.xml` | changed | The description says it presses Send in the Instinct chat (no capability change). |
| `android/app/src/main/AndroidManifest.xml` | changed | `<queries>` for the SMS `SENDTO` intent, `tg:` and the messaging packages. |
| `android/app/src/main/java/com/akshatgg/buddy/store/AppSettings.kt` | changed | `instinctMode`, `instinctApp`, `instinctTelegram`. |
| `android/app/src/main/java/com/akshatgg/buddy/AppGraph.kt` | changed | `val instinct: InstinctHub`; hands-free `PanelModel` gets `instinct` and `names`. |
| `android/app/src/main/java/com/akshatgg/buddy/ui/panel/PanelModel.kt` | changed | Route, `InstinctSaid`, `askInstinct`, listener, mode words, seeding. |
| `android/app/src/main/java/com/akshatgg/buddy/ui/panel/PanelScreen.kt` | changed | Draws `InstinctSaid`; the header's Instinct button; placeholder; " · Instinct". |
| `android/app/src/main/java/com/akshatgg/buddy/ui/panel/ChatHost.kt` | changed | Passes `instinct` and `names`; detaches on clear. |
| `android/app/src/main/java/com/akshatgg/buddy/ui/panel/SheetActions.kt` | changed | Code `instinct_setup` → Settings section `instinct`. |
| `android/app/src/main/java/com/akshatgg/buddy/ui/settings/SettingsModel.kt`, `SettingsScreen.kt` | changed | The "Instinct" section. |
| `android/app/src/main/java/com/akshatgg/buddy/ui/common/Permissions.kt` | changed | `Context.openNotificationAccess()` and `notificationAccessOn()`, shared with `SheetActions`. |
| `android/app/src/main/java/com/akshatgg/buddy/bubble/HeadView.kt`, `BubbleService.kt` | changed | `var instinct: Boolean`, collected from `hub.working`. |
| Tests under `android/app/src/test/java/com/akshatgg/buddy/instinct/` | new | `InstinctParseTest`, `InstinctWordsTest`, `InstinctMatchTest`, `InstinctInboxTest`, `ReplyPickTest`, `InstinctSenderTest`, `InstinctChatScreenTest`, `InstinctHubTest`. |
| `android/app/src/test/java/com/akshatgg/buddy/ui/panel/PanelInstinctTest.kt`, `…/ui/settings/SettingsInstinctTest.kt`, `…/bubble/InstinctBadgeTest.kt`, `…/store/AppSettingsTest.kt` | new / changed | |

Order: 1, then 2, 3 and 4 (independent of each other), then 5, 6, 7, 8.

---

## Task 1: The words (shared cases and the Kotlin parser)

**Files**
- `shared/instinct-cases.js` (new): exports
  - `PARSE` as `[{ text, names }]`. Every row of `test/instinct-parse.test.js`'s YES and NO lists, the name rows, the polite rows, and edge rows: 2000/2001 characters, `null`, `"  "`, `"ask instinct\n"`, and `"Ask Instinct to book a table$"`. Do not edit the Mac test file.
  - `MODE` as `[{ text, names }]`. Task 8's on/off words and its near misses ("what is instinct mode", "instinct mode is cool"), with and without "Hey Buddy," in front.
  - `UNDER_WAY` as `[text]`: Task 7's table plus 10 more.
  - `SPOKEN` as `[text]`: links in brackets, quotes and sentence ends; `*`/`` ` ``; 399/400/401 and 1200 characters; no sentence end.
- `tools/sync-android-shared.js`: `INSTINCT_TO` and `buildInstinctCases()`. It requires `../shared/instinct-parse` and `../src/main/instinct-messages` (pure; no requires), and gives:
  `{ note, maxLength: 2000, parse: [{ text, names, expected: parseInstinct(text, names) }], mode: [{ text, names, expected }], underWay: [{ text, expected: looksUnderWay(text) }], spoken: [{ text, expected: spokenReply(text) }] }`.
  Add it to `main()`'s list and to `module.exports`.
- `test/android-shared.test.js`:
  - "instinct-cases.json is up to date";
  - "the instinct cases are what shared/instinct-parse.js answers": re-run each case;
  - `PARSE.length >= 60`.
- `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctParse.kt`, `InstinctWords.kt`.
- `android/app/src/test/java/com/akshatgg/buddy/instinct/InstinctParseTest.kt`, `InstinctWordsTest.kt`.

**Produced**
```kotlin
package com.akshatgg.buddy.instinct

enum class InstinctMode { ON, OFF }

object InstinctParse {
    const val MAX_LENGTH = 2000
    /** The request in the person's own words (capital first letter, outer quotes gone; "" for a bare "ask Instinct"), or null when Instinct is not who is asked. */
    fun parse(text: String?, names: List<String> = emptyList()): String?
    fun mode(text: String?, names: List<String> = emptyList()): InstinctMode?
    /** JavaScript's capitalize: s[0].toUpperCase() + the rest. */
    fun capitalize(text: String): String
    /** "hey Buddy," or the buddy's own name in front, gone (withoutName). */
    internal fun withoutName(text: String, names: List<String>): String
}

object InstinctWords {
    const val SPOKEN_MAX = 400
    fun looksUnderWay(text: String?): Boolean
    fun spokenReply(text: String?): String
    fun fileLine(app: String): String               // "Sent a picture or a file. It's in $app."
    // lines (exact strings, see Task 6): WHAT, CONFIRM, SENT, NOT_SURE, READING_OFF, READY_THERE(app), SET_UP, …
}
```

**Behaviour**
- This is a straight port of `shared/instinct-parse.js` as merged. If `parseInstinctMode` is not in it yet (Task 8 on the Mac), stop and ask; do not invent the words.
- `LEAD`, `CALLED`, `HINGLISH_LEAD` and `HINGLISH_TAIL` are built from the same strings, following the regex rules in Global constraints:
  - `SEP = "[${JsText.SPACE_CLASS},!?:;.-]+"`;
  - JavaScript `(?=\s|$)` becomes `(?=[SPACE_CLASS]|\z)`;
  - `(?![\w'’])` becomes `(?![A-Za-z0-9_'’])`;
  - flags are `IGNORE_CASE` only (the words are ASCII).
- `withoutName`:
  - the names list is distinct and trimmed, without blanks, with "buddy" added, and sorted longest first (stable);
  - the pattern is `Regex.escape(name)`, compiled with `CASE_INSENSITIVE or UNICODE_CASE`, so "Zoë" matches the way JavaScript's `i` would.
- `tidy` uses `^["'“”]+([\s\S]*?)["'“”]+\z` with `jsTrim` (`ai/ChatPrompt.kt`) for JavaScript's `trim()`.
- `parse` returns `null` for null text or `text.length > 2000`; the length counts UTF-16 code units, as JavaScript does.
- `spokenReply` ports `URL_RE`, `linkWord` (bracket balance), and the 400 cut at ". ", "? " or "! " after 100 characters, else at a space with "…", then " The rest is in the chat.". Its `\s+` becomes the JavaScript space class.

**Tests**
- `InstinctParseTest.everyParseCaseIsAnsweredAsTheJavaScriptAnswersIt` reads `src/test/resources/instinct-cases.json` (as `QuickParseTest` does). It collects every mismatch and asserts the list is empty. `expected: null` means `null`, `{kind:'instinct', text}` means `text`.
- `InstinctParseTest.everyModeCaseIsAnsweredAsTheJavaScriptAnswersIt`.
- `InstinctParseTest.aLineBreakAtTheEndIsNotTheEndOfInput` covers `"ask instinct.\n"` and a case where `\z` matters.
- `InstinctParseTest.aNonAsciiNameIsStrippedWhateverItsCase` checks `parse("ZOË, ask instinct to x", listOf("Zoë")) == "X"`.
- `InstinctWordsTest.underWayCasesMatchTheJavaScript` and `spokenCasesMatchTheJavaScript`.

**Commits:**
- `test(instinct): the instinct words as cases the phone's port is checked against` (JS side and generated JSON)
- `feat(android): ask Instinct words, ported and checked against the shared cases`

---

## Task 2: Reading Instinct's notifications

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctMatch.kt`, `InstinctInbox.kt`, `InstinctNotifications.kt` (new).
- `android/app/src/main/java/com/akshatgg/buddy/notify/BuddyNotifications.kt` (changed).
- Tests: `android/app/src/test/java/com/akshatgg/buddy/instinct/InstinctMatchTest.kt`, `InstinctInboxTest.kt`, `ReplyPickTest.kt`.

**Produced**
```kotlin
/** One message in a notification: its words, when its app says it was sent, and whether the person sent it. */
data class PostMessage(val text: String, val at: Long, val mine: Boolean)

/** A messaging notification, read: its key, app, app's label, conversation title, group or not, the senders' uris, its messages (oldest first). */
data class InstinctPost(
    val key: String, val pkg: String, val label: String, val title: String, val group: Boolean,
    val people: List<String>, val messages: List<PostMessage>,
)

/** The way to answer in Instinct's chat from its notification (kept in memory only; never written down). */
interface ReplyHandle {
    val key: String          // the notification it came from
    val app: String          // its package
    /** Sends `text` as the person's reply. False when its app took it back (cancelled) or Android refused it. */
    fun send(text: String): Boolean
}

/** What a reply action offers, as ReplyPick sees it. */
data class ReplyOption(val freeForm: Boolean, val semanticReply: Boolean, val mutable: Boolean)

object ReplyPick {
    /** The index of the reply to use: a free-form, mutable one, the one marked "reply" first; else null. */
    fun pick(options: List<ReplyOption>): Int?
}

const val INSTINCT_NUMBER = "+16283048827"

object InstinctMatch {
    /** The messaging apps whose notifications may be Instinct's chat (the default SMS app is added at run time). */
    val APPS: Set<String> = setOf(
        "com.google.android.apps.messaging", "com.samsung.android.messaging",
        "org.telegram.messenger", "org.telegram.messenger.web", "org.thoughtcrime.securesms",
    )
    fun isNumber(text: String): Boolean        // its digits are 6283048827 or 16283048827
    fun isName(text: String, telegramName: String? = null): Boolean
    fun isInstinct(post: InstinctPost, apps: Set<String>, telegramName: String? = null): Boolean
}

class InstinctInbox(maxSeen: Int = 300) {
    /** The messages of `post` not taken before, in its order; all of them are remembered as taken, and given back only when `give` and not older than `since`. */
    fun take(post: InstinctPost, give: Boolean, since: Long): List<PostMessage>
    fun clear()
}

/** Android's side (not unit-tested on the JVM: Notification extras are Android's). */
internal fun postOf(sbn: StatusBarNotification, label: String): InstinctPost?
internal fun replyOf(context: Context, sbn: StatusBarNotification): ReplyHandle?
```

**Consumed:** `InstinctHub.posted(post: InstinctPost, reply: ReplyHandle?)`, `InstinctHub.removed(key: String)`, `InstinctHub.connected(posts: List<Pair<InstinctPost, ReplyHandle?>>)`, `InstinctHub.disconnected()` (Task 5).

**Behaviour**
- `isName`:
  - the title is trimmed, and trailing marks are dropped: emoji, "✓", "✔", "☑" and `[^A-Za-z0-9]` at the ends;
  - it then equals "instinct" (any case), or `telegramName` (any case), or `isNumber(title)`;
  - "Instinct Gym", "My instinct" and a group are not Instinct's.
- `isInstinct`:
  - never a group (`MessagingStyle.isGroupConversation`), never Buddy's own, never a summary;
  - true when the label is "Instinct" (Instinct's own app, any package; **[device]** find its package and add it to `<queries>`);
  - else, when the app is in `apps`: true when `isName(title)` or any `people` uri is `tel:` plus a number with `isNumber`.
- `InstinctInbox`:
  - a message is taken once, identified by what it is (`pkg`, `at`, `mine`, text), never by the notification that carried it. A messaging app re-posts the whole recent conversation for each new message, and re-posts unchanged when a reply is added or a sound is turned off.
  - Only the newest `maxSeen` ids are remembered.
  - The hub passes `give = watching` and `since = watch start - 60 s`. That is phone-against-server clock slack, so history in the first notification after start is never "new".
  - **[device]** Check that `at` stays the same across re-posts in Google Messages, Telegram and Signal. If an app re-stamps on re-post, add a guard: the same text from the same package within 2 minutes is skipped.
- `BuddyNotifications`:
  - `keep(sbn)` also calls `instinctOf(sbn)`. It is wrapped in its own `try`, so a bad parcel is logged as a fixed line only and never stops `NotifStore`.
  - `onNotificationRemoved` calls `hub.removed(key)`.
  - `onListenerConnected` passes every active one to `hub.connected(…)`, which marks their messages as taken without giving them, and holds the newest reply.
  - `onListenerDisconnected` calls `hub.disconnected()`, which drops the reply.
  - The matcher runs before anything else is read beyond the title and package, so no other chat's messages are kept.
- KDoc of `BuddyNotifications`: "Instinct's conversation only (instinct/InstinctMatch.kt) is also handed to InstinctHub: its messages while a request is out, and its reply action, in memory."

**Full code: reading a post and capturing the reply** (`InstinctNotifications.kt`)
```kotlin
package com.akshatgg.buddy.instinct

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.service.notification.StatusBarNotification
import androidx.core.app.NotificationCompat

/**
 * A notification as InstinctMatch and InstinctInbox read it. MessagingStyle (Google Messages, Telegram, Signal): every
 * message in it, oldest first, with who sent it. A message with no sender, or the style's own user, is the person's
 * (their reply from the notification, or one Buddy sent through it). Else one message, the notification's text.
 */
internal fun postOf(sbn: StatusBarNotification, label: String): InstinctPost? {
    val n = sbn.notification ?: return null
    if (n.flags and Notification.FLAG_GROUP_SUMMARY != 0) return null
    val extras = n.extras ?: return null
    val style = NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(n)
    val title = (style?.conversationTitle
        ?: extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)
        ?: extras.getCharSequence(Notification.EXTRA_TITLE))?.toString().orEmpty()
    if (style == null) {
        val text = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        if (text.isBlank()) return null
        val at = if (n.`when` > 0) n.`when` else sbn.postTime
        return InstinctPost(sbn.key, sbn.packageName, label, title, group = false, people = emptyList(), messages = listOf(PostMessage(text, at, mine = false)))
    }
    val me = style.user
    val messages = style.messages.mapNotNull { m ->
        val from = m.person
        val mine = from == null || (from.key != null && from.key == me.key) || (from.key == null && from.name?.toString() == me.name?.toString())
        val words = m.text?.toString().orEmpty().ifBlank { if (m.dataUri != null) InstinctWords.fileLine(label) else "" }
        if (words.isBlank()) null else PostMessage(words, m.timestamp, mine)
    }
    val people = style.messages.mapNotNull { it.person?.uri }.distinct()
    return InstinctPost(sbn.key, sbn.packageName, label, title, style.isGroupConversation, people, messages)
}

/** The reply actions of a notification: its own, then the watch's (some apps put the reply only there). */
private fun actionsOf(n: Notification): List<Notification.Action> =
    n.actions.orEmpty().toList() + Notification.WearableExtender(n).actions.orEmpty()

private fun optionOf(a: Notification.Action) = ReplyOption(
    freeForm = a.remoteInputs?.any { it.allowFreeFormInput } == true,
    semanticReply = Build.VERSION.SDK_INT >= 28 && a.semanticAction == Notification.Action.SEMANTIC_ACTION_REPLY,
    // From Android 12 a reply's PendingIntent must be mutable to carry the words; an immutable one would send nothing.
    mutable = Build.VERSION.SDK_INT < 31 || a.actionIntent?.isMutable == true,
)

/** Instinct's reply action in `sbn`, ready to send through, or null when it has none Buddy can use. */
internal fun replyOf(context: Context, sbn: StatusBarNotification): ReplyHandle? {
    val n = sbn.notification ?: return null
    val actions = actionsOf(n).filter { it.actionIntent != null }
    val at = ReplyPick.pick(actions.map(::optionOf)) ?: return null
    return NotificationReply(sbn.key, sbn.packageName, actions[at], context.applicationContext)
}

private class NotificationReply(
    override val key: String,
    override val app: String,
    private val action: Notification.Action,
    private val context: Context,
) : ReplyHandle {
    override fun send(text: String): Boolean {
        val inputs = action.remoteInputs ?: return false
        val words = Bundle()
        for (input in inputs) if (input.allowFreeFormInput) words.putCharSequence(input.resultKey, text)
        val fill = Intent().addFlags(Intent.FLAG_RECEIVER_FOREGROUND) // a reply is a broadcast: it goes at once
        RemoteInput.addResultsToIntent(inputs, fill, words)
        if (Build.VERSION.SDK_INT >= 28) RemoteInput.setResultsSource(fill, RemoteInput.SOURCE_FREE_FORM_INPUT)
        return try {
            action.actionIntent.send(context, 0, fill)
            true
        } catch (e: PendingIntent.CanceledException) {
            false // its app took it back: the next way is tried
        }
    }
}
```
`ReplyPick.pick`:
```kotlin
fun pick(options: List<ReplyOption>): Int? {
    val usable = options.indices.filter { options[it].freeForm && options[it].mutable }
    return usable.firstOrNull { options[it].semanticReply } ?: usable.firstOrNull()
}
```

**Full code: de-duplication** (`InstinctInbox.kt`)
```kotlin
class InstinctInbox(private val maxSeen: Int = 300) {
    private val seen = LinkedHashSet<String>()

    @Synchronized
    fun take(post: InstinctPost, give: Boolean, since: Long): List<PostMessage> {
        val out = ArrayList<PostMessage>()
        for (m in post.messages) { // the app's own order: oldest first
            if (!seen.add(idOf(post.pkg, m))) continue
            if (give && m.at >= since) out += m
        }
        val over = seen.size - maxSeen
        if (over > 0) seen.iterator().let { repeat(over) { _ -> it.next(); it.remove() } }
        return out
    }

    @Synchronized fun clear() = seen.clear()

    companion object {
        /** A message by what it is, wherever it was carried: its app, its time, who sent it, its words. */
        internal fun idOf(pkg: String, m: PostMessage) = "$pkg\u0000${m.at}\u0000${if (m.mine) 1 else 0}\u0000${m.text}"
    }
}
```

**Tests**
- `InstinctMatchTest`:
  - `theNameInstinctInAnyCaseWithAMarkIsInstinct` ("Instinct", "INSTINCT", "Instinct ✓");
  - `theNumberInAnyFormatIsInstinct` ("+1 (628) 304-8827", "628-304-8827", "16283048827");
  - `otherNamesAndNumbersAreNot` ("Instinct Gym", "my instinct", "+16283048828");
  - `aGroupIsNeverInstinct`;
  - `anAppOutsideTheListIsNotEvenIfNamedInstinct` (WhatsApp contact "Instinct");
  - `theDefaultSmsAppCounts`;
  - `instinctsOwnAppCountsByItsLabel`;
  - `aTelUriOfTheNumberCounts`;
  - `theSavedTelegramNameCounts`.
- `InstinctInboxTest`:
  - `aRepostedConversationGivesOnlyTheNewMessage` (3 messages, then the same 3 plus 1: gives the 1);
  - `anUnchangedRepostGivesNothing`;
  - `theSameWordsAtAnotherTimeAreANewMessage`;
  - `messagesSeenWhileNotWatchingAreNeverGivenLater`;
  - `historyOlderThanSinceIsTakenNotGiven`;
  - `thePersonsOwnMessageIsGivenAsMine`;
  - `theOldestIdsAreForgottenPastMaxSeen` (`maxSeen = 3`);
  - `theSameTextFromTwoAppsIsTwoMessages`.
- `ReplyPickTest`:
  - `theMarkedReplyWinsOverAnotherFreeFormOne`;
  - `anImmutableReplyIsNeverPicked`;
  - `choicesOnlyIsNotAReply` (`freeForm = false`);
  - `noActionsNoReply`.
- **[device]** What the notification shows for Instinct in each app (title or number, group flag, person uri); whether `style.messages` holds the full text of a long answer; and that `replyOf` finds a mutable reply in Google Messages, Telegram and Signal.

**Commit:** `feat(android): read Instinct's answers from its chat's notifications, each message once`

---

## Task 3: Sending, in order (reply action, then open the chat, then say how)

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctSender.kt` and `AndroidInstinct.kt` (`PhoneInstinctApps`).
- `android/app/src/main/AndroidManifest.xml`.
- `android/app/src/test/java/com/akshatgg/buddy/instinct/InstinctSenderTest.kt`.

**Produced**
```kotlin
/** Which app the person reaches Instinct in (Settings → Instinct): saved as its id; "" until they pick. */
enum class InstinctApp(val id: String, val label: String) {
    MESSAGES("messages", "Messages"), TELEGRAM("telegram", "Telegram"), SIGNAL("signal", "Signal"), APP("app", "Instinct");
    companion object { fun of(id: String?): InstinctApp? = entries.firstOrNull { it.id == id } }
}

/** What Settings says: the app (null: not picked yet, Messages is tried), and Instinct's Telegram username. */
data class InstinctChoice(val app: InstinctApp?, val telegram: String)

sealed interface InstinctSent {
    /** Sent. `quiet`: through Instinct's notification, nothing on screen moved. */
    data class Done(val quiet: Boolean) : InstinctSent
    /** Send was (maybe) pressed and Buddy cannot tell whether it went: never a second send. */
    data object Unsure : InstinctSent
    /** In Instinct's chat with the text in the box, for the person to send. */
    data class Ready(val line: String, val code: String?) : InstinctSent
    data class Failed(val line: String, val code: String?) : InstinctSent
}

interface InstinctApps {
    fun defaultSms(): String?
    fun telegram(): String?                      // the Telegram app installed ("org.telegram.messenger", else ".web"), or null
    fun openSms(pkg: String, text: String)       // throws ActivityNotFoundException
    fun openTelegram(pkg: String, username: String, text: String)
}

interface InstinctScreen {
    fun on(): Boolean
    suspend fun chat(app: String): InstinctChat?
    suspend fun pressSend(app: String, text: String): Boolean
    /** Home, so Instinct's answer comes as a notification (no app notifies about the chat on screen). */
    suspend fun leave()
}

fun interface InstinctSending {
    suspend fun send(text: String, reply: ReplyHandle?, aside: suspend () -> Unit): InstinctSent
}

class InstinctSender(
    private val apps: InstinctApps,
    private val screen: InstinctScreen,
    private val choice: () -> InstinctChoice,
    private val wait: suspend (Long) -> Unit = { delay(it) },
) : InstinctSending

/** "@instinct", "t.me/instinct", " Instinct_Bot " → "Instinct_Bot"; null when it is not a Telegram username (5-32 of A-Z, a-z, 0-9, _). */
fun telegramUsername(input: String): String?
```

**Behaviour** (`send`)
1. **Reply action.** With a `reply`, call `reply.send(text)` (on `Dispatchers.IO`).
   - `true` gives `Done(quiet = true)`.
   - `false` (cancelled) goes on to 2. The hub drops that handle.
2. **Open the chat.** Pick the target:
   - `TELEGRAM` with a valid username and `apps.telegram()` installed: `openTelegram`.
   - `MESSAGES` or not picked: `apps.defaultSms()`, then `openSms`.
   - `SIGNAL` and `APP` have no link: go to 3.
   - A missing app gives `Failed("Telegram isn't on this phone.", "instinct_setup")`, or `Failed("I can't find your messages app.", "instinct_setup")`.
   - `aside()` is called first: the panel steps out of the way.
   - With `!screen.on()`: `Ready("It's ready in <label>. Turn on Buddy in Accessibility so I can press Send for you.", "no_accessibility")`.
   - With `choice().app == null`, nothing is pressed: `Ready("It's ready in Messages: press Send. Pick Instinct's app in Settings → Instinct, and I'll send for you next time.", "instinct_setup")`. This avoids a paid SMS the person did not choose.
   - Else, as in `Messenger.send`:
     - wait up to 8 s, in 250 ms steps, for `chat(pkg)?.readyFor(text)`, never looking at once;
     - then `pressSend`. A throw gives `Unsure`; `false` gives `Ready("I couldn't press Send. It's ready in <label>: press Send yourself.", null)`;
     - then confirm within 1.5 s that the box let go of the text (`Done(quiet = false)`). Still holding it gives `Ready("I pressed Send, but it didn't go. Check <label>.", null)`; no read gives `Unsure`;
     - after `Done` or `Unsure`, call `screen.leave()`.
   - The timeout lines are "<label> didn't open Instinct's chat, so I didn't send it.", "That opened another chat, so I didn't send it." (box ok, title not Instinct's), and "<label> didn't put the message in, so I didn't send it.".
3. **Say how.**
   - Signal or Instinct's app: `Failed("Open your Instinct chat in <label> and send it one message. Once it answers, I can send through its notification.", "instinct_setup")`.
   - Telegram without a username: `Failed("Add Instinct's Telegram username in Settings → Instinct.", "instinct_setup")`.
- `PhoneInstinctApps`:
  - `openSms`: `Intent(ACTION_SENDTO, Uri.fromParts("smsto", INSTINCT_NUMBER, null)).putExtra("sms_body", text).setPackage(pkg).addFlags(FLAG_ACTIVITY_NEW_TASK)`.
  - `openTelegram`: `Uri.Builder().scheme("tg").authority("resolve").appendQueryParameter("domain", username).appendQueryParameter("text", text)`, with `setPackage(pkg)` (spaces become `%20`).
  - `defaultSms` is `Telephony.Sms.getDefaultSmsPackage(context)`.
- Manifest `<queries>` adds:
  - `<intent><action android:name="android.intent.action.SENDTO"/><data android:scheme="smsto"/></intent>` and `<intent><action android:name="android.intent.action.VIEW"/><data android:scheme="tg"/></intent>`;
  - `<package>` for `org.telegram.messenger`, `org.telegram.messenger.web`, `org.thoughtcrime.securesms`, `com.google.android.apps.messaging` and `com.samsung.android.messaging`;
  - each with a comment saying why. No new permission.
- Rejected: `SmsManager.sendTextMessage`. It needs SEND_SMS (a restricted permission), is plain SMS only (no RCS), may be charged internationally, and does not reach Telegram.

**Tests** (`InstinctSenderTest`, fakes for apps, screen and reply; `wait` advances a fake clock)
- `aHeldReplySendsQuietlyAndOpensNothing`.
- `aCancelledReplyFallsBackToOpeningTheChat`.
- `messagesOpensTheDefaultSmsAppWithTheTextThenPressesSendAndGoesHome`.
- `telegramOpensTheUsernamesChat`.
- `notPickedYetLeavesItReadyAndPressesNothing`.
- `accessibilityOffLeavesItReady`.
- `aChatThatIsNotInstinctsIsNeverPressed`.
- `sendIsPressedOnlyOnceEvenIfThePressThrows` (`Unsure`).
- `aBoxStillHoldingTheTextAfterThePressIsNotSent`.
- `signalAndInstinctsAppSayHowWithTheSettingsCode`.
- `noMessagesAppFails`.
- `telegramUsernameTakesAtAndLinksAndRefusesBadOnes`.

**[device]**
- Google Messages and Samsung Messages put `sms_body` in the box of the +1 628 chat. That chat is RCS or SMS on the owner's phone and carrier.
- Telegram fills the box for the username, and a never-started bot shows "Start" (then `readyFor` fails safely).

**Commit:** `feat(android): send to Instinct through its notification's reply, else its chat`

---

## Task 4: Pressing Send in Instinct's chat (the finder and LookService)

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctChatScreen.kt` (new), `AndroidInstinct.kt` (`ServiceInstinctScreen`).
- `android/app/src/main/java/com/akshatgg/buddy/bubble/LookService.kt`, `android/app/src/main/res/xml/look_service.xml`, `android/app/src/main/res/values/strings.xml`.
- `android/app/src/test/java/com/akshatgg/buddy/instinct/InstinctChatScreenTest.kt`.

**Produced**
```kotlin
data class InstinctChat(val isInstinct: Boolean, val box: String)
fun InstinctChat.readyFor(text: String): Boolean
data class ChatIds(val title: List<String>, val box: List<String>, val send: List<String>)
class InstinctChatScreen<N>(…)       // below
// LookService (off the main thread, like whatsAppChat / pressWhatsAppSend):
fun instinctChat(app: String): InstinctChat?
fun pressInstinctSend(app: String, text: String): Boolean
fun leaveApp(): Boolean               // performGlobalAction(GLOBAL_ACTION_HOME)
class ServiceInstinctScreen(context: Context, isName: (String) -> Boolean) : InstinctScreen
```

**Full code: the Send-button finder**
```kotlin
package com.akshatgg.buddy.instinct

import com.akshatgg.buddy.voice.JsText

private val SPACES = Regex("[${JsText.SPACE_CLASS}]+")

/** Whether the chat is Instinct's and has exactly `text` in its box (runs of spaces and line breaks are one space): the only time Send is pressed. */
fun InstinctChat.readyFor(text: String): Boolean {
    val want = text.replace(SPACES, " ").trim()
    return isInstinct && want.isNotEmpty() && box.replace(SPACES, " ").trim() == want
}

/** Where an app keeps its chat's title, box and Send, by view id (after "<package>:id/"). [device] confirm each with uiautomator. */
internal val CHAT_IDS: Map<String, ChatIds> = mapOf(
    "com.google.android.apps.messaging" to ChatIds(
        title = listOf("conversation_title", "toolbar_title"),
        box = listOf("compose_message_text"),
        send = listOf("send_message_button_icon", "send_message_button_container", "send_message_button"),
    ),
    "com.samsung.android.messaging" to ChatIds(
        title = listOf("toolbar_title", "conversation_title"),
        box = listOf("message_edit_text"),
        send = listOf("send_button1", "send_button"),
    ),
    // Telegram's views have no ids: its title, box and Send are found by what they say.
)
private val NO_IDS = ChatIds(emptyList(), emptyList(), emptyList())

/** Send as the apps word it (English): "Send", "Send SMS", "Send RCS message", "Send end-to-end encrypted message"… */
private val SEND_WORDS = Regex(
    "^send(?: (?:sms|mms|text|message|text message|rcs message|chat message|encrypted message|end-to-end encrypted message))?\\z",
    RegexOption.IGNORE_CASE,
)
private const val MAX_DEPTH = 40
private const val MAX_NODES = 3000

/**
 * Instinct's chat as one messaging app shows it, generic over the node so it is tested without Android. The box is
 * found by the app's ids, else as the first box on the screen; the chat is Instinct's when a title (by id, else any
 * line before the box) names Instinct or its number; Send is found by id, else by its words, and pressed through
 * itself or the nearest parent that takes a click (an icon inside its button), never in another app's view.
 */
class InstinctChatScreen<N>(
    private val byId: (N, String) -> List<N>,
    private val text: (N) -> String?,
    private val describe: (N) -> String?,
    private val kids: (N) -> List<N>,
    private val parent: (N) -> N?,
    private val idOf: (N) -> String?,
    private val hint: (N) -> Boolean,
    private val editable: (N) -> Boolean,
    private val clickable: (N) -> Boolean,
    private val enabled: (N) -> Boolean,
    private val isName: (String) -> Boolean,
) {
    fun chat(root: N, app: String): InstinctChat? {
        val ids = CHAT_IDS[app] ?: NO_IDS
        val box = ids.box.firstNotNullOfOrNull { byId(root, "$app:id/$it").firstOrNull() } ?: find(root) { editable(it) } ?: return null
        val inBox = if (hint(box)) "" else text(box).orEmpty()
        val titled = ids.title.any { id -> byId(root, "$app:id/$id").any(::names) } || namedBefore(root, box)
        return InstinctChat(titled, inBox)
    }

    fun sendButtonFor(root: N, app: String, text: String): N? =
        if (chat(root, app)?.readyFor(text) == true) sendButton(root, app) else null

    fun sendButton(root: N, app: String): N? {
        val ids = CHAT_IDS[app] ?: NO_IDS
        ids.send.firstNotNullOfOrNull { id -> byId(root, "$app:id/$id").firstOrNull() }?.let { return pressable(it) }
        val worded = find(root) { n ->
            !editable(n) && !ofAnotherApp(n, app) && listOfNotNull(describe(n), text(n)).any { SEND_WORDS.matches(it.trim()) }
        } ?: return null
        return pressable(worded)
    }

    /** A node's words name Instinct: its text, its description, or the description's part before a comma ("Instinct, bot"). */
    private fun names(n: N): Boolean = listOfNotNull(text(n), describe(n)).any { s ->
        val t = s.trim()
        t.isNotEmpty() && (isName(t) || isName(t.substringBefore(',').trim()))
    }

    /** Whether a line before `box` in the screen's order names Instinct (the title, where the app gives it no id). */
    private fun namedBefore(root: N, box: N): Boolean {
        var count = 0
        var found = false
        fun walk(n: N, depth: Int): Boolean { // true: stop (the box is reached, or too much was read)
            if (n == box || ++count > MAX_NODES || depth > MAX_DEPTH) return true
            if (names(n)) { found = true; return true }
            for (k in kids(n)) if (walk(k, depth + 1)) return true
            return false
        }
        walk(root, 0)
        return found
    }

    /** The node when it takes a click and is enabled, else its nearest such parent (at most 3 up). */
    private fun pressable(n: N): N? {
        var at: N? = n
        repeat(4) {
            val node = at ?: return null
            if (clickable(node)) return node.takeIf(enabled)
            at = parent(node)
        }
        return null
    }

    private fun ofAnotherApp(node: N, app: String): Boolean {
        val id = idOf(node) ?: return false
        return ":id/" in id && !id.startsWith("$app:")
    }

    private fun find(node: N, depth: Int = 0, test: (N) -> Boolean): N? {
        if (test(node)) return node
        if (depth > MAX_DEPTH) return null
        for (k in kids(node)) find(k, depth + 1, test)?.let { return it }
        return null
    }
}
```

**LookService wiring** (beside `whatsApp`; the same `appRoot`, `recycle` and `try/finally`):
```kotlin
private val instinct = InstinctChatScreen<AccessibilityNodeInfo>(
    byId = { root, id -> root.findAccessibilityNodeInfosByViewId(id).orEmpty() },
    text = { it.text?.toString() }, describe = { it.contentDescription?.toString() },
    kids = { n -> (0 until n.childCount).mapNotNull { n.getChild(it) } }, parent = { it.parent },
    idOf = { it.viewIdResourceName }, hint = { it.isShowingHintText },
    editable = { it.isEditable && !it.isPassword }, clickable = { it.isClickable }, enabled = { it.isEnabled },
    isName = { AppGraph.instance.instinct.isName(it) },
)
fun instinctChat(app: String): InstinctChat? { val root = appRoot(app) ?: return null; try { return instinct.chat(root, app) } finally { recycle(root) } }
fun pressInstinctSend(app: String, text: String): Boolean {
    val root = appRoot(app) ?: return false
    try { return instinct.sendButtonFor(root, app, text)?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true } finally { recycle(root) }
}
fun leaveApp(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)
```

**Behaviour**
- The checks run again at the press, on the screen Send is found on.
- A password box is never a box (`editable` excludes it).
- The service needs no new capability: `canRetrieveWindowContent` and `flagReportViewIds` are already on, so Android does not switch it off.
- Texts, kept alike:
  - `LookService` KDoc: "It presses WhatsApp's Send and Call, and Send in the person's Instinct chat (Messages or Telegram), when the chat or a call asks and the screen still shows what was asked for."
  - `look_service.xml`'s `flagReportViewIds` line gains "and the Instinct chat's Send (instinct/InstinctChatScreen.kt)".
  - `look_service_description` gains, after "…to read or fill that box when you ask;": " to press Send in WhatsApp or your Instinct chat when you ask Buddy to send a message;".

**Tests** (`InstinctChatScreenTest`, a `Node` data class like `WhatsAppScreenTest`'s plus `parent`, `editable`, `clickable` and `enabled`)
- `googleMessagesByIds`: title "Instinct", box text, Send by id.
- `aNumberTitleIsInstinctsChat`.
- `telegramWithNoIdsFindsTheBoxTheTitleBeforeItAndSendByItsWords`.
- `theTitleWithAStatusAfterACommaCounts`.
- `aNameOnlyAfterTheBoxDoesNotMakeItInstinctsChat`.
- `anotherChatsTitleIsNotPressed`.
- `aDifferentTextInTheBoxIsNotPressed`.
- `theHintIsAnEmptyBox`.
- `anIconInsideItsButtonPressesTheButton`.
- `aDisabledSendIsNotPressed`.
- `sendMoneyAndSendGiftAreNotSend`.
- `anotherAppsSendIsNotThisAppsSend`.
- `aPasswordBoxIsNeverTheBox`.
- `aHugeScreenStopsLooking` (`MAX_NODES`).

**[device]**
- The ids above and the English descriptions in Google Messages (RCS and SMS mode), Samsung Messages and Telegram.
- That Telegram's title node carries the name.
- A non-English phone falls back to ids only. Say so in Settings if the owner's phone is not English.

**Commit:** `feat(android): press Send in the Instinct chat only when it shows Instinct with exactly the request in its box`

---

## Task 5: InstinctHub (one per process): watch, working, conversation, routing

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/instinct/InstinctHub.kt` (new).
- `android/app/src/main/java/com/akshatgg/buddy/AppGraph.kt`, `android/app/src/main/java/com/akshatgg/buddy/store/AppSettings.kt`.
- Tests: `android/app/src/test/java/com/akshatgg/buddy/instinct/InstinctHubTest.kt`, `android/app/src/test/java/com/akshatgg/buddy/store/AppSettingsTest.kt`.

**Produced**
```kotlin
data class InstinctLine(val fromYou: Boolean, val text: String, val at: Long)

/** A chat that shows Instinct's conversation (PanelModel). Called on the main thread. */
interface InstinctListener {
    val onScreen: Boolean
    fun instinctSaid(text: String, aloud: Boolean)
    fun instinctMine(text: String)
}

/** Where a line goes when no chat takes it: the speech bubble, and the voice when the request was said. */
fun interface InstinctAlone { fun said(line: String, aloud: Boolean) }

sealed interface InstinctAsked {
    data class Sent(val quiet: Boolean, val reading: Boolean) : InstinctAsked // reading = Notification access is on
    data object Unsure : InstinctAsked
    data class Ready(val line: String, val code: String?) : InstinctAsked
    data class Failed(val line: String, val code: String?) : InstinctAsked
}

/** What a chat needs of Instinct (a fake in PanelModel's tests). */
interface InstinctAsking {
    val modeOn: Boolean
    fun setMode(on: Boolean)
    /** The header's Instinct button shows: Instinct's app picked in Settings, or the mode on. */
    val offered: Boolean
    suspend fun ask(text: String, from: InstinctListener, spoken: Boolean, aside: suspend () -> Unit): InstinctAsked
    fun recent(): List<InstinctLine>
    fun attach(listener: InstinctListener)
    fun detach(listener: InstinctListener)
}

class InstinctHub(
    private val scope: CoroutineScope,                 // Main
    private val sender: InstinctSending,
    private val settings: AppSettings,
    private val notifsOn: () -> Boolean,
    private val defaultSms: () -> String?,
    private val alone: InstinctAlone,
    private val now: () -> Long = System::currentTimeMillis,
) : InstinctAsking {
    val working: StateFlow<Boolean>
    val ready: StateFlow<Boolean>                      // a reply action is held (Settings: "Connected")
    fun isName(title: String): Boolean
    fun posted(post: InstinctPost, reply: ReplyHandle?)
    fun removed(key: String)
    fun connected(posts: List<Pair<InstinctPost, ReplyHandle?>>)
    fun disconnected()
    fun stop()
    companion object { const val WATCH_MS = 10 * 60_000L; const val SKEW_MS = 60_000L; const val RECENT_MAX = 8 }
}
```
`AppSettings` (local only):
```kotlin
var instinctMode: Boolean      // "instinctMode", default false
var instinctApp: String        // "instinctApp": "", "messages", "telegram", "signal", "app"
var instinctTelegram: String   // "instinctTelegram": a username without "@", or ""
```

**Behaviour** (all hub state lives on the main thread, where the listener's callbacks also run)
- **`ask`**
  - Start the watch first (`since = now - SKEW_MS`, `until = now + WATCH_MS`), so a fast "On it" is never missed. Remember `asker = from` and `aloud = spoken`.
  - Then call `sender.send(text, held, aside)`. A `send` that fell back after a cancelled reply drops `held`.
  - `Done` gives `lastAsked = text`, a `fromYou` line added to `recent`, `working = true`, and `Sent(quiet, reading = notifsOn())`.
  - `Unsure` gives the same, then `Unsure`.
  - `Ready` keeps the watch on (the person may press Send) and leaves `working` unchanged.
  - `Failed` ends the watch when it was started by this ask alone.
- **`posted`**
  - Do nothing unless `InstinctMatch.isInstinct(post, InstinctMatch.APPS + defaultSms(), learnedTelegramName)`; nothing else of it is touched.
  - Keep `reply` as `held` when it is from the picked app or no held one is from it.
  - `inbox.take(post, give = watching && settings.buddyOn, since)`.
  - For each message given:
    - **mine.** Skip it when its text equals `lastAsked` (Buddy's own send, echoed). Else `lastAsked = text`, add a `fromYou` line, `working = true`, and deliver `instinctMine`. This is the person's reply from the shade.
    - **Instinct's.** Add the line, extend the watch, and set `working = false` unless `InstinctWords.looksUnderWay(text)`. Deliver `instinctSaid(text, aloud)` to the chat on screen (an attached listener with `onScreen`), else the asker, else `alone.said("Instinct: $text", aloud)`.
- **`removed(key)`** drops `held` when it came from that key.
- **The watch** is one coroutine `delay` that restarts at each send and each Instinct message. When it ends: `watching = false` and `working = false`. `stop()` (Buddy turned off) does the same and drops the listeners.
- **`recent()`** is the last `RECENT_MAX` lines while the watch is on, else empty. A chat opened later shows the question with its answer.
- **`AppGraph`:**
  - `val instinct: InstinctHub by lazy { … }`, with `PhoneInstinctApps`, `ServiceInstinctScreen` and `InstinctSender`.
  - `notifsOn` is the same check `NotifReader` uses.
  - `alone` is `BubbleBus.say(VoiceWords.bubbleLine(line))`, and `scope.launch { talkBack.say(…) }` when aloud. The spoken form is `"Instinct says: ${InstinctWords.spokenReply(text)}"`.
  - `BubbleService.onDestroy` and turning Buddy off call `instinct.stop()`.

**Tests** (`InstinctHubTest`, `TestScope` with virtual time, a fake `InstinctSending`, `AppSettings(FakeKeyValue)`)
- `askStartsWorkingAndAQuietSendSaysSent`.
- `anOnItReplyKeepsWorkingTheAnswerEndsIt`.
- `answersGoToTheChatOnScreenElseTheAskerElseTheBubble`.
- `anAnswerIsSaidAloudOnlyWhenTheRequestWasSpoken`.
- `buddysOwnSendEchoedInTheNotificationIsNotShownTwice`.
- `aReplyFromTheShadeIsShownAsTheirsAndStartsWorking`.
- `messagesOutsideTheWatchAreNeverShownNorShownLater`.
- `theWatchEndsTenMinutesAfterTheLastMessageAndWorkingGoesOff`.
- `aRemovedNotificationsReplyIsNoLongerUsed`.
- `aCancelledReplyIsDropped`.
- `anotherChatsNotificationIsIgnoredEntirely`: nothing kept, `held` unchanged.
- `aFailedSendStopsWorking`.
- `notificationAccessOffSaysNotReading`.
- `buddyOffShowsNothing`.
- `stopEndsEverything`.
- `recentHoldsTheQuestionAndItsAnswerWhileWatching`.
- `AppSettingsTest.instinctSettingsDefaultAndRoundTrip`.

**Commit:** `feat(android): one Instinct watch for the app, telling which chat shows each answer`

---

## Task 6: The chat (PanelModel and PanelScreen)

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/ui/panel/PanelModel.kt`, `PanelScreen.kt`, `ChatHost.kt`, `SheetActions.kt`.
- `android/app/src/main/java/com/akshatgg/buddy/AppGraph.kt` (hands-free `PanelModel`).
- `android/app/src/test/java/com/akshatgg/buddy/ui/panel/PanelInstinctTest.kt` (and `FakeInstinct` beside the other fakes in `PanelModelTest.kt`).

**Produced / consumed**
```kotlin
/** The chat with Instinct: what the person sent it (`fromYou`), or Instinct's own words. Never sent to the AI. */
data class InstinctSaid(override val id: Int, val fromYou: Boolean, val text: String, val buttons: List<ChatButton> = emptyList()) : ChatItem

// PanelModel constructor, new params (defaults keep every existing test as it is):
private val instinct: InstinctAsking? = null,
private val names: () -> List<String> = { emptyList() },  // { listOf(settings.buddyName) }

// PanelState, new fields:
val instinctOffered: Boolean = false,  // the header's Instinct button
val instinctOn: Boolean = false,       // placeholder "Message Instinct…", header " · Instinct"

fun setInstinctMode(on: Boolean)       // the header button
```

**Behaviour** (as the Mac's `answer`, `askInstinct`, `instinctSaid` and `instinctMine`)
1. **Order in `answer()`** (only with `instinct != null`):
   1. The "what to ask" follow-up. `c.instinctNext` is cleared by any message. It counts as answering when the bare ask was spoken and this is its spoken follow-up (`c.spoken && c.followUps > 0`), or the bare ask was typed and this is typed within 120 s.
   2. `InstinctParse.parse(you.text, names())`.
   3. `InstinctParse.mode(...)`. ON always acts; OFF acts only while the mode is on (else it goes on, to the AI).
   4. The existing quick commands, unchanged.
   5. With the mode on and no selection, everything else goes to `askInstinct` as typed (`jsTrim`, no capital); the AI is never asked.
   - `quick.forget()` is called when Instinct takes a message.
2. **`askInstinct(c, youId, text, heardWithoutName)`**
   - Empty text adds `BuddySaid("What should I ask Instinct?")` and sets `c.instinctNext`.
   - Else `sureAloud(c, "Send that to Instinct?", heard = heardWithoutName)`. Add the `heard` parameter, defaulting to `c.heard`, so existing calls are unchanged.
   - The selection is quoted under the text (`"$text\n\n\"${sel}\""`) only when the panel is on screen; the hands-free chat never takes it. It is cleared after it went.
   - `instinct.ask(sent, listener, c.spoken, aside = hands::stepAside)`.
   - **`Sent`**:
     - replace the person's item in place, with the same id: `InstinctSaid(youId, fromYou = true, text = sent)`. `speakAnswer` finds the answer's start by that id;
     - add `ChatEvent("✅ Sent to Instinct")`, spoken by the existing ✅ rule;
     - when `!reading`, add `ChatError("I sent it, but I can't read Instinct's answer yet. Turn on Notification access for Buddy, then I'll read it to you.", "no_notifs", [SETTINGS])`.
   - **`Unsure`**: the same replacement, then `ChatEvent("I'm not sure it went. Check <app>.")`.
   - **`Ready`**: the same replacement, then `ChatEvent("📝 It's in your Instinct chat, ready to send")` and a `ChatError(line, code, [SETTINGS when code in SETTINGS_ERRORS])`. The outcome is `STOPPED`.
   - **`Failed`**: `stop(c, code ?: "instinct_failed", line, …)`. The person's item stays as typed.
3. **The listener** (one object per `PanelModel`, attached in `init`, detached in `close()` when the ViewModel is cleared). `onScreen = shown`.
   - `instinctSaid`: in the chat open now, first add the question when it does not show (`showQuestion`, from `instinct.recent()`'s last `fromYou` line). Then add `InstinctSaid(fromYou = false, text, [COPY])`, `publish()`, and the mood `HAPPY`.
   - When the panel is hidden or off screen (`!shown`), the bubble shows `"Instinct: $text"` (`bubble(BubbleEvent.Say(...))`, or `Speech` while said in the hands-free chat).
   - When `aloud`, it is queued on a `Mutex` so Instinct's lines never overlap. Each waits until `c.speaking` is false and is dropped when `c.voice` moved on (hush). Then `aloud("Instinct says: ${InstinctWords.spokenReply(text)}")`.
   - `instinctMine`: the same `showQuestion` dedupe rule as the Mac. It is never said.
4. **History and voice**
   - `historyBefore` already ignores `InstinctSaid` (`else -> null`), and every Instinct item's id also goes into `c.offRecord`.
   - `spokenItem`: `InstinctSaid` becomes `SpokenItem("instinct", …)`, which `VoiceWords.spoken` does not say, so `speakAnswer` does not repeat it.
   - `pressOn`: `is InstinctSaid -> item.buttons`, and COPY copies `item.text`.
5. **`newChat`** seeds the new chat with `instinct.recent()` as `InstinctSaid` items when the watch is on. This replaces the Mac's resume through `instinctAt`, because the panel's `PanelModel` dies with its ViewModel.
6. **`PanelScreen`**
   - `InstinctLine(item)`: from you, right-aligned, `accentSoft` background, with a "To Instinct" label (11 sp, SemiBold, muted) above the text. From Instinct: left, `card` background with a 3 dp `accent` left edge, an "Instinct" label in `accent`, the text in `bodyLarge`, then `Buttons`. Only the existing `Buddy.colors` are used, in light and dark.
   - The header gains `InstinctButton` when `state.instinctOffered`, before `ClaudeButton`. It is a text button "Instinct", accent while on, with the content description "Instinct mode: what you type goes to Instinct".
   - The appName part reads " · Instinct" while on, and `InputRow` gets `"Message Instinct…"`.
7. **`SheetActions.sectionFor`** sends `"instinct_setup"` to `"instinct"`. `SETTINGS_ERRORS` gains `"instinct_setup"`.
8. **Wiring.** `ChatHost` and `AppGraph.handsFreeChat` pass `instinct = graph.instinct` and `names = { listOf(graph.settings.buddyName) }`.

**Tests** (`PanelInstinctTest`)
- `askInstinctSendsAndTheMessageBecomesToInstinctWithTheSameId`.
- `theSentLineIsSpokenForASpokenRequest`.
- `aBareAskAsksWhatAndTheNextTypedMessageIsSentWhateverItSays` (even "open youtube").
- `aBareSpokenAskTakesOnlyItsSpokenFollowUp`.
- `heardWithoutTheWakeWordItAsksFirstAndANoSendsNothing`.
- `instinctsAnswerShowsWithCopyAndIsSaidOnlyForASpokenRequest`.
- `anAnswerInANewChatShowsItsQuestionFirst`.
- `instinctItemsNeverReachTheAiHistory`: the next AI `AskInput.history` has none.
- `aHushDropsAnAnswerWaitingToBeSaid`.
- `notificationAccessOffAddsTheRedLineWithSettings`.
- `readyInTheChatShowsTheLineAndTheSettingsButton`.
- `aFailedSendKeepsTheMessageAsTyped`.
- `withNoInstinctTheWordsGoToTheAi` (`instinct = null`).
- `theSelectionIsQuotedOnlyWhenThePanelShows`.
- `aClosedPanelsAnswerGoesToTheBubble` (detached).
- Every existing `PanelModelTest` still passes.

**Commit:** `feat(android): ask Instinct in the chat, its answers shown and said like the Mac's`

---

## Task 7: Instinct mode, and Settings → Instinct

**Files**
- `android/app/src/main/java/com/akshatgg/buddy/ui/panel/PanelModel.kt` (mode words, `setInstinctMode`, state).
- `android/app/src/main/java/com/akshatgg/buddy/ui/settings/SettingsModel.kt`, `SettingsScreen.kt`.
- `android/app/src/main/java/com/akshatgg/buddy/ui/common/Permissions.kt` (`openNotificationAccess`, `notificationAccessOn`; `SheetActions.notificationAccessPages` moves here).
- Tests: `android/app/src/test/java/com/akshatgg/buddy/ui/panel/PanelInstinctTest.kt` (mode rows), `android/app/src/test/java/com/akshatgg/buddy/ui/settings/SettingsInstinctTest.kt`.

**Produced**
```kotlin
// SettingsState, new fields:
val instinctNotifs: Boolean = false,     // Notification access on
val instinctApp: String = "",            // InstinctApp id, "" not picked
val instinctTelegram: String = "",
val instinctTelegramBad: Boolean = false,
val instinctReady: Boolean = false,      // hub.ready: a reply action held
val instinctMode: Boolean = false,
// SettingsModel:
fun setInstinctApp(id: String)
fun setInstinctTelegram(text: String)    // saved only when telegramUsername() takes it; else instinctTelegramBad
fun setInstinctMode(on: Boolean)
fun openInstinctChat()                    // the picked app's chat with no text; instinct.com when none
// Permissions.kt:
fun Context.notificationAccessOn(): Boolean
fun Context.openNotificationAccess()
```

**Behaviour**
- **Mode words** (Task 1's `InstinctParse.mode`):
  - ON sets the mode and adds `ChatEvent("✅ Instinct mode is on. What you type goes to Instinct.")`.
  - OFF adds `ChatEvent("✅ Instinct mode is off.")`.
  - Both are spoken by the ✅ rule for a spoken request.
  - While on: quick commands still run; a job's words still go to the job (`jobWords` comes first); a chat opened on a selection (Fix with Buddy / Share) is not in the mode, though explicit "ask Instinct" still is; words heard with no wake word need the spoken yes; the AI is never asked.
- **The state is re-read at each `publish()`** (`instinctOn = instinct?.modeOn`), so a change in Settings shows when the panel publishes next. `PanelActivity.onStart` calls only `model.shown()`, so make `shown()` call `publish()` too. A panel coming back from Settings then shows the new mode.
- **The Settings section** "Instinct" (after "Permissions"; `Modifier.section("instinct")`). It uses only the existing `Title`, `Note`, `Group`, `PermissionRow`, `Segmented`, `SwitchRow`, `Secondary`, `OutlinedTextField` and `Hairline`:
  ```
  Instinct
  Your own assistant, in Buddy. Say or type "ask Instinct to book a table", and its answer comes back here.
  [PermissionRow] Read Instinct's answers — "Only your Instinct chat, while a request is out. Nothing is kept." — Allowed ✓ | [Allow] → openNotificationAccess()
  [PermissionRow] Press Send for you — "In your Instinct chat, only when it shows your request." — Allowed ✓ | [Allow] → the existing LookDisclosure, then Accessibility
  [Segmented] Instinct's app: Messages | Telegram | Signal | Instinct app
  (Telegram) [OutlinedTextField] Instinct's Telegram username   (bad → "That isn't a Telegram username.")
  Status: instinctReady → "Connected: Buddy replies straight from Instinct's notification."
          else → "Not found yet. Send Instinct one message from <app>, and leave its chat."   [Open chat]
  Note: "Keep Instinct's chat closed while you wait: apps don't notify about a chat on screen."
  [SwitchRow] Send everything I type to Instinct — Buddy still does quick things itself, like "open YouTube" or "play music".
  ```
- With `mayBeRestricted`, the existing `UnlockHelp` also shows under the notification row (Android 13+ sideloaded).
- **The state is read again on resume** (`reload()`): `instinctNotifs` from `notificationAccessOn()`, `instinctReady` from `AppGraph.instance.instinct.ready.value`.
- **`openInstinctChat`** opens the chat with no text: `smsto:` without a body, or `tg://resolve?domain=`. With neither, or for Signal and Instinct's app, it opens `https://instinct.com/`. It never sends.

**Tests**
- `PanelInstinctTest`:
  - `instinctModeOnSendsWhatIsTypedAndNeverAsksTheAi`;
  - `instinctModeOnAQuickCommandStaysBuddys` (a real `QuickRunner` with fakes, as `QuickPanelTest`);
  - `backToBuddyTurnsItOffAndWithTheModeOffGoesToTheAi`;
  - `theModeWordsLinesAreSpokenForASpokenRequest`;
  - `aSelectionChatIsNotInTheMode`;
  - `heardWithoutTheWakeWordTheModeAsksFirst`;
  - `withNoInstinctTheModeWordsGoToTheAi`;
  - `theStateCarriesOfferedAndOn`.
- `SettingsInstinctTest`:
  - `pickingAnAppSavesOnlyItsId`;
  - `aTelegramUsernameIsCleanedAndABadOneIsNotSaved`;
  - `theModeSwitchSaves`;
  - `reloadReadsAccessAndReadiness`.

**Commits:**
- `feat(android): Instinct mode, where what you type goes to Instinct and quick things stay Buddy's`
- `feat(android): connect Instinct in Settings, with each permission one tap away`

---

## Task 8: Instinct's logo turning on the head

**Files**
- `android/app/src/main/res/drawable-nodpi/instinct_logo.png` (copy of `src/renderer/common/instinct-logo.png`).
- `android/app/src/main/java/com/akshatgg/buddy/bubble/InstinctBadgeView.kt` (new), `HeadView.kt`, `BubbleService.kt`.
- `android/app/src/test/java/com/akshatgg/buddy/bubble/InstinctBadgeTest.kt`.

**Produced**
```kotlin
/** Where the badge sits in the head's view: its top-left corner and size, in pixels. */
data class BadgeBox(val left: Float, val top: Float, val size: Float)

object InstinctBadge {
    const val TURN_MS = 2_400L
    const val SIZE = 0.26f          // of the view's width
    const val INSET = 0.04f
    /** The corner away from the screen edge the head sits on (top-left when it sits on the right). */
    fun box(width: Int, height: Int, headOnRight: Boolean): BadgeBox
    /** Whether it turns: working, shown, and Android's animations on (Remove animations / reduced motion off). */
    fun turns(working: Boolean, shown: Boolean, animatorsOn: Boolean): Boolean
}

class InstinctBadgeView(context: Context) : View(context) {
    fun set(working: Boolean)
}
// HeadView:
var instinct: Boolean            // @MainThread
var onRight: Boolean             // which edge, from BubbleService (settings.bubbleRight)
```

**Behaviour**
- **The view.** A white circle with a faint shadow, holding the 64 px logo (`BitmapShader`, cover), sized and placed by `InstinctBadge.box`. It is added to `HeadView` after `clawdView`, so it draws over Clawd. It is never clickable or focusable: the head under it takes the touches, and a tap opens the chat as today.
- **Turning.** One `ObjectAnimator` on `rotation` (0 to 360, `TURN_MS`, linear, infinite). It runs only while `InstinctBadge.turns(...)` is true, with `ValueAnimator.areAnimatorsEnabled()` for reduced motion. It stops on `onVisibilityAggregated(false)`: the screen off, the head hidden for a screenshot or under the sheet. Without animations it sits still.
- **Wiring.** `BubbleService` runs `lifecycleScope.launch { AppGraph.instance.instinct.working.collect { head?.instinct = it } }`, beside `claudeWatch`, and passes `settings.bubbleRight`. Both badge and Clawd can show at once, as on the Mac.
- The head frame stays as it is: the badge is inside the view's own bounds, like Clawd.

**Tests** (`InstinctBadgeTest`)
- `theBadgeSitsInTheCornerAwayFromTheEdge`.
- `itIsAQuarterOfTheWidthInsideTheView`.
- `itTurnsOnlyWhileWorkingShownAndAnimationsOn`.

**[device]** How it looks on the boy and girl heads, at small, medium and large; with Clawd on the "head" and "face" looks; and in dark wallpapers. If the owner wants the Mac's orbit instead, move it each frame from `tick()` via `renderer.spotOnScreen` (12 fps, as Clawd).

**Commit:** `feat(android): Instinct's logo turns on the head while Instinct works, with Clawd when both do`

---

## Owner decisions this plan assumes (defaults in **bold**)

1. **Which app the owner uses with Instinct on the phone** (Google Messages RCS, Samsung Messages, Telegram, Signal, or Instinct's own app), and the phone model. This decides which Send finder is checked on the device first. Telegram from India avoids SMS costs.
2. **Before an app is picked in Settings, "ask Instinct" opens the chat filled in and the person presses Send** (no automatic, possibly paid, SMS). After picking, Buddy presses Send.
3. **A reply action is used only while its notification is still in the shade** (safe). The alternative is keeping it for up to an hour after it is swiped: faster, but the app might send it to the wrong chat.
4. **Messages' own Instinct notification is left in place.** It carries the fast reply, so the person also sees it pop up.
5. **The header's Instinct button shows only after an app is picked in Settings, or while the mode is on.**

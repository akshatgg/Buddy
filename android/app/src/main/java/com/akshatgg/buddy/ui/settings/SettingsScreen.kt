package com.akshatgg.buddy.ui.settings

import android.Manifest
import android.content.pm.PackageManager
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.akshatgg.buddy.BuildConfig
import com.akshatgg.buddy.R
import com.akshatgg.buddy.account.User
import com.akshatgg.buddy.ai.aiSection
import com.akshatgg.buddy.instinct.InstinctApp
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.BuddySize
import com.akshatgg.buddy.store.Fact
import com.akshatgg.buddy.typing.TagTrace
import com.akshatgg.buddy.ui.common.AiForm
import com.akshatgg.buddy.ui.common.AiFormModel
import com.akshatgg.buddy.ui.common.BuddyPicker
import com.akshatgg.buddy.ui.common.Note
import com.akshatgg.buddy.ui.common.StatusLine
import com.akshatgg.buddy.ui.common.allowed
import com.akshatgg.buddy.ui.common.openAccessibilitySettings
import com.akshatgg.buddy.ui.common.openAppInfo
import com.akshatgg.buddy.ui.common.openFloatSettings
import com.akshatgg.buddy.ui.common.openNotificationAccess
import com.akshatgg.buddy.ui.common.rememberAllowed
import com.akshatgg.buddy.ui.panel.Primary
import com.akshatgg.buddy.ui.panel.ROUNDED
import com.akshatgg.buddy.ui.panel.Secondary
import com.akshatgg.buddy.ui.panel.Segmented
import com.akshatgg.buddy.ui.theme.Buddy
import com.akshatgg.buddy.ui.theme.BuddyRadius
import com.akshatgg.buddy.update.UpdateState
import com.akshatgg.buddy.voice.MyVoiceRules
import com.akshatgg.buddy.voice.NaturalLines
import com.akshatgg.buddy.voice.VoiceWords
import kotlin.time.Duration.Companion.seconds
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first

/** A part of Settings to scroll to ("ai", "account", "buddy", "memory" or "instinct"). A new one each time, so the same part can be asked again. */
class SectionRequest(val name: String)

/** What Settings asks of Android. MainActivity wires them; a test leaves them be. */
class SettingsCallbacks(
    /** Google's account picker, then the free-mode settings. */
    val signIn: () -> Unit = {},
    /** The buddy or its size changed: the floating one shows it. */
    val lookChanged: () -> Unit = {},
    /** Buddy was turned on or off: the floating one comes or goes. */
    val powerChanged: (Boolean) -> Unit = {},
    val askNotifications: () -> Unit = {},
    /** Android's "Allow Buddy to record audio?", for Listen for "Hey <name>"; the answer is told to the model. */
    val askMicrophone: () -> Unit = {},
    /** "Check for updates", "Update now" (or "Allow", for Android's "Install unknown apps" first): Updater. */
    val checkUpdate: () -> Unit = {},
    val updateNow: () -> Unit = {},
)

private val SIZES = listOf(BuddySize.SMALL to "Small", BuddySize.MEDIUM to "Medium", BuddySize.LARGE to "Large")

/** The Mac's initials: the first letters of the first two words of the name, else the email's first letter. */
internal fun initials(name: String, email: String): String {
    // Whole characters, not halves of one: an emoji, or a letter from beyond the basic set, is two units of a string.
    fun first(text: String) = if (text.isEmpty()) "" else text.substring(0, text.offsetByCodePoints(0, 1))
    val words = name.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
    val letters = if (words.isNotEmpty()) words.take(2).map(::first) else listOf(first(email))
    return letters.joinToString("").uppercase()
}

/**
 * Settings: one page of cards in the Mac's order (the account, the buddy, what Buddy knows about you, the AI, the
 * permissions) and the version.
 * `section` scrolls the page to one of them: the panel's and the Fix sheet's "Open Settings" ask for it.
 */
@Composable
fun SettingsScreen(model: SettingsModel, ai: AiFormModel, section: SectionRequest?, on: SettingsCallbacks, update: UpdateState = UpdateState.Unknown) {
    val state by model.state.collectAsStateWithLifecycle(context = Dispatchers.Main.immediate)
    val user by model.user.collectAsStateWithLifecycle()
    val free by model.free.collectAsStateWithLifecycle()
    val facts by model.facts.collectAsStateWithLifecycle()
    val allowed by rememberAllowed()
    val context = LocalContext.current
    val scroll = rememberScrollState()
    val tops = remember { mutableStateMapOf<String, Int>() }
    var disclosing by rememberSaveable { mutableStateOf(false) } // Buddy can see and use your phone: its disclosure is up

    LaunchedEffect(Unit) { model.refreshFree() }
    DisposableEffect(Unit) { onDispose { model.leaveSettings() } } // leaving Settings ends a running Only my voice setup
    LifecycleResumeEffect(Unit) {
        if (model.resumed(canFloat = context.allowed().float)) on.powerChanged(true)
        model.memoryShown()
        onPauseOrDispose {}
    }
    LaunchedEffect(section) {
        val name = section?.name ?: return@LaunchedEffect
        val top = snapshotFlow { tops[name] }.filterNotNull().first()
        scroll.animateScrollTo(top)
    }
    fun Modifier.section(name: String) = onGloballyPositioned { tops[name] = it.positionInParent().y.toInt() }

    // A Surface, so that every word on the page is in the text colour, in light and dark.
    Surface(Modifier.fillMaxSize(), color = Buddy.colors.bg, contentColor = Buddy.colors.fg) {
        Box(contentAlignment = Alignment.TopCenter) {
            Column(
                Modifier
                    .widthIn(max = 560.dp)
                    .fillMaxWidth()
                    // The status bar stays clear of the page as it scrolls; the navigation bar (and the keyboard) is room at
                    // the end of it.
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
                    .verticalScroll(scroll)
                    .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom))
                    .padding(horizontal = 16.dp, vertical = 20.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("Settings", fontSize = 28.sp, fontWeight = FontWeight.SemiBold)

                Title("Account", Modifier.section("account"))
                Card {
                    AccountRow(user)
                    if (user == null) {
                        Primary("Sign in with Google", enabled = !state.signingIn, modifier = Modifier.fillMaxWidth(), onClick = on.signIn)
                    } else {
                        Secondary("Sign out", modifier = Modifier.fillMaxWidth(), onClick = model::signOut)
                    }
                    StatusLine(state.lines[Line.ACCOUNT])
                }

                Title("Buddy", Modifier.section("buddy"))
                // Settings can stay open: the heads turn for a few seconds on opening, then rest facing front.
                BuddyPicker(state.characterId, onPick = { if (model.pick(it)) on.lookChanged() }, turnFor = 5.seconds)
                Group {
                    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text("Name", Modifier.weight(1f))
                        OutlinedTextField(
                            value = state.name,
                            onValueChange = model::setName,
                            modifier = Modifier.widthIn(max = 200.dp),
                            singleLine = true,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words),
                            shape = ROUNDED,
                        )
                    }
                    Hairline()
                    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Text("Size", Modifier.weight(1f))
                        Segmented(SIZES, state.size, onSelect = {
                            model.setSize(it)
                            on.lookChanged()
                        }, role = Role.RadioButton, modifier = Modifier.widthIn(max = 220.dp))
                    }
                    Hairline()
                    LookRow(state.lookOn, turnOn = { disclosing = true }, turnOff = { context.openAccessibilitySettings() })
                    if (state.lookBlocked) UnlockHelp(openAppInfo = { context.openAppInfo() })
                    Hairline()
                    TagRow(state, onChange = model::setTagOn)
                    Hairline()
                    AgentRow(state, onChange = model::setAgentOn)
                    Hairline()
                    WakeRow(
                        state,
                        onChange = { wanted ->
                            val held = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                            if (wanted && !held) on.askMicrophone() else model.setWakeOn(wanted)
                        },
                        test = model::testWake,
                    )
                    if (state.wakeOn && state.wakeListening) {
                        Hairline()
                        SwitchRow(
                            title = "Keep listening after I answer",
                            about = "After \"Hey ${state.name.trim().ifEmpty { "Buddy" }}\" and an answer, Buddy listens for 2 minutes and you can just keep talking. Say \"thanks\" or \"bas karo\" to end it.",
                            checked = state.wakeFollowOn,
                            onChange = model::setWakeFollowOn,
                        )
                        Hairline()
                        SwitchRow(
                            title = "Lower other sound while I listen",
                            about = "When music or a video is playing, Buddy turns it down while you speak, then puts it back.",
                            checked = state.lowerSoundOn,
                            onChange = model::setLowerSoundOn,
                        )
                        Hairline()
                        MyVoiceRow(state, onChange = model::setMyVoiceOn, redo = model::redoMyVoice)
                    }
                    Hairline()
                    if (state.voices.isNotEmpty()) {
                        VoiceRow(state, model)
                        Hairline()
                    }
                    if (model.hasNaturalVoice) {
                        NaturalVoiceRow(state, model)
                        Hairline()
                    }
                    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        Column(Modifier.weight(1f)) {
                            Text("Buddy on")
                            when {
                                state.buddyOn && !allowed.float -> Text(
                                    "Let Buddy float: allow Display over other apps.",
                                    color = Buddy.colors.error,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                                else -> Text(
                                    if (state.buddyOn) "Your buddy is on, and comes back every time your phone starts." else "Your buddy is off.",
                                    color = Buddy.colors.muted,
                                    style = MaterialTheme.typography.bodySmall,
                                )
                            }
                        }
                        Switch(
                            checked = state.buddyOn,
                            onCheckedChange = { wanted ->
                                if (model.setBuddyOn(wanted, canFloat = context.allowed().float)) on.powerChanged(wanted) else context.openFloatSettings()
                            },
                            colors = SwitchDefaults.colors(checkedTrackColor = Buddy.colors.accent, checkedThumbColor = Buddy.colors.accentFg),
                        )
                    }
                }
                StatusLine(state.lines[Line.BUDDY])

                Title("What Buddy knows about you", Modifier.section("memory"))
                MemorySection(model, state, facts, signedIn = user != null)

                Title("AI", Modifier.section("ai"))
                val freeMode = aiSection(free)
                if (freeMode.note.isNotEmpty()) Note(freeMode.note)
                if (freeMode.showForm) Card { AiForm(ai) }

                Title("Permissions", Modifier.section("permissions"))
                Group {
                    PermissionRow("Display over other apps", "Float over your apps, so you can tap Buddy anywhere.", allowed.float) {
                        context.openFloatSettings()
                    }
                    Hairline()
                    PermissionRow("Notifications", "Show that Buddy is on, with Turn off.", allowed.notifications, on.askNotifications)
                }

                Title("Instinct", Modifier.section("instinct"))
                InstinctSection(
                    model, state, allowed = state.instinctNotifs,
                    openAccess = { context.openNotificationAccess() },
                    pressSend = { disclosing = true },
                    openAppInfo = { context.openAppInfo() },
                )

                if (state.forgetAsked && facts.isNotEmpty()) {
                    ForgetAllDialog(facts.size, signedIn = user != null, forget = model::forgetAll, cancel = model::cancelForgetAll)
                }

                if (disclosing) {
                    LookDisclosure(
                        mayBeBlocked = state.lookMayBeBlocked,
                        proceed = {
                            disclosing = false
                            model.lookAsked()
                            context.openAccessibilitySettings()
                        },
                        dismiss = { disclosing = false },
                    )
                }

                UpdateRow(update, on)
            }
        }
    }
}

@Composable
private fun Title(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.padding(top = 14.dp), fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
}

/** A card on the window's grey, as the Mac's .card. */
@Composable
private fun Card(content: @Composable ColumnScope.() -> Unit) {
    val colors = Buddy.colors
    val shape = RoundedCornerShape(BuddyRadius)
    Column(
        Modifier.fillMaxWidth().background(colors.card, shape).border(1.dp, colors.lineSoft, shape).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
        content = content,
    )
}

/** Rows on one card, each with its title on the left and its control on the right, as the Mac's .group. */
@Composable
private fun Group(content: @Composable ColumnScope.() -> Unit) {
    val colors = Buddy.colors
    val shape = RoundedCornerShape(BuddyRadius)
    Column(Modifier.fillMaxWidth().background(colors.card, shape).border(1.dp, colors.lineSoft, shape), content = content)
}

@Composable
private fun Hairline() {
    HorizontalDivider(Modifier.padding(horizontal = 14.dp), thickness = 1.dp, color = Buddy.colors.lineSoft)
}

private fun Modifier.rowPadding() = fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = 14.dp, vertical = 8.dp)

/** Who is signed in: the initials in a teal circle, the name and the email. Signed out, a grey figure and what to do. */
@Composable
private fun AccountRow(user: User?) {
    val colors = Buddy.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Avatar(user)
        Column(Modifier.weight(1f)) {
            val name = user?.let { it.name.ifEmpty { it.email } } ?: "Not signed in"
            val second = when {
                user == null -> "Sign in with Google to use your buddy."
                user.name.isNotEmpty() -> user.email
                else -> ""
            }
            Text(name, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (second.isNotEmpty()) {
                Text(
                    second,
                    color = colors.muted,
                    style = MaterialTheme.typography.bodySmall,
                    // Signed out, the second line says what to do: it wraps rather than being cut short.
                    maxLines = if (user == null) Int.MAX_VALUE else 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun Avatar(user: User?) {
    val size = Modifier.size(44.dp)
    if (user == null) {
        Canvas(size) {
            drawCircle(Brush.verticalGradient(listOf(Color(0xFFB4B4BA), Color(0xFF8E8E94))))
            val figure = Color.White.copy(alpha = 0.92f)
            drawCircle(figure, radius = this.size.width * 0.17f, center = Offset(center.x, this.size.height * 0.39f))
            drawArc(
                figure, 180f, 180f, useCenter = true,
                topLeft = Offset(this.size.width * 0.17f, this.size.height * 0.62f),
                size = Size(this.size.width * 0.66f, this.size.height * 0.6f),
            )
        }
        return
    }
    Box(
        size.background(Brush.verticalGradient(listOf(Color(0xFF2F9D90), Color(0xFF1B6D64))), CircleShape),
        contentAlignment = Alignment.Center,
    ) {
        Text(initials(user.name, user.email), color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

/**
 * Buddy can see and use your phone: an Accessibility service that only Android's settings turn on or off, through which Buddy
 * puts its text into the box the person types in, reads that box when they ask, looks at it, and looks for "@buddy" in
 * it as they type (Fix where I type). Turn on shows the disclosure first; Turn off opens those settings.
 */
@Composable
private fun LookRow(on: Boolean, turnOn: () -> Unit, turnOff: () -> Unit) {
    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text("Buddy can see and use your phone")
            Text(
                if (on) {
                    "On. Buddy reads or writes only the box you ask it about, or the one you type @buddy in. With \"Use my phone for me\" on, it also reads and uses your apps, but only for a job you asked it to do."
                } else {
                    "Lets Buddy put its text into the box you are typing in, read that box when you ask or type @buddy, and look at it. When you ask Buddy to do something on your phone (Use my phone for me), it also reads the screen and taps and types in your apps for you."
                },
                color = Buddy.colors.muted,
                style = MaterialTheme.typography.bodySmall,
            )
        }
        if (on) Secondary("Turn off", onClick = turnOff) else Secondary("Turn on", onClick = turnOn)
    }
}

/**
 * Fix where I type: "@buddy" after some text in any app, and Buddy rewrites it there. It works through Buddy can type
 * for you, which the row says while that is off.
 */
@Composable
private fun TagRow(state: SettingsState, onChange: (Boolean) -> Unit) {
    val colors = Buddy.colors
    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text("Fix where I type (@buddy)")
            Text(tagExplanation(state.name, state.characterId), color = colors.muted, style = MaterialTheme.typography.bodySmall)
            if (state.tagOn && !state.lookOn) {
                Text("It needs Buddy can see and use your phone, above.", color = colors.muted, style = MaterialTheme.typography.bodySmall)
            }
            // Where it got to last time: when @buddy does nothing in an app, this says where it stopped there.
            val last by TagTrace.last.collectAsState()
            if (state.tagOn && state.lookOn) last?.let {
                Text("Last: $it", color = colors.muted, style = MaterialTheme.typography.bodySmall)
            }
        }
        Switch(
            checked = state.tagOn,
            onCheckedChange = onChange,
            colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
        )
    }
}

/**
 * Use my phone for me: Buddy taps, swipes and types in the person's apps for a job they ask for in the chat. Off until the person turns
 * it on, and it cannot be turned on until Buddy can see and use your phone (Accessibility) is. The first job asks once more, in the chat.
 */
@Composable
private fun AgentRow(state: SettingsState, onChange: (Boolean) -> Unit) {
    val colors = Buddy.colors
    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text("Use my phone for me")
            Text(
                "Ask Buddy to do something on your phone (\"open Settings and turn on Bluetooth\") and it taps, swipes and types in your apps until it is done. It asks before sending, paying, deleting or changing settings (and before every tap in the banking and payment apps it knows), never types into a password box or opens a password manager app it knows, and stops when you say stop, tap the head or touch the screen.",
                color = colors.muted,
                style = MaterialTheme.typography.bodySmall,
            )
            if (!state.lookOn) {
                Text(
                    if (state.agentOn) "It needs Buddy can see and use your phone, above, which is off now." else "Turn on Buddy can see and use your phone, above, first.",
                    color = colors.muted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }
        Switch(
            checked = state.agentOn,
            onCheckedChange = onChange,
            enabled = state.lookOn || state.agentOn,
            colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
        )
    }
}

/**
 * Listen for "Hey <name>": the microphone stays on and nothing leaves the phone until the name is heard. Off until the
 * person turns it on; Test it counts the wakes it hears for ten seconds.
 */
@Composable
private fun WakeRow(state: SettingsState, onChange: (Boolean) -> Unit, test: () -> Unit) {
    val colors = Buddy.colors
    val name = state.name.trim().ifEmpty { AppSettings.CHARACTERS.firstOrNull { it.first == state.characterId }?.second.orEmpty() }
    Column(Modifier.rowPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text(VoiceWords.WakeLines.label(name, state.wakeNameHeard))
                Text(VoiceWords.WakeLines.privacy(name, state.wakeNameHeard), color = colors.muted, style = MaterialTheme.typography.bodySmall)
            }
            Switch(
                checked = state.wakeOn,
                onCheckedChange = onChange,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
            )
        }
        if (state.wakeOn) {
            Row(Modifier.padding(top = 8.dp)) { Secondary("Test it", onClick = { if (!state.wakeTesting) test() }) }
        }
        StatusLine(state.wakeLine)
        if (state.wakeOn && state.wakeListening) {
            // A name the model can't hear (not Buddy itself) is a hint, not a stop: "Hey Buddy" still works.
            val unheard = state.name.isNotBlank() && VoiceWords.wakePhrase(state.name) != "hey buddy" && !state.wakeNameHeard
            Text(if (unheard) VoiceWords.WakeLines.cantListen(state.name) else VoiceWords.WakeLines.SPELLING_HINT, color = colors.muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
        }
    }
}

/** Buddy's voice: Automatic (the most natural English voice on the phone) or one of the English voices, and Play. */
@Composable
private fun VoiceRow(state: SettingsState, model: SettingsModel) {
    val colors = Buddy.colors
    val context = LocalContext.current
    var open by remember { mutableStateOf(false) }
    val auto = model.automaticLabel(state)
    val chosen = state.voices.firstOrNull { it.first == state.voiceName }?.second ?: auto
    Column(Modifier.rowPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Buddy's voice", Modifier.weight(1f))
            Box(Modifier.widthIn(max = 220.dp)) {
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clip(ROUNDED)
                        .border(1.dp, colors.line, ROUNDED)
                        .selectable(selected = open, role = Role.DropdownList, onClick = { open = true })
                        .semantics { contentDescription = "Buddy's voice" }
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(chosen, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text("▾", color = colors.muted)
                }
                DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                    DropdownMenuItem(text = { Text(auto) }, onClick = { open = false; model.setVoice(null) })
                    for ((name, label) in state.voices) {
                        DropdownMenuItem(text = { Text(label) }, onClick = { open = false; model.setVoice(name) })
                    }
                }
            }
        }
        Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Secondary("Play", onClick = model::playVoice)
            Secondary("Voice settings", onClick = { context.openVoiceSettings() })
        }
        Text("For a more natural voice, install Google's voices: Settings → Text-to-speech.", color = colors.muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp))
    }
}

/**
 * The natural voice (Kokoro): a switch that gets the model (a big download, on Wi-Fi only) and what is happening to it, then
 * the voice to choose, Play and Remove. Next to Buddy's voice, which is the phone's own and what Buddy uses until this is ready.
 */
@Composable
private fun NaturalVoiceRow(state: SettingsState, model: SettingsModel) {
    val colors = Buddy.colors
    val natural = state.natural
    var open by remember { mutableStateOf(false) }
    val chosen = model.naturalVoices.firstOrNull { it.id == state.naturalVoice }?.label ?: model.naturalVoices.firstOrNull()?.label.orEmpty()
    Column(Modifier.rowPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text(NaturalLines.LABEL)
                Text(model.naturalAbout, color = colors.muted, style = MaterialTheme.typography.bodySmall)
            }
            Switch(
                checked = natural.on,
                onCheckedChange = model::setNaturalOn,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
            )
        }
        if (natural.line.isNotEmpty()) {
            Text(
                natural.line,
                color = if (natural.problem) colors.error else colors.muted,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(top = 6.dp),
            )
        }
        if (natural.on && natural.ready) {
            Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(NaturalLines.VOICE, Modifier.weight(1f))
                Box(Modifier.widthIn(max = 220.dp)) {
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(ROUNDED)
                            .border(1.dp, colors.line, ROUNDED)
                            .selectable(selected = open, role = Role.DropdownList, onClick = { open = true })
                            .semantics { contentDescription = "Natural voice" }
                            .padding(horizontal = 12.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(chosen, Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("▾", color = colors.muted)
                    }
                    DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                        for (voice in model.naturalVoices) {
                            DropdownMenuItem(text = { Text(voice.label) }, onClick = { open = false; model.setNaturalVoice(voice.id) })
                        }
                    }
                }
            }
            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Secondary(NaturalLines.PLAY, onClick = model::playVoice)
                Secondary(NaturalLines.REMOVE, onClick = model::removeNatural)
            }
        } else if (natural.on && natural.problem) {
            Row(Modifier.padding(top = 8.dp)) { Secondary(NaturalLines.REMOVE, onClick = model::removeNatural) }
        }
    }
}

/** Android's text-to-speech settings, where the voices are installed. */
private fun android.content.Context.openVoiceSettings() {
    val intent = android.content.Intent("com.android.settings.TTS_SETTINGS").addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
    try { startActivity(intent) } catch (_: android.content.ActivityNotFoundException) {
        runCatching { startActivity(android.content.Intent(android.provider.Settings.ACTION_SETTINGS).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) }
    }
}

/** A plain switch with a line of words under its title. */
@Composable
private fun SwitchRow(title: String, about: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val colors = Buddy.colors
    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title)
            Text(about, color = colors.muted, style = MaterialTheme.typography.bodySmall)
        }
        Switch(
            checked = checked,
            onCheckedChange = onChange,
            colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
        )
    }
}

/**
 * Only my voice: after "Hey <name>" Buddy answers only the owner. Turning it on gets the voice check (28 MB) and has the
 * person say the phrase five times; the voice stays on this phone. Shown only while Listen for Hey <name> is listening.
 */
@Composable
private fun MyVoiceRow(state: SettingsState, onChange: (Boolean) -> Unit, redo: () -> Unit) {
    val colors = Buddy.colors
    Column(Modifier.rowPadding()) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text(MyVoiceRules.Lines.LABEL)
                Text(MyVoiceRules.Lines.ABOUT, color = colors.muted, style = MaterialTheme.typography.bodySmall)
            }
            Switch(
                checked = state.myVoiceOn || state.myVoiceSetting,
                onCheckedChange = onChange,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
            )
        }
        StatusLine(state.myVoiceLine)
        if (state.myVoiceOn && !state.myVoiceSetting) {
            Row(Modifier.padding(top = 8.dp)) { Secondary(MyVoiceRules.Lines.REDO, onClick = redo) }
        }
    }
}

/**
 * Settings → Instinct: Instinct is the person's own assistant, texted like a friend. The two things Buddy needs (reading its
 * answers, pressing Send), the app it is reached in, Instinct's Telegram name, whether Buddy can reply straight from its
 * notification, and the mode that sends everything typed to it.
 */
@Composable
private fun InstinctSection(
    model: SettingsModel,
    state: SettingsState,
    allowed: Boolean,
    openAccess: () -> Unit,
    pressSend: () -> Unit,
    openAppInfo: () -> Unit,
) {
    val colors = Buddy.colors
    val app = InstinctApp.of(state.instinctApp)
    Text(
        "Your own assistant, in Buddy. Say or type \"ask Instinct to book a table\", and its answer comes back here.",
        color = colors.muted, style = MaterialTheme.typography.bodyMedium,
    )
    Group {
        PermissionRow("Read Instinct's answers", INSTINCT_READS, allowed, openAccess)
        if (!allowed && state.lookMayBeBlocked) UnlockHelp(openAppInfo, UNLOCK_NOTIF_STEPS)
        Hairline()
        PermissionRow("Press Send for you", "In your Instinct chat, only when it shows your request.", state.lookOn, pressSend)
        Hairline()
        Column(Modifier.rowPadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Instinct's app")
            Segmented(
                INSTINCT_APPS, app, onSelect = { model.setInstinctApp(it?.id.orEmpty()) }, role = Role.RadioButton,
            )
            if (app == InstinctApp.TELEGRAM) {
                OutlinedTextField(
                    value = state.instinctTelegram,
                    onValueChange = model::setInstinctTelegram,
                    modifier = Modifier.fillMaxWidth(),
                    label = { Text("Instinct's Telegram username") },
                    singleLine = true,
                    isError = state.instinctTelegramBad,
                    supportingText = if (state.instinctTelegramBad) ({ Text("That isn't a Telegram username.") }) else null,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.None, imeAction = ImeAction.Done),
                    shape = ROUNDED,
                )
            }
        }
        Hairline()
        Column(Modifier.rowPadding(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (state.instinctReady) {
                Text("Connected: Buddy replies straight from Instinct's notification.", color = colors.good, style = MaterialTheme.typography.bodyMedium)
            } else {
                Text(
                    "Not found yet. Send Instinct one message from ${(app ?: InstinctApp.MESSAGES).label}, and leave its chat.",
                    color = colors.muted, style = MaterialTheme.typography.bodyMedium,
                )
                Secondary("Open chat", onClick = model::openInstinctChat)
            }
            Text(
                "Keep Instinct's chat closed while you wait: apps don't notify about a chat on screen.",
                color = colors.muted, style = MaterialTheme.typography.bodySmall,
            )
        }
        Hairline()
        SwitchRow(
            title = "Send everything I type to Instinct",
            about = "Buddy still does quick things itself, like \"open YouTube\" or \"play music\".",
            checked = state.instinctMode,
            onChange = model::setInstinctMode,
        )
    }
    StatusLine(state.lines[Line.INSTINCT])
}

/** What Settings says Buddy reads of Instinct and keeps (the same as BuddyNotifications' KDoc says). */
internal const val INSTINCT_READS =
    "For Instinct, only your Instinct chat is read, in memory only, never saved or sent. This switch also lets Buddy tell you who messaged you when you ask."

// "Instinct's app": the ways to reach it that Buddy can send through (never Signal: there is no way to open a given chat there, and a
// name can be copied); none is picked at first (so the control shows none chosen).
private val INSTINCT_APPS: List<Pair<InstinctApp?, String>> =
    InstinctApp.entries.filter { it != InstinctApp.SIGNAL }.map { it to (if (it == InstinctApp.APP) "Instinct app" else it.label) }

/**
 * Android blocked Buddy can see and use your phone ("Restricted setting"), as it does for an app that did not come from an app
 * store: how to unlock it, once, on Buddy's App info page. `steps` are the words for what was blocked (Notification access has its own).
 */
@Composable
private fun UnlockHelp(openAppInfo: () -> Unit, steps: List<String> = UNLOCK_STEPS) {
    val colors = Buddy.colors
    Column(Modifier.rowPadding(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text("Android says \"Restricted setting\"? Unlock it once:", fontWeight = FontWeight.Medium)
        steps.forEachIndexed { i, step ->
            Text("${i + 1}. $step", color = colors.muted, style = MaterialTheme.typography.bodySmall)
        }
        Primary("Open App info", modifier = Modifier.fillMaxWidth(), onClick = openAppInfo)
    }
}

/** Google's "prominent disclosure": what the Accessibility service is for, before Android's settings open. */
@Composable
private fun LookDisclosure(mayBeBlocked: Boolean, proceed: () -> Unit, dismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text("Buddy can see and use your phone") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                // The same words as Android shows under the service in its Accessibility settings (look_service.xml).
                Text(stringResource(R.string.look_service_description))
                Text(lookSteps(mayBeBlocked), fontWeight = FontWeight.Medium)
            }
        },
        confirmButton = { TextButton(proceed, shape = ROUNDED) { Text("Continue") } },
        dismissButton = { TextButton(dismiss, shape = ROUNDED) { Text("Not now") } },
        containerColor = Buddy.colors.card,
        titleContentColor = Buddy.colors.fg,
        textContentColor = Buddy.colors.fg,
    )
}

/** Allowed or not: "Allowed ✓" in green, else the button that asks for it. */
@Composable
private fun PermissionRow(title: String, what: String, granted: Boolean, allow: () -> Unit) {
    Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Text(title)
            Text(what, color = Buddy.colors.muted, style = MaterialTheme.typography.bodySmall)
        }
        if (granted) Text("Allowed ✓", color = Buddy.colors.good, fontWeight = FontWeight.Medium) else Secondary("Allow", onClick = allow)
    }
}

/**
 * What Buddy knows about you, as the desktop's Settings → Memory: the facts, each with ✕, a box to add one, the
 * switch "Learn about me from chats", and Forget everything, which asks first. Signed in, the facts are kept with the
 * account, and the line above them says so.
 */
@Composable
private fun MemorySection(model: SettingsModel, state: SettingsState, facts: List<Fact>, signedIn: Boolean) {
    val colors = Buddy.colors
    Text(memoryWhere(signedIn), color = colors.muted, style = MaterialTheme.typography.bodyMedium)
    Group {
        if (facts.isEmpty()) {
            Text(
                "Nothing yet. Tell Buddy about yourself in a chat, or add something here.",
                Modifier.rowPadding(),
                color = colors.muted,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
        facts.forEachIndexed { i, fact ->
            if (i > 0) Hairline()
            Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(fact.text, Modifier.weight(1f))
                IconButton(
                    onClick = { model.forgetFact(fact.id) },
                    modifier = Modifier.semantics { contentDescription = "Forget: ${fact.text}" },
                ) {
                    Text("✕", Modifier.clearAndSetSemantics {}, color = colors.muted)
                }
            }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val add = { model.addFact() }
        OutlinedTextField(
            value = state.newFact,
            onValueChange = model::setNewFact,
            modifier = Modifier.weight(1f).semantics { contentDescription = "Something Buddy should know about you" },
            placeholder = { Text("Something about you, like “My boss is Mr. Sharma.”", color = colors.muted) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { add() }),
            shape = ROUNDED,
        )
        Primary("Add", enabled = state.newFact.isNotBlank(), onClick = { add() })
    }
    Group {
        Row(Modifier.rowPadding(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(Modifier.weight(1f)) {
                Text("Learn about me from chats")
                Text(
                    "When it's off, Buddy saves nothing new, and still uses what it knows.",
                    color = colors.muted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Switch(
                checked = state.learning,
                onCheckedChange = model::setLearning,
                colors = SwitchDefaults.colors(checkedTrackColor = colors.accent, checkedThumbColor = colors.accentFg),
            )
        }
    }
    if (facts.isNotEmpty()) Secondary("Forget everything", onClick = model::askForgetAll)
    StatusLine(state.lines[Line.MEMORY])
}

/** Forget everything, once more: "Forget all N things?" with Cancel and Forget. */
@Composable
private fun ForgetAllDialog(count: Int, signedIn: Boolean, forget: () -> Unit, cancel: () -> Unit) {
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text(forgetAllQuestion(count)) },
        text = { Text(forgetAllWhat(signedIn)) },
        confirmButton = {
            TextButton(forget, shape = ROUNDED, colors = ButtonDefaults.textButtonColors(contentColor = Buddy.colors.error)) { Text("Forget") }
        },
        dismissButton = { TextButton(cancel, shape = ROUNDED) { Text("Cancel") } },
        containerColor = Buddy.colors.card,
        titleContentColor = Buddy.colors.fg,
        textContentColor = Buddy.colors.fg,
    )
}

/**
 * The version, and "Update now" when a newer Buddy for Android is out (update/Updater.kt), as the Mac's Settings: up to
 * date, checking, ready (Update now), Android's "Install unknown apps" to allow once, downloading, installing (Android
 * asks), or why it did not work (Try again).
 */
@Composable
private fun UpdateRow(update: UpdateState, on: SettingsCallbacks) {
    val colors = Buddy.colors
    val small = MaterialTheme.typography.bodySmall
    Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (update) {
            UpdateState.Unknown, UpdateState.UpToDate -> {
                val upToDate = if (update == UpdateState.UpToDate) " · up to date" else ""
                Text("Buddy ${BuildConfig.VERSION_NAME}$upToDate", color = colors.muted, style = small, textAlign = TextAlign.Center)
                TextButton(on.checkUpdate) { Text("Check for updates", style = small) }
            }
            UpdateState.Checking -> Text("Checking for updates…", color = colors.muted, style = small)
            is UpdateState.Available -> {
                Text("Buddy ${update.release.version} is ready (you have ${BuildConfig.VERSION_NAME})", fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center)
                Primary("Update now", onClick = on.updateNow)
            }
            is UpdateState.NeedsPermission -> {
                Text("To update, allow Buddy to install apps. Android asks this once.", color = colors.muted, style = small, textAlign = TextAlign.Center)
                Primary("Allow", onClick = on.updateNow)
            }
            is UpdateState.Downloading -> {
                val percent = (update.fraction * 100).toInt()
                Text("Downloading Buddy ${update.release.version}… $percent%", color = colors.muted, style = small)
                LinearProgressIndicator({ update.fraction }, Modifier.fillMaxWidth(0.7f), color = colors.accent, trackColor = colors.track)
            }
            is UpdateState.Installing -> Text("Installing Buddy ${update.release.version}. Android asks you to confirm.", color = colors.muted, style = small, textAlign = TextAlign.Center)
            is UpdateState.Failed -> {
                Text(update.message, color = colors.error, style = small, textAlign = TextAlign.Center)
                Secondary("Try again", onClick = if (update.release != null) on.updateNow else on.checkUpdate)
            }
        }
    }
}

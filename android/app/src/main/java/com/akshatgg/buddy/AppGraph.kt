package com.akshatgg.buddy

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Telephony
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.account.CredentialManagerGoogle
import com.akshatgg.buddy.account.FirebaseAuthApi
import com.akshatgg.buddy.account.GoogleIdTokens
import com.akshatgg.buddy.agent.AgentBridge
import com.akshatgg.buddy.agent.AgentPrompt
import com.akshatgg.buddy.agent.AgentSwitch
import com.akshatgg.buddy.agent.AndroidPhoneDevice
import com.akshatgg.buddy.agent.AppRef
import com.akshatgg.buddy.agent.PhoneAgent
import com.akshatgg.buddy.agent.PhoneHands
import com.akshatgg.buddy.agent.PhoneJobs
import com.akshatgg.buddy.agent.RouterBrain
import com.akshatgg.buddy.agent.RunnerLines
import com.akshatgg.buddy.agent.Safety
import com.akshatgg.buddy.agent.ScreenHands
import com.akshatgg.buddy.agent.ServiceHands
import com.akshatgg.buddy.bubble.Mood
import com.akshatgg.buddy.capture.JobPicture
import com.akshatgg.buddy.capture.ProjectionShots
import com.akshatgg.buddy.capture.ScreenCapture
import android.util.Log
import com.akshatgg.buddy.ai.Action
import com.akshatgg.buddy.ai.Answer
import com.akshatgg.buddy.ai.AskInput
import com.akshatgg.buddy.ai.KeySaver
import com.akshatgg.buddy.ai.Prompts
import com.akshatgg.buddy.ai.Router
import com.akshatgg.buddy.ai.providers.Providers
import com.akshatgg.buddy.apps.Launcher
import com.akshatgg.buddy.apps.PhoneLauncher
import com.akshatgg.buddy.bubble.BubbleBus
import com.akshatgg.buddy.bubble.LookService
import com.akshatgg.buddy.calls.AndroidPhoneBook
import com.akshatgg.buddy.calls.PhoneBook
import com.akshatgg.buddy.calls.RingWatch
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.cloud.MemorySyncer
import com.akshatgg.buddy.instinct.InstinctAlone
import com.akshatgg.buddy.instinct.InstinctApp
import com.akshatgg.buddy.instinct.InstinctChoice
import com.akshatgg.buddy.instinct.InstinctHub
import com.akshatgg.buddy.instinct.InstinctSender
import com.akshatgg.buddy.instinct.InstinctWords
import com.akshatgg.buddy.instinct.PhoneInstinctApps
import com.akshatgg.buddy.instinct.TimedValue
import com.akshatgg.buddy.instinct.ServiceInstinctScreen
import com.akshatgg.buddy.notify.BuddyNotifications
import com.akshatgg.buddy.ui.common.notificationAccessOn
import com.akshatgg.buddy.voice.VoiceWords
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import com.akshatgg.buddy.core.Shared
import com.akshatgg.buddy.message.PhoneWhatsApp
import com.akshatgg.buddy.message.WhatsApp
import com.akshatgg.buddy.net.Http
import com.akshatgg.buddy.notify.NotifStore
import com.akshatgg.buddy.net.UrlConnectionHttp
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.Facts
import com.akshatgg.buddy.store.KeyValue
import com.akshatgg.buddy.store.KeystoreSecrets
import com.akshatgg.buddy.store.Memory
import com.akshatgg.buddy.store.MemorySync
import com.akshatgg.buddy.store.Secrets
import com.akshatgg.buddy.store.SharedPrefsKeyValue
import com.akshatgg.buddy.typing.ServiceTypeIn
import com.akshatgg.buddy.typing.TypeIn
import com.akshatgg.buddy.ui.common.installer
import com.akshatgg.buddy.ui.settings.mayBeRestricted
import com.akshatgg.buddy.update.ApkInstaller
import com.akshatgg.buddy.update.Updater
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.akshatgg.buddy.apps.AppOpener
import com.akshatgg.buddy.calls.AndroidCallLog
import com.akshatgg.buddy.calls.AndroidNameLookup
import com.akshatgg.buddy.calls.AndroidPhoneState
import com.akshatgg.buddy.calls.CallInfo
import com.akshatgg.buddy.calls.PhoneCaller
import com.akshatgg.buddy.calls.PhoneDialer
import com.akshatgg.buddy.calls.ServiceCallScreen
import com.akshatgg.buddy.calls.WhatsAppCaller
import com.akshatgg.buddy.calls.phoneFormat
import com.akshatgg.buddy.message.Messenger
import com.akshatgg.buddy.message.ServiceChatScreen
import com.akshatgg.buddy.notify.NotifReader
import com.akshatgg.buddy.ui.panel.PanelHands
import com.akshatgg.buddy.ui.panel.PanelModel
import com.akshatgg.buddy.voice.HandsFree
import com.akshatgg.buddy.voice.HearingHealth
import com.akshatgg.buddy.voice.HearingModelFile
import com.akshatgg.buddy.voice.WakeTokens
import com.akshatgg.buddy.voice.WakeVocab
import com.akshatgg.buddy.voice.SpokenChat
import com.akshatgg.buddy.voice.WakeRules
import com.akshatgg.buddy.quick.PhoneQuickDevice
import com.akshatgg.buddy.quick.QuickRunner
import com.akshatgg.buddy.voice.AudioRecordSource
import com.akshatgg.buddy.voice.Ears
import com.akshatgg.buddy.voice.KeyguardLock
import com.akshatgg.buddy.voice.Lock
import com.akshatgg.buddy.voice.PhoneTalkBack
import com.akshatgg.buddy.voice.TalkBack
import com.akshatgg.buddy.voice.TtsSpeaker
import com.akshatgg.buddy.voice.AndroidUnmetered
import com.akshatgg.buddy.voice.AudioTrackSink
import com.akshatgg.buddy.voice.KokoroSpeaker
import com.akshatgg.buddy.voice.LineCache
import com.akshatgg.buddy.voice.RangeDownload
import com.akshatgg.buddy.voice.NaturalVoice
import com.akshatgg.buddy.voice.SherpaKokoroEngine
import com.akshatgg.buddy.voice.TtsModelFile
import com.akshatgg.buddy.voice.MyVoice
import com.akshatgg.buddy.voice.SharedEmbedder
import com.akshatgg.buddy.voice.SharedSpotters
import com.akshatgg.buddy.voice.SherpaEmbedder
import com.akshatgg.buddy.voice.SpeakerModelFile
import com.akshatgg.buddy.voice.VoskSpotters
import com.akshatgg.buddy.voice.Voice
import com.akshatgg.buddy.voice.VoiceModel
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * Every long-lived object, made once for the process and shared, as the Mac's main.js makes its store, secrets,
 * account, cloud and ai once. BuddyApp makes the real one at launch. The network, the stores, the Google picker and
 * the AI's answers can be passed in, so that an instrumented test can make a graph with fakes and put it in `instance`
 * before it starts an activity.
 */
class AppGraph(
    context: Context,
    val http: Http = UrlConnectionHttp(),
    val kv: KeyValue = SharedPrefsKeyValue(context, "buddy"),
    // One for the whole process: two could each make the keystore key at the same moment, and one would be lost.
    val secrets: Secrets = KeystoreSecrets(SharedPrefsKeyValue(context, "secrets")),
    val google: GoogleIdTokens = CredentialManagerGoogle(BuildConfig.GOOGLE_WEB_CLIENT_ID),
    ask: (suspend (Action, AskInput) -> Answer)? = null,
) {
    val appContext: Context = context.applicationContext
    val shared: Shared = Shared.load(context)
    val settings = AppSettings(kv)
    val providers = Providers(shared, http)
    val prompts = Prompts(shared)
    val account = Account(kv, secrets, BuildConfig.FIREBASE_API_KEY.ifEmpty { null }?.let { FirebaseAuthApi(http, it) })
    val cloud = CloudClient(http, BuildConfig.SERVER_URL, account, settings)

    /** What the phone's jobs show: the chat that started one, the head's speech bubble and thinking, and the notification (Stop, Yes / No). */
    val agentBridge = AgentBridge(
        say = BubbleBus::say,
        thinking = { BubbleBus.mood(if (it) Mood.THINKING else Mood.IDLE) },
        sayQuestion = { BubbleBus.say(it, onTap = { BubbleBus.openChat() }) },
    )

    /** The screenshot agreement of one job on Android 8 to 10 (capture/JobPicture.kt): asked by the panel that is on screen. */
    val jobPicture = JobPicture()

    /**
     * Use my phone for me (agent/PhoneAgent.kt): one job at a time, the chat's "do" kind. The hands are LookService's, and below Android
     * 11 its pictures come from MediaProjection (agreed once per job). The AI is the router's (the server's free AI, or the person's key).
     */
    val phoneAgent: PhoneAgent by lazy {
        val legacy = ProjectionShots(ScreenCapture(appContext)) { jobPicture.consent }
        PhoneAgent(
            data = shared.agent,
            switch = object : AgentSwitch {
                override val on: Boolean get() = settings.agentOn
                override var agreed: Boolean
                    get() = settings.agentAgreed
                    set(v) { settings.agentAgreed = v }
            },
            lookOn = lookEnabled,
            brainInfo = router::brainInfo,
            brain = { _, jobId ->
                RouterBrain(router::agentStep, AgentPrompt(shared.agent), jobId, ::firstName, { facts.facts().map { it.text } })
            },
            hands = {
                val screen = ScreenHands.current()
                (screen as? ServiceHands)?.legacyShots = legacy
                // The agent's opener never starts a password manager (the chat's own "open Bitwarden" is the person's own request: not this).
                val safety = Safety(shared.agent.safety)
                val opener = AppOpener(launcher, vet = { app -> if (safety.isPasswordApp(AppRef(app.label, app.pkg))) "I don't open password apps." else null })
                PhoneHands(screen, shared.agent, opener, AndroidPhoneDevice(appContext))
            },
            ui = agentBridge,
            lock = lock,
            talkBack = talkBack,
            myVoiceOn = { settings.myVoiceOn },
            freeGrid = { cloud.free.value?.agentGrid == true },
            projection = if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) ({ jobPicture.ask() }) else null,
            projectionDone = jobPicture::release,
            log = { Log.i("Buddy", it) },
        )
    }

    /** The phone's jobs as the chat sees them. */
    val phoneJobs: PhoneJobs by lazy { PhoneJobs(phoneAgent, agentBridge, { settings.agentOn }, lookEnabled, RunnerLines(shared.agent), { settings.buddyOn }) }

    /** "Update now" (update/Updater.kt): the newest Android release on GitHub, downloaded and installed over this one. */
    val updater: Updater by lazy {
        Updater(
            http, BuildConfig.VERSION_NAME, File(appContext.cacheDir, "updates"), kv,
            CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate),
            download = ApkInstaller::download,
            canInstall = { ApkInstaller.canInstall(appContext) },
            install = { apk -> ApkInstaller.install(appContext, apk) },
        )
    }
    /** Buddy's ears (voice/VoiceModel.kt): the Vosk model, downloaded from Buddy's release the first time it is needed. */
    val voiceModel: VoiceModel by lazy { VoiceModel(File(appContext.filesDir, "voice-model"), shared.voiceModel, ApkInstaller::download, scope) }
    /** Buddy's sharper ears (voice/HearingModelFile.kt): the 4.5 MB keyword model and voice detector, downloaded when the wake switch is turned on. */
    val hearingModel: HearingModelFile by lazy { HearingModelFile(File(appContext.filesDir, "voice-model"), shared.hearingModel, ApkInstaller::download, scope) }
    /** The word pieces of the keyword model, so that any name can be a wake word (voice/WakeTokens.kt). */
    val wakeVocab: WakeVocab by lazy { WakeVocab.parse(appContext.assets.open("wake-vocab.json").bufferedReader().use { it.readText() }) }
    /** Whether the sharper ears are the ones that listen: their model is there and they have not broken twice in a minute. */
    val hearingHealth = HearingHealth()
    fun sharperEars(): Boolean = hearingModel.ready() && !hearingHealth.gaveUp
    /** Whether "Hey <name>" can be heard besides "Hey Buddy", by the engine that listens (the sharper ears hear any name their pieces can write). */
    fun nameHeard(name: String): Boolean =
        if (sharperEars()) runCatching { WakeTokens.nameHeard(name, wakeVocab) }.getOrDefault(false) else WakeRules.nameHeard(name, shared.voiceModelMissing)
    val router = Router(account, cloud, settings, secrets, providers, prompts, shared.agent)
    val keySaver = KeySaver(settings, secrets, providers)
    val memory = Memory(kv, MemorySync(shared))

    /** Whether Buddy can see and use your phone (LookService) is on in Android's Accessibility settings. */
    val lookEnabled: () -> Boolean = { LookService.isEnabled(context) }

    /** Whether Android may block Buddy can see and use your phone until restricted settings are allowed (mayBeRestricted). */
    val lookMayBeBlocked: Boolean by lazy { mayBeRestricted(Build.VERSION.SDK_INT, context.installer()) }

    /** A Voice for a screen with a 🎤: PCM from the microphone in memory, written down by Buddy's server (voice/Voice.kt). */
    private fun newVoice(early: Boolean) =
        Voice(
            mic = { AudioRecordSource() },
            transcribe = { audio, mime -> cloud.transcribe(audio, mime) },
            voiceOn = { cloud.voiceOn() },
            mood = BubbleBus::mood,
            early = early,
            mayEarly = { settings.buddyOn },
        )

    /** The Fix sheet's and Claude mode's 🎤: no early writing down (what is said goes to Claude, or a box to edit). */
    val voiceFactory: (Context) -> Voice = { newVoice(early = false) }

    /** Instant commands (quick/QuickRun.kt): open, search, volume, media; tried before the AI by the panel and the hands-free chat. */
    val quick: QuickRunner by lazy { QuickRunner(PhoneQuickDevice(appContext), AppOpener(launcher), { listOf(settings.buddyName) }) }

    /** The panel's 🎤: also writes down early while the person pauses (voice/VoiceEarly.kt). */
    val panelVoiceFactory: (Context) -> Voice = { newVoice(early = true) }

    /**
     * Buddy's voice and ears for a spoken chat (voice/TalkBack.kt): TextToSpeech, and yes or no on the phone. The model
     * is fetched in the background the first time Buddy asks out loud; until it is there, the answer goes to the server.
     */
    /** The one Vosk model of this process, loaded when first needed and reused for every question (voice/Spotter.kt). */
    /** The voice-check model for "Only my voice" (voice/SpeakerModelFile.kt), downloaded the first time it is switched on. */
    val speakerModel: SpeakerModelFile by lazy { SpeakerModelFile(File(appContext.filesDir, "voice-model"), shared.speakerModel, ApkInstaller::download, scope) }

    /** The voice-check engine, loaded once (voice/Embedder.kt), and the owner's voice (voice/MyVoice.kt, filesDir/my-voice.json). */
    val embedder: SharedEmbedder by lazy { SharedEmbedder(speakerModel::ready, { speakerModel.generation }, { SherpaEmbedder(speakerModel.file()) }) }
    val myVoice: MyVoice by lazy { MyVoice(File(appContext.filesDir, "my-voice.json"), shared.speakerModel, embedder::get, { settings.myVoiceOn }, { settings.myVoiceOn = it }) }

    val spotters: SharedSpotters by lazy {
        SharedSpotters(ready = voiceModel::ready, generation = { voiceModel.generation }, load = { VoskSpotters(voiceModel.folder()) })
    }
    /** The phone's own TextToSpeech voice (voice/Speaker.kt): what Buddy speaks with unless the natural voice is on and ready. */
    val phoneSpeaker: TtsSpeaker by lazy { TtsSpeaker(appContext) { settings.voiceName } }

    /** The natural voice (voice/NaturalVoice.kt): Kokoro, fetched on Wi-Fi when the person turns it on, and where its choices are kept. */
    val naturalVoice: NaturalVoice by lazy {
        val spec = shared.ttsModel
        val model = TtsModelFile(File(appContext.filesDir, "tts-model"), spec, RangeDownload::download, AndroidUnmetered(appContext), scope)
        NaturalVoice(settings, model, shared.ttsVoices, shared.defaultTtsVoice, shared.ttsModelMb, scope)
    }

    /** Buddy's voice for every spoken line, and for Settings' Play: natural when it is on and ready, else the phone's own. */
    val speaker: KokoroSpeaker by lazy {
        KokoroSpeaker(
            natural = naturalVoice, fallback = phoneSpeaker, paths = naturalVoice.model::paths,
            loadEngine = { SherpaKokoroEngine(it) }, newSink = { AudioTrackSink(it) },
            cache = LineCache(File(appContext.filesDir, "tts-cache"), shared.ttsModel.name), fixedLines = shared.ttsFixedLines,
            scope = scope, work = Dispatchers.Default, io = Dispatchers.IO,
            onFirstSound = { Log.i("Buddy", "natural voice: first sound ${it.ms} ms after the line was asked for (${if (it.fromCache) "from the cache" else if (it.cold) "engine cold" else "engine warm"}, ${it.chunks} chunk${if (it.chunks == 1) "" else "s"}, first chunk ${it.madeMs} ms for ${it.audioMs} ms of speech)") },
        )
    }
    val talkBack: TalkBack by lazy {
        val ears = Ears(
            mic = { AudioRecordSource() },
            spotters = { spotters.get() },
            missing = { shared.voiceModelMissing }, // words the model lacks: not offered, and the server hears the answer too
            transcribe = { audio, mime -> cloud.transcribe(audio, mime) },
            mayEarly = { settings.buddyOn }, // a request is written down early only while Buddy is on
        )
        PhoneTalkBack(speaker, ears, voiceModel, { audio, mime -> cloud.transcribe(audio, mime) },
            warm = { scope.launch(Dispatchers.Default) { spotters.warm() }; speaker.warm() })
    }
    val lock: Lock by lazy { KeyguardLock(appContext) }

    /**
     * What follows "Hey <name>" (voice/HandsFree.kt): a chat of its own, not the panel's, that answers out loud. It has
     * no screen picture and no permission questions: its hands never ask (a permission Buddy does not hold is a no).
     * Off screen, what it says shows in the speech bubble (showSpoken); HandsFreeChatActivity puts it on screen.
     */
    val handsFreeChat: PanelModel by lazy {
        fun held(p: String) = ContextCompat.checkSelfPermission(appContext, p) == PackageManager.PERMISSION_GRANTED
        val hands = PanelHands(
            contacts = { held(Manifest.permission.READ_CONTACTS) },
            allow = { held(it) },
            // When the person has opened this chat on screen (HandsFreeChatActivity), a phone job's taps must not land on it.
            stepAside = {
                val aside = handsFreeAside
                if (aside != null) {
                    aside()
                    delay(HANDS_FREE_ASIDE_MS)
                }
            },
            screen = { null },
        )
        val model = PanelModel(
            ask = this.ask,
            scope = scope,
            bubble = BubbleBus::send,
            typeIn = typeIn,
            facts = facts,
            talkBack = talkBack,
            lock = lock,
            hands = hands,
            messaging = Messenger(whatsApp, ServiceChatScreen(appContext), contactsAllowed = hands.contacts),
            apps = AppOpener(launcher),
            phone = PhoneCaller(phoneBook, PhoneDialer(appContext), contactsAllowed = hands.contacts, callsAllowed = { hands.allow(Manifest.permission.CALL_PHONE) }),
            whatsAppCalls = WhatsAppCaller(whatsApp, ServiceCallScreen(appContext)),
            callInfo = CallInfo(AndroidPhoneState(appContext), { ringWatch.now }, AndroidCallLog(appContext), AndroidNameLookup(appContext), allowed = hands.allow, format = phoneFormat(appContext)),
            notifs = NotifReader(on = { NotificationManagerCompat.getEnabledListenerPackages(appContext).contains(appContext.packageName) }, recent = notifs::recent),
            firstName = ::firstName,
            maxMessage = shared.limitInstruction,
            maxSelection = shared.limitText,
            readyLine = "Open me and ask again, and I'll write it.",
            showSpoken = true,
            quick = quick,
            agent = phoneJobs,
            instinct = instinct,
            names = { listOf(settings.buddyName) },
        )
        model
    }

    /**
     * Moves the hands-free chat out of the way, while its screen is up (HandsFreeChatActivity sets it in onStart and clears it in
     * onStop): a phone job it started must not tap on top of it.
     */
    @Volatile var handsFreeAside: (() -> Unit)? = null

    /** What follows "Hey <name>" (voice/HandsFree.kt), on handsFreeChat. */
    val handsFree: HandsFree by lazy {
        val model = handsFreeChat
        val chat = object : SpokenChat {
            override fun open() = model.open()
            override fun hidden() = model.hidden()
            override val onScreen: Boolean get() = model.onScreen
            override fun sendSpoken(text: String) = model.sendSpoken(text)
            override suspend fun converse(text: String, heardWithoutName: Boolean) = model.converse(text, heardWithoutName)
            override val busy: Boolean get() = model.state.value.busy
        }
        HandsFree(chat, talkBack, { audio, mime -> cloud.transcribe(audio, mime) }, { settings.buddyName }, BubbleBus::say, { nameHeard(settings.buddyName) })
    }

    /** How the panel and the Fix sheet ask the AI: through the router, unless a test answers instead. */
    val ask: suspend (Action, AskInput) -> Answer = ask ?: router::ask

    /** Buddy can see and use your phone: the box the person types in, through LookService. */
    val typeIn: TypeIn = ServiceTypeIn(appContext)

    /** Message a friend: who is on WhatsApp in the phone's contacts, and their chat (message/WhatsApp.kt). */
    val whatsApp: WhatsApp by lazy { PhoneWhatsApp(appContext) }

    /** Open an app: the phone's home-screen apps (apps/Apps.kt). */
    val launcher: Launcher by lazy { PhoneLauncher(appContext) }

    /** Call someone: the phone's contacts' numbers (calls/PhoneBook.kt). */
    val phoneBook: PhoneBook by lazy { AndroidPhoneBook(appContext) }

    /** Who is calling: the ringing number, heard while the bubble runs (calls/Ringing.kt). */
    val ringWatch: RingWatch by lazy { RingWatch(appContext) }

    /** The default SMS app's package, looked up at most once in a few seconds (every notification asks): used by the hub and BuddyNotifications. */
    val defaultSmsPackage: TimedValue<String?> by lazy { TimedValue(5_000L) { Telephony.Sms.getDefaultSmsPackage(appContext) } }

    /** Notifications heard while Notification access is on, in memory only (notify/Notifs.kt). */
    val notifs = NotifStore()

    /**
     * Instinct, the person's own assistant, asked from the chat (instinct/InstinctHub.kt): the one watch of the process. BuddyNotifications
     * hands it Instinct's conversation (and no other); it sends through Instinct's notification, else Instinct's chat. A line no chat takes
     * goes to the speech bubble, and is said when the request was said, one at a time.
     */
    val instinct: InstinctHub by lazy {
        val apps = PhoneInstinctApps(appContext)
        val screen = ServiceInstinctScreen(appContext) { title, app -> instinct.isName(title, app) } // LookService knows Instinct's chat by the hub's name check
        val sender = InstinctSender(apps, screen, { InstinctChoice(InstinctApp.of(settings.instinctApp), settings.instinctTelegram) })
        val voice = Mutex()
        InstinctHub(
            scope = scope, sender = sender, settings = settings,
            notifsOn = { appContext.notificationAccessOn() },
            defaultSms = defaultSmsPackage::get,
            alone = InstinctAlone { line, aloud ->
                BubbleBus.say(VoiceWords.bubbleLine(line))
                if (aloud) {
                    scope.launch {
                        try {
                            voice.withLock { talkBack.say(InstinctWords.spokenAlone(line)) }
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            Log.w("Buddy", "instinct: could not speak")
                        }
                    }
                }
            },
        )
    }

    /** What Buddy knows about the person, as the chat sees it: the memory on this phone (kept with the account too, signed in). */
    val facts: Facts get() = memory

    /** The signed-in person's first name, or "". */
    fun firstName(): String = account.user.value?.name?.trim()?.split(Regex("\\s+"))?.firstOrNull().orEmpty()

    /**
     * Lives as long as the process, like the objects above. The chat's work runs here, so that Buddy can finish putting
     * text in an app after the Fix with Buddy sheet has stepped out of its way (and closed).
     */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    /** What Buddy knows, kept with the signed-in person's account: synced at start, at a sign-in and after changes. */
    val memorySyncer = MemorySyncer(memory, account.user, cloud::memory, scope)

    init {
        // Instinct's conversation, from the notification listener (the hub is made when its first notification comes).
        BuddyNotifications.instinct = { instinct }
        memorySyncer.start()
        // Whenever the person is signed out (from Settings, or because the server or Firebase turned the sign-in
        // down), their free-mode settings are forgotten, so that the next person does not inherit them (or the
        // admin's menu). The Mac forgets on a sign-in too; here this runs a moment after the change, and could then
        // throw away the settings fetched just after signing in.
        scope.launch {
            account.user.collect { if (it == null) cloud.forget() }
        }
    }

    companion object {
        lateinit var instance: AppGraph
    }
}

// The app the hands-free chat stepped away from becomes the active window again (the panel's own wait, ui/panel/ChatHost.kt).
private const val HANDS_FREE_ASIDE_MS = 400L

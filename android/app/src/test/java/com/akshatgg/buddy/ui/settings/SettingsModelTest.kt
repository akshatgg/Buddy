package com.akshatgg.buddy.ui.settings

import com.akshatgg.buddy.FakeHttp
import com.akshatgg.buddy.TestShared
import com.akshatgg.buddy.account.Account
import com.akshatgg.buddy.cloud.CloudClient
import com.akshatgg.buddy.cloud.FreeSettings
import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.AppSettings
import com.akshatgg.buddy.store.BuddySize
import com.akshatgg.buddy.store.Memory
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import com.akshatgg.buddy.store.MemorySync
import com.akshatgg.buddy.ui.common.Status
import com.akshatgg.buddy.ui.common.Tone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import com.akshatgg.buddy.voice.ModelSpec
import com.akshatgg.buddy.voice.MyVoiceRules
import com.akshatgg.buddy.voice.MyVoiceSettings
import com.akshatgg.buddy.voice.SpeakerModelFile
import com.akshatgg.buddy.voice.SpeakerModelSpec
import com.akshatgg.buddy.voice.VoiceModel
import com.akshatgg.buddy.voice.VoiceWords
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

@OptIn(ExperimentalCoroutinesApi::class) // runTest's clock: advanceTimeBy, runCurrent
class SettingsModelTest {
    private val kv = MemoryKeyValue().apply {
        putString("account.user", """{"uid":"u1","email":"asha@example.com","name":"Asha Rao","photo":""}""")
        putString("cloud", FreeSettings(true, "unlimited", null, 0, false, false, false).toJson())
    }
    private val secrets = MemorySecrets().apply { set("account.refresh", "refresh-token") }
    private val settings = AppSettings(kv)
    private val account = Account(kv, secrets, null)
    private val cloud = CloudClient(FakeHttp { HttpResponse(500, "") }, "", account, settings)

    private val memory = Memory(kv, MemorySync(TestShared.shared))

    private fun CoroutineScope.model() = SettingsModel(account, cloud, settings, memory, this)

    @Test fun buddyOnWaitsForDisplayOverOtherAppsThenComesOnByItself() = runTest {
        val m = model()
        assertFalse(m.setBuddyOn(true, canFloat = false))
        assertFalse(settings.buddyOn)
        assertEquals(Status("Let Buddy float: allow Display over other apps.", Tone.ERROR), m.state.value.lines[Line.BUDDY])
        assertFalse("still not allowed", m.resumed(canFloat = false))
        assertTrue("allowed in the phone's settings meanwhile", m.resumed(canFloat = true))
        assertTrue(settings.buddyOn)
        assertTrue(m.state.value.buddyOn)
        assertNull(m.state.value.lines[Line.BUDDY])
        assertFalse("only once", m.resumed(canFloat = true))
        assertTrue(m.setBuddyOn(false, canFloat = true))
        assertFalse(settings.buddyOn)
    }

    @Test fun usingMyPhoneCannotBeTurnedOnUntilAccessibilityIs() = runTest {
        var accessibility = false
        val m = SettingsModel(account, cloud, settings, memory, this, lookEnabled = { accessibility })
        assertFalse(m.state.value.agentOn)
        m.setAgentOn(true)
        assertFalse(settings.agentOn)
        accessibility = true
        m.setAgentOn(true)
        assertTrue(settings.agentOn)
        assertTrue(m.state.value.agentOn)
        m.setAgentOn(false)
        assertFalse(settings.agentOn)
    }

    @Test fun comingBackShowsBuddyTurnedOffElsewhereAndKeepsTheNameBeingTyped() = runTest {
        settings.buddyOn = true
        val m = model()
        m.setName("Mit")
        settings.buddyOn = false // "Turn off" in the notification
        m.resumed(canFloat = true)
        assertFalse(m.state.value.buddyOn)
        assertEquals("Mit", m.state.value.name)
        assertEquals("Mit", settings.buddyName)
    }

    @Test fun lookWhereITypeShowsWhatAndroidSaysEachTimeSettingsComesBack() = runTest {
        var enabled = false
        val m = SettingsModel(account, cloud, settings, memory, this, lookEnabled = { enabled })
        assertFalse(m.state.value.lookOn)
        enabled = true // turned on in Android's Accessibility settings
        m.resumed(canFloat = true)
        assertTrue(m.state.value.lookOn)
        enabled = false
        m.reload()
        assertFalse(m.state.value.lookOn)
    }

    @Test fun androidsBlockShowsHowToUnlockItOnlyAfterTurnOnLeftItOff() = runTest {
        var enabled = false
        val m = SettingsModel(account, cloud, settings, memory, this, lookEnabled = { enabled }, lookMayBeBlocked = true)
        assertFalse("not asked yet", m.state.value.lookBlocked)
        m.lookAsked() // Continue: off to Android's Accessibility settings
        m.resumed(canFloat = true) // back, still off: Android's "Restricted setting"
        assertTrue(m.state.value.lookBlocked)
        assertTrue("it stays after the app is closed and opened again", SettingsModel(account, cloud, settings, memory, this, lookEnabled = { enabled }, lookMayBeBlocked = true).state.value.lookBlocked)
        enabled = true // unlocked and turned on
        m.resumed(canFloat = true)
        assertFalse(m.state.value.lookBlocked)
        assertFalse("forgotten once on", settings.lookAsked)
    }

    @Test fun aPhoneAndroidDoesNotBlockNeverShowsHowToUnlock() = runTest {
        val m = SettingsModel(account, cloud, settings, memory, this, lookEnabled = { false }, lookMayBeBlocked = false)
        m.lookAsked()
        m.resumed(canFloat = true)
        assertFalse(m.state.value.lookBlocked)
    }

    @Test fun androidBlocksItFrom13ForAppsNotFromThePlayStore() {
        assertTrue(mayBeRestricted(33, null))
        assertTrue(mayBeRestricted(35, "com.google.android.packageinstaller"))
        assertTrue(mayBeRestricted(34, "com.android.chrome"))
        assertFalse("the Play Store", mayBeRestricted(35, "com.android.vending"))
        assertFalse("before Android 13", mayBeRestricted(32, null))
        assertTrue(lookSteps(mayBeBlocked = true).contains("Restricted setting"))
        assertFalse(lookSteps(mayBeBlocked = false).contains("Restricted setting"))
        assertTrue(UNLOCK_STEPS.any { "Allow restricted settings" in it })
    }

    @Test fun aChangeIsSavedAndSaysSoForAFewSeconds() = runTest {
        val m = model()
        assertFalse("the buddy already chosen", m.pick("boy-1"))
        assertTrue(m.pick("girl-1"))
        assertEquals("girl-1", settings.characterId)
        assertEquals(Status("Saved ✓", Tone.GOOD), m.state.value.lines[Line.BUDDY])
        m.setSize(BuddySize.LARGE)
        assertEquals(BuddySize.LARGE, settings.size)
        advanceTimeBy(3001)
        runCurrent()
        assertNull("a success fades", m.state.value.lines[Line.BUDDY])
    }

    @Test fun signingOutForgetsTheFreeModeSettingsToo() = runTest {
        val m = model()
        m.signOut()
        assertNull(account.user.value)
        assertNull(settings.cloud)
        assertNull(cloud.free.value)
        assertEquals(Status("Signed out."), m.state.value.lines[Line.ACCOUNT])
    }

    @Test fun aSignInSaysHowItWent() = runTest {
        val m = model()
        m.signIn { throw BuddyError("sign_in_denied", "You didn't finish signing in with Google. Try again.") }
        runCurrent()
        assertEquals(Status("You didn't finish signing in with Google. Try again.", Tone.ERROR), m.state.value.lines[Line.ACCOUNT])
        assertFalse(m.state.value.signingIn)
        m.signIn {}
        runCurrent()
        assertEquals(Status("Signed in ✓", Tone.GOOD), m.state.value.lines[Line.ACCOUNT])
    }

    // ---- Memory ----

    private fun texts(m: SettingsModel) = m.facts.value.map { it.text }

    @Test fun aFactTypedInIsSavedTheBoxEmptiesAndTheLineSaysSo() = runTest {
        val m = model()
        assertEquals(emptyList<String>(), texts(m))
        m.setNewFact("  My boss is Mr. Sharma. ")
        assertTrue(m.addFact())
        assertEquals(listOf("My boss is Mr. Sharma."), texts(m))
        assertEquals("", m.state.value.newFact)
        assertEquals(Status("Saved ✓", Tone.GOOD), m.state.value.lines[Line.MEMORY])
        advanceTimeBy(3001)
        runCurrent()
        assertNull("a success fades", m.state.value.lines[Line.MEMORY])
    }

    @Test fun aBlankBoxAddsNothingAndSaysNothing() = runTest {
        val m = model()
        m.setNewFact("   ")
        assertFalse(m.addFact())
        assertEquals(emptyList<String>(), texts(m))
        assertNull(m.state.value.lines[Line.MEMORY])
    }

    @Test fun aSecretOrAKnownFactIsRefusedInTheDesktopsWordsAndStaysInTheBox() = runTest {
        val m = model()
        m.setNewFact("My ATM PIN is 1234.")
        assertFalse(m.addFact())
        assertEquals(
            Status("I can't save that. Passwords, PINs, OTPs and long numbers are never saved.", Tone.ERROR),
            m.state.value.lines[Line.MEMORY],
        )
        assertEquals("the box keeps it to change", "My ATM PIN is 1234.", m.state.value.newFact)
        memory.add("My boss is Mr. Sharma.", "chat")
        m.setNewFact("my boss is mr. sharma.")
        assertFalse(m.addFact())
        assertEquals(Status("I already know that.", Tone.ERROR), m.state.value.lines[Line.MEMORY])
        assertEquals(listOf("My boss is Mr. Sharma."), texts(m))
    }

    @Test fun theAddBoxTakesNoMoreThanAFactCanHold() = runTest {
        val m = model()
        m.setNewFact("x".repeat(250))
        assertEquals(200, m.state.value.newFact.length)
    }

    @Test fun withLearningOffAFactTypedInIsStillSaved() = runTest {
        val m = model()
        m.setLearning(false)
        m.setNewFact("My city is Pune.")
        assertTrue(m.addFact())
        assertEquals(listOf("My city is Pune."), texts(m))
    }

    @Test fun whatTheChatLearnsShowsAtOnce() = runTest {
        val m = model()
        memory.add("My boss is Mr. Sharma.", "chat")
        assertEquals(listOf("My boss is Mr. Sharma."), texts(m))
    }

    @Test fun theCrossForgetsOneFact() = runTest {
        val m = model()
        val boss = memory.add("My boss is Mr. Sharma.", "chat")!!
        memory.add("My city is Pune.", "chat")
        m.forgetFact(boss.id)
        assertEquals(listOf("My city is Pune."), texts(m))
        m.forgetFact(boss.id) // gone already: nothing happens
        assertEquals(listOf("My city is Pune."), texts(m))
    }

    @Test fun forgetEverythingAsksFirst() = runTest {
        val m = model()
        m.askForgetAll()
        assertFalse("nothing to forget: nothing to ask", m.state.value.forgetAsked)
        memory.add("My boss is Mr. Sharma.", "chat")
        memory.add("My city is Pune.", "chat")
        m.askForgetAll()
        assertTrue(m.state.value.forgetAsked)
        m.cancelForgetAll()
        assertFalse(m.state.value.forgetAsked)
        assertEquals("Cancel forgets nothing", 2, texts(m).size)
        m.askForgetAll()
        m.forgetAll()
        assertFalse(m.state.value.forgetAsked)
        assertEquals(emptyList<String>(), texts(m))
        assertEquals(Status("Buddy forgot everything.", Tone.GOOD), m.state.value.lines[Line.MEMORY])
        assertTrue("the switch stays as it was", memory.learning)
    }

    @Test fun theQuestionSaysHowManyThings() {
        assertEquals("Forget the 1 thing?", forgetAllQuestion(1))
        assertEquals("Forget all 3 things?", forgetAllQuestion(3))
    }

    @Test fun signedInTheFactsAreSaidToBeKeptWithTheAccountSignedOutOnThisPhone() {
        assertEquals("Buddy learns these from your chats. They stay on this phone.", memoryWhere(signedIn = false))
        assertEquals(
            "Buddy learns these from your chats. They're saved to your account, so your other devices with the same sign-in know them too.",
            memoryWhere(signedIn = true),
        )
        assertEquals("Buddy will forget everything it knows about you on this phone.", forgetAllWhat(signedIn = false))
        assertTrue(forgetAllWhat(signedIn = true).endsWith("on this phone and on your other devices with the same sign-in."))
    }

    @Test fun settingsShownSyncsWhatBuddyKnows() = runTest {
        var syncs = 0
        val m = SettingsModel(account, cloud, settings, memory, this, syncMemory = { syncs++ })
        m.memoryShown()
        m.memoryShown()
        assertEquals(2, syncs)
    }

    @Test fun learnAboutMeFromChatsIsOnByDefaultAndSaved() = runTest {
        val m = model()
        assertTrue(m.state.value.learning)
        m.setLearning(false)
        assertFalse(m.state.value.learning)
        assertFalse(memory.learning)
        assertEquals(Status("Saved ✓", Tone.GOOD), m.state.value.lines[Line.MEMORY])
        assertFalse("a new Settings shows it off", model().state.value.learning)
        memory.learning = true // as if changed elsewhere
        m.setNewFact("half typed")
        m.reload()
        assertTrue(m.state.value.learning)
        assertEquals("what is being typed stays", "half typed", m.state.value.newFact)
    }

    @Test fun fixWhereITypeIsOnByDefaultAndSaved() = runTest {
        val m = model()
        assertTrue(m.state.value.tagOn)
        m.setTagOn(false)
        assertFalse(m.state.value.tagOn)
        assertFalse(settings.tagOn)
        assertEquals(Status("Saved ✓", Tone.GOOD), m.state.value.lines[Line.BUDDY])
        assertFalse("a new Settings shows it off", model().state.value.tagOn)
    }

    @Test fun fixWhereITypeNamesTheTagsThePersonCanType() {
        val rest = " after your text, and Buddy rewrites it in place. Add what you want: @buddy formal, @buddy shorter."
        assertEquals("Type @buddy (or @mira)$rest", tagExplanation("Mira", "boy-1"))
        assertEquals("a blank name is the buddy's own", "Type @buddy (or @anaya)$rest", tagExplanation("  ", "girl-1"))
        assertEquals("a name of two words is no tag", "Type @buddy$rest", tagExplanation("Mr Bean", "boy-1"))
    }

    // ---- Listen for "Hey <name>" ----

    @get:Rule val tmp = TemporaryFolder()

    private val zipped: ByteArray = ByteArrayOutputStream().also { out ->
        ZipOutputStream(out).use { z -> z.putNextEntry(ZipEntry("m/am/final.mdl")); z.write("mdl".toByteArray()); z.closeEntry() }
    }.toByteArray()
    private val sha = MessageDigest.getInstance("SHA-256").digest(zipped).joinToString("") { "%02x".format(it) }
    private var downloads = 0
    private var downloadFails = false

    private fun voiceModel(scope: CoroutineScope, there: Boolean): VoiceModel {
        val m = VoiceModel(
            File(tmp.root, "voice-model"), ModelSpec("m", "https://x/m.zip", sha, zipped.size.toLong()),
            { _, f, _ -> downloads++; if (downloadFails) throw java.io.IOException("offline"); f.writeBytes(zipped) }, scope,
        )
        return m
    }

    private var woke = 0
    private var micHeld = true
    private var missing = emptySet<String>()
    private var testRuns: suspend (Long, () -> Unit) -> Unit = { _, _ -> }
    private var testNotYou: (() -> Unit) -> Unit = { }

    private fun CoroutineScope.wakeModel(there: Boolean = true): SettingsModel {
        val vm = voiceModel(this, there)
        if (there) kotlinx.coroutines.runBlocking { vm.fetch() }
        return SettingsModel(
            account, cloud, settings, memory, this,
            voiceModel = vm, wakeChanged = { woke++ }, micAllowed = { micHeld }, modelMissing = { missing },
            test = { ms, heard, notYou -> testRuns(ms, heard); testNotYou(notYou) },
        )
    }

    @Test fun listenIsOffByDefault() = runTest {
        val m = wakeModel()
        assertFalse(m.state.value.wakeOn)
        assertFalse(settings.wakeOn)
    }

    @Test fun turningItOnWithTheMicrophoneRefusedTurnsItBackOff() = runTest {
        micHeld = false
        val m = wakeModel()
        m.setWakeOn(true)
        assertFalse(settings.wakeOn)
        assertFalse(m.state.value.wakeOn)
        assertEquals(Status("Buddy needs the microphone to hear you. Allow it in Settings.", Tone.ERROR), m.state.value.wakeLine)
        assertEquals(0, woke)
    }

    @Test fun turningItOnSignedOutTurnsItBackOff() = runTest {
        account.signOut()
        val m = wakeModel()
        m.setWakeOn(true)
        assertFalse(settings.wakeOn)
        assertEquals(Status("Sign in to talk to Buddy.", Tone.ERROR), m.state.value.wakeLine)
    }

    @Test fun turningItOnWithoutTheModelGetsItThenChecksTheName() = runTest {
        val m = wakeModel(there = false)
        m.setWakeOn(true)
        assertTrue(settings.wakeOn)
        assertEquals(Status("Getting Buddy's ears ready (36 MB)…", Tone.MUTED), m.state.value.wakeLine)
        runCurrent()
        assertEquals(1, downloads)
        assertNull(m.state.value.wakeLine)
        assertEquals(1, woke)
    }

    @Test fun aFailedDownloadSaysSoAndTurnsItOff() = runTest {
        downloadFails = true
        val m = wakeModel(there = false)
        m.setWakeOn(true)
        runCurrent()
        assertEquals(Status("Couldn't get Buddy's ears ready. Check the internet and try again.", Tone.ERROR), m.state.value.wakeLine)
        assertFalse(settings.wakeOn)
        assertEquals(0, woke)
    }

    @Test fun aNameTheModelLacksStillListensForHeyBuddy() = runTest {
        missing = setOf("xyzzy")
        val m = wakeModel()
        m.setName("Xyzzy")
        m.setWakeOn(true)
        assertTrue(settings.wakeOn)
        assertNull(m.state.value.wakeLine) // no error: it listens
        assertEquals(1, woke)
        assertFalse(m.state.value.wakeNameHeard) // only "Hey Buddy" is named, and the hint says so
        assertTrue(m.state.value.wakeListening)
        m.setName("Rahul") // a name the model knows
        testScheduler.advanceTimeBy(600); testScheduler.runCurrent()
        assertNull(m.state.value.wakeLine)
        assertTrue(m.state.value.wakeNameHeard)
        assertEquals(2, woke)
    }

    @Test fun renamingWithTheSwitchOffStillUpdatesWhichNamesAreHeard() = runTest {
        missing = setOf("aarav")
        val m = wakeModel()
        m.setName("Rahul")
        assertTrue(m.state.value.wakeNameHeard)
        m.setName("Aarav")
        assertFalse(m.state.value.wakeNameHeard)
        m.setName("")
        assertFalse(m.state.value.wakeNameHeard)
        m.setName("Rahul")
        assertTrue(m.state.value.wakeNameHeard)
    }

    @Test fun renamingWaitsForTheTypingToStop() = runTest {
        val m = wakeModel()
        m.setWakeOn(true)
        woke = 0
        for (typed in listOf("R", "Ra", "Rah", "Rahu")) { m.setName(typed); testScheduler.advanceTimeBy(300); testScheduler.runCurrent() }
        assertEquals(0, woke) // a key every 300 ms: nothing looked at yet
        m.setName("Rahul")
        testScheduler.advanceTimeBy(599); testScheduler.runCurrent()
        assertEquals(0, woke)
        testScheduler.advanceTimeBy(1); testScheduler.runCurrent()
        assertEquals(1, woke)
    }

    @Test fun theHintShowsOnlyWhileItListens() = runTest {
        missing = setOf("xyzzy")
        val m = wakeModel()
        assertFalse(m.state.value.wakeListening) // off
        m.setWakeOn(true)
        assertTrue(m.state.value.wakeListening)
        assertEquals("If Test it doesn't hear you, try another spelling of the name.", com.akshatgg.buddy.voice.VoiceWords.WakeLines.SPELLING_HINT)
        m.setName("Xyzzy"); testScheduler.advanceTimeBy(600); testScheduler.runCurrent()
        assertTrue(m.state.value.wakeListening) // a name it cannot hear still listens (for Hey Buddy)
        assertFalse(m.state.value.wakeNameHeard)
        m.setName("Rahul"); testScheduler.advanceTimeBy(600); testScheduler.runCurrent()
        assertTrue(m.state.value.wakeListening)
        m.setWakeOn(false)
        assertFalse(m.state.value.wakeListening)
    }

    @Test fun anEmptyNameBoxIsNotCheckedAgainstTheDefaultName() = runTest {
        missing = setOf("aarav")
        val m = wakeModel()
        m.setWakeOn(true)
        m.setName("Rahul"); testScheduler.advanceTimeBy(600); testScheduler.runCurrent()
        woke = 0
        m.setName("")
        testScheduler.advanceTimeBy(5_000); testScheduler.runCurrent()
        assertEquals(0, woke)
        assertNull(m.state.value.wakeLine)
    }

    @Test fun turningItOffSaysSo() = runTest {
        val m = wakeModel()
        m.setWakeOn(true)
        woke = 0
        m.setWakeOn(false)
        assertFalse(settings.wakeOn)
        assertNull(m.state.value.wakeLine)
        assertEquals(1, woke)
    }

    @Test fun testItCountsEachWakeAndSaysWhenNoneCame() = runTest {
        val m = wakeModel()
        m.setName("Aarav")
        m.setWakeOn(true)
        testRuns = { ms, heard -> assertEquals(10_000L, ms); heard(); heard(); kotlinx.coroutines.delay(ms) }
        m.testWake()
        runCurrent()
        assertTrue(m.state.value.wakeTesting)
        assertEquals(2, m.state.value.wakeHeard)
        assertEquals(Status("Heard you ✓", Tone.GOOD), m.state.value.wakeLine)
        advanceTimeBy(10_000)
        runCurrent()
        assertFalse(m.state.value.wakeTesting)
        assertNull(m.state.value.wakeLine)

        testRuns = { ms, _ -> kotlinx.coroutines.delay(ms) }
        m.testWake()
        runCurrent()
        assertEquals(Status("Say \"Hey Buddy\" or \"Hey Aarav\" now.", Tone.MUTED), m.state.value.wakeLine)
        advanceTimeBy(10_000)
        runCurrent()
        assertEquals(Status("I didn't hear \"Hey Buddy\" or \"Hey Aarav\". Try again.", Tone.ERROR), m.state.value.wakeLine)
        assertEquals(0, m.state.value.wakeHeard)
    }

    // ---- Only my voice ----

    private class FakeVoice : MyVoiceSettings {
        var onNow = false
        var usable = true
        val takes = ArrayDeque<FloatArray?>()
        var embeds = 0
        var saved: FloatArray? = null
        var offs = 0
        override val on get() = onNow
        override fun profileUsable() = usable
        override fun embed(clip: ShortArray): FloatArray? { embeds++; return takes.removeFirstOrNull() }
        var saveFails = false
        override fun save(profile: FloatArray) { if (saveFails) throw java.io.IOException("disk"); saved = profile; onNow = true }
        override fun off() { offs++; onNow = false; saved = null }
    }

    private val ME = FloatArray(192).also { it[0] = 1f }
    private val NEAR = FloatArray(192).also { it[0] = 1f; it[1] = 0.1f }
    private val OTHER = FloatArray(192).also { it[5] = 1f }
    private val voice = FakeVoice()
    private var clipsToFeed = listOf<ShortArray?>()
    private var phraseAsked: String? = null
    private var setups = 0
    private var gate: kotlinx.coroutines.CompletableDeferred<Unit>? = null

    private fun CoroutineScope.myVoiceModel(speaker: SpeakerModelFile? = null): SettingsModel {
        val vm = voiceModel(this, true)
        kotlinx.coroutines.runBlocking { vm.fetch() }
        return SettingsModel(
            account, cloud, settings, memory, this,
            voiceModel = vm, wakeChanged = { woke++ }, micAllowed = { micHeld }, modelMissing = { missing },
            test = { ms, heard, notYou -> testRuns(ms, heard); testNotYou(notYou) },
            speakerModel = speaker, myVoice = voice,
            collectClips = { phrase, ms, onClip ->
                setups++; phraseAsked = phrase
                for (c in clipsToFeed) onClip(c)
                gate?.await()
                kotlinx.coroutines.delay(ms)
            },
            heavy = kotlin.coroutines.EmptyCoroutineContext,
        )
    }

    private fun clip() = ShortArray(800 * 16)

    private fun TestScope.linesOf(m: SettingsModel): MutableList<String?> {
        val lines = mutableListOf<String?>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { m.state.collect { s -> s.myVoiceLine?.text.let { if (lines.lastOrNull() != it) lines.add(it) } } }
        return lines
    }

    private fun listening(m: SettingsModel) { m.setName("Aarav"); m.setWakeOn(true) }

    @Test fun fiveGoodTakesSaveTheVoiceAndTurnItOn() = runTest {
        val m = myVoiceModel(); listening(m)
        val lines = linesOf(m)
        voice.takes.addAll(listOf(ME, NEAR, ME, NEAR, ME))
        clipsToFeed = List(5) { clip() }
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        val L = MyVoiceRules.Lines
        assertEquals(listOf<String?>(L.start("Aarav"), L.got(1), L.got(2), L.got(3), L.got(4), L.DONE), lines)
        assertEquals("hey aarav", phraseAsked)
        assertNotNull(voice.saved)
        assertTrue(settings.myVoiceOn)
        assertTrue(m.state.value.myVoiceOn)
        assertFalse(m.state.value.myVoiceSetting)
        assertEquals(Status(L.DONE, Tone.GOOD), m.state.value.myVoiceLine)
        m.reload()
        assertEquals(Status(L.ON), m.state.value.myVoiceLine)
    }

    @Test fun aTakeThatCouldNotBeMadeIsAskedAgain() = runTest {
        val m = myVoiceModel(); listening(m)
        val lines = linesOf(m)
        voice.takes.addAll(listOf(ME, null))
        clipsToFeed = listOf(clip(), clip(), null) // the third had no phrase audio at all
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        val L = MyVoiceRules.Lines
        assertEquals(listOf<String?>(L.start("Aarav"), L.got(1), L.again("Aarav"), L.TIMED_OUT), lines)
        assertEquals(2, voice.embeds) // the third clip (no audio) was never embedded
        assertNull(voice.saved)
    }

    @Test fun aFifthTakeThatDoesNotAgreeIsAskedAgainAndNothingIsSaved() = runTest {
        val m = myVoiceModel(); listening(m)
        val lines = linesOf(m)
        voice.takes.addAll(listOf(ME, NEAR, ME, NEAR, OTHER))
        clipsToFeed = List(5) { clip() }
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertTrue(lines.contains(MyVoiceRules.Lines.odd("Aarav")))
        assertNull(voice.saved)
        assertFalse(settings.myVoiceOn)
    }

    @Test fun timeUpSaysSoAndSavesNothing() = runTest {
        val m = myVoiceModel(); listening(m)
        voice.takes.addAll(listOf(ME, NEAR))
        clipsToFeed = List(2) { clip() }
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(Status(MyVoiceRules.Lines.TIMED_OUT, Tone.ERROR), m.state.value.myVoiceLine)
        assertNull(voice.saved)
        assertFalse(settings.myVoiceOn)
        assertFalse(m.state.value.myVoiceOn)
        assertFalse(m.state.value.myVoiceSetting)
    }

    @Test fun tooManyOddTakesFail() = runTest {
        val m = myVoiceModel(); listening(m)
        voice.takes.addAll(listOf(ME, NEAR, ME, NEAR, OTHER, OTHER, OTHER, OTHER))
        clipsToFeed = List(8) { clip() }
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(Status(MyVoiceRules.Lines.FAILED, Tone.ERROR), m.state.value.myVoiceLine)
        assertNull(voice.saved)
    }

    @Test fun itIsRefusedWhileListeningIsOff() = runTest {
        val m = myVoiceModel()
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(0, setups)
        assertFalse(m.state.value.myVoiceOn); assertFalse(m.state.value.myVoiceSetting)
        assertFalse(settings.myVoiceOn)
    }

    @Test fun offForgetsTheVoice() = runTest {
        val m = myVoiceModel(); listening(m)
        settings.myVoiceOn = true; voice.onNow = true
        m.setMyVoiceOn(false)
        assertEquals(1, voice.offs)
        assertFalse(settings.myVoiceOn)
        assertFalse(m.state.value.myVoiceOn)
        assertNull(m.state.value.myVoiceLine)
    }

    @Test fun turningOffInTheMiddleSavesNothing() = runTest {
        val m = myVoiceModel(); listening(m)
        voice.takes.addAll(listOf(ME, NEAR, ME, NEAR, ME))
        clipsToFeed = List(4) { clip() }
        gate = kotlinx.coroutines.CompletableDeferred()
        m.setMyVoiceOn(true)
        runCurrent()
        assertTrue(m.state.value.myVoiceSetting)
        m.setMyVoiceOn(false)
        gate!!.complete(Unit)
        advanceUntilIdle()
        assertNull(voice.saved)
        assertFalse(settings.myVoiceOn)
        assertFalse(m.state.value.myVoiceSetting)
        assertNull(m.state.value.myVoiceLine)
        gate = null
    }

    @Test fun aNameTheModelCannotHearIsBuddy() = runTest {
        missing = setOf("priya")
        val m = myVoiceModel(); m.setName("Priya"); m.setWakeOn(true)
        val lines = linesOf(m)
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals("hey buddy", phraseAsked)
        assertTrue(lines.contains(MyVoiceRules.Lines.start("Buddy")))
    }

    @Test fun theVoiceCheckModelIsFetchedFirstAndAFailureStopsIt() = runTest {
        val body = ByteArray(100) { it.toByte() }
        val spec = SpeakerModelSpec("m", "m.onnx", "https://x", MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }, body.size.toLong(), 192)
        var fail = true
        val file = SpeakerModelFile(File(tmp.root, "speaker"), spec, { _, f, _ -> if (fail) throw java.io.IOException("offline") else f.writeBytes(body) }, backgroundScope)
        val m = myVoiceModel(file); listening(m)
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(Status(MyVoiceRules.Lines.MODEL_FAILED, Tone.ERROR), m.state.value.myVoiceLine)
        assertFalse(m.state.value.myVoiceSetting)
        assertEquals(0, setups)
        fail = false
        val lines = linesOf(m)
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(1, setups)
        assertTrue(lines.contains(MyVoiceRules.Lines.start("Aarav")))
        assertTrue(file.ready())
    }

    @Test fun setUpAgainKeepsTheOldVoiceUntilTheNewOneIsLearnt() = runTest {
        val m = myVoiceModel(); listening(m)
        settings.myVoiceOn = true; voice.onNow = true
        m.reload()
        clipsToFeed = emptyList()
        m.redoMyVoice()
        advanceUntilIdle()
        assertEquals(0, voice.offs)
        assertTrue(settings.myVoiceOn)
        assertNull(voice.saved)
        assertEquals(Status(MyVoiceRules.Lines.TIMED_OUT, Tone.ERROR), m.state.value.myVoiceLine)
        assertTrue(m.state.value.myVoiceOn)
    }

    @Test fun anUnusableSavedVoiceAsksToBeSetUpAgain() = runTest {
        val m = myVoiceModel(); listening(m)
        settings.myVoiceOn = true
        voice.usable = false
        m.reload()
        assertEquals(Status(MyVoiceRules.Lines.SET_UP_AGAIN, Tone.ERROR), m.state.value.myVoiceLine)
        voice.usable = true
        m.reload()
        assertEquals(Status(MyVoiceRules.Lines.ON), m.state.value.myVoiceLine)
    }

    @Test fun testItSaysThatItWasNotYou() = runTest {
        val m = myVoiceModel(); listening(m)
        testRuns = { ms, _ -> kotlinx.coroutines.delay(ms) }
        testNotYou = { it() }
        m.testWake()
        advanceTimeBy(10_000); runCurrent()
        assertEquals(Status(MyVoiceRules.Lines.NOT_YOU, Tone.ERROR), m.state.value.wakeLine)
        assertFalse(m.state.value.wakeTesting)
    }

    @Test fun aVoiceThatCannotBeWrittenIsAFailureNotACrash() = runTest {
        val m = myVoiceModel(); listening(m)
        voice.saveFails = true
        voice.takes.addAll(listOf(ME, NEAR, ME, NEAR, ME))
        clipsToFeed = List(5) { clip() }
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertEquals(Status(MyVoiceRules.Lines.FAILED, Tone.ERROR), m.state.value.myVoiceLine)
        assertFalse(settings.myVoiceOn); assertFalse(m.state.value.myVoiceOn); assertFalse(m.state.value.myVoiceSetting)
    }

    @Test fun aSetupErrorStaysAcrossReloadUntilThePersonActsAgain() = runTest {
        val m = myVoiceModel(); listening(m)
        clipsToFeed = emptyList()
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        val timedOut = Status(MyVoiceRules.Lines.TIMED_OUT, Tone.ERROR)
        assertEquals(timedOut, m.state.value.myVoiceLine)
        m.reload()
        assertEquals(timedOut, m.state.value.myVoiceLine)
        m.setMyVoiceOn(false)
        m.reload()
        assertNull(m.state.value.myVoiceLine)
    }

    @Test fun aGoneVoiceCheckModelAsksToBeSetUpAgain() = runTest {
        val body = ByteArray(100) { it.toByte() }
        val spec = SpeakerModelSpec("m", "m.onnx", "https://x", MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }, body.size.toLong(), 192)
        val file = SpeakerModelFile(File(tmp.root, "speaker2"), spec, { _, f, _ -> f.writeBytes(body) }, backgroundScope)
        val m = myVoiceModel(file); listening(m)
        settings.myVoiceOn = true
        m.reload()
        assertEquals(Status(MyVoiceRules.Lines.SET_UP_AGAIN, Tone.ERROR), m.state.value.myVoiceLine)
        file.fetch()
        m.reload()
        assertEquals(Status(MyVoiceRules.Lines.ON), m.state.value.myVoiceLine)
    }

    @Test fun leavingSettingsEndsASetupAndSavesNothing() = runTest {
        val m = myVoiceModel(); listening(m)
        voice.takes.addAll(listOf(ME, NEAR))
        clipsToFeed = List(2) { clip() }
        gate = kotlinx.coroutines.CompletableDeferred()
        m.setMyVoiceOn(true)
        runCurrent()
        assertTrue(m.state.value.myVoiceSetting)
        m.leaveSettings()
        advanceUntilIdle()
        assertFalse(m.state.value.myVoiceSetting)
        assertNull(voice.saved); assertFalse(settings.myVoiceOn)
        gate = null
    }

    @Test fun theModelDownloadShowsAPercent() = runTest {
        val body = ByteArray(100) { it.toByte() }
        val spec = SpeakerModelSpec("m", "m.onnx", "https://x", MessageDigest.getInstance("SHA-256").digest(body).joinToString("") { "%02x".format(it) }, body.size.toLong(), 192)
        val file = SpeakerModelFile(File(tmp.root, "speaker3"), spec, { _, f, progress -> progress(40); kotlinx.coroutines.yield(); f.writeBytes(body) }, backgroundScope)
        val m = myVoiceModel(file); listening(m)
        val lines = linesOf(m)
        m.setMyVoiceOn(true)
        advanceUntilIdle()
        assertTrue(lines.toString(), lines.contains("${MyVoiceRules.Lines.GETTING_MODEL} 40%"))
    }

    private fun voice(name: String, lang: String, q: Int) = com.akshatgg.buddy.voice.VoiceInfo(name, lang, q, network = false)

    @Test fun voiceIsSavedAndAutomaticNamesTheBestWithoutItsQuality() = runTest {
        val list = listOf(voice("a", "en-IN", 400), voice("b", "en-US", 300))
        val m = SettingsModel(account, cloud, settings, memory, this, voiceList = { list })
        runCurrent()
        assertEquals(listOf("a" to "India 1 (High quality)", "b" to "US 1"), m.state.value.voices)
        assertEquals("Automatic (India 1)", m.automaticLabel(m.state.value))
        m.setVoice("b")
        assertEquals("b", settings.voiceName)
        assertEquals("b", m.state.value.voiceName)
        m.setVoice(null)
        assertNull(settings.voiceName)
    }

    @Test fun reloadFindsVoicesInstalledMeanwhile() = runTest {
        var list = emptyList<com.akshatgg.buddy.voice.VoiceInfo>()
        val m = SettingsModel(account, cloud, settings, memory, this, voiceList = { list })
        runCurrent()
        assertTrue(m.state.value.voices.isEmpty())
        list = listOf(voice("a", "en-GB", 300))
        m.reload()
        runCurrent()
        assertEquals(listOf("a" to "UK 1"), m.state.value.voices)
    }

    @Test fun playSpeaksWithTheBuddysName() = runTest {
        val said = mutableListOf<String>()
        val m = SettingsModel(account, cloud, settings, memory, this, speak = { said += it })
        m.playVoice()
        runCurrent()
        assertEquals(listOf("Hi, I'm ${settings.buddyName}. This is how I sound."), said)
        assertFalse(m.state.value.playing)
    }

    // ---- the natural voice (voice/NaturalVoice.kt) ----

    @Test fun theNaturalVoiceRowFollowsTheSwitchAndTheVoiceChoiceAndRemove() = runTest(UnconfinedTestDispatcher()) {
        val spec = com.akshatgg.buddy.voice.TtsModelSpec(
            "m", "m.tar.bz2", "https://x", "abc", 10, setOf("model.onnx"), emptyList(),
            model = "model.onnx", voices = "voices.bin", tokens = "tokens.txt", dataDir = "espeak-ng-data", lexiconUs = "us.txt", lexiconZh = "zh.txt", sampleRate = 24000,
        )
        val net = object : com.akshatgg.buddy.voice.Unmetered { override fun now() = false; override fun watch(listener: () -> Unit): () -> Unit = { } }
        val file = com.akshatgg.buddy.voice.TtsModelFile(File(tmp.root, "tts"), spec, { _, _, _ -> }, net, backgroundScope)
        val voices = TestShared.shared.ttsVoices
        val natural = com.akshatgg.buddy.voice.NaturalVoice(settings, file, voices, TestShared.shared.defaultTtsVoice, 350, backgroundScope)
        val m = SettingsModel(account, cloud, settings, memory, backgroundScope, natural = natural, naturalMb = 350)
        assertTrue(m.hasNaturalVoice)
        assertEquals(voices, m.naturalVoices)
        assertFalse(m.state.value.natural.on)
        assertEquals("af_heart", m.state.value.naturalVoice)

        m.setNaturalOn(true)
        assertTrue(settings.naturalVoiceOn)
        assertTrue(m.state.value.natural.on)
        assertEquals("on a metered network it says it waits for Wi-Fi", com.akshatgg.buddy.voice.NaturalLines.WAITING, m.state.value.natural.line)

        m.setNaturalVoice("bm_george")
        assertEquals("bm_george", settings.naturalVoice)
        assertEquals("bm_george", m.state.value.naturalVoice)

        m.setNaturalOn(false)
        assertFalse(m.state.value.natural.on)
        assertEquals("", m.state.value.natural.line)

        m.setNaturalOn(true)
        m.removeNatural()
        assertFalse(settings.naturalVoiceOn)
        assertFalse(m.state.value.natural.on)
        m.reload(); assertTrue(m.state.value.natural.line.isEmpty())
    }

    @Test fun withoutTheNaturalVoiceThereIsNoRow() = runTest {
        val m = model()
        assertFalse(m.hasNaturalVoice)
        assertTrue(m.naturalVoices.isEmpty())
    }
}

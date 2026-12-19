package com.akshatgg.buddy.quick

import com.akshatgg.buddy.apps.AppOpening
import com.akshatgg.buddy.apps.Opened
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId
import java.time.ZonedDateTime

/** The instant commands as the phone runs them: what is done for each kind, and what is left to the AI. */
class QuickRunnerTest {
    private val log = ArrayList<String>()
    private var clock = 1_000L
    private val installedApps = mutableSetOf<String>()
    private var works = true

    private val device = object : QuickDevice {
        override fun view(url: String, pkg: String?): Boolean { log += "view $url ${pkg ?: "-"}"; return works }
        override fun installed(pkg: String) = pkg in installedApps
        override fun webSearch(query: String, url: String): Boolean { log += "web $query | $url"; return works }
        override fun volume(change: String, level: Int?): Boolean { log += "volume $change ${level ?: "-"}"; return works }
        override fun mediaKey(change: String): Boolean { log += "media $change"; return works }
    }
    private val answers = ArrayDeque<Opened>()
    private val apps = AppOpening { asked -> log += "app $asked"; answers.removeFirstOrNull() ?: Opened.Say("I couldn't find $asked on this phone.", none = true) }
    private var wall: ZonedDateTime = ZonedDateTime.of(2026, 12, 19, 16, 35, 0, 0, ZoneId.of("Asia/Kolkata"))
    private val runner = QuickRunner(device, apps, { listOf("Rahul") }, { clock }, { wall })

    private fun done(vararg lines: String) = QuickResult.Done(lines.toList())

    @Test fun openSiteIsAViewOfItsAddress() = runTest {
        assertEquals(done("✅ Opened Instagram"), runner.run("open instagram"))
        assertEquals(listOf("view https://www.instagram.com -"), log)
        assertEquals(done("✅ Opened GitHub"), runner.run("github.com kholo".replace("github.com", "github")))
    }

    @Test fun aSiteThatIsAnAppOpensTheAppFirstAndTheSiteWhenThereIsNone() = runTest {
        answers += Opened.Done("WhatsApp")
        assertEquals(done("✅ Opened WhatsApp"), runner.run("open whatsapp"))
        assertEquals(listOf("app WhatsApp"), log)
        log.clear()
        assertEquals(done("✅ Opened WhatsApp"), runner.run("open whatsapp"))
        assertEquals(listOf("app WhatsApp", "view https://web.whatsapp.com -"), log)
    }

    @Test fun anAppIsOpenedThroughTheLauncherAndTheQuestionForSeveralIsKept() = runTest {
        answers += Opened.Done("Calculator")
        assertEquals(done("✅ Opened Calculator"), runner.run("open calculator"))
        answers += Opened.Say("Which one: YouTube or YouTube Music?")
        assertEquals(QuickResult.Say("Which one: YouTube or YouTube Music?"), runner.run("open you tube".replace("you tube", "yo")))
        assertEquals("no app of that name is for the AI to word", QuickResult.Pass, runner.run("open zzzapp"))
    }

    @Test fun aSongSaidLikeAnAppPlaysWhenThereIsNoSuchApp() = runTest {
        assertEquals(done("✅ Searched YouTube for kesariya"), runner.run("kesariya chalao"))
        assertEquals(listOf("app kesariya", "view https://www.youtube.com/results?search_query=kesariya com.google.android.youtube"), log)
        log.clear()
        answers += Opened.Say("Which one: Notes or Notes+?")
        assertEquals("a few apps might be the one: the AI asks", QuickResult.Pass, runner.run("notes chalao"))
    }

    @Test fun youtubeSearchAndPlayGoToTheYoutubeApp() = runTest {
        assertEquals(done("✅ Searched YouTube for lofi music"), runner.run("play lofi music on youtube"))
        assertEquals(listOf("view https://www.youtube.com/results?search_query=lofi%20music com.google.android.youtube"), log)
        log.clear()
        assertEquals(done("✅ Searched YouTube for arijit singh"), runner.run("search arijit singh on youtube"))
    }

    @Test fun spotifyUsesItsOwnAddressWhenInstalledElseTheWeb() = runTest {
        assertEquals(done("✅ Searched Spotify for kesariya"), runner.run("play kesariya on spotify"))
        assertEquals(listOf("view https://open.spotify.com/search/kesariya -"), log)
        log.clear()
        installedApps += "com.spotify.music"
        runner.run("play kesariya on spotify")
        assertEquals(listOf("view spotify:search:kesariya com.spotify.music"), log)
    }

    @Test fun googleSearchUsesTheWebSearch() = runTest {
        assertEquals(done("✅ Searched Google for weather in delhi"), runner.run("google weather in delhi"))
        assertEquals(listOf("web weather in delhi | https://www.google.com/search?q=weather%20in%20delhi"), log)
    }

    @Test fun volumeAndMedia() = runTest {
        assertEquals(done("✅ Volume up"), runner.run("volume up"))
        assertEquals(done("✅ Volume set to 40"), runner.run("set volume to 40"))
        assertEquals(done("✅ Muted"), runner.run("mute"))
        assertEquals(done("✅ Unmuted"), runner.run("unmute"))
        assertEquals(done("✅ Paused"), runner.run("pause"))
        assertEquals(done("✅ Next song"), runner.run("next song"))
        assertEquals(done("✅ Previous song"), runner.run("previous"))
        assertEquals(done("✅ Playing"), runner.run("play music"))
        assertEquals(listOf("volume up -", "volume set 40", "volume mute -", "volume unmute -", "media pause", "media next", "media previous", "media play"), log)
    }

    @Test fun aVolumeOrMediaThatFailsSaysSoAndIsNotRepeated() = runTest {
        works = false
        assertEquals(QuickResult.Say("I couldn't do that."), runner.run("volume down"))
        works = true
        assertEquals("nothing to repeat", QuickResult.Pass, runner.run("again"))
    }

    @Test fun againRepeatsTheLastVolumeOrMediaWithin15SecondsOnly() = runTest {
        runner.run("volume down")
        clock += 14_000
        assertEquals(done("✅ Volume down"), runner.run("again"))
        clock += 14_000
        assertEquals("15 s after the last one that worked", done("✅ Volume down"), runner.run("once more"))
        clock += 16_000
        assertEquals(QuickResult.Pass, runner.run("again"))
        runner.run("next song")
        assertEquals(done("✅ Next song"), runner.run("dobara"))
        assertEquals("only a scroll can be done a little more", QuickResult.Pass, runner.run("a little more"))
    }

    @Test fun anythingThatIsNotInstantForgetsWhatAgainWouldRepeat() = runTest {
        runner.run("volume up")
        assertEquals(QuickResult.Pass, runner.run("what is the capital of france"))
        assertEquals(QuickResult.Pass, runner.run("again"))
        runner.run("volume up")
        runner.forget()
        assertEquals(QuickResult.Pass, runner.run("again"))
    }

    @Test fun whatThePhoneHasNoHandsForGoesToTheAi() = runTest {
        for (text in listOf("scroll down", "press cmd t", "type hello", "click", "go back", "quit safari", "open chrome and play kesariya", "undo", "find invoice on this page")) {
            assertEquals(text, QuickResult.Pass, runner.run(text))
        }
        assertEquals(emptyList<String>(), log)
    }

    @Test fun callsAndMessagesAreNeverInstant() = runTest {
        for (text in listOf("mummy ko phone lagao", "call mom", "message priya hi", "whatsapp priya", "alarm lagao", "joke sunao", "send it")) {
            assertEquals(text, QuickResult.Pass, runner.run(text))
        }
        assertEquals(emptyList<String>(), log)
    }

    @Test fun theBuddysNameAndPolitenessAreIgnored() = runTest {
        assertEquals(done("✅ Volume up"), runner.run("Hey Rahul, please volume up"))
        assertEquals(done("✅ Volume up"), runner.run("buddy volume up now"))
    }

    @Test fun aChainOfPlainCommandsRunsInOrder() = runTest {
        assertEquals(done("✅ Opened Instagram", "✅ Opened YouTube"), runner.run("open instagram and open youtube"))
        assertEquals(listOf("view https://www.instagram.com -", "view https://www.youtube.com -"), log)
        log.clear()
        assertEquals("a chain with a screen act is a task for the AI", QuickResult.Pass, runner.run("open instagram and scroll down"))
        assertEquals(emptyList<String>(), log)
    }

    @Test fun aChainThatStopsHalfWayTellsWhatWasDone() = runTest {
        val r = runner.run("open instagram and open zzzapp")
        assertEquals(QuickResult.Say("I couldn't do the rest of that.", listOf("✅ Opened Instagram")), r)
    }

    @Test fun aVolumeSaidAsAPercentIsTheStreamsOwnStep() {
        assertEquals(0, volumeIndex(0, 15)); assertEquals(6, volumeIndex(40, 15)); assertEquals(15, volumeIndex(100, 15)); assertEquals(15, volumeIndex(250, 15))
        assertTrue(volumeIndex(1, 15) in 0..1)
    }

    @Test fun theTimeTheDateAndTheDayAreSaidFromThePhonesClockWithTheMacsLines() = runTest {
        assertEquals(QuickResult.Say("It's 4:35 PM."), runner.run("what time is it"))
        assertEquals(QuickResult.Say("It's Saturday, 19 December."), runner.run("aaj kya date hai"))
        assertEquals(QuickResult.Say("It's Saturday."), runner.run("what day is it"))
        assertEquals(QuickResult.Say("It's 4:35 PM."), runner.run("Hey Rahul, kitne baje hain?"))
        assertEquals("nothing is done on the phone for it", emptyList<String>(), log)
    }

    @Test fun theTimeIsReadInThePhonesOwnZoneAndNotRepeatedByAgain() = runTest {
        wall = ZonedDateTime.of(2026, 1, 5, 0, 7, 0, 0, ZoneId.of("America/Los_Angeles"))
        assertEquals(QuickResult.Say("It's 12:07 AM."), runner.run("what's the time"))
        assertEquals(QuickResult.Say("It's Monday, 5 January."), runner.run("what's today's date"))
        wall = wall.withHour(12).withMinute(0)
        assertEquals("It's 12:00 PM.", (runner.run("what time is it") as QuickResult.Say).line)
        wall = wall.withHour(23).withMinute(59)
        assertEquals("It's 11:59 PM.", (runner.run("what time is it") as QuickResult.Say).line)
        runner.run("volume up")
        runner.run("what time is it")
        assertEquals("the time leaves nothing to repeat", QuickResult.Pass, runner.run("again"))
    }

    @Test fun theTimeInAChainOrAboutAPlaceIsForTheAI() = runTest {
        assertEquals(QuickResult.Pass, runner.run("what time is it and open youtube"))
        assertEquals(QuickResult.Pass, runner.run("what time is it in Tokyo"))
        assertEquals(emptyList<String>(), log)
    }
}

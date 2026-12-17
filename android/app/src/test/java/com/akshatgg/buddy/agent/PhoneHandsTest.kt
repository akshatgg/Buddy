package com.akshatgg.buddy.agent

import com.akshatgg.buddy.apps.AppOpening
import com.akshatgg.buddy.apps.Opened
import com.akshatgg.buddy.core.BuddyError
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** PhoneHands on a fake ScreenHands: what it reads of the phone, what each of the AI's actions turns into, and what it refuses. */
class PhoneHandsTest {
    private val data = AgentCases.data

    private class Screen2 : ScreenHands {
        val calls = mutableListOf<String>()
        var tree = AgentTree(
            7, "com.example.app", "Example", "Example window",
            listOf(
                AgentNode("e1", "button", "Next", frame = PxRect(100, 200, 300, 260), depth = 1),
                AgentNode("e2", "textfield", "Message", value = "hi", frame = PxRect(0, 300, 500, 360), depth = 1, editable = true),
                AgentNode("e3", "switch", "Wi-Fi", checked = true, frame = PxRect(0, 400, 500, 460), depth = 1),
                AgentNode("e4", "password-field", "Password", secure = true, frame = PxRect(0, 500, 500, 560), depth = 1),
                AgentNode("e5", "text", "Hello", selected = true, disabled = true, frame = PxRect(0, 600, 500, 660), depth = 1),
            ),
            "e2", false, false, false,
        )
        var shot: ShotResult = ShotResult.Picture(Shot("IMG", 540, 1200, ScreenPoint(0f, 0f), 2.0))
        var fullShot: ShotResult = ShotResult.Picture(Shot("FULL", 1080, 2400, ScreenPoint(0f, 0f), 1.0)) // what a zoom takes: the whole screen, not shrunk
        var actAnswer = ScreenActResult.done("click")
        var insertAnswer: ScreenActResult = ScreenActResult.done("set_text", true)
        var settled = Settled(true, 321, listOf("events"))
        var globalOk = true
        var cover: (ScreenPoint) -> Cover? = { null }
        var running = true
        var never: ((String, String) -> Boolean)? = null
        override fun neverRead(isPrivate: (pkg: String, label: String) -> Boolean) { never = isPrivate }
        override val on: Boolean get() = running
        val settles = mutableListOf<Pair<String?, Long>>()
        override suspend fun tree(maxNodes: Int): AgentTree { calls += "tree"; return tree }
        override suspend fun act(gen: Int, id: String, op: ElementOp, value: String?): ScreenActResult { calls += "act $gen $id $op $value"; return actAnswer }
        override suspend fun insertText(gen: Int?, id: String?, text: String): ScreenInserted { calls += "insert $gen $id $text"; return insertAnswer }
        override suspend fun scroll(dir: String, gen: Int?, id: String?): ScreenActResult { calls += "scroll $dir $gen $id"; return ScreenActResult.done("scroll") }
        override suspend fun gesture(kind: GestureKind, from: ScreenPoint, to: ScreenPoint?): ScreenActResult {
            calls += "gesture $kind ${from.x},${from.y}" + (to?.let { " ${it.x},${it.y}" } ?: ""); return ScreenActResult.done("gesture")
        }
        override suspend fun global(action: GlobalAction): Boolean { calls += "global $action"; return globalOk }
        override suspend fun screenshot(maxEdge: Int): ShotResult { calls += "shot $maxEdge"; return if (maxEdge >= 4096) fullShot else shot }
        override suspend fun settle(pkg: String?, timeoutMs: Long, quietMs: Long): Settled { settles += pkg to timeoutMs; return settled }
        override suspend fun coverAt(point: ScreenPoint): Cover? { calls += "cover ${point.x},${point.y}"; return cover(point) }
        override suspend fun watch() { calls += "watch" }
        override val tookOver: Flow<TookOver> = emptyFlow()
    }

    private class Device : PhoneDevice {
        val urls = mutableListOf<String>()
        val pages = mutableListOf<String>()
        var urlOk = true
        var crop: CroppedImage? = CroppedImage("CROP", 400, 200)
        val crops = mutableListOf<List<Any>>()
        override fun openUrl(url: String): Boolean { urls += url; return urlOk }
        override fun openSettings(page: String): Boolean { pages += page; return true }
        override fun crop(image: String, x: Int, y: Int, w: Int, h: Int, maxEdge: Int): CroppedImage? { crops += listOf(image, x, y, w, h, maxEdge); return crop }
    }

    private val screen = Screen2()
    private val device = Device()
    private val opened = mutableListOf<String>()
    private var openAnswer: Opened = Opened.Done("YouTube")
    private val apps = AppOpening { opened += it; openAnswer }
    private var clock = 0L
    private val slept = mutableListOf<Long>()
    private val hands = PhoneHands(screen, data, apps, device, sleep = { slept += it }, now = { clock })

    private suspend fun act(a: Action, o: Observation? = null, options: ActOptions = ActOptions()): ActResult {
        val seen = o ?: hands.observe(false)
        return hands.act(a, seen, options)
    }

    // ---- observe ----

    @Test fun theObservationHasTheAppTheWindowTheFocusAndTheElements() = runTest {
        val o = hands.observe(false)
        assertEquals(AppRef("Example", "com.example.app"), o.app)
        assertEquals("Example window", o.windowTitle)
        assertEquals("e2", o.focused)
        assertEquals(7, o.gen)
        assertEquals(5, o.elements.size)
        assertNull(o.screen)
        assertEquals("good", o.treeQuality) // five named elements
    }

    @Test fun elementsCarryTheirStateTheirValueAndTheirFrame() = runTest {
        val o = hands.observe(false)
        val byId = o.elements.associateBy { it.id }
        assertEquals("focused", byId.getValue("e2").state)
        assertEquals("hi", byId.getValue("e2").value)
        assertEquals("on", byId.getValue("e3").state)
        assertNull(byId.getValue("e4").value) // a password has no value
        assertEquals("selected disabled", byId.getValue("e5").state)
        assertEquals(Frame(100.0, 200.0, 200.0, 60.0), byId.getValue("e1").frame)
        assertEquals(1, byId.getValue("e1").depth)
    }

    @Test fun aTreeWithFiveNamesIsGood() = runTest {
        screen.tree = screen.tree.copy(nodes = (1..5).map { AgentNode("e$it", "button", "B$it") })
        assertEquals("good", hands.observe(false).treeQuality)
    }

    @Test fun aDialogsTextBecomesTheObservationsDialog() = runTest {
        screen.tree = screen.tree.copy(nodes = listOf(AgentNode("e1", "dialog", "Delete?"), AgentNode("e2", "text", "This cannot be undone"), AgentNode("e3", "button", "OK")))
        assertEquals("Delete? This cannot be undone OK", hands.observe(false).dialog)
    }

    @Test fun aPictureComesWithItsMapToTheScreen() = runTest {
        val o = hands.observe(true)
        val s = o.screen!!
        assertEquals("IMG", s.image)
        assertEquals(540.0, s.width, 0.0)
        assertEquals(1200.0, s.height, 0.0)
        assertEquals(0.0, s.originX, 0.0)
        assertEquals(2.0, s.pointsPerPixel, 0.0)
        assertTrue(screen.calls.contains("shot 1280"))
    }

    @Test fun aProtectedScreenIsSaidAndNeverACrash() = runTest {
        screen.shot = ShotResult.None(NoShot.SECURE, "That screen does not allow screenshots.")
        val o = hands.observe(true)
        assertNull(o.screen)
        assertEquals("That screen does not allow screenshots.", o.pictureNote)
        assertEquals(5, o.elements.size) // the tree is still read
    }

    @Test fun otherReasonsForNoPictureAreSaidToo() = runTest {
        screen.shot = ShotResult.None(NoShot.UNAVAILABLE, "Pictures of the screen need Android 11 or newer.")
        assertEquals("Pictures of the screen need Android 11 or newer.", hands.observe(true).pictureNote)
    }

    @Test fun noPictureIsTakenWhileAPasswordBoxHasTheFocus() = runTest {
        screen.tree = screen.tree.copy(secureFocused = true)
        val o = hands.observe(true)
        assertNull(o.screen)
        assertTrue(o.secureFocused)
        assertTrue(o.pictureNote.isNotEmpty())
        assertFalse(screen.calls.any { it.startsWith("shot") })
    }

    @Test fun aPasswordAppIsNeverRead() = runTest {
        screen.tree = screen.tree.copy(pkg = "com.x8bit.bitwarden", label = "Bitwarden")
        val o = hands.observe(true)
        assertTrue(o.elements.isEmpty())
        assertNull(o.screen)
        assertFalse(screen.calls.any { it.startsWith("shot") })
    }

    @Test fun withBuddyOffInAccessibilityTheErrorGoesUpToEndTheJob() = runTest {
        val off = PhoneHands(OffHands, data, apps, device)
        val e = try { off.observe(false); null } catch (e: BuddyError) { e }
        assertEquals("no_accessibility", e!!.code)
    }

    // ---- element acts ----

    @Test fun clickLongPressFocusAndSetValueGoToTheElementOfTheLookTheAiSaw() = runTest {
        val o = hands.observe(false)
        act(Action("click", id = "e1"), o)
        act(Action("long_press", id = "e1"), o)
        act(Action("focus", id = "e2"), o)
        act(Action("set_value", id = "e2", text = "hello"), o)
        act(Action("pick", id = "e1", option = "Two"), o)
        assertEquals(
            listOf("act 7 e1 PRESS null", "act 7 e1 LONG_PRESS null", "act 7 e2 FOCUS null", "act 7 e2 SET_VALUE hello", "act 7 e1 PICK Two"),
            screen.calls.filter { it.startsWith("act") },
        )
    }

    @Test fun toggleSaysOnOrOff() = runTest {
        val o = hands.observe(false)
        act(Action("toggle", id = "e3", on = false), o)
        act(Action("toggle", id = "e3", on = true), o)
        assertEquals(listOf("act 7 e3 TOGGLE off", "act 7 e3 TOGGLE on"), screen.calls.filter { it.startsWith("act") })
    }

    @Test fun aToggleThatWasPressedButNotSeenToChangeIsSaidSoAndNeverPressedAgain() = runTest {
        val o = hands.observe(false)
        screen.actAnswer = ScreenActResult.done("toggle", verified = false)
        val r = act(Action("toggle", id = "e3", on = false), o)
        assertTrue(r.ok)
        assertEquals("pressed, not confirmed", r.note)
        assertEquals(1, screen.calls.count { it.startsWith("act") }) // one press for one act
        screen.actAnswer = ScreenActResult.done("click")
        assertNull(act(Action("toggle", id = "e3", on = false), o).note)
        screen.actAnswer = ScreenActResult.done("already")
        assertNull(act(Action("toggle", id = "e3", on = true), o).note)
    }

    @Test fun typeGoesThroughInsertTextAndIsConfirmedWhenReadBack() = runTest {
        val o = hands.observe(false)
        val r = act(Action("type", id = "e2", text = "hello"), o)
        assertTrue(r.ok)
        assertNull(r.note)
        assertTrue(screen.calls.contains("insert 7 e2 hello"))
        screen.insertAnswer = ScreenActResult.done("set_text", null)
        assertEquals("typed, not confirmed", act(Action("type", text = "x"), o).note)
        assertTrue(screen.calls.contains("insert null null x")) // no id: the box with the keyboard
    }

    @Test fun aFailedTypeIsFailedWithItsCodeAndWords() = runTest {
        screen.insertAnswer = ScreenActResult.failed("not_inserted")
        val r = act(Action("type", id = "e2", text = "hello"))
        assertFalse(r.ok)
        assertEquals("not_inserted", r.code)
        assertEquals("The text didn't go in.", r.note)
    }

    @Test fun scrollNamesTheElementOrLetsTheHandsPickTheBiggest() = runTest {
        val o = hands.observe(false)
        act(Action("scroll", dir = "down"), o)
        act(Action("scroll", dir = "up", id = "e1"), o)
        assertEquals(listOf("scroll down null null", "scroll up 7 e1"), screen.calls.filter { it.startsWith("scroll") })
        assertEquals(400L, screen.settles.last().second)
    }

    @Test fun aStaleIdIsPassedOnAsStaleId() = runTest {
        screen.actAnswer = ScreenActResult.stale("it moved")
        val r = act(Action("click", id = "e1"))
        assertFalse(r.ok)
        assertEquals("stale_id", r.code)
        assertTrue(r.note!!.contains("not on the screen any more"))
    }

    @Test fun theOtherCodesComeThroughWithTheirWords() = runTest {
        screen.actAnswer = ScreenActResult.failed("no_option")
        val r = act(Action("pick", id = "e1", option = "x"))
        assertEquals("no_option", r.code)
        assertEquals("I couldn't find that choice.", r.note)
    }

    @Test fun anAccessibilityThatWentOffMidJobEndsItWithItsCode() = runTest {
        screen.actAnswer = ScreenActResult.failed("no_accessibility")
        val e = try { act(Action("click", id = "e1")); null } catch (e: BuddyError) { e }
        assertEquals("no_accessibility", e!!.code)
    }

    // ---- points ----

    @Test fun clickAtMapsAPointOfThePictureToTheScreen() = runTest {
        val o = hands.observe(true)
        act(Action("click_at", x = 100, y = 50), o)
        act(Action("click_at", x = 10, y = 10, double = true), o)
        act(Action("click_at", x = 10, y = 20, right = true), o)
        assertEquals(
            listOf("gesture TAP 200.0,100.0", "gesture DOUBLE_TAP 20.0,20.0", "gesture LONG_PRESS 20.0,40.0"),
            screen.calls.filter { it.startsWith("gesture") },
        )
    }

    @Test fun swipeMapsBothEnds() = runTest {
        val o = hands.observe(true)
        act(Action("swipe", from = Point(100, 500), to = Point(100, 100)), o)
        assertEquals("gesture SWIPE 200.0,1000.0 200.0,200.0", screen.calls.last { it.startsWith("gesture") })
    }

    @Test fun aPointWithNoPictureYetNeedsOne() = runTest {
        val r = act(Action("click_at", x = 1, y = 1))
        assertEquals("no_screenshot", r.code)
    }

    @Test fun theMapFollowsAnOffsetPicture() = runTest {
        screen.shot = ShotResult.Picture(Shot("IMG", 100, 100, ScreenPoint(50f, 60f), 3.0))
        val o = hands.observe(true)
        act(Action("click_at", x = 10, y = 10), o)
        assertEquals("gesture TAP 80.0,90.0", screen.calls.last { it.startsWith("gesture") })
    }

    @Test fun zoomMakesTheNextPictureTheCutOneOnceWithItsOwnMap() = runTest {
        val o = hands.observe(true)
        assertTrue(act(Action("zoom", x = 100, y = 200, w = 200, h = 100), o).ok)
        val z = hands.observe(true).screen!!
        assertEquals("CROP", z.image)
        assertEquals(400.0, z.width, 0.0)
        assertEquals(200.0, z.originX, 0.0) // 100 picture px * 2.0
        assertEquals(400.0, z.originY, 0.0)
        assertEquals(1.0, z.pointsPerPixel, 0.0) // 2.0 * 200 / 400
        assertEquals("IMG", hands.observe(true).screen!!.image) // the look after it is the whole screen again
    }

    @Test fun aZoomIsCutFromAFreshFullSizePictureNotFromTheShrunkOneTheAiSaw() = runTest {
        val o = hands.observe(true)
        act(Action("zoom", x = 100, y = 200, w = 200, h = 100), o)
        assertTrue(screen.calls.last { it.startsWith("shot") }.let { it.removePrefix("shot ").toInt() >= 4096 }) // taken again, not shrunk
        assertEquals(listOf(listOf("FULL", 200, 400, 400, 200, 1024)), device.crops) // the screen's own pixels: 2 px for each picture px
    }

    @Test fun aZoomOfAFreshPictureWithItsOwnScaleStillCutsTheRightPlace() = runTest {
        screen.fullShot = ShotResult.Picture(Shot("FULL", 540, 1200, ScreenPoint(0f, 0f), 2.0))
        val o = hands.observe(true)
        act(Action("zoom", x = 100, y = 200, w = 200, h = 100), o)
        assertEquals(listOf(listOf("FULL", 100, 200, 200, 100, 1024)), device.crops)
        val z = hands.observe(true).screen!!
        assertEquals(200.0, z.originX, 0.0) // still the screen's place: 400 screen px wide, cut to 400 px
        assertEquals(400.0, z.originY, 0.0)
        assertEquals(1.0, z.pointsPerPixel, 0.0)
    }

    @Test fun aZoomThatCannotGetAPictureSaysSoAndKeepsNothing() = runTest {
        val o = hands.observe(true)
        screen.fullShot = ShotResult.None(NoShot.SECURE, "That screen does not allow screenshots.")
        val r = act(Action("zoom", x = 0, y = 0, w = 100, h = 100), o)
        assertEquals("zoom_failed", r.code)
        assertEquals("That screen does not allow screenshots.", r.note)
        assertEquals("IMG", hands.observe(true).screen!!.image)
    }

    @Test fun aZoomNobodyAskedForInTimeIsDropped() = runTest {
        val o = hands.observe(true)
        act(Action("zoom", x = 0, y = 0, w = 100, h = 100), o)
        clock = 31_000
        assertEquals("IMG", hands.observe(true).screen!!.image)
    }

    // ---- system buttons, apps, links, settings ----

    @Test fun theSystemButtonsGoToGlobal() = runTest {
        val o = hands.observe(false)
        for (t in listOf("back", "home", "recents", "notifications_shade", "quick_settings")) assertTrue(act(Action(t), o).ok)
        assertEquals(
            listOf("global BACK", "global HOME", "global RECENTS", "global NOTIFICATIONS", "global QUICK_SETTINGS"),
            screen.calls.filter { it.startsWith("global") },
        )
    }

    @Test fun aSystemButtonThePhoneDidNotPressFails() = runTest {
        screen.globalOk = false
        assertEquals("global_failed", act(Action("back")).code)
    }

    @Test fun openAppUsesTheAppsOpenerAndWaitsAsLongAsTheMacDoes() = runTest {
        val r = act(Action("open_app", name = "YouTube"))
        assertTrue(r.ok)
        assertEquals("opened YouTube", r.note)
        assertEquals(listOf("YouTube"), opened)
        assertEquals(null to 4000L, screen.settles.last()) // any app: the one that opened is not the one that was in front
    }

    @Test fun theScreenIsWatchedFromBeforeEveryActSoThatOpeningAnAppIsWaitedForNotSkipped() = runTest {
        val o = hands.observe(false)
        screen.calls.clear()
        act(Action("open_app", name = "YouTube"), o)
        assertEquals(listOf("watch"), screen.calls) // the open goes through the apps' opener, not the hands: the mark is made before it
        screen.calls.clear()
        act(Action("open_url", url = "https://example.com"), o)
        act(Action("open_settings", page = "wifi"), o)
        assertEquals(listOf("watch", "watch"), screen.calls)
        screen.calls.clear()
        act(Action("click", id = "e1"), o)
        assertEquals(listOf("watch", "act 7 e1 PRESS null"), screen.calls) // marked first, then done, then settled
    }

    @Test fun anActThatIsRefusedIsNotWatched() = runTest {
        val o = hands.observe(false)
        screen.calls.clear()
        act(Action("open_url", url = "javascript:alert(1)"), o)
        assertTrue(screen.calls.none { it == "watch" })
    }

    @Test fun anAppThatIsNotThereOrIsUnsureIsSaidInThePhonesWords() = runTest {
        openAnswer = Opened.Say("Which one: Maps or Maps Go?")
        val r = act(Action("open_app", name = "Maps"))
        assertFalse(r.ok)
        assertEquals("no_app", r.code)
        assertEquals("Which one: Maps or Maps Go?", r.note)
    }

    @Test fun openUrlOnlyOpensTheLinksThePhoneMay() = runTest {
        assertTrue(act(Action("open_url", url = "https://example.com/a")).ok)
        assertEquals(listOf("https://example.com/a"), device.urls)
        assertTrue(act(Action("open_url", url = "geo:0,0?q=pizza")).ok)
        val odd = Action("open_url", url = "intent://x#Intent;end")
        val asked = act(odd)
        assertEquals("needs_approval", asked.code) // Safety asks first; even a yes does not make the hands open it
        assertEquals("bad_url", act(odd, options = ActOptions(approved = asked.question)).code)
        assertEquals("refused", act(Action("open_url", url = "not a link")).code)
        device.urlOk = false
        assertEquals("open_failed", act(Action("open_url", url = "https://example.com")).code)
    }

    @Test fun openSettingsKnowsItsPagesAndNoOthers() = runTest {
        assertTrue(act(Action("open_settings", page = "bluetooth")).ok)
        assertEquals(listOf("bluetooth"), device.pages)
        val r = act(Action("open_settings", page = "root"))
        assertEquals("no_page", r.code)
        assertTrue(r.note!!.contains("wifi"))
    }

    @Test fun everySettingsPageTheAiMayNameHasAnActionOnThePhone() {
        for (page in data.settingsPages) assertNotNull("no action for $page", SettingsPages.actions[page])
    }

    // ---- settle ----

    @Test fun changedAndMsComeFromTheSettle() = runTest {
        val r = act(Action("click", id = "e1"))
        assertEquals(true, r.changed)
        assertEquals(321L, r.ms)
        assertEquals("com.example.app" to 1500L, screen.settles.last())
        screen.settled = Settled(false, 1500, listOf("events"))
        assertEquals(false, act(Action("click", id = "e1")).changed)
    }

    @Test fun nothingToWatchMeansChangedIsUnknown() = runTest {
        screen.settled = Settled(false, 50, emptyList())
        assertNull(act(Action("click", id = "e1")).changed)
    }

    @Test fun aFailedActDoesNotWaitForTheScreenAndTypingNeverDoes() = runTest {
        screen.actAnswer = ScreenActResult.failed("press_failed")
        act(Action("click", id = "e1"))
        act(Action("type", id = "e2", text = "x"))
        assertTrue(screen.settles.isEmpty())
    }

    // ---- risk ----

    @Test fun theRiskContextSaysAndroidAndWhereTheActionLands() = runTest {
        val o = hands.observe(false)
        val c = hands.riskContext(Action("click", id = "e1"), o, risky = true)
        assertEquals("android", c.platform)
        assertEquals(RiskTarget("button", "Next"), c.target)
        assertEquals("com.example.app", c.app!!.id)
        assertEquals("Example window", c.title)
        assertTrue(c.risky)
        // typing with no id lands on the focused element
        assertEquals("Message", hands.riskContext(Action("type", text = "x"), o, false).target!!.name)
    }

    @Test fun aClickAtAPointLandsOnTheSmallestElementUnderIt() = runTest {
        val o = hands.observe(true)
        // picture px (100, 115) is screen (200, 230): the Next button spans x 100..300, y 200..260
        assertEquals("Next", hands.riskContext(Action("click_at", x = 100, y = 115), o, false).target!!.name)
        assertNull(hands.riskContext(Action("click_at", x = 100, y = 5), o, false).target)
    }

    @Test fun anActionThatNeedsAYesIsRefusedUntilItsExactQuestionWasApproved() = runTest {
        val o = hands.observe(false)
        val ask = Action("open_url", url = "tel:+911234567890")
        val first = hands.act(ask, o, ActOptions())
        assertEquals("needs_approval", first.code)
        assertEquals("Call +911234567890?", first.question)
        assertTrue(device.urls.isEmpty())
        assertEquals("needs_approval", hands.act(ask, o, ActOptions(approved = "Call someone else?")).code)
        assertTrue(hands.act(ask, o, ActOptions(approved = first.question)).ok)
        assertEquals(listOf("tel:+911234567890"), device.urls)
    }

    @Test fun anActionThatIsNeverAllowedIsRefused() = runTest {
        val r = hands.act(Action("open_url", url = "javascript:alert(1)"), hands.observe(false), ActOptions())
        assertEquals("refused", r.code)
        assertTrue(device.urls.isEmpty())
    }

    @Test fun inAPayAppEveryTapAsksAndTheTypedWordsToo() = runTest {
        screen.tree = screen.tree.copy(pkg = "com.google.android.apps.nbu.paisa.user", label = "Google Pay")
        val o = hands.observe(false)
        val tap = hands.act(Action("click", id = "e1"), o, ActOptions())
        assertEquals("needs_approval", tap.code)
        assertTrue(tap.question!!.contains("Google Pay"))
        assertTrue(screen.calls.none { it.startsWith("act") })
        assertEquals("needs_approval", hands.act(Action("type", id = "e2", text = "5"), o, ActOptions()).code)
        assertTrue(hands.act(Action("click", id = "e1"), o, ActOptions(approved = tap.question)).ok)
    }

    @Test fun aPasswordFieldIsNeverTypedInAndAPasswordAppIsNeverActedIn() = runTest {
        val o = hands.observe(false)
        assertEquals("refused", act(Action("type", id = "e4", text = "pw"), o).code) // Safety says never, and the hands check it again
        assertTrue(screen.calls.none { it.startsWith("insert") })
        val bank = Observation(app = AppRef("Bitwarden", "com.x8bit.bitwarden"), elements = o.elements, gen = 7)
        val r = hands.act(Action("click", id = "e1"), bank, ActOptions())
        assertEquals("password_app", r.code)
        assertTrue(screen.calls.none { it.startsWith("act") })
    }

    @Test fun theAisOwnRiskyFlagAsksToo() = runTest {
        val o = hands.observe(false)
        val r = hands.act(Action("click", id = "e1"), o, ActOptions(risky = true))
        assertEquals("needs_approval", r.code)
    }

    // ---- risk is judged on what the tap really lands on (a clickable parent, the smallest clickable under a point) ----

    private fun orderScreen(name: String = "Place order") {
        screen.tree = screen.tree.copy(
            pkg = "com.flipkart.android", label = "Flipkart", title = "Cart",
            nodes = listOf(
                AgentNode("e1", "button", name, frame = PxRect(0, 1800, 1080, 2000), clickable = true, via = "e1"),
                AgentNode("e2", "text", "Total", frame = PxRect(40, 1820, 400, 1900), depth = 1, via = "e1"),
                AgentNode("e3", "text", "₹1,299", frame = PxRect(600, 1820, 900, 1900), depth = 1, via = "e1"),
                AgentNode("e4", "button", "Help", frame = PxRect(0, 100, 200, 200), clickable = true, via = "e4"),
            ),
            focused = null,
        )
    }

    @Test fun elementsKnowIfTheyCanBePressedAndWhichElementAPressReaches() = runTest {
        orderScreen()
        val byId = hands.observe(false).elements.associateBy { it.id }
        assertTrue(byId.getValue("e1").clickable)
        assertFalse(byId.getValue("e2").clickable)
        assertEquals("e1", byId.getValue("e2").via)
    }

    @Test fun aClickOnATextInsideAPressableContainerIsJudgedOnTheContainer() = runTest {
        orderScreen("Place order")
        val o = hands.observe(false)
        val c = hands.riskContext(Action("click", id = "e2"), o, false)
        assertEquals(RiskTarget("button", "Place order"), c.target)
        val r = hands.act(Action("click", id = "e2"), o, ActOptions())
        assertEquals("needs_approval", r.code)
        assertTrue(screen.calls.none { it.startsWith("act") })
    }

    @Test fun anUnnamedPressedTextIsJudgedOnTheContainersNameAndTheContainerOnItsOwnWhenTheTextHasNone() = runTest {
        orderScreen("Pay now")
        screen.tree = screen.tree.copy(nodes = screen.tree.nodes.map { if (it.id == "e2") it.copy(name = "") else it })
        assertEquals("Pay now", hands.riskContext(Action("click", id = "e2"), hands.observe(false), false).target!!.name)
        // the container has no name of its own and the text does: the text's is used
        screen.tree = screen.tree.copy(nodes = screen.tree.nodes.map { if (it.id == "e1") it.copy(name = "") else if (it.id == "e2") it.copy(name = "Pay now") else it })
        assertEquals("Pay now", hands.riskContext(Action("click", id = "e2"), hands.observe(false), false).target!!.name)
    }

    @Test fun aClickAtAPointOffTheTextButOnTheContainerIsJudgedOnTheContainer() = runTest {
        orderScreen("Place order")
        val o = hands.observe(true) // pictures are half size: picture (250, 980) is screen (500, 1960): in the card, off both texts
        val c = hands.riskContext(Action("click_at", x = 250, y = 980), o, false)
        assertEquals(RiskTarget("button", "Place order"), c.target)
        assertEquals("needs_approval", hands.act(Action("click_at", x = 250, y = 980), o, ActOptions()).code)
        assertTrue(screen.calls.none { it.startsWith("gesture") })
    }

    @Test fun aClickAtOnATextTakesTheSmallestPressableThingNotTheSmallestThing() = runTest {
        orderScreen("Place order")
        val o = hands.observe(true) // picture (350, 930) is screen (700, 1860): on the price text
        assertEquals(RiskTarget("button", "Place order"), hands.riskContext(Action("click_at", x = 350, y = 930), o, false).target)
    }

    @Test fun aPointWithNoPressableThingUnderItFallsBackToTheSmallestThing() = runTest {
        screen.tree = screen.tree.copy(nodes = listOf(AgentNode("e1", "text", "Hello", frame = PxRect(0, 0, 400, 400))))
        val o = hands.observe(true)
        assertEquals("Hello", hands.riskContext(Action("click_at", x = 10, y = 10), o, false).target!!.name)
    }

    // ---- what is on top at the point ----

    @Test fun aTapWithTheKeyboardOnTopThereIsRefusedAndNothingIsTouched() = runTest {
        screen.tree = screen.tree.copy(pkg = "com.whatsapp", label = "WhatsApp")
        screen.cover = { if (it.y > 1500) Cover.KEYBOARD else null }
        val o = hands.observe(true)
        val r = hands.act(Action("click_at", x = 450, y = 800), o, ActOptions()) // picture (450, 800) is screen (900, 1600): the Enter key
        assertEquals("covered", r.code)
        assertTrue(r.note!!.contains("keyboard"))
        assertTrue(screen.calls.none { it.startsWith("gesture") })
        assertTrue(hands.act(Action("click_at", x = 50, y = 50), o, ActOptions()).ok) // above it: the chat
    }

    @Test fun aSwipeIsRefusedWhenEitherEndIsCovered() = runTest {
        screen.cover = { if (it.y > 1500) Cover.BUDDY else null }
        val o = hands.observe(true)
        assertEquals("covered", hands.act(Action("swipe", from = Point(100, 100), to = Point(100, 900)), o, ActOptions()).code)
        assertEquals("covered", hands.act(Action("swipe", from = Point(100, 900), to = Point(100, 100)), o, ActOptions()).code)
        assertTrue(screen.calls.none { it.startsWith("gesture") })
    }

    @Test fun whatIsOnTopIsCheckedBeforeAnyQuestionIsAsked() = runTest {
        screen.tree = screen.tree.copy(pkg = "com.google.android.apps.nbu.paisa.user", label = "Google Pay")
        screen.cover = { Cover.BUDDY } // the panel is still in front: a yes would land on it
        val o = hands.observe(true)
        assertEquals("covered", hands.act(Action("click_at", x = 10, y = 10), o, ActOptions()).code)
    }

    @Test fun aTapByIdIsNotACoverCheck() = runTest {
        screen.cover = { Cover.KEYBOARD }
        assertTrue(act(Action("click", id = "e1")).ok) // the press is made on the element itself, not at a point
    }

    @Test fun aTouchWhenTheLookHasNoAppIsRefused() = runTest {
        screen.tree = screen.tree.copy(pkg = "", label = "", nodes = emptyList())
        val o = hands.observe(true)
        val r = hands.act(Action("click_at", x = 10, y = 10), o, ActOptions())
        assertEquals("refused", r.code)
        assertTrue(screen.calls.none { it.startsWith("gesture") })
    }

    // ---- the notification shade and Quick Settings are System UI, not the app behind them ----

    private fun shadeOverWhatsApp() {
        screen.tree = screen.tree.copy(
            pkg = "com.whatsapp", label = "WhatsApp", title = "Chats",
            nodes = listOf(
                AgentNode("e1", "window", "Quick settings", frame = PxRect(0, 0, 1080, 800), pkg = AgentNodes.SYSTEM_UI),
                AgentNode("e2", "switch", "Airplane mode", checked = false, frame = PxRect(0, 100, 500, 200), depth = 1, clickable = true, via = "e2", pkg = AgentNodes.SYSTEM_UI),
                AgentNode("e3", "button", "Search", frame = PxRect(0, 900, 500, 1000), clickable = true, via = "e3", pkg = "com.whatsapp"),
            ),
            focused = null,
        )
    }

    @Test fun aQuickSettingsTileIsJudgedWithSystemUisRulesNotTheAppBehindIt() = runTest {
        shadeOverWhatsApp()
        val o = hands.observe(false)
        val c = hands.riskContext(Action("toggle", id = "e2", on = true), o, false)
        assertEquals("com.android.systemui", c.app!!.id)
        assertEquals("System UI", c.app!!.name)
        assertEquals("needs_approval", hands.act(Action("toggle", id = "e2", on = true), o, ActOptions()).code)
        assertTrue(screen.calls.none { it.startsWith("act") })
        // the app behind it is still the app for what is its own
        assertEquals("com.whatsapp", hands.riskContext(Action("click", id = "e3"), o, false).app!!.id)
    }

    @Test fun aLookWithOnlyTheShadeInItIsKept() = runTest {
        shadeOverWhatsApp()
        screen.tree = screen.tree.copy(pkg = AgentNodes.SYSTEM_UI, label = "System UI", nodes = screen.tree.nodes.take(2))
        val o = hands.observe(false)
        assertEquals(AppRef("System UI", AgentNodes.SYSTEM_UI), o.app)
        assertEquals(2, o.elements.size)
    }

    @Test fun aPasswordAppsWindowOverTheFrontAppIsNeverActedIn() = runTest {
        screen.tree = screen.tree.copy(nodes = listOf(AgentNode("e1", "button", "Fill", frame = PxRect(0, 0, 100, 100), clickable = true, via = "e1", pkg = "com.x8bit.bitwarden")))
        val o = hands.observe(false)
        assertEquals("refused", hands.act(Action("click", id = "e1"), o, ActOptions()).code)
        assertTrue(screen.calls.none { it.startsWith("act") })
    }

    // ---- Accessibility closed in the middle of a job ----

    @Test fun onceTheServiceIsClosedNothingIsDoneNotEvenOpeningAnAppOrALink() = runTest {
        val o = hands.observe(false)
        screen.running = false
        for (a in listOf(Action("open_app", name = "YouTube"), Action("open_url", url = "https://example.com"), Action("open_settings", page = "wifi"), Action("click", id = "e1"), Action("wait", ms = 10))) {
            val e = try { hands.act(a, o, ActOptions()); null } catch (e: BuddyError) { e }
            assertEquals(a.type, "no_accessibility", e?.code)
        }
        assertTrue(opened.isEmpty())
        assertTrue(device.urls.isEmpty())
        assertTrue(device.pages.isEmpty())
    }

    // ---- password apps: never read, never opened ----

    @Test fun theHandsTellTheScreenWhichAppsItMustNotReadBeforeItReadsThem() = runTest {
        val never = screen.never!! // set when the hands were made: before any look
        assertTrue(never("com.x8bit.bitwarden", "Bitwarden"))
        assertTrue(never("com.example.vault", "KeePassDX")) // by name
        assertFalse(never("com.android.chrome", "Chrome"))
    }

    @Test fun openingAPasswordManagerIsRefusedByNameAndNothingIsOpened() = runTest {
        for (name in listOf("Bitwarden", "1Password", "keepass", "LastPass")) {
            val r = act(Action("open_app", name = name))
            assertEquals(name, "password_app", r.code)
        }
        assertTrue(opened.isEmpty())
    }

    @Test fun theOpenerTheAgentUsesIsGivenTheSameVeto() = runTest {
        // the real AppOpener is given `vet` by AppGraph; PhoneHands only passes the name on and refuses a password app's name itself
        assertEquals("opened YouTube", act(Action("open_app", name = "YouTube")).note)
    }
}

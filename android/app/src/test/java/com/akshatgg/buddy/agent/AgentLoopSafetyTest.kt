package com.akshatgg.buddy.agent

import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Where the phone's loop is stricter than the JavaScript's recorded jobs (agent-cases.json `loop`): what it reads again, and when. Each
 * test says in its name what the Mac's loop does not do yet.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class AgentLoopSafetyTest {
    private val data = AgentCases.data
    private val safety = Safety(data.safety)

    private fun reply(say: String, action: String) = """{"say":"$say","action":$action}"""
    private val done = reply("Done", """{"type":"done","summary":"ok"}""")

    /** A loop on scripted screens: `screens` are served in order (the last one stays), `acts` records what reached the hands. */
    private inner class Rig(
        val screens: List<Observation>,
        val replies: List<String>,
        val answers: List<Boolean> = emptyList(),
        val shot: Boolean = true,
    ) {
        val acts = mutableListOf<Action>()
        val asked = mutableListOf<String>()
        val observes = mutableListOf<Boolean>()
        var served = 0
        val onAct = mutableListOf<() -> Unit>()
        private val queue = ArrayDeque(replies)
        private val yes = ArrayDeque(answers)

        val hands = object : Hands {
            override suspend fun observe(screenshot: Boolean): Observation {
                observes += screenshot
                val o = screens[minOf(served, screens.size - 1)]
                served += 1
                return if (screenshot) o.copy(screen = Screen(1080.0, 2400.0, image = "IMG")) else o
            }
            override suspend fun canonical(action: Action) = action
            override suspend fun riskContext(action: Action, observation: Observation, risky: Boolean): RiskContext {
                val e = action.id?.let { id -> observation.elements.firstOrNull { it.id == id } }
                    ?: if (action.type == "click_at") observation.elements.filter { f -> f.frame?.let { action.x!! >= it.x && action.x < it.x + it.width && action.y!! >= it.y && action.y < it.y + it.height } == true }
                        .minByOrNull { it.frame!!.width * it.frame!!.height } else null
                return RiskContext(
                    platform = "android", app = observation.app, title = observation.windowTitle, target = e?.let { RiskTarget(it.role, it.name) },
                    dialog = observation.dialog, secure = observation.secureFocused, risky = risky,
                )
            }
            override suspend fun act(action: Action, observation: Observation, options: ActOptions): ActResult {
                val r = safety.riskOf(canonical(action), riskContext(action, observation, options.risky))
                if (r.level == RiskLevel.NEVER) return ActResult(false, "refused", "I won't do that: ${r.reason}.")
                if (r.level == RiskLevel.ASK && options.approved != r.question) return ActResult(false, "needs_approval", "I need a yes.", question = r.question)
                acts += action
                onAct.forEach { it() }
                return ActResult(true, changed = true)
            }
        }
        val brain = object : Brain {
            override suspend fun step(input: BrainInput, onText: ((String) -> Unit)?): String = if (queue.isNotEmpty()) queue.removeFirst() else done
        }
        val gate = object : Gate {
            override suspend fun ask(question: String): Boolean { asked += question; return if (yes.isNotEmpty()) yes.removeFirst() else false }
            override suspend fun askUser(question: String): String? = null
            override suspend fun handover(text: String, tookOver: Boolean) = false
        }

        suspend fun run(): AgentResult {
            var tick = 0L
            return AgentJob(
                goal = "do it", brain = brain, hands = hands, gate = gate, data = data, limits = Limits(10, 600_000, 10),
                now = { tick += 1; tick }, clock = { tick += 1; tick.toDouble() }, sleep = {},
            ).run()
        }
    }

    private fun el(id: String, role: String, name: String, x: Double = 0.0, y: Double = 0.0, w: Double = 100.0, h: Double = 40.0) =
        Element(id, role, name, frame = Frame(x, y, w, h))

    private fun screen(app: String = "com.example.app", vararg elements: Element, title: String = "Example") =
        Observation(AppRef("Example", app), title, null, false, if (elements.isEmpty()) (1..6).map { el("e$it", "button", "Item $it", y = it * 50.0) } else elements.toList(), "good",
            screen = Screen(1080.0, 2400.0, image = "IMG"))

    private val noApp = Observation(AppRef("", ""), "", null, false, emptyList(), "none")

    @Test fun aTouchIsRefusedWhenTheFreshLookHasNoApp() = runTest {
        val rig = Rig(listOf(screen(), noApp), listOf(reply("Tapping", """{"type":"click_at","x":10,"y":10}""")))
        val r = rig.run()
        assertTrue(rig.acts.isEmpty())
        assertTrue(r.steps.first().line, r.steps.first().line.contains("not allowed"))
    }

    // ---- the screen is read again before a touch and after a question ----

    private val pay = "com.google.android.apps.nbu.paisa.user"
    private val tap = reply("Tapping", """{"type":"click_at","x":50,"y":20}""")
    private fun at(name: String, x: Double = 0.0, w: Double = 100.0) = screen("com.example.app", el("e1", "button", name, x = x, y = 0.0, w = w, h = 40.0), el("e2", "button", "Other", y = 500.0), el("e3", "button", "More", y = 600.0), el("e4", "button", "Help", y = 700.0), el("e5", "button", "Back", y = 800.0))

    @Test fun aSwipeIsJudgedOnTheScreenReadJustBeforeItNotTheOneTheAiSaw() = runTest {
        val swipe = reply("Swiping", """{"type":"swipe","from":{"x":50,"y":300},"to":{"x":50,"y":100}}""")
        val rig = Rig(listOf(screen("com.example.app"), screen(pay)), listOf(swipe))
        rig.run()
        assertEquals(1, rig.asked.size) // GPay is in front now: a swipe there may pay
        assertTrue(rig.asked.single().contains("It may pay"))
        assertTrue(rig.acts.isEmpty())
    }

    @Test fun aTouchIsRefusedAsStaleWhenWhatIsUnderThePointIsAnotherThingNow() = runTest {
        val rig = Rig(listOf(at("Cancel"), at("Pay now")), listOf(tap))
        val r = rig.run()
        assertTrue(rig.acts.isEmpty())
        assertTrue(r.steps.first().line, r.steps.first().line.startsWith("click_at") && r.steps.first().result == "stale")
    }

    @Test fun aTouchIsRefusedAsStaleWhenWhatIsUnderThePointMoved() = runTest {
        val rig = Rig(listOf(at("Cancel"), at("Cancel", x = 300.0)), listOf(tap)) // the same button, 300 px to the right: the point is empty now
        rig.run()
        assertTrue(rig.acts.isEmpty())
    }

    @Test fun aTouchGoesOnWhenOnlySomethingElseChanged() = runTest {
        val seen = at("Cancel")
        val fresh = seen.copy(elements = seen.elements.map { if (it.id == "e3") it.copy(name = "Clock 12:01") else it })
        val rig = Rig(listOf(seen, fresh), listOf(tap))
        rig.run()
        assertEquals(1, rig.acts.size)
    }

    @Test fun aSmallShiftOfAFewPixelsIsTheSameScreen() = runTest {
        val rig = Rig(listOf(at("Cancel"), at("Cancel", x = 2.0)), listOf(tap))
        rig.run()
        assertEquals(1, rig.acts.size)
    }

    @Test fun aYesIsNotSpentOnAScreenThatChangedWhileTheQuestionWasOpen() = runTest {
        // the point holds "Delete" when asked; after the yes it holds "Pay now": not tapped
        val rig = Rig(listOf(at("Delete"), at("Delete"), at("Pay now")), listOf(tap), answers = listOf(true))
        val r = rig.run()
        assertEquals(1, rig.asked.size)
        assertTrue(rig.acts.isEmpty())
        assertTrue(r.steps.first().result == "stale")
    }

    @Test fun aYesForAnotherAppThatCameInFrontIsNotSpentOnAStepById() = runTest {
        val del = reply("Deleting", """{"type":"click","id":"e1"}""")
        val rig = Rig(listOf(at("Delete"), screen("com.other.app")), listOf(del), answers = listOf(true))
        val r = rig.run()
        assertEquals(1, rig.asked.size)
        assertTrue(rig.acts.isEmpty())
        assertTrue(r.steps.first().result == "stale")
    }

    @Test fun aYesWithTheScreenAsItWasIsSpent() = runTest {
        val del = reply("Deleting", """{"type":"click","id":"e1"}""")
        val rig = Rig(listOf(at("Delete")), listOf(del), answers = listOf(true))
        rig.run()
        assertEquals(1, rig.acts.size)
    }

    @Test fun afterAYesTheStepIsJudgedAgainAndANewQuestionIsAskedAgain() = runTest {
        // the point holds "Delete" (asks); after the yes the same place holds a pay screen's button: a pay app asks its own question
        val payNow = screen(pay, el("e1", "button", "Delete", x = 0.0, y = 0.0, w = 100.0, h = 40.0), el("e2", "button", "Other", y = 500.0), el("e3", "button", "More", y = 600.0), el("e4", "button", "Help", y = 700.0), el("e5", "button", "Back", y = 800.0))
        val rig = Rig(listOf(at("Delete"), at("Delete"), payNow), listOf(tap), answers = listOf(true, false))
        rig.run()
        assertEquals(2, rig.asked.size)
        assertTrue(rig.asked[1].contains("It may pay"))
        assertTrue(rig.acts.isEmpty()) // the second answer was a no
    }
}

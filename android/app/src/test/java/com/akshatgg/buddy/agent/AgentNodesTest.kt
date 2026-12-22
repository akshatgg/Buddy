package com.akshatgg.buddy.agent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A node of a fake screen: what it says of itself, and what is under it. */
class FakeNode(val facts: NodeFacts, vararg kids: FakeNode) {
    val kids: List<FakeNode> = kids.toList()
    var dropped = false
}

class FakeSource : NodeSource<FakeNode> {
    val droppedNodes = mutableListOf<FakeNode>()
    override fun facts(node: FakeNode) = node.facts.copy(childCount = node.kids.size)
    override fun children(node: FakeNode) = node.kids
    override fun drop(node: FakeNode) {
        node.dropped = true
        droppedNodes += node
    }
}

private fun box(l: Int, t: Int, r: Int, b: Int) = PxRect(l, t, r, b)
private val FRAME = box(0, 0, 100, 40)

private fun node(cls: String?, vararg kids: FakeNode, f: (NodeFacts) -> NodeFacts = { it }) =
    FakeNode(f(NodeFacts(className = cls, pkg = "app", windowId = 1, bounds = FRAME)), *kids)

class AgentNodesRolesTest {
    private fun role(cls: String?, underTabs: Boolean = false, f: (NodeFacts) -> NodeFacts = { it }) =
        AgentNodes.roleOf(f(NodeFacts(className = cls, bounds = FRAME)), underTabs)

    @Test fun buttonsAndImageButtonsAreButtons() {
        assertEquals("button", role("android.widget.Button"))
        assertEquals("button", role("android.widget.ImageButton"))
        assertEquals("button", role("com.google.android.material.button.MaterialButton"))
    }

    @Test fun anEditTextIsATextfieldATextareaWhenItHasManyLinesAndAPasswordFieldWhenSecret() {
        assertEquals("textfield", role("android.widget.EditText") { it.copy(editable = true) })
        assertEquals("textarea", role("android.widget.EditText") { it.copy(editable = true, multiLine = true) })
        assertEquals("password-field", role("android.widget.EditText") { it.copy(editable = true, password = true) })
        assertEquals("password-field", role("android.view.View") { it.copy(password = true) })
    }

    @Test fun anAppsOwnBoxThatTakesItsTextSetIsATextfieldWhateverItsClass() {
        assertEquals("textfield", role("android.view.View") { it.copy(editable = true) })
    }

    @Test fun checksSwitchesAndRadios() {
        assertEquals("checkbox", role("android.widget.CheckBox"))
        assertEquals("switch", role("android.widget.Switch"))
        assertEquals("switch", role("androidx.appcompat.widget.SwitchCompat"))
        assertEquals("switch", role("com.google.android.material.switchmaterial.SwitchMaterial"))
        assertEquals("switch", role("android.widget.ToggleButton"))
        assertEquals("radio", role("android.widget.RadioButton"))
    }

    @Test fun spinnerSliderAndWebView() {
        assertEquals("popup", role("android.widget.Spinner"))
        assertEquals("slider", role("android.widget.SeekBar"))
        assertEquals("webarea", role("android.webkit.WebView"))
    }

    @Test fun aTextOrAPictureIsAButtonOnlyWhenItCanBePressed() {
        assertEquals("text", role("android.widget.TextView"))
        assertEquals("button", role("android.widget.TextView") { it.copy(clickable = true) })
        assertEquals("image", role("android.widget.ImageView"))
        assertEquals("button", role("android.widget.ImageView") { it.copy(clickable = true) })
    }

    @Test fun listsAndTheirItems() {
        assertEquals("list", role("androidx.recyclerview.widget.RecyclerView"))
        assertEquals("list", role("android.widget.ListView"))
        assertEquals("list", role("android.widget.GridView"))
        assertEquals("row", role("android.view.ViewGroup") { it.copy(collectionItem = true) })
        assertEquals("list", role("android.view.ViewGroup") { it.copy(collection = true) })
    }

    @Test fun tabsAndTheirItems() {
        assertEquals("tabs", role("com.google.android.material.tabs.TabLayout"))
        assertEquals("tabs", role("android.widget.TabWidget"))
        assertEquals("tab", role("com.google.android.material.tabs.TabLayout\$TabView"))
        assertEquals("tab", role("android.widget.LinearLayout", underTabs = true) { it.copy(clickable = true) })
        assertEquals("group", role("android.widget.LinearLayout", underTabs = true))
    }

    @Test fun aPlainViewIsAButtonWhenClickableElseAGroup() {
        assertEquals("button", role("android.view.View") { it.copy(clickable = true) })
        assertEquals("group", role("android.view.View"))
        assertEquals("group", role("android.widget.FrameLayout"))
        assertEquals("button", role("android.widget.FrameLayout") { it.copy(clickable = true) }) // a pressable container is a button
        assertEquals("group", role(null))
    }
}

class AgentNodesNamesTest {
    private fun f(block: (NodeFacts) -> NodeFacts) = block(NodeFacts(bounds = FRAME))

    @Test fun theDescriptionIsTheNameBeforeTheText() {
        assertEquals("Send", AgentNodes.nameOf(f { it.copy(description = "Send", text = "ok") }))
        assertEquals("ok", AgentNodes.nameOf(f { it.copy(text = "ok") }))
    }

    @Test fun aBoxIsNamedByItsHintNotByItsText() {
        val box = f { it.copy(editable = true, text = "my secret plan", hint = "Message") }
        assertEquals("Message", AgentNodes.nameOf(box))
        assertEquals("my secret plan", AgentNodes.valueOf(box))
    }

    @Test fun aBoxShowingItsHintHasNoValue() {
        val box = f { it.copy(editable = true, text = "Message", hint = "Message", showingHint = true) }
        assertEquals("", AgentNodes.valueOf(box))
        assertEquals("Message", AgentNodes.nameOf(box))
    }

    @Test fun aBoxShowingItsHintWithNoHintOfItsOwnIsNamedByThatText() {
        assertEquals("Search", AgentNodes.nameOf(f { it.copy(editable = true, text = "Search", showingHint = true) }))
    }

    @Test fun aPasswordHasNoValueAndItsTextIsNeverTheName() {
        val pw = f { it.copy(editable = true, password = true, text = "hunter2", hint = "Password") }
        assertNull(AgentNodes.valueOf(pw))
        assertEquals("Password", AgentNodes.nameOf(pw))
        val noHint = f { it.copy(editable = true, password = true, text = "hunter2") }
        assertEquals("", AgentNodes.nameOf(noHint))
    }

    @Test fun onlyABoxHasAValue() {
        assertNull(AgentNodes.valueOf(f { it.copy(text = "hello") }))
    }

    @Test fun longNamesAndValuesAreCut() {
        val long = "x".repeat(900)
        assertEquals(AgentNodes.NAME_MAX, AgentNodes.nameOf(f { it.copy(text = long) }).length)
        assertEquals(AgentNodes.VALUE_MAX, AgentNodes.valueOf(f { it.copy(editable = true, text = long) })!!.length)
    }

    @Test fun anUnnamedThingIsKnownByItsViewId() {
        assertEquals("com.app:id/send", AgentNodes.identityName(f { it.copy(viewId = "com.app:id/send") }))
        assertEquals("Hi", AgentNodes.identityName(f { it.copy(text = "Hi", viewId = "x") }))
    }

    @Test fun whatATextBoxHoldsIsNotItsIdentity() {
        val a = f { it.copy(editable = true, text = "one", viewId = "id/box") }
        val b = f { it.copy(editable = true, text = "one two", viewId = "id/box") }
        assertEquals(AgentNodes.identityName(a), AgentNodes.identityName(b))
    }
}

class AgentNodesWalkTest {
    private fun walk(vararg main: FakeNode, max: Int = 600, source: FakeSource = FakeSource(), clock: () -> Long = { 0L }) =
        AgentNodes.walk(source, main.map { WindowRoot(it, WindowKind.MAIN) }, max, 5000, clock)

    @Test fun idsRunFromE1AndTheFramesAndFlagsAreKept() {
        val screen = node(
            "android.widget.FrameLayout",
            node("android.widget.Button") { it.copy(text = "OK", clickable = true, bounds = box(10, 10, 60, 50)) },
            node("android.widget.CheckBox") { it.copy(text = "Agree", checkable = true, checked = true, selected = true) },
            node("android.widget.TextView") { it.copy(text = "Hello", enabled = false) },
        )
        val w = walk(screen)
        assertEquals(listOf("e1", "e2", "e3"), w.nodes.map { it.id })
        val ok = w.nodes[0]
        assertEquals("button", ok.role)
        assertEquals("OK", ok.name)
        assertEquals(box(10, 10, 60, 50), ok.frame)
        val agree = w.nodes[1]
        assertEquals("checkbox", agree.role)
        assertEquals(true, agree.checked)
        assertTrue(agree.selected)
        assertNull(w.nodes[0].checked)
        assertTrue(w.nodes[2].disabled)
        assertEquals(setOf("e1", "e2", "e3"), w.refs.keys)
    }

    @Test fun invisibleAndZeroSizeNodesAreSkippedWithWhatIsUnderThem() {
        val screen = node(
            "android.widget.FrameLayout",
            node("android.widget.TextView") { it.copy(text = "gone", visible = false) },
            node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "under") }) { it.copy(bounds = PxRect.NONE, text = "flat") },
            node("android.widget.TextView") { it.copy(text = "seen") },
        )
        assertEquals(listOf("seen"), walk(screen).nodes.map { it.name })
    }

    @Test fun anUnnamedPlainLayoutWithOneChildIsFlattenedAndTheChildKeepsItsDepth() {
        val screen = node(
            "android.widget.FrameLayout",
            node("android.widget.LinearLayout", node("android.widget.Button") { it.copy(text = "Go", clickable = true) }),
        )
        val w = walk(screen)
        assertEquals(1, w.nodes.size)
        assertEquals(0, w.nodes[0].depth)
    }

    @Test fun anUnnamedLayoutWithTwoChildrenOrThatCanBePressedStays() {
        val two = node(
            "android.widget.FrameLayout",
            node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "a") }, node("android.widget.TextView") { it.copy(text = "b") }),
            node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "c") }) { it.copy(clickable = true) },
        )
        val w = walk(two)
        assertEquals(listOf("group", "text", "text", "button", "text"), w.nodes.map { it.role })
        assertEquals(listOf(0, 1, 1, 0, 1), w.nodes.map { it.depth })
    }

    @Test fun aScrollableUnnamedLayoutStaysSoThatItCanBeScrolled() {
        val w = walk(node("android.widget.FrameLayout", node("android.widget.ScrollView", node("android.widget.TextView") { it.copy(text = "x") }) { it.copy(scrollable = true) }))
        assertEquals(listOf("group", "text"), w.nodes.map { it.role })
        assertTrue(w.nodes[0].scrollable)
    }

    @Test fun anUnnamedEmptyTextOrPictureIsLeftOut() {
        val w = walk(node("android.widget.FrameLayout", node("android.widget.ImageView"), node("android.widget.TextView"), node("android.widget.ImageView") { it.copy(clickable = true) }))
        assertEquals(listOf("button"), w.nodes.map { it.role })
    }

    @Test fun aPasswordFieldIsThereSecureWithNoValueAndNothingUnderItIsRead() {
        val pw = node("android.widget.EditText", node("android.widget.TextView") { it.copy(text = "hidden child") }) {
            it.copy(editable = true, password = true, text = "hunter2", hint = "Password", focused = true)
        }
        val w = walk(node("android.widget.FrameLayout", pw))
        assertEquals(1, w.nodes.size)
        val n = w.nodes[0]
        assertEquals("password-field", n.role)
        assertTrue(n.secure)
        assertNull(n.value)
        assertEquals("Password", n.name)
        assertTrue(w.secureFocused)
        assertEquals("e1", w.focused) // as the Mac: the focused element is named, and secureFocused says it is a password
        assertFalse(w.nodes.any { it.name.contains("hunter") || it.value?.contains("hunter") == true })
    }

    @Test fun theBoxWithTheKeyboardIsFocusedAndItsTextIsItsValue() {
        val w = walk(
            node("android.widget.FrameLayout", node("android.widget.EditText") { it.copy(editable = true, text = "hello", hint = "Message", focused = true) }),
        )
        assertEquals("e1", w.focused)
        assertFalse(w.secureFocused)
        assertEquals("hello", w.nodes[0].value)
        assertEquals("Message", w.nodes[0].name)
        assertTrue(w.nodes[0].editable)
    }

    @Test fun stopsAtTheNodeBudgetAndSaysSo() {
        val kids = (1..10).map { i -> node("android.widget.Button") { it.copy(text = "b$i", clickable = true) } }
        val w = walk(node("android.widget.FrameLayout", *kids.toTypedArray()), max = 4)
        assertEquals(4, w.nodes.size)
        assertTrue(w.truncated)
    }

    @Test fun stopsAtTheTimeBudgetAndSaysSo() {
        var now = 0L
        val kids = (1..10).map { i -> node("android.widget.Button") { it.copy(text = "b$i", clickable = true) } }
        val source = object : NodeSource<FakeNode> {
            override fun facts(node: FakeNode): NodeFacts {
                now += 1000 // each node takes a second to read
                return node.facts.copy(childCount = node.kids.size)
            }
            override fun children(node: FakeNode) = node.kids
        }
        val w = AgentNodes.walk(source, listOf(WindowRoot(node("android.widget.FrameLayout", *kids.toTypedArray()), WindowKind.MAIN)), 600, 5000) { now }
        assertTrue(w.truncated)
        assertTrue(w.nodes.size in 1..6)
    }

    @Test fun aTooDeepTreeIsCutAndSaysSo() {
        var n = node("android.widget.TextView") { it.copy(text = "bottom") }
        repeat(AgentNodes.MAX_DEPTH + 5) { n = node("android.widget.LinearLayout", n, node("android.widget.TextView") { it.copy(text = "side") }) }
        val w = walk(n)
        assertTrue(w.truncated)
        assertTrue(w.nodes.none { it.name == "bottom" })
    }

    @Test fun aDialogOrTheShadeGetsARootNodeOfItsOwnAndComesInOrder() {
        val dialog = node("android.widget.FrameLayout", node("android.widget.Button") { it.copy(text = "Allow", clickable = true) })
        val main = node("android.widget.FrameLayout", node("android.widget.Button") { it.copy(text = "Open", clickable = true) })
        val w = AgentNodes.walk(
            FakeSource(),
            listOf(WindowRoot(dialog, WindowKind.DIALOG, "Permission"), WindowRoot(main, WindowKind.MAIN)),
        )
        assertEquals(listOf("dialog", "button", "button"), w.nodes.map { it.role })
        assertEquals("Permission", w.nodes[0].name)
        assertEquals(listOf(0, 1, 0), w.nodes.map { it.depth })
        val shade = AgentNodes.walk(FakeSource(), listOf(WindowRoot(dialog, WindowKind.SHADE, "Notifications")))
        assertEquals("window", shade.nodes[0].role)
    }

    @Test fun nodesNotKeptAreGivenBack() {
        val source = FakeSource()
        val hidden = node("android.widget.TextView") { it.copy(visible = false) }
        val flat = node("android.widget.LinearLayout")
        val kept = node("android.widget.Button") { it.copy(text = "ok", clickable = true) }
        val root = node("android.widget.FrameLayout", hidden, flat, kept)
        walk(root, source = source)
        assertTrue(hidden.dropped)
        assertTrue(flat.dropped)
        assertTrue(root.dropped)
        assertFalse(kept.dropped)
    }

    @Test fun anItemOfATabBarIsATab() {
        val bar = node("com.google.android.material.tabs.TabLayout", node("android.widget.LinearLayout", node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Chats") }) { it.copy(clickable = true, selected = true) }, node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Calls") }) { it.copy(clickable = true) }))
        val w = walk(node("android.widget.FrameLayout", bar))
        // the bar, its strip (two tabs), each tab with its label
        assertEquals(listOf("tabs", "group", "tab", "text", "tab", "text"), w.nodes.map { it.role })
        assertEquals(listOf("", "", "Chats", "Chats", "Calls", "Calls"), w.nodes.map { it.name }) // a tab is named by its label, as TalkBack does
        assertTrue(w.nodes[2].selected)
    }
}

class AgentNodesClickableTest {
    private fun walk(vararg main: FakeNode, source: FakeSource = FakeSource()) =
        AgentNodes.walk(source, main.map { WindowRoot(it, WindowKind.MAIN) })

    private val click = { f: NodeFacts -> f.copy(clickable = true) }

    @Test fun aPressableContainerWithNoNameIsAButtonNamedByItsChildrensText() {
        val card = node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Pay") }, node("android.widget.TextView") { it.copy(text = "₹450") }, f = click)
        val w = walk(node("android.widget.FrameLayout", card))
        val c = w.nodes.first()
        assertEquals("button", c.role)
        assertEquals("Pay ₹450", c.name)
        assertTrue(c.clickable)
    }

    @Test fun aContainersOwnNameIsKept() {
        val card = node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Other") }, node("android.widget.TextView") { it.copy(text = "words") }) { it.copy(clickable = true, description = "Order card") }
        assertEquals("Order card", walk(node("android.widget.FrameLayout", card)).nodes.first().name)
    }

    @Test fun theNameLooksSeveralLevelsDownButNotIntoAnotherControlOrAPasswordOrAHiddenThing() {
        val inner = node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Place order") })
        val card = node(
            "android.widget.LinearLayout", inner,
            node("android.widget.Button") { it.copy(text = "Cancel", clickable = true) },
            node("android.widget.EditText") { it.copy(editable = true, password = true, text = "hunter2") },
            node("android.widget.TextView") { it.copy(text = "hidden", visible = false) },
            node("android.widget.TextView") { it.copy(text = "Total") },
            f = click,
        )
        assertEquals("Place order Total", walk(node("android.widget.FrameLayout", card)).nodes.first().name)
    }

    @Test fun theNamesGivenToChildrenAreGivenBack() {
        val source = FakeSource()
        val deep = node("android.widget.TextView") { it.copy(text = "deep") }
        val mid = node("android.widget.LinearLayout", deep, node("android.widget.TextView") { it.copy(text = "side") })
        val card = node("android.widget.LinearLayout", mid, f = click)
        walk(node("android.widget.FrameLayout", card), source = source)
        assertTrue(deep.dropped || source.droppedNodes.contains(deep)) // read for the name only: not kept
    }

    @Test fun aTextInsideAPressableContainerSaysWhichElementAPressReaches() {
        val card = node("android.widget.LinearLayout", node("android.widget.TextView") { it.copy(text = "Pay") }, node("android.widget.TextView") { it.copy(text = "₹450") }, f = click)
        val w = walk(node("android.widget.FrameLayout", card))
        assertEquals(listOf("e1", "e2", "e3"), w.nodes.map { it.id })
        assertEquals("e1", w.nodes[0].via) // pressable itself
        assertEquals("e1", w.nodes[1].via)
        assertEquals("e1", w.nodes[2].via)
        assertFalse(w.nodes[1].clickable)
    }

    private fun wrapped(levels: Int, top: (NodeFacts) -> NodeFacts): FakeNode {
        var n = node("android.widget.TextView") { it.copy(text = "deep") }
        repeat(levels) { i -> n = node("android.widget.LinearLayout", n, node("android.widget.TextView") { it.copy(text = "x$i") }) }
        return FakeNode(top(n.facts), *n.kids.toTypedArray())
    }

    @Test fun everyNodeSaysWhichAppItIsFromAndAnythingUnderTheShadeIsSystemUi() {
        val tile = node("android.widget.Switch") { it.copy(text = "Airplane mode", checkable = true, clickable = true, pkg = "com.samsung.something") }
        val shadeRoot = node("android.widget.FrameLayout", tile)
        val appRoot = node("android.widget.FrameLayout", node("android.widget.Button") { it.copy(text = "Send", clickable = true, pkg = "com.whatsapp") }, node("android.widget.TextView") { it.copy(text = "Hi", pkg = "") })
        val w = AgentNodes.walk(FakeSource(), listOf(WindowRoot(shadeRoot, WindowKind.SHADE, "Notifications"), WindowRoot(appRoot.let { FakeNode(it.facts.copy(pkg = "com.whatsapp"), *it.kids.toTypedArray()) }, WindowKind.MAIN)))
        assertEquals(listOf("window", "switch", "button", "text"), w.nodes.map { it.role })
        assertEquals(listOf(AgentNodes.SYSTEM_UI, AgentNodes.SYSTEM_UI, "com.whatsapp", "com.whatsapp"), w.nodes.map { it.pkg })
    }

    @Test fun aPressStopsLookingUpAfterFourParentsAsTheHandsDo() {
        // deep text, then 4 layouts above it: the 4th is the pressable one (in reach)
        val near = wrapped(4, click)
        assertEquals("e1", walk(node("android.widget.FrameLayout", near)).nodes.first { it.role == "text" && it.name == "deep" }.via)
        // the 5th parent is the pressable one: out of reach, the hands tap the middle instead
        val far = wrapped(5, click)
        assertNull(walk(node("android.widget.FrameLayout", far)).nodes.first { it.role == "text" && it.name == "deep" }.via)
    }

    @Test fun parentsThatAreLeftOutStillCountAsParents() {
        // pressable > 3 plain one-child layouts (left out) > text: the text is 4 parents down
        val text = node("android.widget.TextView") { it.copy(text = "deep") }
        val chain = node("android.widget.LinearLayout", node("android.widget.LinearLayout", node("android.widget.LinearLayout", text)))
        val w = walk(node("android.widget.FrameLayout", node("android.widget.FrameLayout", chain, f = click)))
        assertEquals(listOf("e1"), w.nodes.filter { it.role == "text" }.map { it.via })
        val chain5 = node("android.widget.LinearLayout", node("android.widget.LinearLayout", node("android.widget.LinearLayout", node("android.widget.LinearLayout", text))))
        val w5 = walk(node("android.widget.FrameLayout", node("android.widget.FrameLayout", chain5, f = click)))
        assertNull(w5.nodes.first { it.role == "text" }.via)
    }

    @Test fun aNodeWithNothingToPressHasNoVia() {
        val w = walk(node("android.widget.FrameLayout", node("android.widget.TextView") { it.copy(text = "a") }, node("android.widget.TextView") { it.copy(text = "b") }))
        assertTrue(w.nodes.all { it.via == null })
    }
}

class AgentNodesCoverTest {
    private val full = PxRect(0, 0, 1080, 2400)
    private val keyboard = PxRect(0, 1500, 1080, 2400)
    private fun app(i: Int, layer: Int, pkg: String, bounds: PxRect = full) = WinFacts(i, WinType.APP, layer, false, false, bounds, pkg)
    private fun cover(wins: List<WinFacts>, x: Int, y: Int, read: Set<String> = setOf("com.whatsapp")) = AgentNodes.coverAt(wins, x, y, read, "com.akshatgg.buddy")

    @Test fun theAppThatWasReadOnTopIsNotCovered() {
        assertNull(cover(listOf(app(0, 1, "com.whatsapp")), 500, 500))
    }

    @Test fun theKeyboardOverTheAppCoversThePointsItHolds() {
        val wins = listOf(app(0, 1, "com.whatsapp"), WinFacts(1, WinType.IME, 2, false, false, keyboard, null))
        assertEquals(Cover.KEYBOARD, cover(wins, 900, 2200)) // the Enter key
        assertNull(cover(wins, 500, 500)) // above it, the chat
    }

    @Test fun buddysOwnWindowsAreAlwaysInTheWay() {
        val panel = WinFacts(1, WinType.APP, 3, true, true, full, "com.akshatgg.buddy")
        assertEquals(Cover.BUDDY, cover(listOf(app(0, 1, "com.whatsapp"), panel), 500, 500))
        val head = WinFacts(2, WinType.SYSTEM, 9, false, false, PxRect(900, 300, 1080, 480), "com.akshatgg.buddy")
        assertEquals(Cover.BUDDY, cover(listOf(app(0, 1, "com.whatsapp"), head), 1000, 400))
        assertNull(cover(listOf(app(0, 1, "com.whatsapp"), head), 100, 400)) // beside the head
    }

    @Test fun anotherAppOnTopIsInTheWay() {
        val popup = app(1, 5, "com.other.app", PxRect(100, 100, 900, 900))
        assertEquals(Cover.OTHER, cover(listOf(app(0, 1, "com.whatsapp"), popup), 500, 500))
        assertNull(cover(listOf(app(0, 1, "com.whatsapp"), popup), 50, 2000))
    }

    @Test fun theShadeIsFineWhenItWasReadAndInTheWayWhenItWasNot() {
        val shade = WinFacts(1, WinType.SYSTEM, 7, true, true, full, "com.android.systemui")
        val wins = listOf(app(0, 1, "com.whatsapp"), shade)
        assertNull(cover(wins, 500, 500, setOf("com.whatsapp", AgentNodes.SYSTEM_UI)))
        assertEquals(Cover.OTHER, cover(wins, 500, 500, setOf("com.whatsapp")))
    }

    @Test fun theWindowHigherUpWinsNotTheOneListedFirst() {
        val wins = listOf(app(0, 9, "com.whatsapp"), app(1, 1, "com.other.app"))
        assertNull(cover(wins, 500, 500))
    }

    @Test fun nothingReadMeansNothingIsSafeToTap() {
        assertEquals(Cover.OTHER, cover(listOf(app(0, 1, "com.whatsapp")), 500, 500, emptySet()))
    }

    @Test fun aPhoneThatListsNoWindowsCannotBeChecked() {
        assertNull(cover(emptyList(), 500, 500))
    }
}

class AgentNodesStaleTest {
    private val was = NodeSnap("android.widget.Button", "Send", "app", 7, box(100, 200, 300, 260))

    @Test fun theSameThingIsNotStale() {
        assertNull(AgentNodes.staleReason(was, was))
    }

    @Test fun aSmallMoveIsKeptAndABigOneIsNot() {
        assertNull(AgentNodes.staleReason(was, was.copy(bounds = box(104, 206, 304, 266))))
        assertEquals("it moved", AgentNodes.staleReason(was, was.copy(bounds = box(100, 220, 300, 280))))
        assertEquals("it moved", AgentNodes.staleReason(was, was.copy(bounds = box(120, 200, 320, 260))))
    }

    @Test fun aFieldThatGrowsKeepsItsCorner() {
        assertNull(AgentNodes.staleReason(was, was.copy(bounds = box(100, 200, 300, 400))))
    }

    @Test fun anotherAppOrWindow() {
        assertEquals("another app", AgentNodes.staleReason(was, was.copy(pkg = "other")))
        assertEquals("another app", AgentNodes.staleReason(was, was.copy(windowId = 8)))
    }

    @Test fun anotherKindOrName() {
        assertEquals("its kind changed", AgentNodes.staleReason(was, was.copy(className = "android.widget.TextView")))
        assertEquals("its name changed", AgentNodes.staleReason(was, was.copy(name = "Delete")))
    }

    @Test fun anEmptyPlaceOnOneSideOnlyCountsAsMoved() {
        assertEquals("it moved", AgentNodes.staleReason(was, was.copy(bounds = PxRect.NONE)))
        assertEquals("it moved", AgentNodes.staleReason(was.copy(bounds = PxRect.NONE), was))
        assertNull(AgentNodes.staleReason(was.copy(bounds = PxRect.NONE), was.copy(bounds = PxRect.NONE)))
    }

    @Test fun theMessageIsTheMacsAndTheCodeIsStaleId() {
        assertEquals("That is not on the screen any more (gone). Look again.", AgentNodes.staleMessage("gone"))
        val r = ScreenActResult.stale("it moved")
        assertFalse(r.ok)
        assertEquals("stale_id", r.code)
        assertEquals("That is not on the screen any more (it moved). Look again.", r.message)
    }

    @Test fun theSnapOfANodeIsItsKindNameAppWindowAndPlace() {
        val snap = AgentNodes.snapOf(NodeFacts(className = "android.widget.Button", text = "Send", pkg = "com.app", windowId = 3, bounds = box(1, 2, 3, 4)))
        assertEquals(NodeSnap("android.widget.Button", "Send", "com.app", 3, box(1, 2, 3, 4)), snap)
    }
}

class LooksTest {
    private fun look(gen: Int) = Look<String>(gen, "app", mapOf("e1" to "n$gen"), emptyMap())

    @Test fun gensGoUp() {
        val looks = Looks<String>()
        assertEquals(listOf(1, 2, 3), List(3) { looks.nextGen() })
    }

    @Test fun onlyTheLast8LooksAreKeptAndTheOlderOnesAreGivenBack() {
        val gone = mutableListOf<Int>()
        val looks = Looks<String> { gone += it.gen }
        repeat(11) { looks.add(look(looks.nextGen())) }
        assertEquals(8, looks.size)
        assertNull(looks.find(1))
        assertNull(looks.find(3))
        assertNotNull(looks.find(4))
        assertNotNull(looks.find(11))
        assertEquals(listOf(1, 2, 3), gone)
    }

    @Test fun anUnknownGenIsNotFound() {
        assertNull(Looks<String>().find(5))
    }

    @Test fun clearGivesEverythingBack() {
        val gone = mutableListOf<Int>()
        val looks = Looks<String> { gone += it.gen }
        looks.add(look(1)); looks.add(look(2))
        looks.clear()
        assertEquals(listOf(1, 2), gone)
        assertEquals(0, looks.size)
    }
}

class AgentNodesPlanTest {
    private val buddy = "com.akshatgg.buddy"
    private val screenW = 1080
    private val screenH = 2400
    private fun win(i: Int, type: WinType, pkg: String?, layer: Int, w: Int = screenW, h: Int = screenH, active: Boolean = false, focused: Boolean = false, title: String = "") =
        WinFacts(i, type, layer, active, focused, box(0, 0, w, h), pkg, title)

    private fun plan(vararg wins: WinFacts) = AgentNodes.planWindows(wins.toList(), buddy, screenW, screenH)

    @Test fun theAppInFrontIsTheMainWindow() {
        val p = plan(win(0, WinType.APP, "com.chat", 1, active = true, title = "Chat"))
        assertEquals(listOf(WindowKind.MAIN), p.picks.map { it.kind })
        assertEquals("com.chat", p.activePkg)
        assertFalse(p.keyboardUp)
    }

    @Test fun aDialogOfTheAppComesFirstAndTheKeyboardIsOnlyNoted() {
        val p = plan(
            win(0, WinType.APP, "com.chat", 1),
            win(1, WinType.APP, "com.chat", 2, 800, 600, active = true, title = "Delete?"),
            win(2, WinType.IME, "com.keyboard", 3, h = 900),
        )
        assertEquals(listOf(1 to WindowKind.DIALOG, 0 to WindowKind.MAIN), p.picks.map { it.win.index to it.kind })
        assertTrue(p.keyboardUp)
        assertEquals("com.chat", p.activePkg)
    }

    @Test fun aPopupMenuOfTheAppIsAlsoASmallerWindowOnTop() {
        val p = plan(win(0, WinType.APP, "com.chat", 1, active = true), win(1, WinType.APP, "com.chat", 2, 400, 500))
        assertEquals(listOf(WindowKind.DIALOG, WindowKind.MAIN), p.picks.map { it.kind })
    }

    @Test fun buddysOwnWindowsAndAccessibilityOverlaysAreSkipped() {
        val p = plan(
            win(0, WinType.APP, "com.chat", 1, active = false),
            win(1, WinType.APP, buddy, 2, active = true),
            win(2, WinType.OTHER, "com.x", 3),
            win(3, WinType.SYSTEM, buddy, 4, active = true),
        )
        assertEquals(listOf(0), p.picks.map { it.win.index })
        assertEquals("com.chat", p.activePkg)
    }

    @Test fun theFocusedWindowIsTheFrontWhenNoneIsActive() {
        val p = plan(win(0, WinType.APP, "com.a", 1), win(1, WinType.APP, "com.b", 2, focused = true))
        assertEquals("com.b", p.activePkg)
    }

    @Test fun theTopWindowIsTheFrontWhenNoneSaysSo() {
        val p = plan(win(0, WinType.APP, "com.a", 1), win(1, WinType.APP, "com.b", 2))
        assertEquals("com.b", p.activePkg)
    }

    @Test fun theShadeIsWalkedFirstWhenOpenAndTheNavigationBarIsNot() {
        val bar = win(5, WinType.SYSTEM, "com.android.systemui", 9, h = 120)
        val shade = win(6, WinType.SYSTEM, "com.android.systemui", 10, focused = true)
        val without = plan(win(0, WinType.APP, "com.chat", 1, active = true), bar)
        assertEquals(listOf(0), without.picks.map { it.win.index })
        val with = plan(win(0, WinType.APP, "com.chat", 1), bar, shade)
        assertEquals(listOf(6 to WindowKind.SHADE, 0 to WindowKind.MAIN), with.picks.map { it.win.index to it.kind })
    }

    @Test fun aBigSystemWindowCountsAsTheShadeEvenWithoutFocus() {
        val shade = win(6, WinType.SYSTEM, "com.android.systemui", 10, h = 1500)
        assertEquals(WindowKind.SHADE, plan(win(0, WinType.APP, "com.chat", 1), shade).picks.first().kind)
    }

    @Test fun aSmallWindowOfAnotherAppOverTheFrontIsADialogAndIsAloneWhenActive() {
        val p = plan(win(0, WinType.APP, "com.chat", 1), win(1, WinType.APP, "com.google.android.permissioncontroller", 2, 900, 700, active = true, title = "Allow?"))
        assertEquals(listOf(1 to WindowKind.DIALOG), p.picks.map { it.win.index to it.kind })
        assertEquals("com.google.android.permissioncontroller", p.activePkg)
    }

    @Test fun aSmallWindowAloneOnScreenIsNotADialog() {
        val p = plan(win(0, WinType.APP, "com.pip", 1, 500, 300, active = true))
        assertEquals(listOf(WindowKind.MAIN), p.picks.map { it.kind })
    }

    @Test fun aShadeWithNoAppBehindItIsTheLookAndSystemUiIsItsApp() {
        val shade = win(6, WinType.SYSTEM, "com.android.systemui", 10, focused = true, active = true, title = "Notification shade")
        val p = plan(shade)
        assertEquals(listOf(WindowKind.SHADE), p.picks.map { it.kind })
        assertEquals("com.android.systemui", p.activePkg) // not null: the look is kept, not thrown away
    }

    @Test fun anAppBehindTheShadeStaysTheFrontApp() {
        val shade = win(6, WinType.SYSTEM, "com.android.systemui", 10, focused = true, active = true)
        assertEquals("com.whatsapp", plan(win(0, WinType.APP, "com.whatsapp", 1), shade).activePkg)
    }

    @Test fun noWindowsGivesNoApp() {
        val p = plan()
        assertTrue(p.picks.isEmpty())
        assertNull(p.activePkg)
    }
}

class AgentNodesPrivateTest {
    private val full = PxRect(0, 0, 1080, 2400)
    private fun app(i: Int, pkg: String, layer: Int, b: PxRect = full, active: Boolean = false) = WinFacts(i, WinType.APP, layer, active, active, b, pkg)
    private val isPrivate = { pkg: String -> pkg == "com.x8bit.bitwarden" }
    private fun plan(vararg w: WinFacts) = AgentNodes.planWindows(w.toList(), "com.akshatgg.buddy", 1080, 2400)

    @Test fun aPasswordAppInFrontIsNotWalkedAtAllAndItIsSaid() {
        val (kept, front) = AgentNodes.withoutPrivate(plan(app(0, "com.x8bit.bitwarden", 1, active = true)), isPrivate)
        assertTrue(front)
        assertTrue(kept.picks.isEmpty())
        assertEquals("com.x8bit.bitwarden", kept.activePkg) // the look still says whose app it is
    }

    @Test fun aPasswordAppsOverlayOverAnotherAppIsLeftOutAndTheAppIsKept() {
        val overlay = WinFacts(1, WinType.SYSTEM, 5, true, true, PxRect(0, 600, 1080, 2000), "com.x8bit.bitwarden") // a big system window of the vault
        val p = plan(app(0, "com.chat", 1), overlay)
        assertEquals(listOf(1, 0), p.picks.map { it.win.index }) // the planner would walk it first, as it does a shade
        val (kept, front) = AgentNodes.withoutPrivate(p, isPrivate)
        assertFalse(front)
        assertEquals(listOf(0), kept.picks.map { it.win.index })
        assertEquals("com.chat", kept.activePkg)
    }

    @Test fun aPasswordAppPopupThatIsTheActiveWindowIsTheFrontAndNothingIsWalked() {
        val p = plan(app(0, "com.chat", 1), app(1, "com.x8bit.bitwarden", 2, PxRect(100, 400, 980, 1400), active = true))
        val (kept, front) = AgentNodes.withoutPrivate(p, isPrivate)
        assertTrue(front)
        assertTrue(kept.picks.isEmpty())
    }

    @Test fun nothingPrivateChangesNothing() {
        val p = plan(app(0, "com.chat", 1, active = true))
        val (kept, front) = AgentNodes.withoutPrivate(p, isPrivate)
        assertFalse(front)
        assertEquals(p, kept)
    }
}

class AgentNodesDecisionsTest {
    @Test fun pressGoesToTheNodeThenTheNearestClickableParentWithinFour() {
        assertEquals(0, AgentNodes.pressTarget(listOf(true, true)))
        assertEquals(2, AgentNodes.pressTarget(listOf(false, false, true, true)))
        assertEquals(4, AgentNodes.pressTarget(listOf(false, false, false, false, true)))
        assertNull(AgentNodes.pressTarget(listOf(false, false, false, false, false, true)))
        assertNull(AgentNodes.pressTarget(emptyList()))
    }

    @Test fun readBackTellsHeldChangedUnchangedAndUnreadable() {
        assertEquals(ReadBack.VERIFIED, AgentNodes.readBack("", "hi", "hi"))
        assertEquals(ReadBack.CHANGED, AgentNodes.readBack("", "hi", "Hi!"))
        assertEquals(ReadBack.UNCHANGED, AgentNodes.readBack("old", "hi", "old"))
        assertEquals(ReadBack.UNREADABLE, AgentNodes.readBack("old", "hi", null))
        assertEquals(ReadBack.VERIFIED, AgentNodes.readBack("hi", "hi", "hi"))
    }

    @Test fun whatASwitchIsAskedToBe() {
        assertEquals(true, AgentNodes.wantedState("on"))
        assertEquals(true, AgentNodes.wantedState("True"))
        assertEquals(false, AgentNodes.wantedState("off"))
        assertEquals(false, AgentNodes.wantedState(" FALSE "))
        assertNull(AgentNodes.wantedState(null))
        assertNull(AgentNodes.wantedState("maybe"))
    }

    @Test fun scrollPrefersTheDirectionalActionAndFallsBackToForwardAndBackward() {
        val all = { _: ScrollKind -> true }
        val plain = { k: ScrollKind -> k == ScrollKind.FORWARD || k == ScrollKind.BACKWARD }
        assertEquals(ScrollKind.DOWN, AgentNodes.scrollPlan("down", all))
        assertEquals(ScrollKind.UP, AgentNodes.scrollPlan("up", all))
        assertEquals(ScrollKind.LEFT, AgentNodes.scrollPlan("left", all))
        assertEquals(ScrollKind.RIGHT, AgentNodes.scrollPlan("right", all))
        assertEquals(ScrollKind.FORWARD, AgentNodes.scrollPlan("down", plain))
        assertEquals(ScrollKind.FORWARD, AgentNodes.scrollPlan("right", plain))
        assertEquals(ScrollKind.BACKWARD, AgentNodes.scrollPlan("up", plain))
        assertEquals(ScrollKind.BACKWARD, AgentNodes.scrollPlan("left", plain))
        assertNull(AgentNodes.scrollPlan("down") { false })
        assertNull(AgentNodes.scrollPlan("sideways", all))
    }

    @Test fun anOptionIsFoundExactThenByStartThenByContainingAndCaseIsIgnored() {
        val names = listOf("English (UK)", "English", "Hindi", "Portuguese (Brazil)")
        assertEquals(1, AgentNodes.matchOption(names, "english"))
        assertEquals(2, AgentNodes.matchOption(names, " HINDI "))
        assertEquals(0, AgentNodes.matchOption(listOf("English (UK)", "Hindi"), "eng"))
        assertEquals(3, AgentNodes.matchOption(names, "brazil"))
        assertNull(AgentNodes.matchOption(names, "french"))
        assertNull(AgentNodes.matchOption(names, "  "))
        assertNull(AgentNodes.matchOption(emptyList(), "x"))
    }

    @Test fun aBlackPictureIsBlankAndAnyLightIsNot() {
        assertTrue(AgentNodes.isBlank(IntArray(100) { 0xFF000000.toInt() }))
        assertTrue(AgentNodes.isBlank(IntArray(0)))
        val one = IntArray(100) { 0xFF000000.toInt() }.also { it[40] = 0xFF303030.toInt() }
        assertFalse(AgentNodes.isBlank(one))
    }

    @Test fun aPictureIsScaledToTheLongEdgeAndKeepsItsShape() {
        assertEquals(576 to 1280, AgentNodes.fitEdge(1080, 2400, 1280))
        assertEquals(1280 to 576, AgentNodes.fitEdge(2400, 1080, 1280))
        assertEquals(800 to 600, AgentNodes.fitEdge(800, 600, 1280))
    }
}

package com.akshatgg.buddy.instinct

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class InstinctChatScreenTest {
    /** A view of a chat screen: identity is the node's own (two views with the same words are two views). */
    class Node(
        val id: String = "", val text: String? = null, val desc: String? = null, val hint: Boolean = false,
        val editable: Boolean = false, val clickable: Boolean = false, val enabled: Boolean = true, val scroll: Boolean = false,
        kids: List<Node> = emptyList(),
    ) {
        val kids: List<Node> = kids
        var parent: Node? = null
        init { kids.forEach { it.parent = this } }
    }

    private fun all(n: Node): List<Node> = listOf(n) + n.kids.flatMap(::all)
    private fun screen(isName: (String, String) -> Boolean = { title, app -> InstinctMatch.isNameIn(title, app, null) }) = InstinctChatScreen<Node>(
        byId = { root, id -> all(root).filter { it.id == id } },
        text = { it.text }, describe = { it.desc }, kids = { it.kids }, parent = { it.parent },
        idOf = { it.id.ifEmpty { null } }, hint = { it.hint },
        editable = { it.editable }, clickable = { it.clickable }, enabled = { it.enabled }, scrollable = { it.scroll }, isName = isName,
    )
    private val screen = screen()

    private val gm = "com.google.android.apps.messaging"
    private val tg = "org.telegram.messenger"
    private val text = "Book a table"

    /** Google Messages' chat: its title and box by id, and Send as an icon inside a button. */
    private fun googleMessages(title: String = "Instinct", box: String = text, hint: Boolean = false, send: Node = Node("$gm:id/send_message_button_icon", desc = "Send", clickable = true)) = Node(kids = listOf(
        Node("$gm:id/conversation_title", text = title),
        Node(kids = listOf(Node(text = "Hello! I'm Instinct."))),
        Node("$gm:id/compose_message_text", text = box, hint = hint, editable = true),
        send,
    ))

    @Test fun googleMessagesByIds() {
        val send = Node("$gm:id/send_message_button_icon", desc = "Send", clickable = true)
        val root = googleMessages(send = send)
        assertEquals(InstinctChat(true, text), screen.chat(root, gm))
        assertSame(send, screen.sendButtonFor(root, gm, text))
        assertSame(send, screen.sendButton(root, gm))
    }

    @Test fun aNumberTitleIsInstinctsChat() {
        for (title in listOf("+1 (628) 304-8827", "+16283048827", "1 628-304-8827", "16283048827")) {
            assertEquals(title, InstinctChat(true, text), screen.chat(googleMessages(title = title), gm))
        }
        assertFalse("the ten digits alone are not enough", screen.chat(googleMessages(title = "628-304-8827"), gm)!!.isInstinct)
    }

    @Test fun samsungMessagesByItsIds() {
        val sm = "com.samsung.android.messaging"
        val send = Node("$sm:id/send_button1", desc = "Send", clickable = true)
        val root = Node(kids = listOf(
            Node("$sm:id/toolbar_title", text = "Instinct"),
            Node("$sm:id/message_edit_text", text = text, editable = true),
            send,
        ))
        assertEquals(InstinctChat(true, text), screen.chat(root, sm))
        assertSame(send, screen.sendButtonFor(root, sm, text))
    }

    @Test fun telegramWithNoIdsFindsTheBoxTheTitleBeforeItAndSendByItsWords() {
        val send = Node(desc = "Send", clickable = true)
        val root = Node(kids = listOf(
            Node(kids = listOf(Node(text = "Instinct"), Node(text = "bot"))),
            Node(kids = listOf(Node(text = "Hi!"))),
            Node(text = text, editable = true),
            send,
        ))
        assertEquals(InstinctChat(true, text), screen.chat(root, tg))
        assertSame(send, screen.sendButtonFor(root, tg, text))
        // Telegram's own name for the chat, saved in Settings
        val named = Node(kids = listOf(Node(text = "Instinct Assistant"), Node(text = text, editable = true), send))
        assertFalse(screen.chat(named, tg)!!.isInstinct)
        assertTrue(screen(isName = { title, app -> InstinctMatch.isNameIn(title, app, "Instinct Assistant") }).chat(named, tg)!!.isInstinct)
    }

    @Test fun theTitleWithAStatusAfterACommaCounts() {
        val root = Node(kids = listOf(Node(desc = "Instinct, bot"), Node(text = text, editable = true)))
        assertEquals(InstinctChat(true, text), screen.chat(root, tg))
        // only a description is split at the comma: a text is a name or a message, and is read whole
        val oneNode = Node(kids = listOf(Node(text = "Instinct, last seen recently"), Node(text = text, editable = true)))
        assertFalse(screen.chat(oneNode, tg)!!.isInstinct)
        assertFalse(screen.chat(Node(kids = listOf(Node(desc = "Rahul, bot"), Node(text = text, editable = true))), tg)!!.isInstinct)
    }

    @Test fun aFriendsChatWithBubblesNamingInstinctIsNotInstinctsAndNothingIsPressed() {
        val send = Node("$gm:id/send_message_button_icon", desc = "Send", clickable = true)
        val bubbles = listOf(Node(text = "Instinct, can you call me?"), Node(text = "628-304-8827"), Node(desc = "Instinct, bot"), Node(text = "+16283048827"))
        // the app's own title view is found: only it decides, wherever the bubbles are
        val byIds = Node(kids = listOf(
            Node("$gm:id/conversation_title", text = "Rahul"),
            Node(scroll = true, kids = bubbles),
            Node("$gm:id/compose_message_text", text = text, editable = true), send,
        ))
        assertEquals(InstinctChat(false, text), screen.chat(byIds, gm))
        assertNull(screen.sendButtonFor(byIds, gm, text))
        val unscrolled = Node(kids = listOf(
            Node("$gm:id/conversation_title", text = "Rahul"), Node(kids = bubbles),
            Node("$gm:id/compose_message_text", text = text, editable = true), send,
        ))
        assertEquals("a title view that is found is the only one asked", InstinctChat(false, text), screen.chat(unscrolled, gm))
        assertNull(screen.sendButtonFor(unscrolled, gm, text))
        // an app with no title id (Telegram): its messages are in a list, which is not read for the title
        val tgSend = Node(desc = "Send", clickable = true)
        val noIds = Node(kids = listOf(Node(text = "Rahul"), Node(scroll = true, kids = bubbles), Node(text = text, editable = true), tgSend))
        assertEquals(InstinctChat(false, text), screen.chat(noIds, tg))
        assertNull(screen.sendButtonFor(noIds, tg, text))
        // the same chat with Instinct's title in the toolbar, before the list, is Instinct's
        val real = Node(kids = listOf(Node(kids = listOf(Node(text = "Instinct"))), Node(scroll = true, kids = bubbles), Node(text = text, editable = true), tgSend))
        assertSame(tgSend, screen.sendButtonFor(real, tg, text))
    }

    @Test fun theTitleViewIdIsTheOnlyOneAskedEvenWhenAnotherViewSaysInstinct() {
        val root = Node(kids = listOf(
            Node("$gm:id/conversation_title", text = "Rahul"),
            Node("$gm:id/toolbar_title", text = "Instinct"),
            Node("$gm:id/compose_message_text", text = text, editable = true),
        ))
        // either of the app's title views naming Instinct is the app saying so; a view that is not a title view never is
        assertTrue(screen.chat(root, gm)!!.isInstinct)
        val plain = Node(kids = listOf(Node("$gm:id/conversation_title", text = "Rahul"), Node(text = "Instinct"), Node("$gm:id/compose_message_text", text = text, editable = true)))
        assertFalse(screen.chat(plain, gm)!!.isInstinct)
    }

    @Test fun sendByItsWordsIsTheOneAfterTheBox() {
        val before = Node(desc = "Send", clickable = true) // a "Send" above the box (a suggestion, a banner)
        val after = Node(desc = "Send", clickable = true)
        val root = Node(kids = listOf(Node(text = "Instinct"), before, Node(text = text, editable = true), after))
        assertSame(after, screen.sendButtonFor(root, tg, text))
        val onlyBefore = Node(kids = listOf(Node(text = "Instinct"), before, Node(text = text, editable = true)))
        assertSame("with none after, the first on the screen", before, screen.sendButtonFor(onlyBefore, tg, text))
    }

    @Test fun telegramsSavedNameCountsOnlyInTelegramsOwnApp() {
        val named = { title: String, app: String -> InstinctMatch.isNameIn(title, app, "Instinct_Bot") }
        assertTrue(named("Instinct_Bot", tg))
        assertFalse("not in the SMS app", named("Instinct_Bot", gm))
        assertTrue(named("Instinct", gm))
    }

    @Test fun aNameOnlyAfterTheBoxDoesNotMakeItInstinctsChat() {
        val root = Node(kids = listOf(
            Node(text = "Rahul"),
            Node(text = text, editable = true),
            Node(text = "Instinct"), // a message, or a suggestion, below the box
        ))
        assertEquals(InstinctChat(false, text), screen.chat(root, tg))
        assertNull(screen.sendButtonFor(root.let { Node(kids = it.kids + Node(desc = "Send", clickable = true)) }, tg, text))
    }

    @Test fun anotherChatsTitleIsNotPressed() {
        val send = Node("$gm:id/send_message_button_icon", desc = "Send", clickable = true)
        val root = googleMessages(title = "Rahul", send = send)
        assertEquals(InstinctChat(false, text), screen.chat(root, gm))
        assertNull(screen.sendButtonFor(root, gm, text))
        assertFalse(googleMessages(title = "Instinct Gym").let { screen.chat(it, gm)!!.isInstinct })
    }

    @Test fun aDifferentTextInTheBoxIsNotPressed() {
        val root = googleMessages(box = "Book a table for 4")
        assertNull(screen.sendButtonFor(root, gm, text))
        assertNotNull(screen.sendButtonFor(root, gm, "Book a table for 4"))
        assertNull(screen.sendButtonFor(googleMessages(box = ""), gm, text))
        assertNull(screen.sendButtonFor(googleMessages(), gm, ""))
        assertNotNull("runs of spaces and line breaks are one space", screen.sendButtonFor(googleMessages(box = "Book  a\ntable "), gm, "Book a table"))
    }

    @Test fun theHintIsAnEmptyBox() {
        val root = googleMessages(box = "Text message", hint = true)
        assertEquals(InstinctChat(true, ""), screen.chat(root, gm))
        assertNull("a hint that says the text is not the text", screen.sendButtonFor(root, gm, "Text message"))
    }

    @Test fun anIconInsideItsButtonPressesTheButton() {
        val icon = Node("$gm:id/send_message_button_icon", desc = "Send")
        val button = Node("$gm:id/send_message_button_container", clickable = true, kids = listOf(icon))
        val root = Node(kids = listOf(
            Node("$gm:id/conversation_title", text = "Instinct"), Node("$gm:id/compose_message_text", text = text, editable = true), button,
        ))
        assertSame(button, screen.sendButtonFor(root, gm, text))
        // too far up is not pressed
        val deep = Node(kids = listOf(Node(clickable = true, kids = listOf(Node(kids = listOf(Node(kids = listOf(Node(kids = listOf(Node(desc = "Send")))))))))))
        val far = Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), deep))
        assertNull(screen.sendButtonFor(far, tg, text))
    }

    @Test fun aDisabledSendIsNotPressed() {
        val root = googleMessages(send = Node("$gm:id/send_message_button_icon", desc = "Send", clickable = true, enabled = false))
        assertNull(screen.sendButtonFor(root, gm, text))
        val worded = Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), Node(desc = "Send", clickable = true, enabled = false)))
        assertNull(screen.sendButtonFor(worded, tg, text))
    }

    @Test fun sendMoneyAndSendGiftAreNotSend() {
        for (words in listOf("Send money", "Send a gift", "Send gift", "Resend", "Send to", "Send location", "Sending…", "Send message to Rahul")) {
            val root = Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), Node(desc = words, clickable = true)))
            assertNull(words, screen.sendButtonFor(root, tg, text))
        }
        for (words in listOf("Send", "send", "Send SMS", "Send MMS", "Send message", "Send RCS message", "Send end-to-end encrypted message", " Send ")) {
            val send = Node(desc = words, clickable = true)
            val root = Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), send))
            assertSame(words, send, screen.sendButtonFor(root, tg, text))
        }
        val byText = Node(text = "Send", clickable = true)
        assertSame(byText, screen.sendButtonFor(Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), byText)), tg, text))
    }

    @Test fun anotherAppsSendIsNotThisAppsSend() {
        val other = Node("com.android.systemui:id/send", desc = "Send", clickable = true)
        val root = Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), other))
        assertNull(screen.sendButtonFor(root, tg, text))
        val mine = Node("$tg:id/send", desc = "Send", clickable = true)
        assertSame(mine, screen.sendButtonFor(Node(kids = listOf(Node(text = "Instinct"), Node(text = text, editable = true), other, mine)), tg, text))
        // the id of another app's button is not found for this app
        val byId = googleMessages(send = Node("com.samsung.android.messaging:id/send_button1", desc = "Send", clickable = true))
        assertNull(screen.sendButtonFor(byId, gm, text))
    }

    @Test fun aPasswordBoxIsNeverTheBox() {
        // the service's `editable` leaves a password box out: with no other box there is no chat to read
        val root = Node(kids = listOf(Node(text = "Instinct"), Node(text = "hunter2", editable = false), Node(desc = "Send", clickable = true)))
        assertNull(screen.chat(root, tg))
        assertNull(screen.sendButtonFor(root, tg, "hunter2"))
    }

    @Test fun noBoxNoChat() {
        assertNull(screen.chat(Node(kids = listOf(Node(text = "Instinct"))), tg))
        assertNull(screen.chat(Node(), gm))
    }

    @Test fun aHugeScreenStopsLooking() {
        // the title is named after more than 3000 views and before the box: not looked at
        val filler = (0 until 3100).map { Node(text = "line $it") }
        val root = Node(kids = filler + listOf(Node(text = "Instinct"), Node(text = text, editable = true), Node(desc = "Send", clickable = true)))
        assertNull("the box is past the limit", screen.chat(root, tg))
        // the box is found early, the title is not, within the limit
        val early = Node(kids = listOf(Node(text = text, editable = true)) + filler + listOf(Node(text = "Instinct")))
        assertEquals(InstinctChat(false, text), screen.chat(early, tg))
        // a very deep screen
        var deep = Node(text = text, editable = true)
        repeat(60) { deep = Node(kids = listOf(deep)) }
        assertNull(screen.chat(deep, tg))
    }

    @Test fun theServiceTextsSayItPressesSendInTheInstinctChat() {
        val service = File("src/main/java/com/akshatgg/buddy/bubble/LookService.kt").readText()
        val xml = File("src/main/res/xml/look_service.xml").readText()
        val strings = File("src/main/res/values/strings.xml").readText()
        assertTrue(service.contains("Send in the person's Instinct chat (Messages or Telegram)"))
        assertTrue(xml.contains("the\n     Instinct chat's Send (instinct/InstinctChatScreen.kt)"))
        assertTrue(strings.contains("to read or fill that box when you ask; to press Send in WhatsApp or your Instinct chat when you ask Buddy to send a message; and to spot @buddy"))
    }
}

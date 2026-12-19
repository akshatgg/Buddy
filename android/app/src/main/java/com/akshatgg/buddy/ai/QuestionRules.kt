package com.akshatgg.buddy.ai

/**
 * Whether what the person said is a plain question: something to answer in words, never a job on their phone. A port of
 * shared/question-rules.js (QuestionRulesTest checks it against question-cases.json, made from the JavaScript's own answers).
 * A chat reply of kind "do" to one is a mistake (the AI starts a phone job for "who is the PM"): the panel asks again for a direct
 * answer. Careful in one direction only: a request that names an action (open, click, send, ...) or the screen or an app is not
 * a plain question, so a real job is never turned into an answer.
 */
object QuestionRules {
    private fun r(p: String) = Regex(p, RegexOption.IGNORE_CASE)

    // A question starts with one of these (after "hey", "please" or "can you tell me").
    private val QUESTION_START = r(
        """^(?:(?:hey|hi|ok|okay|please|buddy|so|and|zara|ek baat|batao|bata do|bataiye|tell me|can you tell me|could you tell me|do you know)[\s,]+)*""" +
            """(?:what|what's|whats|who|who's|whos|whose|when|where|which|why|how|kya|kaun|kon|kab|kahan|kaha|kaise|kaisa|kaisi|kyun|kyu|kyon|kitna|kitne|kitni|kis|konsa|kaunsa|is|are|was|were|does|did|do you know|tell me|batao|bata do|bataiye)\b""",
    )

    // "How do I open ...", "youtube kaise kholte hain": words about an action, not the action: a question however it goes on.
    private val HOW_TO = r("""^(?:how (?:do|can|should|would|to|did|does)\b|what does\b.*\bmean\b|why (?:do|does|is|are|did)\b)|\bkaise\b""")
    private val ACTION = r(
        """\b(?:""" + listOf(
            "open", "click", "type", "send", "play", "search", "go to", "scroll", "close", "fill", "apply", "write", "reply", "press", "select", "copy", "paste",
            "delete", "save", "download", "install", "launch", "start", "stop", "pause", "mute", "unmute", "turn", "switch", "set", "change", "make", "create",
            "find", "show me", "take", "call", "message", "mail", "email", "book", "order", "buy", "pay", "post", "upload", "share", "drag", "move", "rename",
            "kholo", "khol", "karo", "kar do", "bhejo", "bhej", "chalao", "chala", "likho", "likh", "band", "lagao", "hatao", "dhundo", "dikhao", "badlo",
        ).joinToString("|") { it.replace(" ", """\s+""") } + """)\b""",
    )

    // The screen or an app named: the request is about what is there, which Buddy has to look at.
    private val SCREEN = r("""\b(?:screen|window|tab|desktop|folder|page|app|this mail|my mail|inbox|document|file)\b""")
    private val THEN_ACT = r("""\b(?:and|then)\s+(?:open|click|send|type|play|search|close|write|reply)\b""")

    fun isPlainQuestion(text: String?): Boolean {
        val t = jsTrim(text.orEmpty())
        if (t.isEmpty()) return false
        if (SCREEN.containsMatchIn(t) && !HOW_TO.containsMatchIn(t)) return false
        if (HOW_TO.containsMatchIn(t)) return !THEN_ACT.containsMatchIn(t)
        if (!QUESTION_START.containsMatchIn(t)) return false
        return !ACTION.containsMatchIn(t)
    }

    /** The date and time the AI may use for an answer, as the Mac words it: "Friday 19 December 2026 at 16:35". */
    fun nowLine(at: java.time.ZonedDateTime): String = at.format(java.time.format.DateTimeFormatter.ofPattern("EEEE d MMMM yyyy 'at' HH:mm", java.util.Locale.ENGLISH))
}

package com.akshatgg.buddy.quick

import com.akshatgg.buddy.ai.JS_SPACES
import com.akshatgg.buddy.ai.jsTrim
import java.net.URLEncoder
import java.text.Normalizer

/**
 * What an instant command is: a plain value the phone runs by itself, with no AI. A port of shared/quick-parse.js (the Mac,
 * Windows and iPhone run that one); QuickParseTest checks it against every case in quick-cases.json, which
 * tools/sync-android-shared.js writes from the JavaScript's own answers.
 */
sealed interface Quick {
    /** "open instagram", "instagram kholo". `orPlay`: "kesariya chalao" may be an app; when there is no such app, the song plays. */
    data class Open(val target: String, val orPlay: Boolean = false, val browser: String? = null) : Quick
    data class Quit(val target: String) : Quick
    /** `where`: youtube, spotify or google. `play` is null for Google. `browser`: the browser it was asked to play in, as named. */
    data class Search(val where: String, val query: String, val play: Boolean?, val browser: String? = null) : Quick
    /** `change`: up, down, mute, unmute or set (with `level`, 0 to 100). */
    data class Volume(val change: String, val level: Int? = null) : Quick
    /** `change`: pause, play, next or previous. */
    data class Media(val change: String) : Quick
    /** "again", "once more": the last volume or media act once more; `half` is "a little more". */
    data class Again(val half: Boolean) : Quick
    /** "what time is it", "aaj kya date hai": answered from the phone's clock (never by the AI). `what`: time, date or day. */
    data class Now(val what: String) : Quick

    /** Acts on the screen in front (keys, scrolling, typing, clicking): the phone has no hands for them yet, so they go to the AI. */
    sealed interface Ui : Quick {
        data class Keys(val combo: String, val browser: Boolean = false, val pressed: Boolean = false, val refused: Boolean = false) : Ui
        data class Scroll(val dir: String, val amount: Int) : Ui
        data class Find(val query: String) : Ui
        data class Click(val button: String, val count: Int) : Ui
        data class Type(val text: String) : Ui
    }
}

data class Site(val name: String, val url: String, val app: String? = null)

object QuickParse {
    val SITES: Map<String, Site> = mapOf(
        "instagram" to Site("Instagram", "https://www.instagram.com"),
        "insta" to Site("Instagram", "https://www.instagram.com"),
        "ig" to Site("Instagram", "https://www.instagram.com"),
        "youtube" to Site("YouTube", "https://www.youtube.com"),
        "yt" to Site("YouTube", "https://www.youtube.com"),
        "youtube music" to Site("YouTube Music", "https://music.youtube.com"),
        "gmail" to Site("Gmail", "https://mail.google.com"),
        "google" to Site("Google", "https://www.google.com"),
        "google maps" to Site("Google Maps", "https://maps.google.com"),
        "google drive" to Site("Google Drive", "https://drive.google.com"),
        "drive" to Site("Google Drive", "https://drive.google.com"),
        "google docs" to Site("Google Docs", "https://docs.google.com"),
        "docs" to Site("Google Docs", "https://docs.google.com"),
        "google sheets" to Site("Google Sheets", "https://sheets.google.com"),
        "sheets" to Site("Google Sheets", "https://sheets.google.com"),
        "facebook" to Site("Facebook", "https://www.facebook.com"),
        "fb" to Site("Facebook", "https://www.facebook.com"),
        "twitter" to Site("X", "https://x.com"),
        "x" to Site("X", "https://x.com"),
        "linkedin" to Site("LinkedIn", "https://www.linkedin.com"),
        "netflix" to Site("Netflix", "https://www.netflix.com"),
        "amazon" to Site("Amazon", "https://www.amazon.in"),
        "flipkart" to Site("Flipkart", "https://www.flipkart.com"),
        "chatgpt" to Site("ChatGPT", "https://chatgpt.com", "ChatGPT"),
        "chat gpt" to Site("ChatGPT", "https://chatgpt.com", "ChatGPT"),
        "claude" to Site("Claude", "https://claude.ai", "Claude"),
        "gemini" to Site("Gemini", "https://gemini.google.com"),
        "github" to Site("GitHub", "https://github.com"),
        "reddit" to Site("Reddit", "https://www.reddit.com"),
        "wikipedia" to Site("Wikipedia", "https://www.wikipedia.org"),
        "pinterest" to Site("Pinterest", "https://www.pinterest.com"),
        "hotstar" to Site("Hotstar", "https://www.hotstar.com"),
        "jiohotstar" to Site("Hotstar", "https://www.hotstar.com"),
        "prime video" to Site("Prime Video", "https://www.primevideo.com"),
        "amazon prime" to Site("Prime Video", "https://www.primevideo.com"),
        "zomato" to Site("Zomato", "https://www.zomato.com"),
        "swiggy" to Site("Swiggy", "https://www.swiggy.com"),
        "irctc" to Site("IRCTC", "https://www.irctc.co.in"),
        "canva" to Site("Canva", "https://www.canva.com"),
        "whatsapp" to Site("WhatsApp", "https://web.whatsapp.com", "WhatsApp"),
        "spotify" to Site("Spotify", "https://open.spotify.com", "Spotify"),
        "telegram" to Site("Telegram", "https://web.telegram.org", "Telegram"),
        "discord" to Site("Discord", "https://discord.com/app", "Discord"),
        "slack" to Site("Slack", "https://app.slack.com", "Slack"),
        "notion" to Site("Notion", "https://www.notion.so", "Notion"),
        "figma" to Site("Figma", "https://www.figma.com", "Figma"),
        "outlook" to Site("Outlook", "https://outlook.live.com", "Microsoft Outlook"),
    )

    // shared/keys.js
    val KEY_NAMES: List<String> = ("abcdefghijklmnopqrstuvwxyz0123456789".map { it.toString() } + (1..20).map { "f$it" } + listOf(
        "enter", "return", "kp_enter", "tab", "space", "escape", "esc", "backspace", "delete", "up", "down", "left", "right", "home", "end",
        "pageup", "pagedown", "page up", "page down", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/", "`",
    ))
    val KEY_MODIFIERS = listOf("cmd", "command", "ctrl", "control", "alt", "option", "opt", "shift", "fn")

    /** A chain of asks is for the AI when any one of them is one of these kinds. */
    val NOT_IN_A_CHAIN = setOf("ui", "again", "now")

    const val MAX_CHAIN = 4 // the most commands in one request
    const val AGAIN_MS = 15_000L // "again" repeats the last scroll, volume or media act this long after it

    const val MULTI_SPLIT_SOURCE = """(?:\s*,\s*(?:and then|then|and|aur|phir|fir)\s+|\s+(?:and then|then|and|aur|phir|fir)\s+|,\s+)"""
    val MULTI_SPLIT = Regex(MULTI_SPLIT_SOURCE)

    private fun r(p: String, ignoreCase: Boolean = false) = if (ignoreCase) Regex(p, RegexOption.IGNORE_CASE) else Regex(p)

    private val DOMAIN_RE = r("""^[a-z0-9-]+(\.[a-z0-9-]+)+(/\S*)?$""")
    private const val LEAD_POLITE_SRC = """^(?:please|can you|could you|will you|just|pls|plz)(?:\s*,\s*|\s+)"""
    private val LEAD_POLITE = r(LEAD_POLITE_SRC)
    private val LEAD_POLITE_ANY_CASE = r(LEAD_POLITE_SRC, true)
    private val TRAIL_FILLER = r("""(?:\s*,\s*|\s+)(?:please|plz|for me|now|jaldi|yaar|na|abhi)$""")
    private val BAD_TARGETS = setOf(
        "this", "it", "that", "window", "tab", "the window", "everything", "this tab", "that tab", "current tab", "this window", "that window",
        "current window", "this page", "that page", "this app", "that app",
    )
    private val CONNECTORS = setOf("and", "then", "aur", "phir", "fir", "to", "with", "for", "in", "on")
    private val PERSONAL_WORDS = setOf(
        "my", "mere", "meri", "mera", "our", "file", "files", "folder", "folders", "pdf", "photo", "photos",
        "mail", "mails", "email", "emails", "message", "messages", "chat", "chats", "desktop", "downloads",
        "document", "documents",
    )
    private val EMPTY_QUERY_RE = r("""^(?:karo|kar do|kardo|kro|kr do|do|please|pls|plz|(?:on|in)\s+google|google)(?:\s+(?:karo|kar do|kardo|kro|kr do|do|please|pls|plz|(?:on|in)\s+google|google))*$""")
    private val HINGLISH_LOC_WORDS = setOf("pe", "par", "me", "mein", "ko")
    private val QUIT_SUFFIX_RE = r("""^(.+?) (?:band karo|band kar do|bandh karo|close karo|quit karo)$""")
    private val OPEN_SUFFIX_RE = r("""^(.+?) (?:kholo|khol do|kholdo|khol|open karo|open kar do|open kardo|open kro|open kr do|chalu karo|start karo|chalao)$""")
    private val DEICTIC_QUERIES = setOf(
        "this", "that", "it", "the", "this song", "that song", "the song", "this video", "that video", "the video",
        "ye", "yeh", "ye gaana", "yeh gaana", "is gaane ko",
    )
    // Hinglish "play" verbs ("X chalao", "X ka gaana bajao", "X sunao"); the English one is a leading "play".
    private val SEARCH_HI_START = setOf("ka", "ki", "ke", "se", "kya", "kaise", "karna", "karke", "pe")
    private val SEARCH_QUESTION_WORDS = setOf(
        "kya", "kaise", "kaisa", "kaisi", "kaun", "kaunsa", "kaunsi", "kaunse", "kahan", "kaha", "kidhar", "kab", "kyun", "kyu",
        "what", "how", "who", "why", "where", "when",
    )
    private val SEARCH_BACK_WORDS = setOf("it", "this", "is", "isme", "iska", "iski", "iske", "isko")
    private val SEARCH_THEN_TASK_RE = r("""(?:^| )(?:and|aur|then|phir|fir)\s+(?:book|order|buy|send|call|message|text|email|mail|open|close|remind|add|set|play|pay|reserve|schedule|download|share|tell|show|find)(?: |$)""")
    private const val HI_PLAY = "chalao|chala do|chalado|bajao|baja do|bajado|lagao|laga do|lagado|sunao|suna do|sunado|play karo|play kar do|play kardo|play kro"
    private val HI_PLAY_RE = r("^(?:$HI_PLAY)$")
    private fun isPlayVerb(verb: String) = verb == "play" || HI_PLAY_RE.containsMatchIn(verb)
    private val BROWSERS = mapOf(
        "chrome" to "Google Chrome", "google chrome" to "Google Chrome", "safari" to "Safari", "firefox" to "Firefox", "mozilla firefox" to "Firefox",
        "brave" to "Brave Browser", "brave browser" to "Brave Browser", "arc" to "Arc", "edge" to "Microsoft Edge", "microsoft edge" to "Microsoft Edge",
        "opera" to "Opera", "vivaldi" to "Vivaldi",
    )
    private val BROWSER_ALT = BROWSERS.keys.sortedByDescending { it.length }.joinToString("|")
    private val LOC_WORDS = setOf("pe", "par", "me", "mein")
    private val PLAY_LOC_WORDS = setOf("pe", "par", "mein") // not "me": it is also English ("play call me maybe")
    private val GENERIC_MUSIC = setOf(
        "music", "song", "songs", "gaana", "gaane", "gana", "gane", "video", "videos", "audio", "track", "tracks", "something", "anything",
    )
    private val PLAY_FIRST_REJECT = setOf(
        "this", "that", "it", "them", "these", "those", "my", "mera", "meri", "mere", "next", "previous", "another", "a", "an", "some",
        "something", "anything", "kuch", "koi", "pehla", "doosra", "agla", "pichla", "ye", "yeh", "wo", "woh", "is", "us", "iss", "uss", "isko", "usko",
    )
    private val QUESTION_WORDS = setOf("kaise", "kaisa", "kya", "kitna", "kitni", "kab", "kyun", "kyu", "kaun", "kahan")
    private val NOT_PLAY_WORDS = setOf(
        "alarm", "timer", "reminder", "reminders", "dnd", "notification", "notifications", "joke", "jokes", "news", "calendar", "mausam", "naam",
    )
    private val NOT_PLAY_WORDS_HINGLISH = setOf("call", "phone", "focus", "weather", "plan")
    private val NOT_A_SONG_WORDS = setOf(
        "gaadi", "car", "bike", "scooter", "fan", "ac", "light", "lights", "tv", "television", "wifi", "bluetooth", "hotspot", "internet", "vpn",
        "kaam", "dimag", "dimaag", "test", "tests", "npm", "build", "server", "servers", "meeting", "presentation", "machine", "engine", "heater",
        "geyser", "cooler", "laptop", "computer", "pc", "mac", "camera", "torch", "flashlight", "printer", "projector", "game", "games", "script",
        "code", "app", "program", "project", "deploy", "backup", "class", "call", "phone", "video", "screen", "share", "sharing", "mic", "speaker",
        "timer", "alarm", "reminder", "store", "shop", "dukaan", "business", "kaaam", "padhai", "office", "zoom", "meet", "teams",
    )
    private val SPOKEN_ASK_VERB_RE = r("""^(?:bajao|baja do|bajado|lagao|laga do|lagado|sunao|suna do|sunado)$""")
    private val CHALAO_VERB_RE = r("""^(?:chalao|chala do|chalado)$""")
    private val ENGLISH_PLAY_NOT_FIRST = setOf("store", "pause", "again", "back", "with", "chess", "game", "games", "cricket")
    // Not songs: a role to play, a game or playing along ("play antakshari with me").
    private val PLAY_ROLE_RE = r("""(?:^| )(?:role|advocate|along)(?: |$)|(?:^| )with me$""")
    private val PLAY_GAME_RE = r("""^(?:(?:the|a) )?(?:antakshari|antakshri|chess|games?|tic[ -]tac[ -]toe|(?:20|twenty) questions)(?: |$)""")
    private val PLAY_TASK_RE = r("""(?:^| )(?:send|share|forward|bhej|bhejo|bhejna|whatsapp|email|mail|download|upload|remind|schedule|record|reply|save|sent|bheja|bheji)(?: |$)""")
    private val PLAY_SEQUENCE_RE = r("""(?:^| )(?:then|phir|fir|baad me|uske baad|after that)(?: |$)|[,&]""")
    private val PLAY_THEN_TASK_RE = r("""(?:^| )(?:and|aur)\s+(?:open|close|quit|call|set|turn|search|google|tell|volume|pause|stop|message|ping|remind|add|write|type|click|press|scroll|go|show|find)(?: |$)""")
    private val PLAY_I_SENT_RE = r("""(?:^| )(?:i|you|he|she|we|they|maine|usne|tumne) (?:sent|got|received|made|saved|downloaded|recorded|shared|bheja|bheji|diya|di)(?: |$)""")
    private val NON_MUSIC_WORDS = setOf("episode", "episodes", "season", "seasons", "series", "podcast", "recording", "voicenote", "attachment", "message", "messages", "file", "files")
    private val MUSICY_WORDS = setOf("song", "songs", "gaane", "gaana", "music", "album", "albums", "soundtrack", "ost", "theme", "mashup", "playlist")
    private val HI_MUSIC_NOUNS = setOf("gaane", "gaana", "gana", "gane", "gaano")
    private val KEEP_MUSIC_WORDS = setOf("songs", "song", "album", "albums", "playlist", "mashup", "hits", "hit", "tracks", "track", "video", "videos", "music", "best", "top", "latest", "new", "old", "sad", "romantic", "superhit", "popular")
    private val HI_ADJ = mapOf("naye" to "new", "naya" to "new", "purane" to "old", "purana" to "old", "acche" to "best", "achhe" to "best")
    private val MUSIC_TAIL_RE = r("""^(.+?) (?:ke|ka|ki) ((?:\S+ ){0,2}\S+)$""")

    private val SPACE_RUN = Regex("[$JS_SPACES]+")
    private val MARKS = Regex("[̀-ͯ]")
    private val TRAIL_PUNCT = Regex("""[.!?,]+$""")

    /** JavaScript's `s.match(re)`: the groups (null for one that did not take part), or null. */
    private fun Regex.m(s: String): List<String?>? = find(s)?.groups?.map { it?.value }

    fun normalize(text: String?): String {
        val plain = Normalizer.normalize(text.orEmpty(), Normalizer.Form.NFD).replace(MARKS, "").lowercase().replace(SPACE_RUN, " ")
        return jsTrim(jsTrim(plain).replace(TRAIL_PUNCT, ""))
    }

    private val DOTS = Regex("""\s+dot\s+""")
    private val SPACED_DOT = Regex("""\s*\.\s*""")
    private fun collapseDots(text: String) = text.replace(DOTS, ".").replace(SPACED_DOT, ".")

    fun siteFor(name: String?): Site? {
        val plain = normalize(name)
        if (plain.isEmpty()) return null
        val dotted = collapseDots(plain)
        val key = dotted.replace(Regex("""\.com$"""), "")
        SITES[plain]?.let { return it }
        SITES[key]?.let { return it }
        if (DOMAIN_RE.containsMatchIn(dotted)) return Site(dotted, "https://$dotted")
        return null
    }

    /** JavaScript's encodeURIComponent. */
    private fun encodeComponent(s: String): String =
        URLEncoder.encode(s, "UTF-8").replace("+", "%20").replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~")

    fun searchUrl(where: String, query: String): String {
        val q = encodeComponent(query)
        if (where == "youtube") return "https://www.youtube.com/results?search_query=$q"
        if (where == "spotify") return "https://open.spotify.com/search/$q"
        return "https://www.google.com/search?q=$q"
    }

    // The speech writer puts commas and full stops where the person only paused: "Hey, Max. Volume down." A full stop counts only
    // before a space or the end, so "github.com" is left alone.
    private const val NAME_SEP = """(?:[\s,!?:;-]|\.(?=\s|$))+"""

    private fun stripWake(s: String, names: List<String>): String {
        val list = (names + "buddy").map(::normalize).filter { it.isNotEmpty() }.distinct().sortedByDescending { it.length }
        for (name in list) {
            val re = Regex("""^(?:(?:hey|hi|hello|ok|okay)$NAME_SEP)?${Regex.escape(name)}(?:$NAME_SEP|$)""", RegexOption.IGNORE_CASE)
            if (re.containsMatchIn(s)) return jsTrim(re.replaceFirst(s, ""))
        }
        return jsTrim(s.removePrefix(misheardName(s, list)))
    }

    private fun editDistance(a: String, b: String): Int {
        var prev = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            val row = IntArray(b.length + 1)
            row[0] = i
            for (j in 1..b.length) row[j] = minOf(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + if (a[i - 1] == b[j - 1]) 0 else 1)
            prev = row
        }
        return prev[b.length]
    }

    private val NAME_HEAD = Regex("""^(?:(?:hey|hi|hello|ok|okay)[\s,.!?]+)?([a-z]+(?:[-\s]+[a-z]+)?)\s*[,.!?]+(?:\s+|$)""")
    private val NOT_LETTER = Regex("[^a-z]")

    /**
     * The speech writer's spellings of "Hey Max" ("Emax,", "B-Mex,", "Heymax.", "Hey Macs,"): the start of `s` (one or two words,
     * letters only, joined) when a comma, full stop, "!" or "?" follows it and it is within two edits of "hey" + the name, the name or
     * "buddy" (one edit when it has only three letters: "Mom," is not "Max,"). Never without the mark ("Make a note"). That start
     * as it is written in `s`; "" when there is none.
     */
    private fun misheardName(s: String, names: List<String>): String {
        val head = NAME_HEAD.find(s) ?: return ""
        val heard = head.groupValues[1].replace(NOT_LETTER, "")
        if (heard.length < 3) return ""
        val allowed = if (heard.length < 4) 1 else 2
        val targets = names.flatMap { name -> name.replace(NOT_LETTER, "").let { plain -> if (plain.isEmpty()) emptyList() else listOf(plain, "hey$plain") } }
        return if (targets.any { editDistance(heard, it) <= allowed }) head.value else ""
    }

    private val TRAIL_APP = Regex("""\s+(?:app|application|website|site|(?:web )?browser)$""")
    private val LEAD_THE = Regex("""^the(?:\s+|$)""")
    private val ONLY_KIND = Regex("""^(?:app|website|site)$""")

    private fun cleanTarget(raw: String): String =
        jsTrim(jsTrim(raw).replace(LEAD_THE, "").replace(TRAIL_APP, "").replace(ONLY_KIND, ""))

    private val WS = Regex("""\s+""")

    private fun validTarget(target: String): Boolean {
        if (target.isEmpty() || target in BAD_TARGETS) return false
        if (target.contains(',') || target.contains('&')) return false
        if (DOMAIN_RE.containsMatchIn(collapseDots(target))) return true
        val words = target.split(WS)
        if (words.size > 4) return false
        return words.none { it in CONNECTORS || it in LOC_WORDS || it in QUESTION_WORDS }
    }

    /** Whether the words are something to look up, not a question, not about "this", not a task with it. */
    private fun searchQueryOk(query: String): Boolean {
        val words = query.split(WS)
        if (words[0] in SEARCH_HI_START || (words[0] == "kar" && words.getOrNull(1) == "ke")) return false
        // "how to tie a tie" is a fine thing to look up; any other question word is a question for the AI.
        val rest = if (words[0] == "how" && words.getOrNull(1) == "to") words.drop(2) else words
        if (rest.any { it in SEARCH_QUESTION_WORDS || it in SEARCH_BACK_WORDS }) return false
        return !SEARCH_THEN_TASK_RE.containsMatchIn(query)
    }

    private fun validQuery(query: String, checkPersonal: Boolean): Boolean {
        val q = jsTrim(query)
        if (q.isEmpty() || EMPTY_QUERY_RE.containsMatchIn(q) || q in DEICTIC_QUERIES) return false
        val words = q.split(WS)
        if (words.size > 12) return false
        if (checkPersonal && words.any { it in PERSONAL_WORDS }) return false
        return true
    }

    private fun targetResult(quit: Boolean, raw: String): Quick? {
        val target = cleanTarget(raw)
        return if (validTarget(target)) (if (quit) Quick.Quit(target) else Quick.Open(target)) else null
    }

    internal fun cleanPhrase(text: String?, names: List<String> = emptyList()): String {
        var s = stripWake(normalize(text), names)
        while (LEAD_POLITE.containsMatchIn(s)) s = jsTrim(s.replaceFirst(LEAD_POLITE, ""))
        while (TRAIL_FILLER.containsMatchIn(s)) s = jsTrim(s.replaceFirst(TRAIL_FILLER, ""))
        return s
    }

    // "What time is it", "kitne baje hain", "what's the date", "aaj kaun sa din hai": answered from the clock, never by the AI.
    // Anchored whole: "what time is it in Tokyo" or "what time does the meeting start" are for the AI.
    private const val NOW_TAIL = """(?: (?:right|now|right now|today|abhi|please))?"""
    private val NOW_PATTERNS = listOf(
        "time" to r("""^(?:what(?:'s| is|s)? (?:the )?(?:current )?time(?: is it)?|what time is it|tell me the (?:current )?time|(?:the )?current time|(?:abhi )?(?:ka )?time (?:kya (?:hua|ho raha) hai|kya hua|kya hai|kitna hua hai|batao|bata do|bataiye)|(?:abhi )?kitne baje(?: hain| hai| hue hain)?|samay (?:kya hua hai|kya hai|batao))$NOW_TAIL$"""),
        "date" to r("""^(?:what(?:'s| is|s)? (?:the |today's |todays )(?:date|current date)(?: today)?|what is todays date|(?:today's|todays) date|tell me the date|aaj (?:kya date hai|ki date kya hai|ki date batao|kitni tareekh hai|kya tareekh hai|ki tareekh kya hai)|(?:aaj ki )?(?:date|tareekh) (?:batao|bata do|kya hai|kya hai aaj))$NOW_TAIL$"""),
        "day" to r("""^(?:what day is it|which day is it|what(?:'s| is|s)? the day|what(?:'s| is|s)? today|which day is today|tell me the day|aaj (?:kaun ?sa|kon ?sa|kya) din hai|aaj kaun ?sa din|(?:aaj ka )?din batao)$NOW_TAIL$"""),
    )

    /** Now(what) when the words ask the time or the date; else null. */
    private fun matchNow(s: String): Quick? {
        val t = s.replace('\u2018', '\'').replace('\u2019', '\'')
        return NOW_PATTERNS.firstOrNull { it.second.containsMatchIn(t) }?.let { Quick.Now(it.first) }
    }

    private val WEEKDAYS = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
    private val MONTHS = listOf("January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December")

    /**
     * The answer to a Now command for `at` (the phone's own time zone): "It's 4:35 PM.", "It's Thursday, 18 December." The same
     * English lines as the Mac's (shared/quick-parse.js nowAnswer), whatever language the phone is set to.
     */
    fun nowAnswer(what: String, at: java.time.ZonedDateTime): String {
        if (what == "time") {
            val h = at.hour
            return "It's ${if (h % 12 == 0) 12 else h % 12}:${at.minute.toString().padStart(2, '0')} ${if (h < 12) "AM" else "PM"}."
        }
        val day = WEEKDAYS[at.dayOfWeek.value % 7]
        if (what == "day") return "It's $day."
        return "It's $day, ${at.dayOfMonth} ${MONTHS[at.monthValue - 1]}."
    }

    private val VOLUME_UP = r("""^(?:volume up|turn up (?:the )?volume|turn (?:the )?volume up|(?:increase|raise) (?:the )?volume|(?:volume|awaaz|aawaz|awaz|sound) (?:badhao|badha do|tez karo|zyada karo|up|increase))$""")
    private val VOLUME_DOWN = r("""^(?:volume down|turn down (?:the )?volume|turn (?:the )?volume down|(?:decrease|lower) (?:the )?volume|(?:volume|awaaz|aawaz|awaz|sound) (?:down|kam karo|ghatao|dheere karo|decrease|lower))$""")
    private val VOLUME_MUTE = r("""^(?:mute(?: karo)?|chup|silent)$""")
    private val VOLUME_SET = r("""^(?:set (?:the )?volume to|volume) (\d+)(?:\s*(?:%|percent))?$""")

    private fun matchVolume(s: String): Quick? {
        if (VOLUME_UP.containsMatchIn(s)) return Quick.Volume("up")
        if (VOLUME_DOWN.containsMatchIn(s)) return Quick.Volume("down")
        if (VOLUME_MUTE.containsMatchIn(s)) return Quick.Volume("mute")
        if (s == "unmute") return Quick.Volume("unmute")
        VOLUME_SET.m(s)?.let { return Quick.Volume("set", level = volumeLevel(it[1]!!)) }
        return null
    }

    /** clampVolume: a number said as digits, rounded, kept between 0 and 100. */
    private fun volumeLevel(digits: String): Int = digits.toBigInteger().min(100.toBigInteger()).toInt()

    private val MEDIA_PAUSE = r("""^(?:pause(?: it)?|(?:pause|stop) (?:the )?(?:music|song)|(?:music|gaana|gana) (?:band karo|band kar do|roko|rok do)|roko)$""")
    private val MEDIA_PLAY = r("""^(?:resume(?: (?:the )?(?:music|song))?|play(?: (?:the )?music)?|(?:gaana|gana|gaane|gane|music) (?:chalao|chalu karo|bajao|lagao|sunao|play karo))$""")
    private val MEDIA_NEXT = r("""^(?:next(?: song| track| karo)?|skip(?: this| song| track| the song| this song)?|agla (?:gaana|gana))$""")
    private val MEDIA_PREVIOUS = r("""^(?:previous(?: song| track)?|last song|pichla (?:gaana|gana)|go back a song)$""")

    private fun matchMedia(s: String): Quick? = when {
        MEDIA_PAUSE.containsMatchIn(s) -> Quick.Media("pause")
        MEDIA_PLAY.containsMatchIn(s) -> Quick.Media("play")
        MEDIA_NEXT.containsMatchIn(s) -> Quick.Media("next")
        MEDIA_PREVIOUS.containsMatchIn(s) -> Quick.Media("previous")
        else -> null
    }

    private class Found(val query: String, val play: Boolean)

    private val YT_1 = r("""^(play) (.+?)(?: (?:song|video|gaana|gana))? (?:on|in|from) youtube$""")
    private val YT_2 = r("""^(search for|search) (.+?) (?:on|in|from) youtube$""")
    private val YT_3 = r("""^(?:open|launch|start) (?:the )?youtube (?:and|then|aur) (play|search for|search|chalao) (.+)$""")
    private val YT_4 = r("""^search youtube for (.+)$""")
    private val YT_5 = r("""^youtube (?:pe|par|me|mein) (.+?) (search karo|dhundo|dikhao|$HI_PLAY)$""")
    private val YT_6 = r("""^youtube (?:kholo|khol do|open karo) (?:aur|and|phir|fir) (.+?) (search karo|$HI_PLAY)$""")
    private val YT_7 = r("""^(.+?) youtube (?:pe|par|me|mein) ($HI_PLAY)$""")

    private fun matchYoutube(s: String): Found? {
        (YT_1.m(s) ?: YT_2.m(s) ?: YT_3.m(s))?.let { return Found(it[2]!!, isPlayVerb(it[1]!!)) }
        YT_4.m(s)?.let { return Found(it[1]!!, false) }
        (YT_5.m(s) ?: YT_6.m(s) ?: YT_7.m(s))?.let { return Found(it[1]!!, isPlayVerb(it[2]!!)) }
        return null
    }

    private val SP_1 = r("""^(play) (.+?) (?:on|in) spotify$""")
    private val SP_2 = r("""^(search)(?: for)? (.+?) (?:on|in) spotify$""")
    private val SP_3 = r("""^(?:open|launch|start) (?:the )?spotify (?:and|then|aur) (play|search for|search) (.+)$""")
    private val SP_4 = r("""^search spotify for (.+)$""")
    private val SP_5 = r("""^spotify (?:pe|par|me|mein) (.+?) ($HI_PLAY)$""")

    private fun matchSpotify(s: String): Found? {
        (SP_1.m(s) ?: SP_2.m(s) ?: SP_3.m(s))?.let { return Found(it[2]!!, isPlayVerb(it[1]!!)) }
        SP_4.m(s)?.let { return Found(it[1]!!, false) }
        SP_5.m(s)?.let { return Found(it[1]!!, isPlayVerb(it[2]!!)) }
        return null
    }

    private class Cleaned(val query: String, val musical: Boolean)

    private val LEAD_ASK = r("""^(?:mujhe|mere liye|mere ko|hume|humein|ek|zara|thoda) """)
    private val TRAIL_KARO = r(""" (?:ko|karo|kar do|kardo|kro)$""")
    private val HI_SONGS_TAIL = r("""^(.+?) (?:gaane|gaana|gana|gane|gaano)$""")

    /**
     * "arijit singh ke gaane" -> "arijit singh", "arijit singh ka album" -> "arijit singh album": the ke/ka/ki and the Hindi
     * word for songs go, English "songs" and "album" stay (they help the search). `musical` says the words named music.
     */
    private fun cleanPlayQuery(raw: String): Cleaned {
        var q = jsTrim(raw)
        while (LEAD_ASK.containsMatchIn(q)) q = q.replaceFirst(LEAD_ASK, "")
        q = jsTrim(q.replaceFirst(TRAIL_KARO, ""))
        var musical = false
        val tail = MUSIC_TAIL_RE.m(q)
        if (tail != null) {
            val words = tail[2]!!.split(' ')
            val last = words.last()
            if (last in HI_MUSIC_NOUNS || last in KEEP_MUSIC_WORDS) {
                val kept = words.flatMap { w ->
                    when {
                        w in HI_MUSIC_NOUNS -> emptyList<String?>()
                        HI_ADJ.containsKey(w) -> listOf(HI_ADJ.getValue(w))
                        w in KEEP_MUSIC_WORDS -> listOf(w)
                        else -> listOf(null)
                    }
                }
                if (null !in kept) {
                    q = (listOf(tail[1]!!) + kept.filterNotNull()).joinToString(" ")
                    musical = true
                }
            }
        }
        HI_SONGS_TAIL.m(q)?.let {
            q = it[1]!!
            musical = true
        }
        if (!musical && q.split(' ').last() in MUSICY_WORDS) musical = true
        return Cleaned(q, musical)
    }

    private val PHONE_CALL_RE = r("""(?:^| )(?:phone|video) call(?: |$)""")
    private val ON_FROM_RE = r("""(?:^| )(?:on|from|via|using|through) \S+(?: \S+)?$""")

    /** Whether the words are one clear thing to play: not "this", a second ask, a task with it, or another app's content. */
    private fun playQueryOk(query: String, strict: Boolean = false): Boolean {
        if (!validQuery(query, false) || PLAY_SEQUENCE_RE.containsMatchIn(query)) return false
        val words = query.split(WS)
        if (words.any { it in NOT_PLAY_WORDS } || PHONE_CALL_RE.containsMatchIn(query)) return false
        if (strict && words.any { it in NOT_PLAY_WORDS_HINGLISH || it in QUESTION_WORDS }) return false
        val first = if (words[0] == "the" && words.size > 1) words[1] else words[0]
        if (first in PLAY_FIRST_REJECT) return false
        if (words.all { it in GENERIC_MUSIC || it == "the" }) return false
        if (PLAY_ROLE_RE.containsMatchIn(query) || PLAY_GAME_RE.containsMatchIn(query)) return false
        if (PLAY_TASK_RE.containsMatchIn(query) || PLAY_THEN_TASK_RE.containsMatchIn(query) || PLAY_I_SENT_RE.containsMatchIn(query)) return false
        if (words.any { it in NON_MUSIC_WORDS } && words.none { it in MUSICY_WORDS }) return false
        if (words.any { it in PLAY_LOC_WORDS } || ON_FROM_RE.containsMatchIn(query)) return false
        if (BROWSERS.containsKey(query) || siteFor(query) != null) return false // "chrome chalao", "instagram chalao": opening it
        return true
    }

    private val OPEN_IN_B = "(?:the )?($BROWSER_ALT)(?: (?:web )?browser)?"
    private const val OPEN_IN_OPEN = "(?:open up|open|launch|start|go to|take me to)"
    private const val OPEN_IN_KHOLO = "(?:kholo|khol do|open karo|open kar do|chalao)"
    private const val OPEN_IN_AND = "(?:and|then|aur|phir|fir)"
    private val OPEN_IN_1 = r("^$OPEN_IN_OPEN (.+?) (?:on|in|using|with|via) $OPEN_IN_B$")
    private val OPEN_IN_2 = r("^(.+?) $OPEN_IN_B (?:me|mein|pe|par) $OPEN_IN_KHOLO$")
    private val OPEN_IN_LEAD = r("^(?:(?:open|launch|start) $OPEN_IN_B $OPEN_IN_AND|$OPEN_IN_B $OPEN_IN_KHOLO $OPEN_IN_AND|$OPEN_IN_B (?:me|mein|pe|par)) (?:(?:open up|open|go to|take me to) (.+)|(.+) $OPEN_IN_KHOLO)$")

    /**
     * A website in a named browser: "open youtube on chrome", "open chrome and go to gmail", "chrome me youtube kholo".
     * Only a known site or a domain (an app "in chrome" is not a thing to open), so anything else still goes to the AI.
     */
    private fun matchOpenIn(s: String): Quick.Open? {
        val m = OPEN_IN_1.m(s) ?: OPEN_IN_2.m(s)
        val lead = if (m == null) OPEN_IN_LEAD.m(s) else null
        val site: String
        val browser: String
        if (m != null) {
            site = m[1]!!
            browser = m[2]!!
        } else if (lead != null) {
            browser = lead[1] ?: lead[2] ?: lead[3]!!
            site = lead[4] ?: lead[5]!!
        } else return null
        val target = cleanTarget(site)
        return if (validTarget(target) && siteFor(target) != null) Quick.Open(target, browser = BROWSERS[browser]) else null
    }

    private class Play(val query: String, val where: String, val browser: String?, val orPlayOpen: String? = null)

    private val BROWSER_LEAD = r("""^(?:(?:open|launch|start) (?:the )?($BROWSER_ALT) (?:and|then|aur|phir|fir)|($BROWSER_ALT) (?:kholo|khol do|open karo|open kar do) (?:and|then|aur|phir|fir)|($BROWSER_ALT) (?:me|mein|pe|par)) (.+)$""")
    private val BROWSER_TRAIL_1 = r("""^(play .+?) (?:in|on|using|via) ($BROWSER_ALT)$""")
    private val BROWSER_TRAIL_2 = r("""^(.+?) ($BROWSER_ALT) (?:me|mein|pe|par) ($HI_PLAY)$""")
    private val PLAY_ENGLISH = r("""^play (.+)$""")
    private val PLAY_HINGLISH = r("""^(.+) ($HI_PLAY)$""")
    private val NAMED_1 = r("""^(.+?) (?:on|in|from) (youtube|spotify)$""")
    private val NAMED_2 = r("""^(.+?) (youtube|spotify) (?:pe|par|me|mein)$""")
    private val HEAD_RE = r("""^(youtube|spotify) (?:pe|par|me|mein) (.+)$""")

    /**
     * Playing with no site named ("play arijit singh album", "arijit singh ke gaane chalao") and in a named browser
     * ("open chrome and play X", "safari mein X chalao"). YouTube unless Spotify is said. Never "this", a second ask or
     * another app's show ("play next episode on netflix").
     */
    private fun matchPlay(s: String): Play? {
        var browser: String? = null
        var rest = s
        val lead = BROWSER_LEAD.m(s)
        if (lead != null) {
            browser = BROWSERS[lead[1] ?: lead[2] ?: lead[3]]
            rest = lead[4]!!
        } else {
            val trail = BROWSER_TRAIL_1.m(s) ?: BROWSER_TRAIL_2.m(s)
            if (trail != null) {
                browser = BROWSERS[trail[2]]
                rest = if (!trail.getOrNull(3).isNullOrEmpty()) "${trail[1]} ${trail[3]}" else trail[1]!!
            }
        }

        val body: String
        var verb = "play"
        val english = PLAY_ENGLISH.m(rest)
        val hinglish = if (english != null) null else PLAY_HINGLISH.m(rest)
        if (english != null) {
            if (english[1]!!.split(' ')[0] in ENGLISH_PLAY_NOT_FIRST) return null // "play store", "play back", "play chess"
            body = english[1]!!
        } else if (hinglish != null) {
            body = hinglish[1]!!
            verb = hinglish[2]!!
        } else return null

        var where = "youtube"
        var text = body
        val named = NAMED_1.m(body) ?: NAMED_2.m(body)
        val head = if (named != null) null else HEAD_RE.m(body)
        if (named != null) {
            text = named[1]!!
            where = named[2]!!
        } else if (head != null) {
            where = head[1]!!
            text = head[2]!!
        }
        if (where == "spotify" && browser != null) return null

        val (query, musical) = cleanPlayQuery(text).let { it.query to it.musical }
        // Said in Hinglish, with no word for music and no site or browser named, it needs a closer look.
        val hindi = verb != "play"
        val said = named != null || head != null || browser != null
        if (!playQueryOk(query, hindi && !musical) || (hindi && query.split(' ').contains("me"))) return null
        if (hindi && !musical && !said) {
            // "lagao", "sunao" and "bajao" are everywhere ("alarm lagao", "joke sunao"): a song only when music is named.
            if (SPOKEN_ASK_VERB_RE.containsMatchIn(verb) || query.split(' ').any { it in NOT_A_SONG_WORDS }) return null
            // "kesariya chalao" may be an app ("notes chalao"): the open is tried first and the song plays when there is no such app.
            if (CHALAO_VERB_RE.containsMatchIn(verb)) {
                val target = cleanTarget(query)
                return if (validTarget(target) && target.split(' ').size <= 3) Play("", where, null, orPlayOpen = target) else Play(query, where, browser)
            }
        }
        return Play(query, where, browser)
    }

    // ---- Keys, scrolling, typing and clicking in the app in front (spec §10) ----

    private val SCROLL_DIRS = mapOf(
        "up" to "up", "upar" to "up", "oopar" to "up", "ooper" to "up", "upr" to "up",
        "down" to "down", "neeche" to "down", "niche" to "down", "neechey" to "down", "nichey" to "down",
    )
    private val SCROLL_GO = setOf("scroll", "go", "jao", "jaao", "chalo")
    private val SCROLL_SMALL = setOf("bit", "little", "thoda", "thodha", "thora", "zara", "slightly")
    private val SCROLL_BIG = setOf("lot", "bahut", "bohot", "zyada")
    private val SCROLL_FILLER = setOf("a", "the", "page", "screen", "karo", "kar", "do", "kardo", "kro", "kr", "time", "times")
    private val NUMBER_WORDS = mapOf("one" to 1, "two" to 2, "three" to 3, "four" to 4, "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "nine" to 9, "ten" to 10)
    private const val SCROLL_DEFAULT = 2
    private const val SCROLL_SMALL_N = 1
    private const val SCROLL_BIG_N = 5
    private const val SCROLL_MAX = 10
    private const val DO_IT = "(?: karo| kar do| kardo| kro)?"
    private val MOD_ALIAS = mapOf("cmd" to "cmd", "command" to "cmd", "ctrl" to "ctrl", "control" to "ctrl", "alt" to "alt", "option" to "alt", "opt" to "alt", "shift" to "shift", "fn" to "fn")
    private val KEY_ALIAS = mapOf("return" to "enter", "esc" to "escape", "spacebar" to "space", "del" to "delete")
    private val KEY_FILLER = setOf("the", "key", "plus")
    private val CLICK_WORDS = setOf("here", "there", "yaha", "yahan", "yahaan", "is", "par", "pe", "on", "karo", "kar", "do", "kardo", "kro")
    private val TYPE_FIRST_REJECT = setOf("a", "an", "the", "my", "mera", "meri", "your", "this", "that", "it", "ye", "yeh", "isko", "something", "some", "out")
    private val TYPE_DESCRIBES = setOf(
        "reply", "replies", "message", "messages", "email", "emails", "answer", "answers", "note", "notes", "poem", "bio", "date", "name", "names",
        "address", "addresses", "password", "passwords", "number", "numbers", "what", "how", "why", "who", "kaun", "kya", "kaise", "kyun",
    )
    private val NEXT_TAB_WORDS = setOf("next", "agla", "agle")
    private val ALL_DIGITS = r("""^\d{1,4}$""")

    private fun matchScroll(s: String): Quick? {
        val words = s.split(' ')
        if (words.size > 7) return null
        var dir: String? = null
        var go = false
        var small = false
        var big = false
        var count: Int? = null
        for (w in words) {
            if (SCROLL_DIRS.containsKey(w)) {
                if (dir != null) return null
                dir = SCROLL_DIRS.getValue(w)
            } else if (w in SCROLL_GO) go = true
            else if (w in SCROLL_SMALL) small = true
            else if (w in SCROLL_BIG) big = true
            else if (ALL_DIGITS.containsMatchIn(w)) count = w.toInt()
            else if (NUMBER_WORDS.containsKey(w)) count = NUMBER_WORDS.getValue(w)
            else if (w !in SCROLL_FILLER) return null
        }
        if (dir == null || !(go || small || big)) return null
        var amount = SCROLL_DEFAULT
        if (count != null) amount = count else if (big) amount = SCROLL_BIG_N else if (small) amount = SCROLL_SMALL_N
        return Quick.Ui.Scroll(dir, Math.max(1, Math.min(SCROLL_MAX, amount)))
    }

    private val TAB_RE = r("""^(?:(?:go|switch|move) to )?(?:the )?(next|agla|agle|previous|prev|pichla|pichhla|pichle|pichhle) tab(?: (?:pe|par) jao)?$DO_IT$""")
    private val ZOOM_IN_RE = r("""^zoom (?:in|badhao|badha do|zyada karo)$DO_IT$""")
    private val ZOOM_OUT_RE = r("""^zoom (?:out|kam karo|kam kar do|ghatao|ghata do)$DO_IT$""")

    private fun matchTabsAndZoom(s: String): Quick? {
        TAB_RE.m(s)?.let { return Quick.Ui.Keys(if (it[1] in NEXT_TAB_WORDS) "ctrl+tab" else "ctrl+shift+tab") }
        if (ZOOM_IN_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+=")
        if (ZOOM_OUT_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+-")
        return null
    }

    private fun validFindQuery(query: String): Boolean {
        if (!validQuery(query, true) || query.contains(',') || query.contains('&')) return false
        val words = query.split(WS)
        return words.size <= 6 && words.none { it in CONNECTORS }
    }

    private val BACK_RE = r("""^(?:go back|back|navigate back|page back|(?:peeche|pichhe|piche|wapas|back) (?:jao|karo|chalo))$""")
    private val FORWARD_RE = r("""^(?:go forward|navigate forward|page forward|aage (?:jao|karo|chalo))$""")
    private val RELOAD_RE = r("""^(?:(?:reload|refresh)(?: (?:the |this )?page)?|page (?:reload|refresh))$DO_IT$""")
    private val NEW_TAB_RE = r("""^(?:open )?(?:a )?new tab(?: kholo| khol do| open karo| open kar do| karo)?$|^(?:ek )?naya tab(?: kholo| khol do| open karo| open kar do)?$""")
    private val FIND_1 = r("""^find (.+?) (?:on|in) (?:this |the )?page$""")
    private val FIND_2 = r("""^search for (.+?) (?:on|in) (?:this |the )?page$""")
    private val FIND_3 = r("""^(?:page|is page) (?:pe|par|me|mein) (.+?) (?:dhundo|dhundh|khojo|find karo|search karo)$""")
    private val FIND_4 = r("""^find (["“'‘].+["”'’])$""")
    private val FIND_QUOTES = r("""^["“'‘]|["”'’]$""")

    private fun matchBrowser(s: String): Quick? {
        if (BACK_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+[", browser = true)
        if (FORWARD_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+]", browser = true)
        if (RELOAD_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+r", browser = true)
        if (NEW_TAB_RE.containsMatchIn(s)) return Quick.Ui.Keys("cmd+t", browser = true)
        // Only when the page is named, or the words are quoted: a bare "find X" is a request for the AI ("find me a flight").
        val find = FIND_1.m(s) ?: FIND_2.m(s) ?: FIND_3.m(s) ?: FIND_4.m(s)
        if (find != null) {
            val query = jsTrim(find[1]!!.replace(FIND_QUOTES, ""))
            if (validFindQuery(query)) return Quick.Ui.Find(query)
        }
        return null
    }

    private val UNDO_RE = r("""^undo(?: that| it| this)?$DO_IT$""")

    private fun matchUndo(s: String): Quick? = if (UNDO_RE.containsMatchIn(s)) Quick.Ui.Keys("cmd+z") else null

    private class Combo(val combo: String, val mods: List<String>, val key: String)

    private val COMBO_SPLIT = Regex("""[\s+]+""")

    /** "cmd t", "command+t", "shift cmd 4", "page down", "arrow up" -> "cmd+t"; null when any word is not a key. */
    private fun parseCombo(text: String): Combo? {
        var words = text.split(COMBO_SPLIT).filter { it.isNotEmpty() && it !in KEY_FILLER && it != "arrow" }
        if (words.size >= 2 && words[words.size - 2] == "page" && (words.last() == "up" || words.last() == "down")) {
            words = words.dropLast(2) + "page${words.last()}"
        }
        if (words.isEmpty() || words.size > 5) return null
        val key = words.last()
        val mods = ArrayList<String>()
        for (w in words.dropLast(1)) {
            val alias = MOD_ALIAS[w] ?: return null
            if (alias !in mods) mods.add(alias)
        }
        if (MOD_ALIAS.containsKey(key)) return null
        val name = KEY_ALIAS[key] ?: key
        if (name !in KEY_NAMES || !mods.all { it in KEY_MODIFIERS }) return null
        return Combo((mods + name).joinToString("+"), mods, name)
    }

    /** Lock, log out and force quit are never pressed from an instant command. */
    private fun refusedKey(c: Combo): Boolean {
        if (c.key == "q" && "cmd" in c.mods && ("shift" in c.mods || "ctrl" in c.mods)) return true
        return c.key == "escape" && "cmd" in c.mods && "alt" in c.mods
    }

    private val PRESS_1 = r("""^(?:press|hit|tap) (.+)$""")
    private val PRESS_2 = r("""^(.+?) (?:dabao|daba do|dabado|press karo|press kar do)$""")

    private fun matchPress(s: String): Quick? {
        val m = PRESS_1.m(s) ?: PRESS_2.m(s)
        val combo = m?.let { parseCombo(it[1]!!) } ?: return null
        return Quick.Ui.Keys(combo.combo, pressed = true, refused = refusedKey(combo))
    }

    private val DOUBLE_CLICK = r("""^double-?click$""")
    private val RIGHT_CLICK = r("""^right-?click$""")

    private fun matchClick(s: String): Quick? {
        val words = s.split(' ')
        if (words.size > 6) return null
        var click = false
        var right = false
        var double = false
        for (w in words) {
            if (DOUBLE_CLICK.containsMatchIn(w)) { click = true; double = true }
            else if (RIGHT_CLICK.containsMatchIn(w)) { click = true; right = true }
            else if (w == "click") click = true
            else if (w == "double") double = true
            else if (w == "right") right = true
            else if (w !in CLICK_WORDS) return null
        }
        if (!click || (double && right)) return null
        return Quick.Ui.Click(if (right) "right" else "left", if (double) 2 else 1)
    }

    private val AGAIN_RE = r("""^(?:(?:do it |do that )?again|once more|one more time|repeat(?: that| it)?|phir se|fir se|dobara|ek baar aur|ek aur baar|aur ek baar)$DO_IT$""")
    private val AGAIN_HALF_RE = r("""^(?:a little more|a bit more|little more|bit more|(?:thoda|thodi|zara|thora) aur)$DO_IT$""")

    private fun matchAgain(s: String): Quick? {
        if (AGAIN_RE.containsMatchIn(s)) return Quick.Again(false)
        if (AGAIN_HALF_RE.containsMatchIn(s)) return Quick.Again(true)
        return null
    }

    private fun matchUi(s: String): Quick? =
        matchPress(s) ?: matchScroll(s) ?: matchTabsAndZoom(s) ?: matchBrowser(s) ?: matchUndo(s) ?: matchClick(s) ?: matchAgain(s)

    private val TYPE_1 = r("""^type (.+)$""", true)
    private val TYPE_2 = r("""^(.+?) type (?:karo|kar do|kardo|kro|kr do)$""", true)
    private val QUOTED = r("""^["“'‘].+["”'’]$""")
    private val TYPE_TAIL_PUNCT = r("""[.,]+$""")
    private val TYPE_TAIL_POLITE = r("""\s+(?:please|plz|pls|for me)$""", true)
    private val TYPE_SENTENCE = r("""[,;&]|[.?!]\s+\S""")
    private val SINGLE_CHAR = r("""^[a-z0-9]$""")

    /** "type hello", `type "see you at 5"`, "hello type karo": the words are kept as said (case and all). */
    internal fun parseType(text: String?, names: List<String> = emptyList()): Quick? {
        var s = stripWake(jsTrim(text.orEmpty().replace(SPACE_RUN, " ")), names)
        while (LEAD_POLITE_ANY_CASE.containsMatchIn(s)) s = jsTrim(s.replaceFirst(LEAD_POLITE_ANY_CASE, ""))
        val m = TYPE_1.m(s) ?: TYPE_2.m(s) ?: return null
        var said = jsTrim(m[1]!!)
        if (said.length >= 3 && QUOTED.containsMatchIn(said)) {
            said = jsTrim(said.substring(1, said.length - 1))
            return if (said.isNotEmpty() && said.length <= 200) Quick.Ui.Type(said) else null
        }
        said = jsTrim(said.replace(TYPE_TAIL_PUNCT, "").replace(TYPE_TAIL_POLITE, ""))
        // Unquoted, only short, plain words: anything that describes what to type ("my email", "a reply") needs quotes.
        if (said.isEmpty() || said.length > 60 || TYPE_SENTENCE.containsMatchIn(said)) return null
        val words = said.split(' ')
        if (words.size > 6) return null
        val lower = words.map { it.lowercase() }
        if (lower[0] in TYPE_FIRST_REJECT || (words.size > 1 && SINGLE_CHAR.containsMatchIn(lower[0]))) return null
        if (lower.any { it in CONNECTORS || it in TYPE_DESCRIBES }) return null
        return Quick.Ui.Type(said)
    }

    private val PLAY_STORE = "play store"
    private val GOOGLE_1 = r("""^google (?:pe|par) (.+?) (?:search karo|dhundo)$""")
    private val GOOGLE_2 = r("""^(?:google search(?: for)?|search google for|google|look up|search for|search) (.+?)(?: on google)?$""")
    private val GOOGLE_3 = r("""^(.+?) google karo$""")
    private val GOOGLE_4 = r("""^(.+?) (?:search karo|dhundo)$""")
    private val QUIT_RE = r("""^(?:quit|close|exit) (.+)$""")
    private val OPEN_1 = r("""^open (.+?) karo$""")
    private val OPEN_2 = r("""^(?:open up|open|launch|start|go to|take me to|show me) (.+)$""")

    internal fun parseCleaned(s: String): Quick? {
        if (s.isEmpty()) return null

        matchNow(s)?.let { return it }

        matchVolume(s)?.let { return it }
        matchMedia(s)?.let { return it }
        matchUi(s)?.let { return it }

        for ((where, match) in listOf<Pair<String, (String) -> Found?>>("youtube" to ::matchYoutube, "spotify" to ::matchSpotify)) {
            val found = match(s) ?: continue
            var query = jsTrim(found.query)
            if (found.play) {
                query = cleanPlayQuery(query).query
                if (!playQueryOk(query)) return null
            }
            return if (validQuery(query, false)) Quick.Search(where, query, found.play) else null
        }

        if (s == PLAY_STORE) return Quick.Open("play store")

        matchOpenIn(s)?.let { return it }

        val play = matchPlay(s)
        if (play?.orPlayOpen != null) return Quick.Open(play.orPlayOpen, orPlay = true)
        if (play != null) return Quick.Search(play.where, play.query, true, play.browser)

        QUIT_SUFFIX_RE.m(s)?.let { return targetResult(true, it[1]!!) }
        OPEN_SUFFIX_RE.m(s)?.let { return targetResult(false, it[1]!!) }

        val plainHinglishSearch = GOOGLE_4.m(s)
        val gg = GOOGLE_1.m(s) ?: GOOGLE_2.m(s) ?: GOOGLE_3.m(s) ?: plainHinglishSearch
        if (gg != null) {
            val query = jsTrim(gg[1]!!)
            val hasGoogle = s.split(WS).contains("google")
            if (gg === plainHinglishSearch && !hasGoogle && query.split(WS).any { it in HINGLISH_LOC_WORDS }) return null
            return if (validQuery(query, !hasGoogle) && searchQueryOk(query)) Quick.Search("google", query, null) else null
        }

        QUIT_RE.m(s)?.let { return targetResult(true, it[1]!!) }

        val open = OPEN_1.m(s) ?: OPEN_2.m(s)
        if (open != null) return targetResult(false, open[1]!!)

        return null
    }

    /** What the words are as an instant command, or null when they are a request for the AI. `names`: the buddy's own names. */
    fun parse(text: String?, names: List<String> = emptyList()): Quick? = parseCleaned(cleanPhrase(text, names)) ?: parseType(text, names)

    /**
     * A whole request as the commands to run in order: one command ("open youtube" -> that), or a chain of two to four
     * ("open youtube and spotify", "open insta, then mute"). null when it is for the AI: nothing matched, a part is not a plain
     * command, a part is a key, scroll, click, type, "again" or the time (one act on their own), or there are more than four parts. A later
     * part with no verb of its own takes the first part's "open". The platform runs the list in order.
     */
    fun parseCommands(text: String?, names: List<String> = emptyList()): List<Quick>? {
        val s = cleanPhrase(text, names)
        if (s.isEmpty()) return null
        val single = parseCleaned(s) ?: parseType(text, names)
        if (single != null) return listOf(single)

        val parts = s.split(MULTI_SPLIT).map { jsTrim(it) }
        if (parts.size < 2 || parts.size > MAX_CHAIN || parts.any { it.isEmpty() }) return null
        val first = parseCleaned(parts[0])
        if (first == null || !inAChain(first)) return null
        val commands = arrayListOf(first)
        for (part in parts.drop(1)) {
            var cmd = parseCleaned(part)
            if (cmd == null && first is Quick.Open) cmd = parseCleaned("open $part")
            if (cmd == null || !inAChain(cmd)) return null
            commands += cmd
        }
        return commands
    }

    /** Whether a command is one of the kinds a chain of asks may hold (a screen act or "again" sends the whole chain to the AI). */
    fun inAChain(q: Quick): Boolean = !(q is Quick.Ui || q is Quick.Again || q is Quick.Now)
}

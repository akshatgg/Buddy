package com.akshatgg.buddy.agent

import java.net.URLDecoder
import java.text.Normalizer

/**
 * Whether an agent step may run as it is, must be asked about first, or is never allowed, a port of shared/agent/safety.js
 * `riskOf` for the phone (checked against agent-cases.json `riskOf`). The device decides this before every act, whatever the AI
 * said; the AI's own "risky" can only raise a step to "ask". The question asked is written here, from the action and its
 * target, never taken from the AI's words. The lists (risk words, comfort settings, password, pay, settings and install apps)
 * come from shared.json; the rules for what the phone cannot do (files, shell, keys, menus) are not here.
 */
class Safety(private val data: SafetyData) {
    private fun safe() = Risk(RiskLevel.SAFE)
    private fun ask(reason: String, question: String) = Risk(RiskLevel.ASK, reason, question)
    private fun never(reason: String) = Risk(RiskLevel.NEVER, reason)

    // ---- Names: case and Latin accents ignored, Devanagari kept; words are compared whole ----

    private fun fold(text: String?): String {
        val lower = Normalizer.normalize(text.orEmpty(), Normalizer.Form.NFKC).lowercase()
        return buildString { for (ch in lower) append(if (ch in 'Ͱ'..'Ͽ' || ch in 'Ѐ'..'ӿ') data.lookalikes[ch] ?: ch.toString() else ch.toString()) }
    }

    private fun mixedScript(text: String?): Boolean {
        val s = text.orEmpty()
        return s.any { it in 'a'..'z' || it in 'A'..'Z' } && s.any { it in 'Ͱ'..'Ͽ' || it in 'Ѐ'..'ӿ' }
    }

    private fun plain(text: String?): String =
        " ${Normalizer.normalize(fold(text), Normalizer.Form.NFD).lowercase().replace(MARKS, "").replace(NOT_WORD, " ").trim()} "

    private fun hasWord(text: String?, words: List<String>): Boolean {
        val p = plain(text)
        return words.any { p.contains(plain(it)) }
    }

    private fun short(text: String, max: Int = 80) = if (text.length > max) "${text.take(max - 1)}…" else text

    private fun fullAsk(reason: String, text: String, make: (String) -> String, what: String): Risk {
        val q = make(text)
        if (text.any { it == '\r' || it == '\n' } || q.length > data.questionMax) return never("That $what is too long for me to ask about. Run it yourself.")
        return ask(reason, q)
    }

    private fun lower(id: String?) = id.orEmpty().lowercase()

    /** Whether an app is a password manager: its package, or its name. */
    fun isPasswordApp(app: AppRef?): Boolean =
        app != null && (app.id in data.passwordApps || lower(app.id) in data.passwordApps || data.passwordNames.containsMatchIn(app.name.orEmpty()))

    // ---- Where the action lands ----

    private fun messaging(c: RiskContext) =
        c.app?.id in data.messagingApps || data.messagingNames.containsMatchIn(c.app?.name.orEmpty()) || hasWord(c.title, data.messagingTitles)

    private fun inSettings(c: RiskContext) = c.app?.id in data.settingsApps
    private fun inInstallApp(c: RiskContext) = c.app?.id in data.installApps
    private fun inPayApp(c: RiskContext) = c.app?.id in data.payApps

    private fun inTerminal(c: RiskContext): Boolean {
        val app = c.app
        val byApp = app != null && (app.id in data.terminalApps || lower(app.id) in data.terminalApps ||
            TERMINAL_PREFIXES.any { app.id.orEmpty().startsWith(it) } || TERMINAL_NAMES.matches(app.name.orEmpty()))
        return byApp || TERMINAL_WORD.containsMatchIn("${c.target?.role.orEmpty()} ${c.target?.subrole.orEmpty()} ${c.target?.description.orEmpty()}")
    }

    /** A comfort setting: the right kind of control, a comfort name, and no risk word ("Reset Bluetooth…" asks). */
    private fun comfortSetting(action: Action, name: String, role: String): Boolean {
        if (role !in data.comfortRoles && action.type != "pick") return false
        if (hasWord(name, data.riskWords)) return false
        return hasWord(name, data.comfortWords) || plain(name).trim() in data.comfortNames
    }

    /** Things the owner never lets Buddy do in Settings. */
    private fun settingsNever(action: Action, name: String): Risk? {
        val p = plain(name)
        if (FILE_VAULT.containsMatchIn(p) && (action.on == false || TURN_OFF.containsMatchIn(p))) return never("I don't turn off FileVault")
        val found = data.settingsNever.firstOrNull { p.contains(it.first) }
        return found?.let { never(it.second) }
    }

    /** The risk of one acting step on an element (a click, toggle, pick, set_value or type): words, then context. */
    private fun elementRisk(action: Action, c: RiskContext, target: RiskTarget?): Risk {
        val app = c.app?.name?.takeIf { it.isNotEmpty() } ?: "this app"
        val name = target?.name.orEmpty()
        val role = target?.role.orEmpty()
        if (inSettings(c)) settingsNever(action, name)?.let { return it }
        if (mixedScript(name) || mixedScript(action.option)) return ask("the label mixes alphabets", "Click \"${short(name.ifEmpty { action.option.orEmpty() })}\" in $app?")
        if (name.isNotEmpty() && hasWord(name, data.riskWords)) return ask("\"$name\" can't be undone", "Click \"${short(name)}\" in $app?")
        if (action.type == "pick" && !action.option.isNullOrEmpty() && hasWord(action.option, data.riskWords)) {
            return ask("\"${action.option}\" can't be undone", "Pick \"${short(action.option)}\" in $app?")
        }
        if (messaging(c) && role in data.buttonRoles && name.isBlank()) return ask("this button has no name", "Click a button with no name in $app?")
        if (inSettings(c) && action.type != "focus") {
            if (comfortSetting(action, name, role)) return safe()
            val typing = action.type == "type" || action.type == "set_value"
            if (typing && role == "searchfield") return safe() // searching in Settings changes nothing
            if (target == null || typing || role in data.changeRoles) {
                return ask("a system setting changes", "Change \"${short(name.ifEmpty { "this setting" })}\" in System Settings?")
            }
        }
        if (inInstallApp(c) && role in data.buttonRoles) return ask("it installs or buys", "Click \"${short(name.ifEmpty { "this" })}\" in $app?")
        if (hasWord(c.title, data.payTitles) && role in data.buttonRoles) return ask("this page handles money", "Click \"${short(name.ifEmpty { "this" })}\" on this payment page?")
        return safe()
    }

    /** A shell command typed into a terminal app: never for the harmful and the secret ones, else it asks (stricter than the Mac's read-only allow-list). */
    private fun commandRisk(command: String): Risk {
        if (NEVER_COMMANDS.any { it.containsMatchIn(command) }) return never("that command could harm the computer or show passwords")
        if (data.secretPaths.containsMatchIn(unquote(command).lowercase())) return never("that file holds keys or passwords")
        return ask("the command can change things", "")
    }

    private fun typedRisk(action: Action, c: RiskContext): Risk? {
        val text = action.text.orEmpty()
        if (inTerminal(c)) {
            val r = commandRisk(text)
            return if (r.level == RiskLevel.NEVER) never(r.reason) else fullAsk(r.reason, text, { "Type this command: $it?" }, "command")
        }
        if (messaging(c) && text.any { it == '\r' || it == '\n' }) return ask("it sends", "Send this in ${c.app?.name?.takeIf { it.isNotEmpty() } ?: "this app"}?")
        return null
    }

    // ---- Links ----

    private class Link(val protocol: String, val hostname: String, val pathname: String, val search: String)

    /** The parts of a link as a browser's URL reads them (the scheme, the host, the path and the query); null when it is not a link. */
    private fun readLink(raw: String): Link? {
        val s = raw.trim { it <= ' ' }.filter { it != '\t' && it != '\n' && it != '\r' }
        val m = SCHEME.find(s) ?: return null
        val protocol = "${m.groupValues[1].lowercase()}:"
        var rest = s.substring(m.value.length)
        val special = protocol in SPECIAL_SCHEMES
        if (special) rest = rest.replace('\\', '/')
        val hash = rest.indexOf('#')
        if (hash >= 0) rest = rest.substring(0, hash)
        val q = rest.indexOf('?')
        val search = if (q >= 0 && q < rest.length - 1) rest.substring(q) else ""
        val beforeQuery = if (q >= 0) rest.substring(0, q) else rest
        if (beforeQuery.startsWith("//") || special) {
            val afterSlashes = beforeQuery.trimStart('/').let { if (special) it else beforeQuery.removePrefix("//") }
            val slash = afterSlashes.indexOf('/')
            val authority = if (slash >= 0) afterSlashes.substring(0, slash) else afterSlashes
            val path = if (slash >= 0) afterSlashes.substring(slash) else ""
            val host = authority.substringAfterLast('@').let { h -> if (h.startsWith("[")) h else h.substringBefore(':') }.lowercase()
            if (special && protocol != "file:" && host.isEmpty()) return null
            return Link(protocol, host, if (special && path.isEmpty()) "/" else path, search)
        }
        return Link(protocol, "", beforeQuery, search)
    }

    private fun decode(text: String): String? = try { URLDecoder.decode(text.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { null }

    private fun base(path: String): String = path.trimEnd('/').substringAfterLast('/').ifEmpty { path }

    private fun urlRisk(url: String): Risk {
        val parsed = readLink(url) ?: return never("that is not a link")
        if (parsed.protocol == "javascript:" || parsed.protocol == "data:" || parsed.protocol == "file:") return never("that kind of link is not allowed")
        if (data.passwordPages.containsMatchIn(parsed.hostname)) return never("I don't open password manager pages")
        if (parsed.protocol == "tel:" || parsed.protocol == "facetime:" || parsed.protocol == "facetime-audio:") {
            val number = decode(parsed.pathname) ?: return never("that is not a link")
            return fullAsk("it calls", number, { "Call $it?" }, "number")
        }
        if (parsed.protocol == "sms:") {
            val number = decode(parsed.pathname) ?: return never("that is not a link")
            return fullAsk("it texts", number, { "Text $it?" }, "number")
        }
        if (parsed.protocol !in data.safeSchemes) return fullAsk("it opens another app", url, { "Open this link: $it?" }, "link")
        if (DOWNLOAD_WORD.containsMatchIn(parsed.search) || data.downloadLinks.containsMatchIn(parsed.pathname) || data.installerFiles.containsMatchIn(parsed.pathname)) {
            return ask("it downloads an installer", "Download ${short(base(parsed.pathname))}?")
        }
        return safe()
    }

    // ---- The step ----

    private fun baseRisk(action: Action, c: RiskContext): Risk {
        if (isPasswordApp(c.app)) return never("I don't touch password apps")
        if (action.type in data.acting && data.passwordPages.containsMatchIn(c.title)) return never("I don't touch password manager pages")
        // A phone touch lands on whatever is there: with no app read, nothing says what that would be (the keyboard, a dialog, another app).
        if (c.platform == "android" && action.type in TOUCHES && c.app?.id.isNullOrEmpty()) return never("I can't tell which app is under that touch")
        if (inPayApp(c) && action.type in data.payActs) {
            val verb = when (action.type) { "type", "set_value" -> "Type"; "scroll" -> "Scroll"; else -> "Tap" }
            return ask("it may pay", "$verb in ${c.app?.name?.takeIf { it.isNotEmpty() } ?: "this app"}? It may pay.")
        }
        val target = c.target
        return when (action.type) {
            "type", "set_value" -> {
                if (target?.role == "password-field" || (action.id == null && c.secure)) return never("I don't type into password fields")
                typedRisk(action, c) ?: if (inSettings(c)) elementRisk(action, c, target) else safe() // a settings change asks
            }
            "click", "long_press", "toggle", "pick" -> elementRisk(action, c, target)
            "click_at" -> when {
                target != null -> elementRisk(action, c, target)
                c.dialog.isNotEmpty() -> ask("a dialog is open", "Click there in the dialog?")
                inSettings(c) -> ask("a system setting may change", "Click there in System Settings?")
                else -> safe()
            }
            "drag", "swipe" -> if (hasWord("${target?.name.orEmpty()} ${c.title}", listOf("trash", "bin"))) ask("it deletes", "Drag it to the Trash?") else safe()
            "open_url" -> urlRisk(action.url.orEmpty())
            else -> if (action.type in data.safeTypes) safe() else ask("this step is new to me", "Go ahead with this step?")
        }
    }

    /** The risk of an action where it lands (`ctx`: the app, the window title, the target, a dialog's text, whether the focus is a secure field, and the AI's own "risky"). */
    fun riskOf(action: Action, ctx: RiskContext = RiskContext()): Risk {
        val r = baseRisk(action, ctx)
        if (r.level == RiskLevel.SAFE) {
            if (action.type in CONTEXT_CHECKED && (hasWord(ctx.dialog, data.riskWords) || hasWord(ctx.title, data.riskWords))) {
                return ask("the window mentions something risky", "Go ahead in ${ctx.app?.name?.takeIf { it.isNotEmpty() } ?: "this app"}?")
            }
            if (ctx.risky) return ask("the AI thinks it is risky", "This step may be risky. Go ahead?")
        }
        return r
    }

    private companion object {
        val TOUCHES = setOf("click_at", "swipe", "drag")
        val CONTEXT_CHECKED = setOf("click", "long_press", "toggle", "pick", "click_at")
        val MARKS = Regex("[\\u0300-\\u036f]")
        val NOT_WORD = Regex("[^\\u0900-\\u097Fa-z0-9]+")
        val FILE_VAULT = Regex(" file ?vault ")
        val TURN_OFF = Regex(" turn off ")
        val TERMINAL_PREFIXES = listOf("com.jetbrains.")
        val TERMINAL_WORD = Regex("terminal", RegexOption.IGNORE_CASE)
        val TERMINAL_NAMES = Regex(
            "^(terminal|iterm2?|warp|windows terminal|windowsterminal|powershell|powershell ise|pwsh|command prompt|cmd|conhost|openconsole|git bash|mintty|conemu|putty|mobaxterm|" +
                "script editor|ghostty|kitty|visual studio code|code|cursor|alacritty|hyper|tabby|wezterm|automator|shortcuts|intellij idea.*|pycharm.*|webstorm|goland|clion|rider|phpstorm|rubymine|datagrip|android studio)$",
            RegexOption.IGNORE_CASE,
        )
        val NEVER_COMMANDS = listOf(
            Regex("\\bsudo\\b"), Regex("\\bdiskutil\\s+(erase\\w*|zero\\w*|partition\\w*|secureErase)\\b", RegexOption.IGNORE_CASE), Regex("\\bcsrutil\\b"),
            Regex("\\bspctl\\s+--master-disable\\b"), Regex("\\bmkfs\\b"), Regex("\\bdd\\s+[^|;]*\\bof=/dev/"), Regex("\\bnvram\\b"), Regex("\\bfdesetup\\s+disable\\b"),
            Regex("\\bsecurity\\s+(find|dump)-[\\w-]*"), Regex("\\bsocketfilterfw\\b[^\\n]*--set\\w+\\s+(off|0|no)\\b", RegexOption.IGNORE_CASE),
            Regex("\\bspctl\\s+--global-disable\\b"), Regex("\\bfdesetup\\s+(disable|remove)\\b"),
            Regex("\\brm\\s+(-\\w+\\s+)*(/|~/?|\\\$HOME/?)(\\s|$)"), Regex(":\\(\\)\\s*\\{\\s*:\\s*\\|\\s*:\\s*&\\s*\\}\\s*;\\s*:"),
        )
        val SCHEME = Regex("^([A-Za-z][A-Za-z0-9+.-]*):")
        val SPECIAL_SCHEMES = setOf("http:", "https:", "ftp:", "ws:", "wss:", "file:")
        val DOWNLOAD_WORD = Regex("download", RegexOption.IGNORE_CASE)
        fun unquote(text: String) = text.replace(Regex("[\"'\\\\]"), "")
    }
}

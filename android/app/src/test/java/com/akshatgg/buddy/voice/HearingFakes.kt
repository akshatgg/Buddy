package com.akshatgg.buddy.voice

/** The sherpa-onnx pieces of the ears, scripted: what the spotter hears, where the voice is and what the recognizer reads. */
class FakeParts(
    /** The number of windows fed to the spotter so far (1-based, over all its streams) -> the phrase it hears then. */
    private val spotAt: (window: Int) -> KwsHit? = { null },
    /** Whether the voice detector says voice for the window that begins at this sample (counted since it was last reset). */
    private val speechAt: (sample: Long) -> Boolean = { false },
    /** What the recognizer has for a stream that was fed this many samples: [tokens to timestamps]. */
    private val say: ((fed: Int, stream: Int) -> NameResult)? = null,
    private val throwOn: String? = null,
) : EarsParts {
    val keywordTexts = ArrayList<String>()
    var numbers: KwsNumbers? = null
    var vadNumbers: VadNumbers? = null
    var kws: FakeKeyword? = null
    var vad: FakeVad? = null
    var recognizer: FakeRecognizer? = null

    class FakeKeyword(private val spotAt: (Int) -> KwsHit?, private val fail: Boolean) : KeywordPort {
        var windows = 0
        var resets = 0
        var closed = false
        override fun feed(window: FloatArray): KwsHit? {
            if (fail) throw IllegalStateException("run")
            windows++
            lastWindow = window
            return spotAt(windows)
        }
        var lastWindow: FloatArray? = null
        override fun reset() { resets++ }
        override fun close() { closed = true }
    }

    class FakeVad(private val speechAt: (Long) -> Boolean) : VadPort {
        var fed = 0L
        val sizes = ArrayList<Int>()
        var resets = 0
        var closed = false
        override fun feed(window: FloatArray): Boolean {
            sizes.add(window.size)
            val speech = speechAt(fed)
            fed += window.size
            return speech
        }
        override fun reset() { resets++; fed = 0 }
        override fun close() { closed = true }
    }

    class FakeRecognizer(private val say: (Int, Int) -> NameResult) : NameRecognizer {
        val streams = ArrayList<FakeStream>()
        var closed = false
        inner class FakeStream : NameStream {
            var fed = 0
            var released = false
            override fun accept(samples: FloatArray) { fed += samples.size }
            override fun decode() {}
            override fun result() = say(fed, streams.indexOf(this))
            override fun release() { released = true }
        }
        override fun createStream(): NameStream = FakeStream().also { streams.add(it) }
        override fun close() { closed = true }
    }

    override fun keywords(text: String, numbers: KwsNumbers): KeywordPort {
        if (throwOn == "spotter") throw IllegalStateException("no model")
        keywordTexts.add(text)
        this.numbers = numbers
        return FakeKeyword(spotAt, throwOn == "run").also { kws = it }
    }

    override fun vad(numbers: VadNumbers): VadPort {
        if (throwOn == "vad") throw IllegalStateException("no vad")
        vadNumbers = numbers
        return FakeVad(speechAt).also { vad = it }
    }

    override fun names(): NameRecognizer? {
        if (throwOn == "recognizer") throw IllegalStateException("no recognizer")
        return say?.let { FakeRecognizer(it).also { r -> recognizer = r } }
    }
}

/** A recognizer result of the words, as the recognizer writes them: a token starting with a space begins a word. */
fun said(text: String, firstTs: Double = 0.1): NameResult {
    val words = text.split(' ').filter { it.isNotEmpty() }
    return NameResult(words.map { " $it" }, words.indices.map { firstTs + it * 0.3 })
}

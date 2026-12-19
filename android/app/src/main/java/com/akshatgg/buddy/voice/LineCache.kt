package com.akshatgg.buddy.voice

import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest

/**
 * The sound of Buddy's short fixed lines ("Yes?", "Okay, not sent."), kept per model and voice so that they play at once, with no
 * wait for the engine. In memory, and as small files in `dir` (24 kHz mono 16-bit) named by a hash of model, voice and text, so that
 * a new model or voice never plays an old file and the names say nothing of what was said. A file that cannot be read or written
 * is only a line that is made again.
 */
class LineCache(private val dir: File, private val model: String) {
    private val memory = HashMap<String, ShortArray>()

    private fun key(voice: String, text: String): String =
        MessageDigest.getInstance("SHA-1").digest("$model\n$voice\n$text".toByteArray()).joinToString("") { "%02x".format(it) }

    /** The line's sound, or null when it is not kept. */
    @Synchronized fun get(voice: String, text: String): ShortArray? {
        val k = key(voice, text)
        memory[k]?.let { return it }
        return runCatching {
            val bytes = File(dir, "$k.pcm").readBytes()
            if (bytes.isEmpty() || bytes.size % 2 != 0) return null
            val pcm = ShortArray(bytes.size / 2)
            ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcm)
            pcm.also { memory[k] = it }
        }.getOrNull()
    }

    /** True when the line's sound is kept (in memory or in its file). */
    fun has(voice: String, text: String): Boolean = get(voice, text) != null

    @Synchronized fun put(voice: String, text: String, pcm: ShortArray) {
        if (pcm.isEmpty()) return
        val k = key(voice, text)
        memory[k] = pcm
        runCatching {
            dir.mkdirs()
            val bytes = ByteBuffer.allocate(pcm.size * 2).order(ByteOrder.LITTLE_ENDIAN).also { it.asShortBuffer().put(pcm) }.array()
            val file = File(dir, "$k.pcm")
            val tmp = File(dir, "$k.pcm.tmp")
            tmp.writeBytes(bytes)
            if (!tmp.renameTo(file)) tmp.delete()
        }
    }

    /** Forgets every kept line (the model was removed). */
    @Synchronized fun clear() {
        memory.clear()
        runCatching { dir.deleteRecursively() }
    }
}

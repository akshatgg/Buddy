package com.akshatgg.buddy.voice

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.isActive
import kotlin.coroutines.CoroutineContext

/**
 * Runs `work` (a check that blocks: "Only my voice" takes up to three seconds) on a thread of its own while the microphone goes on
 * being read: each read is given to `onRead(n)` (it keeps it, for the request said in the same breath), so that nothing said
 * meanwhile is lost to the microphone's one-second buffer. Answers what `work` answers. When the microphone stops giving sound it
 * simply waits for `work`. `on`: where `work` runs (a test brings a context that runs it at once).
 */
internal suspend fun <T> readWhile(mic: PcmSource, chunk: ShortArray, onRead: (Int) -> Unit, on: CoroutineContext = Dispatchers.Default, work: () -> T): T = coroutineScope {
    val answer = async(on) { work() }
    while (!answer.isCompleted && isActive) {
        val n = mic.read(chunk)
        if (n <= 0) break
        onRead(n)
    }
    answer.await()
}

package com.akshatgg.buddy.agent

import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.withContext
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/**
 * The one thread the agent's hands do their node work on (reading and refreshing nodes, pressing, scrolling, setting text, windows):
 * each of those is a call into another app, which can hang when that app is frozen. Done on the main thread that would freeze the
 * floating head and the panel too (and end in an ANR); done here only the job waits, and a stop (which is not on this thread) still works.
 * One thread, so that two such calls never overlap and run in the order they were asked.
 */
class HandsThread(name: String = "buddy-hands") {
    // One thread, which goes away by itself after 30 s with nothing to do and comes back when there is: nothing to shut down.
    private val executor: ExecutorService = ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, LinkedBlockingQueue()) { r -> Thread(r, name).apply { isDaemon = true } }
        .apply { allowCoreThreadTimeOut(true) }
    private val dispatcher: CoroutineDispatcher = executor.asCoroutineDispatcher()

    /** Runs `body` on the hands' thread and answers what it answered. */
    suspend fun <T> run(body: suspend () -> T): T = withContext(dispatcher) { body() }

    /** No more work is taken (what is queued still runs). Only for tests: the real thread leaves by itself. */
    fun close() {
        executor.shutdown()
    }
}

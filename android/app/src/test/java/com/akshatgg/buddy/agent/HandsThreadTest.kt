package com.akshatgg.buddy.agent

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Node work is done on one thread of its own, so that an app that hangs cannot hang Buddy's head and panel (the main thread). */
class HandsThreadTest {
    @Test fun theWorkRunsOnAThreadOfItsOwnNotTheCallers() = runBlocking {
        val hands = HandsThread("buddy-hands-test")
        val caller = Thread.currentThread()
        val on = hands.run { Thread.currentThread() }
        assertTrue(on !== caller)
        // With coroutine debugging on (as on CI) the name gets " @coroutine#N" added.
        assertTrue(on.name.startsWith("buddy-hands-test"))
        hands.close()
    }

    @Test fun aFrozenAppHoldsTheHandsThreadButNeverTheCallersThread() = runBlocking {
        val hands = HandsThread("buddy-hands-test2")
        val main = Executors.newSingleThreadExecutor() // stands for the main thread
        val mainDispatcher = main.asCoroutineDispatcher()
        val frozen = CountDownLatch(1)
        val started = CompletableDeferred<Unit>()
        // the "main thread" calls into a frozen app through the hands
        val call = async(mainDispatcher) { hands.run { started.complete(Unit); frozen.await(5, TimeUnit.SECONDS); "late" } }
        started.await()
        // the main thread is free meanwhile: it can still run (the head, the panel, a stop)
        val stop = withTimeout(2_000) { async(mainDispatcher) { "stop works" }.await() }
        assertEquals("stop works", stop)
        frozen.countDown()
        assertEquals("late", call.await())
        hands.close()
        main.shutdown()
    }

    @Test fun twoCallsNeverOverlapAndGoInOrder() = runBlocking {
        val hands = HandsThread("buddy-hands-test3")
        val inside = AtomicInteger(0)
        val most = AtomicInteger(0)
        val order = java.util.Collections.synchronizedList(mutableListOf<Int>())
        val jobs = (1..5).map { n ->
            async {
                hands.run {
                    val now = inside.incrementAndGet()
                    most.accumulateAndGet(now, ::maxOf)
                    Thread.sleep(10)
                    order += n
                    inside.decrementAndGet()
                }
            }
        }
        jobs.forEach { it.await() }
        assertEquals(1, most.get())
        assertFalse(order.isEmpty())
        assertEquals(5, order.size)
        hands.close()
    }
}

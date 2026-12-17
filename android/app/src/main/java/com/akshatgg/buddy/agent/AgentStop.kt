package com.akshatgg.buddy.agent

import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/**
 * Where "stop" comes from while Buddy is using the phone. The runner (PhoneAgent) calls `jobStarted()` / `jobEnded()` and
 * collects `requests`; each way of stopping calls `request(reason)`:
 *
 *  - TOOK_OVER: ServiceHands, from its guess that the person touched or typed (no one else calls this);
 *  - WAKE_WORD: "Hey Buddy, stop" heard by the wake listener;
 *  - NOTIFICATION: the foreground notification's Stop action;
 *  - HEAD: a tap on the floating head, or the bubble's Stop;
 *  - SCREEN_OFF: the screen turned off;
 *  - ACCESSIBILITY_OFF: Buddy's Accessibility service closed (the person turned it off, or Android did): nothing can be read or touched.
 *
 * A request with no job running is ignored, so that none of them needs to know whether a job is on.
 */
object AgentStop {
    enum class Reason { TOOK_OVER, WAKE_WORD, NOTIFICATION, HEAD, SCREEN_OFF, ACCESSIBILITY_OFF }

    private val flow = MutableSharedFlow<Reason>(extraBufferCapacity = 4, onBufferOverflow = BufferOverflow.DROP_OLDEST)
    private var jobs = 0

    val requests: SharedFlow<Reason> = flow.asSharedFlow()

    private val state = MutableStateFlow(false)

    /** Whether a job runs: the Accessibility service listens to more events, and keeps its looks, only while it does. */
    val active: StateFlow<Boolean> = state.asStateFlow()

    val running: Boolean @Synchronized get() = jobs > 0

    @Synchronized
    fun jobStarted() {
        jobs++
        state.value = true
    }

    @Synchronized
    fun jobEnded() {
        if (jobs > 0) jobs--
        state.value = jobs > 0
    }

    /** Asks the running job to stop. False when none is running. */
    fun request(reason: Reason): Boolean {
        if (!running) return false
        return flow.tryEmit(reason)
    }
}

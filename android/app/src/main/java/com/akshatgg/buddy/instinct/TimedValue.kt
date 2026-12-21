package com.akshatgg.buddy.instinct

/** A value looked up at most once in `ttlMs` (a few seconds): for what is asked on every notification and seldom changes. */
class TimedValue<T>(
    private val ttlMs: Long,
    private val now: () -> Long = System::currentTimeMillis,
    private val load: () -> T,
) {
    private class Entry<T>(val at: Long, val value: T)

    @Volatile private var entry: Entry<T>? = null

    fun get(): T {
        val at = now()
        entry?.let { if (at - it.at in 0..ttlMs) return it.value }
        return load().also { entry = Entry(at, it) }
    }
}

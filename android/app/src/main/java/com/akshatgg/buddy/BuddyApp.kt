package com.akshatgg.buddy

import android.app.Application

/** Buddy's process: it makes the objects that every screen and the floating buddy share. */
class BuddyApp : Application() {
    override fun onCreate() {
        super.onCreate()
        AppGraph.instance = AppGraph(this)
        // The natural voice is on: a model that was not finished (the app was closed while it came) goes on, on Wi-Fi.
        if (AppGraph.instance.settings.naturalVoiceOn) AppGraph.instance.naturalVoice.getModel()
    }
}

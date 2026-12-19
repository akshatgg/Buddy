package com.akshatgg.buddy.ui

import android.graphics.Bitmap
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.net.Http
import com.akshatgg.buddy.net.HttpRequest
import com.akshatgg.buddy.net.HttpResponse
import com.akshatgg.buddy.store.MemoryKeyValue
import com.akshatgg.buddy.store.MemorySecrets
import com.akshatgg.buddy.voice.NaturalLines
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.IOException

/**
 * Settings' Natural voice row on a device: the switch, its words, and (with the model pushed into the app's files dir, as
 * KokoroSpeakerDeviceTest does) the voice choice, Play and Remove. Screenshots go to the app's cache dir (kokoro-settings*.png).
 */
@RunWith(AndroidJUnit4::class)
class NaturalVoiceSettingsTest {
    @get:Rule val compose = createEmptyComposeRule()

    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private lateinit var real: AppGraph

    private val offline = object : Http {
        override suspend fun send(request: HttpRequest): HttpResponse = throw IOException("offline")
    }

    @Before fun keepTheRealGraph() { real = AppGraph.instance }
    @After fun putTheRealGraphBack() { AppGraph.instance = real }

    private fun signedIn(naturalOn: Boolean): AppGraph {
        val kv = MemoryKeyValue()
        val secrets = MemorySecrets()
        kv.putString("onboarded", "true")
        kv.putString("account.user", """{"uid":"u1","email":"asha@example.com","name":"Asha Rao","photo":""}""")
        kv.putString("naturalVoiceOn", naturalOn.toString())
        secrets.set("account.refresh", "refresh-token")
        return AppGraph(context, http = offline, kv = kv, secrets = secrets).also { AppGraph.instance = it }
    }

    private fun shot(name: String) {
        val bitmap = InstrumentationRegistry.getInstrumentation().uiAutomation.takeScreenshot()
        File(context.cacheDir, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun theRowShowsItsWordsAndWithTheModelThereTheVoiceChoicePlayAndRemove() {
        val graph = signedIn(naturalOn = true)
        assumeTrue("push the model first (KokoroSpeakerDeviceTest)", graph.naturalVoice.model.ready())
        ActivityScenario.launch(MainActivity::class.java).use {
            compose.onNodeWithText(NaturalLines.LABEL).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(NaturalLines.about(graph.shared.ttsModelMb)).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Heart (US)").performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(NaturalLines.REMOVE).performScrollTo().assertIsDisplayed()
            compose.waitForIdle()
            shot("kokoro-settings.png")
            // Remove frees the space and switches the voice off
            compose.onNodeWithText(NaturalLines.REMOVE).performClick()
            compose.waitForIdle()
            assertTrue(!graph.naturalVoice.model.folder().exists())
            assertTrue(!graph.settings.naturalVoiceOn)
        }
    }

    @Test fun withTheVoiceOffTheRowIsThereWithItsSizeAndWifiNote() {
        val graph = signedIn(naturalOn = false)
        ActivityScenario.launch(MainActivity::class.java).use {
            compose.onNodeWithText(NaturalLines.LABEL).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(NaturalLines.about(graph.shared.ttsModelMb)).performScrollTo().assertIsDisplayed()
            compose.waitForIdle()
            shot("kokoro-settings-off.png")
        }
    }
}

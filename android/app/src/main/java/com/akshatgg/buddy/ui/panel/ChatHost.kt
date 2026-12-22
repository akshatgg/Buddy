package com.akshatgg.buddy.ui.panel

import android.Manifest
import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultLauncher
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.ViewModel
import com.akshatgg.buddy.AppGraph
import com.akshatgg.buddy.apps.AppOpener
import com.akshatgg.buddy.bubble.BubbleBus
import com.akshatgg.buddy.calls.AndroidCallLog
import com.akshatgg.buddy.calls.AndroidNameLookup
import com.akshatgg.buddy.calls.AndroidPhoneState
import com.akshatgg.buddy.calls.CallInfo
import com.akshatgg.buddy.calls.PhoneCaller
import com.akshatgg.buddy.calls.PhoneDialer
import com.akshatgg.buddy.calls.ServiceCallScreen
import com.akshatgg.buddy.calls.WhatsAppCaller
import com.akshatgg.buddy.calls.phoneFormat
import com.akshatgg.buddy.capture.ScreenCapture
import com.akshatgg.buddy.core.BuddyError
import com.akshatgg.buddy.message.Messenger
import com.akshatgg.buddy.message.ServiceChatScreen
import com.akshatgg.buddy.notify.NotifReader
import com.akshatgg.buddy.ui.fix.FixActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay

// The app the panel stepped away from becomes the active window again: Accessibility then reaches its box.
private const val ASIDE_MS = 400L
// The buddy is already out of the panel's way while the panel is on screen; this keeps it out of the picture even
// if the panel is sent to the background meanwhile.
private const val HIDE_MS = 1500L

/** What an activity showing the chat does for it: PanelActivity, and FixActivity (Fix with Buddy, Share → Buddy). */
interface ChatHost {
    /** Out of the app's way: the panel goes behind it (or the Fix sheet closes). */
    fun stepAside()

    /** Hand the text back to the app that gave the selection, in its place (PROCESS_TEXT); the sheet closes. */
    fun replace(text: String) = Unit

    val activity: ComponentActivity

    /** Where Android's answer to "Start recording or casting?" goes (registered by the activity). */
    val consent: ActivityResultLauncher<Intent>

    /** Where Android's answer to "Allow Buddy to access your contacts?" goes (registered by the activity). */
    val contacts: ActivityResultLauncher<String>? get() = null

    /** Where Android's answer to any other permission question goes ("Allow Buddy to make and manage phone calls?"). */
    val permission: ActivityResultLauncher<String>? get() = null
}

/**
 * Keeps the chat (PanelModel) through a turn of the phone, and gives it Android's hands through whichever activity
 * shows it now (`host`). The chat's work runs in the app's scope, not this ViewModel's: closing the panel lets go of an
 * answer still on its way (PanelModel.close), but not of text Buddy is putting in the app after stepping aside.
 */
class ChatViewModel : ViewModel() {
    var host: ChatHost? = null
    private var picture: CompletableDeferred<ActivityResult>? = null
    private val contactsAnswer = PendingAnswer(none = false)
    private val permissionAnswer = PendingAnswer(none = false)
    private val graph = AppGraph.instance
    private val app = graph.appContext

    private val hands = PanelHands(
        stepAside = {
            host?.stepAside()
            delay(ASIDE_MS)
        },
        copy = { app.copyText(it) },
        share = { text -> host?.activity?.let { share(it, text) } },
        screen = ::screen,
        replace = { host?.replace(it) },
        openSettings = { app.openSettingsFor(it) },
        contacts = ::contacts,
        allow = ::allow,
    )

    val model = PanelModel(
        ask = graph.ask,
        scope = graph.scope,
        bubble = BubbleBus::send,
        typeIn = graph.typeIn,
        facts = graph.facts,
        talkBack = graph.talkBack,
        lock = graph.lock,
        hands = hands,
        messaging = Messenger(graph.whatsApp, ServiceChatScreen(app), contactsAllowed = hands.contacts),
        apps = AppOpener(graph.launcher),
        phone = PhoneCaller(graph.phoneBook, PhoneDialer(app), contactsAllowed = hands.contacts, callsAllowed = { hands.allow(Manifest.permission.CALL_PHONE) }),
        whatsAppCalls = WhatsAppCaller(graph.whatsApp, ServiceCallScreen(app)),
        callInfo = CallInfo(AndroidPhoneState(app), { graph.ringWatch.now }, AndroidCallLog(app), AndroidNameLookup(app), allowed = hands.allow, format = phoneFormat(app)),
        notifs = NotifReader(on = { NotificationManagerCompat.getEnabledListenerPackages(app).contains(app.packageName) }, recent = graph.notifs::recent),
        firstName = graph::firstName,
        maxMessage = graph.shared.limitInstruction,
        maxSelection = graph.shared.limitText,
        quick = graph.quick,
        agent = graph.phoneJobs,
        instinct = graph.instinct,
        names = { listOf(graph.settings.buddyName) },
    )

    private val consentAsker: suspend () -> Pair<Int, Intent>? = { jobConsent() }

    init {
        // Pictures of the screen for a phone job on Android 8 to 10: asked here, on the panel, before the job steps aside.
        graph.jobPicture.asker = consentAsker
    }

    /**
     * Android's own "Start recording or casting?" for the pictures of a phone job: the agreement and what comes with it, or null when
     * the person said no or there is no panel on screen to ask on (the hands-free chat has none).
     */
    private suspend fun jobConsent(): Pair<Int, Intent>? {
        val asking = host ?: return null
        val answer = CompletableDeferred<ActivityResult>()
        picture = answer
        askForPicture(asking.activity, asking.consent)
        val result = try { answer.await() } finally { picture = null }
        val data = result.data
        return if (result.resultCode == Activity.RESULT_OK && data != null) result.resultCode to data else null
    }

    /** Android's answer to "Start recording or casting?", from the activity that asked (or the one made after a turn). */
    fun pictureAnswered(result: ActivityResult) {
        picture?.complete(result)
    }

    /** Android's answer to "Allow Buddy to access your contacts?", from the activity that asked. */
    fun contactsAnswered(allowed: Boolean) {
        contactsAnswer.answered(allowed)
    }

    /**
     * Whether Buddy may read the phone's contacts, to find someone on WhatsApp: Android asks the person when it may not
     * yet (and, after they said no twice, no longer asks: only the phone's settings for Buddy allow it then).
     */
    private suspend fun contacts(): Boolean {
        if (ContextCompat.checkSelfPermission(app, Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) return true
        val ask = host?.contacts ?: return false
        return contactsAnswer.ask { ask.launch(Manifest.permission.READ_CONTACTS) }
    }

    /** Android's answer to a permission question other than the contacts one, from the activity that asked. */
    fun permissionAnswered(allowed: Boolean) {
        permissionAnswer.answered(allowed)
    }

    /**
     * Whether Buddy holds `permission`: when it does not, the chat says why (whyLine) and Android asks the person (after
     * two noes Android no longer asks: only the phone's settings for Buddy allow it then). Android's own say decides,
     * after the answer too (allowedAfterAsking).
     */
    private suspend fun allow(permission: String): Boolean = allowedAfterAsking(
        permission,
        held = { ContextCompat.checkSelfPermission(app, it) == PackageManager.PERMISSION_GRANTED },
        answer = permissionAnswer,
        launch = host?.permission?.let { launcher -> { launcher.launch(it) } },
        note = model::note,
    )

    /**
     * One picture of the screen for the chat's "screen" step: Android asks the person first, every time; null when
     * they said no. The panel steps out of the picture (the dimming behind it too) and so does the buddy.
     */
    private suspend fun screen(): String? {
        val asking = host ?: return null
        // The picture is taken through the buddy's service, which runs only while Buddy is on.
        if (!graph.settings.buddyOn) throw ScreenCapture.buddyOff()
        val answer = CompletableDeferred<ActivityResult>()
        picture = answer
        askForPicture(asking.activity, asking.consent)
        val result = try {
            answer.await()
        } finally {
            picture = null
        }
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) return null
        val activity = host?.activity ?: return null
        val window = activity.window
        val dim = window.attributes.dimAmount
        window.decorView.alpha = 0f
        window.setDimAmount(0f)
        BubbleBus.hideFor(HIDE_MS)
        try {
            return ScreenCapture(activity).captureOnce(result.resultCode, data).first
        } catch (e: BuddyError) {
            throw e
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("Buddy", "capture: failed (${e.javaClass.simpleName})")
            throw ScreenCapture.couldNotCapture()
        } finally {
            window.decorView.alpha = 1f
            window.setDimAmount(dim)
        }
    }

    /**
     * The panel was closed: an answer still on its way is let go of, and a wait for the contacts question (or any
     * other permission question) ends as a no (nobody is left to answer it). Not when only the activity goes, on a turn
     * of the phone: Android gives the answer to the next one then.
     */
    override fun onCleared() {
        if (graph.jobPicture.asker === consentAsker) graph.jobPicture.asker = null // this panel is gone: no one is left to ask on
        closeForGood(model::close, contactsAnswer, permissionAnswer)
    }
}

/**
 * The panel has gone for good: the chat closes first, and only then does each wait for a permission question end as a
 * no. That wait may go on at once, on this thread, so it finds the chat already closed.
 */
internal fun closeForGood(closeChat: () -> Unit, vararg answers: PendingAnswer<Boolean>) {
    closeChat()
    answers.forEach { it.giveUp() }
}

/** Android asks the person first ("Start recording or casting?"), every time: that is its rule. */
private fun askForPicture(activity: ComponentActivity, consent: ActivityResultLauncher<Intent>) {
    // The keyboard would be in the picture.
    WindowCompat.getInsetsController(activity.window, activity.window.decorView).hide(WindowInsetsCompat.Type.ime())
    val projections = activity.getSystemService(MediaProjectionManager::class.java)
    // The whole screen, which is what is behind the panel: not the choice of a single app that Android 14 offers.
    val intent = if (Build.VERSION.SDK_INT >= 34) {
        projections.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
    } else {
        projections.createScreenCaptureIntent()
    }
    consent.launch(intent)
}

/** Share an answer with someone: Buddy's own Share → Buddy is left out, as it would only fix the answer again. */
private fun share(activity: Activity, text: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    val buddy = arrayOf(ComponentName(activity, FixActivity::class.java))
    activity.startActivity(Intent.createChooser(send, null).putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, buddy))
}

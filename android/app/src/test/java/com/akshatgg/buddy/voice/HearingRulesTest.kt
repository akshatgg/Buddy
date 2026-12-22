package com.akshatgg.buddy.voice

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** What "Hey Buddy" heard by the keyword spotter means (shared/hearing-rules.js) on the phone: every case in hearing-rules-cases.json. */
class HearingRulesTest {
    private val root = Json.parseToJsonElement(File("src/test/resources/hearing-rules-cases.json").readText()).jsonObject

    private fun cases(name: String) = root.getValue(name).jsonArray.map { it.jsonObject }
    private fun JsonObject.str(key: String) = getValue(key).jsonPrimitive.content
    private fun JsonObject.long(key: String) = getValue(key).jsonPrimitive.longOrNull!!
    private fun JsonObject.strings(key: String) = getValue(key).jsonArray.map { it.jsonPrimitive.content }
    private fun JsonElement.orNull() = takeIf { it !is JsonNull }
    private fun JsonObject.bool(key: String) = getValue(key).jsonPrimitive.booleanOrNull!!

    private fun spot(o: JsonObject?) = o?.let {
        Spot(it.str("keyword"), it.long("startSample"), it.long("endSample"), it["via"]?.jsonPrimitive?.contentOrNull)
    }

    private fun windows(a: JsonArray) = a.map { it.jsonObject }.map { VadWindow(it.long("from"), it.long("to"), it.bool("speech")) }

    private fun windowOf(o: JsonObject) = VadWindow(o.long("from"), o.long("to"), o.bool("speech"))

    @Test fun theTunedNumbersAreTheMeasuredOnes() {
        val n = root.getValue("numbers").jsonObject
        val kws = n.getValue("wakeKws").jsonObject
        assertEquals(kws.getValue("threshold").jsonPrimitive.doubleOrNull!!, HearingRules.WAKE_KWS.threshold.toDouble(), 1e-6)
        assertEquals(kws.getValue("score").jsonPrimitive.doubleOrNull!!, HearingRules.WAKE_KWS.score.toDouble(), 1e-6)
        assertEquals(kws.long("trailingBlanks").toInt(), HearingRules.WAKE_KWS.trailingBlanks)
        assertEquals(kws.long("maxActivePaths").toInt(), HearingRules.WAKE_KWS.maxActivePaths)
        assertEquals(n.long("wakeQuietBeforeMs").toInt(), HearingRules.WAKE_QUIET_BEFORE_MS)
        assertEquals(n.long("nameConfirmMs").toInt(), HearingRules.NAME_CONFIRM_MS)
        assertEquals(n.long("followWindowMs").toInt(), HearingRules.FOLLOW_WINDOW_MS)
        assertEquals(n.long("followAfterMs").toInt(), HearingRules.FOLLOW_AFTER_MS)
        assertEquals(n.long("followAfterAsrMs").toInt(), HearingRules.FOLLOW_AFTER_ASR_MS)
        assertEquals(n.long("samplesPerMs").toInt(), HearingRules.SAMPLES_PER_MS)
        assertEquals(n.long("spotLagMs").toInt(), HearingRules.SPOT_LAG_MS)
        assertEquals(n.long("spotLeadMs").toInt(), HearingRules.SPOT_LEAD_MS)
        val vad = n.getValue("vad").jsonObject
        assertEquals(vad.getValue("threshold").jsonPrimitive.doubleOrNull!!, HearingRules.VAD.threshold.toDouble(), 1e-6)
        assertEquals(vad.getValue("minSilence").jsonPrimitive.doubleOrNull!!, HearingRules.VAD.minSilence.toDouble(), 1e-6)
        assertEquals(vad.getValue("minSpeech").jsonPrimitive.doubleOrNull!!, HearingRules.VAD.minSpeech.toDouble(), 1e-6)
        assertEquals(vad.long("window").toInt(), HearingRules.VAD.window)
        val f = n.getValue("follow").jsonObject
        val k = HearingRules.FOLLOW
        assertEquals(listOf(f.long("windowMs"), f.long("quietMs"), f.long("nothingMs"), f.long("maxMs"), f.long("voiceClipMs"), f.long("preRollMs"), f.long("wakeWithinMs"), f.long("settleMs"), f.long("completeQuietMs"), f.long("minSpeechMs"), f.long("shortMinMs"), f.long("startPadMs")),
            listOf(k.WINDOW_MS, k.QUIET_MS, k.NOTHING_MS, k.MAX_MS, k.VOICE_CLIP_MS, k.PRE_ROLL_MS, k.WAKE_WITHIN_MS, k.SETTLE_MS, k.COMPLETE_QUIET_MS, k.MIN_SPEECH_MS, k.SHORT_MIN_MS, k.START_PAD_MS).map { it.toLong() })
    }

    @Test fun everyNameListensForTheSamePhrases() {
        for (c in cases("spotPhrases")) assertEquals(c.str("name"), c.strings("phrases"), HearingRules.wakeSpotPhrases(c.str("name")))
    }

    @Test fun everySpotIsAWakeOrNotAsTheJavaScriptSays() {
        for (c in cases("wakeFromSpot")) {
            val got = HearingRules.wakeFromSpot(spot(c.getValue("spot").orNull()?.jsonObject), c.strings("phrases"))
            val want = c.getValue("answer").orNull()?.jsonObject
            if (want == null) { assertNull(c.toString(), got); continue }
            assertEquals(c.toString(), SpotWake(want.str("phrase"), want.long("fromSample"), want.long("phraseFrom"), want.long("phraseTo"), want.long("afterMs").toInt()), got)
        }
    }

    @Test fun everyLabelMapsToItsPhrase() {
        for (c in cases("labels")) assertEquals(c.toString(), c.getValue("answer").orNull()?.jsonPrimitive?.content, HearingRules.phraseOfLabel(c.str("label"), c.strings("phrases")))
    }

    @Test fun everyVoiceHistoryAnswersAsTheJavaScript() {
        assertTrue(cases("histories").size >= 4)
        for (c in cases("histories")) {
            val label = c.str("label")
            val h = HearingRules.VadHistory(c.long("maxSamples"))
            windows(c.getValue("windows").jsonArray).forEach { h.add(it) }
            assertEquals(label, c.long("end"), h.end())
            assertEquals(label, c.long("size").toInt(), h.size())
            for (q in c.getValue("speechIn").jsonArray.map { it.jsonObject }) assertEquals("$label in", q.bool("answer"), h.speechIn(q.long("from"), q.long("to")))
            for (q in c.getValue("speechSince").jsonArray.map { it.jsonObject }) assertEquals("$label since", q.bool("answer"), h.speechSince(q.long("sample")))
            for (q in c.getValue("onset").jsonArray.map { it.jsonObject }) assertEquals("$label onset", q.getValue("answer").orNull()?.jsonPrimitive?.longOrNull, h.speechOnsetSince(q.long("sample")))
            for (q in c.getValue("windowsSince").jsonArray.map { it.jsonObject }) {
                assertEquals("$label windows", q.getValue("answer").jsonArray.map { windowOf(it.jsonObject) }, h.windowsSince(q.long("sample")))
            }
        }
    }

    @Test fun everyFollowDecisionIsTheSame() {
        val all = cases("follow")
        assertTrue(all.size >= 20)
        for (c in all) {
            val h = HearingRules.VadHistory(160_000)
            windows(c.getValue("windows").jsonArray).forEach { h.add(it) }
            val after = c.getValue("afterMs").orNull()?.jsonPrimitive?.intOrNull
            val got = if (after == null) HearingRules.followDecision(h, c.long("fromSample"), c.long("nowSample"))
            else HearingRules.followDecision(h, c.long("fromSample"), c.long("nowSample"), after)
            assertEquals("${c.str("label")} $after", c.str("answer"), got.name.lowercase())
        }
    }

    @Test fun everySpotSpanIsTheSame() {
        for (c in cases("spotSpan")) {
            val times = c.getValue("timestamps").orNull()?.jsonArray?.map { it.orNull()?.jsonPrimitive?.doubleOrNull }
            val want = c.getValue("answer").jsonObject
            assertEquals(c.toString(), HearingRules.SpotSpan(want.long("startSample"), want.long("endSample")), HearingRules.spotSpan(c.long("fed"), times))
        }
    }

    @Test fun everyGoodbyeIsOneOrNot() {
        for (c in cases("stop")) assertEquals(c.toString(), c.bool("answer"), HearingRules.isStopPhrase(c.str("text"), c.str("name")))
    }

    @Test fun everyRequestHasItsWakeWordsStrippedAsTheJavaScriptDoes() {
        assertTrue(cases("strip").size >= 200)
        for (c in cases("strip")) assertEquals(c.toString(), c.str("answer"), HearingRules.stripWake(c.str("text"), c.str("name")))
    }

    @Test fun everyRemnantOfTheNameIsDroppedAsTheJavaScriptDoes() {
        for (c in cases("remnant")) assertEquals(c.toString(), c.str("answer"), HearingRules.dropNameRemnant(c.str("text"), c.str("name")))
    }

    @Test fun everyTextIsLettersOrNot() {
        for (c in cases("hasLetters")) assertEquals(c.toString(), c.bool("answer"), HearingRules.hasLetters(c.str("text")))
    }

    @Test fun everyHallucinationIsOneOrNot() {
        for (c in cases("hallucination")) assertEquals(c.toString(), c.bool("answer"), HearingRules.isHallucination(c.str("text")))
    }
}

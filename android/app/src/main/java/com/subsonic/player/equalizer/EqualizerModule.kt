package com.subsonic.player.equalizer

import android.media.audiofx.DynamicsProcessing
import android.media.audiofx.AudioEffect
import android.os.Build
import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray

/**
 * Native 16-band equalizer backed by [DynamicsProcessing] (API 28+).
 *
 * The web build applies a live cascade of peaking BiquadFilterNodes on the
 * <audio> element. That is impossible here because react-native-track-player
 * creates its ExoPlayer through the compiled kotlinaudio dependency, which
 * exposes no hook for custom AudioProcessors. Instead we attach a multi-band
 * graphic EQ to the player's audio session. The JS layer collapses arbitrary-Q
 * parametric bands (presets / AutoEQ) into per-band gains at fixed ISO center
 * frequencies before calling [setBands].
 *
 * RNTP's local bridge exposes its session; effects are recreated if it changes.
 */
class EqualizerModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private var engine: DynamicsProcessing? = null
    private var bandCount: Int = 0
    private var desiredEnabled: Boolean = false

    // Stereo output mix. DynamicsProcessing needs a fixed channel count up front.
    private val channelCount: Int = 2
    private var sessionId: Int = 0
    private var savedFrequencies = floatArrayOf()
    private var savedGains = floatArrayOf()

    override fun getName(): String = NAME

    @ReactMethod
    fun isSupported(promise: Promise) {
        promise.resolve(Build.VERSION.SDK_INT >= Build.VERSION_CODES.P &&
            runCatching { AudioEffect.queryEffects().any { it.type == AudioEffect.EFFECT_TYPE_DYNAMICS_PROCESSING } }.getOrDefault(false))
    }

    @ReactMethod
    @Synchronized
    fun setAudioSessionId(id: Int) {
        if (id == sessionId) return
        releaseEngine()
        sessionId = id.coerceAtLeast(0)
        applySavedBands()
    }

    @ReactMethod
    @Synchronized
    fun setBands(freqs: ReadableArray, gains: ReadableArray) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val count = minOf(freqs.size(), gains.size())
        if (count <= 0) return
        savedFrequencies = FloatArray(count) { freqs.getDouble(it).toFloat() }
        savedGains = FloatArray(count) { gains.getDouble(it).toFloat() }
        applySavedBands()
    }

    private fun applySavedBands() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P || sessionId <= 0 || savedGains.isEmpty()) return
        val count = savedGains.size
        try {
            val eng = ensureEngine(count) ?: return
            for (ch in 0 until eng.channelCount) {
                val preEq = eng.getPreEqByChannelIndex(ch)
                preEq.isEnabled = true
                var lastCutoff = 0f
                for (b in 0 until count) {
                    val band = preEq.getBand(b)
                    band.isEnabled = true
                    // Cutoff frequencies must be strictly increasing crossover points.
                    var cutoff = if (b + 1 < count) kotlin.math.sqrt(savedFrequencies[b] * savedFrequencies[b + 1]) else savedFrequencies[b]
                    if (cutoff <= lastCutoff) cutoff = lastCutoff + 1f
                    lastCutoff = cutoff
                    band.cutoffFrequency = cutoff
                    band.gain = savedGains[b]
                    preEq.setBand(b, band)
                }
                eng.setPreEqByChannelIndex(ch, preEq)
            }
            eng.setEnabled(desiredEnabled)
        } catch (t: Throwable) {
            Log.w(TAG, "setBands failed", t)
            releaseEngine()
        }
    }

    @ReactMethod
    @Synchronized
    fun setEnabled(enabled: Boolean) {
        desiredEnabled = enabled
        val eng = engine ?: return
        try {
            eng.setEnabled(enabled)
        } catch (t: Throwable) {
            Log.w(TAG, "setEnabled failed", t)
            releaseEngine()
        }
    }

    @ReactMethod
    @Synchronized
    fun release() {
        releaseEngine()
    }

    /**
     * Returns a DynamicsProcessing engine configured for [count] pre-EQ bands,
     * rebuilding it if the band count changed or it was never created.
     */
    private fun ensureEngine(count: Int): DynamicsProcessing? {
        val existing = engine
        if (existing != null && bandCount == count) return existing
        releaseEngine()

        return try {
            val config = DynamicsProcessing.Config.Builder(
                DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                channelCount,
                /* preEqInUse = */ true, /* preEqBandCount = */ count,
                /* mbcInUse = */ false, /* mbcBandCount = */ 0,
                /* postEqInUse = */ false, /* postEqBandCount = */ 0,
                /* limiterInUse = */ false
            ).build()
            val eng = DynamicsProcessing(0, sessionId, config)
            engine = eng
            bandCount = count
            eng
        } catch (t: Throwable) {
            Log.w(TAG, "Could not create DynamicsProcessing", t)
            engine = null
            bandCount = 0
            null
        }
    }

    private fun releaseEngine() {
        try {
            engine?.release()
        } catch (t: Throwable) {
            Log.w(TAG, "release failed", t)
        }
        engine = null
        bandCount = 0
    }

    override fun invalidate() {
        releaseEngine()
        super.invalidate()
    }

    companion object {
        const val NAME = "EqualizerModule"
        private const val TAG = "EqualizerModule"
    }
}

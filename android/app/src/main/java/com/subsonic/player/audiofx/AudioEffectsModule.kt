package com.subsonic.player.audiofx

import android.media.audiofx.BassBoost
import android.media.audiofx.LoudnessEnhancer
import android.media.audiofx.Virtualizer
import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Native audio-effects bridge for bass boost, virtualizer (envolvente) and
 * volume normalization (via [LoudnessEnhancer] make-up gain).
 *
 * This is intentionally kept separate from [com.subsonic.player.equalizer.EqualizerModule]
 * (Single Responsibility): that module owns the 16-band graphic EQ backed by
 * DynamicsProcessing; this one owns the standalone `android.media.audiofx`
 * effects. Both attach to the same global output mix (audio session 0) because
 * react-native-track-player's ExoPlayer session id is not reachable from JS.
 *
 * Every effect is created lazily and each native call is wrapped so that a
 * device that refuses session-0 effects degrades silently to a no-op instead of
 * crashing playback. Strengths arrive normalized (0..1) and gains in decibels;
 * the Android APIs expect 0..1000 and millibels respectively.
 */
class AudioEffectsModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    private var bassBoost: BassBoost? = null
    private var virtualizer: Virtualizer? = null
    private var loudness: LoudnessEnhancer? = null

    // 0 = global output mix. Same rationale as EqualizerModule.
    private val sessionId: Int = 0
    // Low priority: the user's system effects should win over ours.
    private val priority: Int = 0

    override fun getName(): String = NAME

    @ReactMethod
    fun isSupported(promise: Promise) {
        // BassBoost/Virtualizer/LoudnessEnhancer exist since API 19; attaching to
        // session 0 may still fail per-device, which we handle at call time.
        promise.resolve(true)
    }

    /** @param strength 0..1 (<= 0 disables the effect). */
    @ReactMethod
    @Synchronized
    fun setBassBoost(strength: Double) {
        try {
            val on = strength > 0.0
            val fx = bassBoost ?: BassBoost(priority, sessionId).also { bassBoost = it }
            if (on && fx.strengthSupported) {
                fx.setStrength(toMilli(strength))
            }
            fx.setEnabled(on)
        } catch (t: Throwable) {
            Log.w(TAG, "setBassBoost failed", t)
            releaseBassBoost()
        }
    }

    /** @param strength 0..1 (<= 0 disables the effect). */
    @ReactMethod
    @Synchronized
    fun setVirtualizer(strength: Double) {
        try {
            val on = strength > 0.0
            val fx = virtualizer ?: Virtualizer(priority, sessionId).also { virtualizer = it }
            if (on && fx.strengthSupported) {
                fx.setStrength(toMilli(strength))
            }
            fx.setEnabled(on)
        } catch (t: Throwable) {
            Log.w(TAG, "setVirtualizer failed", t)
            releaseVirtualizer()
        }
    }

    /**
     * Make-up gain applied by the loudness enhancer to normalize track volume.
     * @param gainDb target gain in decibels (<= 0 disables; the enhancer only
     * boosts, so attenuation is not representable — see the JS layer's notes).
     */
    @ReactMethod
    @Synchronized
    fun setLoudnessGain(gainDb: Double) {
        try {
            val on = gainDb > 0.0
            val fx = loudness ?: LoudnessEnhancer(sessionId).also { loudness = it }
            // targetGain is expressed in millibels (1 dB = 100 mB).
            fx.setTargetGain(if (on) (gainDb * 100.0).toInt() else 0)
            fx.setEnabled(on)
        } catch (t: Throwable) {
            Log.w(TAG, "setLoudnessGain failed", t)
            releaseLoudness()
        }
    }

    @ReactMethod
    @Synchronized
    fun release() {
        releaseBassBoost()
        releaseVirtualizer()
        releaseLoudness()
    }

    // Android effect strength is a short in [0, 1000].
    private fun toMilli(strength: Double): Short =
        (strength.coerceIn(0.0, 1.0) * 1000.0).toInt().toShort()

    private fun releaseBassBoost() {
        try {
            bassBoost?.release()
        } catch (t: Throwable) {
            Log.w(TAG, "bassBoost release failed", t)
        }
        bassBoost = null
    }

    private fun releaseVirtualizer() {
        try {
            virtualizer?.release()
        } catch (t: Throwable) {
            Log.w(TAG, "virtualizer release failed", t)
        }
        virtualizer = null
    }

    private fun releaseLoudness() {
        try {
            loudness?.release()
        } catch (t: Throwable) {
            Log.w(TAG, "loudness release failed", t)
        }
        loudness = null
    }

    override fun invalidate() {
        release()
        super.invalidate()
    }

    companion object {
        const val NAME = "AudioEffectsModule"
        private const val TAG = "AudioEffectsModule"
    }
}

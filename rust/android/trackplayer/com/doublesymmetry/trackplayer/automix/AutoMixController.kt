package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.google.android.exoplayer2.ExoPlayer
import com.google.android.exoplayer2.MediaItem
import com.google.android.exoplayer2.Player
import com.google.android.exoplayer2.Timeline
import java.util.concurrent.ScheduledThreadPoolExecutor
import kotlin.math.abs

/** Lives in MusicService. ExoPlayer retains queue, MediaSession, notification and focus. */
class AutoMixController(
    private val context: Context,
    private val exo: ExoPlayer,
    private val setTransportVolume: (Float) -> Unit,
) {
    private data class PairKey(val current: Any, val next: Any)
    private class ReturnToTransport {
        var seekPosition = 0L
        var lead = RETURN_INITIAL_LEAD_MS
        var seekCount = 0
        var holdCount = 0
        var holdBias = RETURN_INITIAL_HOLD_BIAS_MS
        var readyAt = 0L
        var driftSum = 0L
        var driftCount = 0
        var fadeFrame: Long? = null

        fun resetClock() {
            readyAt = 0
            driftSum = 0
            driftCount = 0
        }
    }
    private val preferences = context.getSharedPreferences("automix", Context.MODE_PRIVATE)
    private val pitch = PlaybackPitch(context)
    private val sound = SoundEnhancement(context, pitch).also { it.attach(exo) }
    private val main = Handler(Looper.getMainLooper())
    private val worker = ScheduledThreadPoolExecutor(1).apply {
        removeOnCancelPolicy = true
        executeExistingDelayedTasksAfterShutdownPolicy = false
    }
    private val window = Timeline.Window()
    private val tick = Runnable { update() }
    private var generation = 0L
    private var pending = false
    private var preparations = 0
    private var failedPair: PairKey? = null
    private var output: AutoMixOutput? = null
    private var pair: PairKey? = null
    private var audible = false
    private var startedAt = 0L
    private var fadeInAt = 0L
    private var lastHead = 0L
    private var lastHeadAt = 0L
    private var underruns = 0
    private var returning: ReturnToTransport? = null
    private var volume = exo.volume
    private var enabled = RustAutoMix.offlineAvailable && preferences.getBoolean("enabled", false)
    private var fade = preferences.getInt("fade", 6)
    private var personality = preferences.getInt("personality", ADAPTIVE)
        .takeIf { it in 0..FORCED_DJ } ?: ADAPTIVE
    private var requestedLead = 720L
    private var closed = false
    private var lastStrategy = -1L
    private var lastReason = -1L
    private var lastStretchRatio = 1.0

    private val stemRoute: (LiveStemPlayback.Draft) -> Any? = ::stemWindow

    private val stemTransitions = object : Player.Listener {
        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
            if (LiveStemPlayback.route === stemRoute) {
                LiveStemPlayback.onWindowChanged(key(exo.currentMediaItemIndex), reason == Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT)
            }
        }
    }

    init {
        if (sound.liveStemsInstalled) {
            LiveStemPlayback.route = stemRoute
            LiveStemPlayback.onWindowChanged(key(exo.currentMediaItemIndex), false)
            exo.addListener(stemTransitions)
        }
        schedule()
    }

    private fun stemWindow(draft: LiveStemPlayback.Draft): Any? {
        val path = exo.currentMediaItem?.localConfiguration?.uri?.localStemPath() ?: return null
        return if (draft.matches(path)) key(exo.currentMediaItemIndex) else null
    }

    fun soundConfiguration() = sound.configuration(audible)

    fun pitchStatus(key: String) = pitch.status(key)

    fun setPitch(key: String, semitones: Int): Bundle {
        pitch.set(key, semitones)
        if (semitones != 0 && (exo.currentMediaItem.pitchKey() == key || nextPitchKey() == key)) {
            beforeTransportChange()
        }
        return pitch.status(key)
    }

    private fun nextPitchKey(): String? = exo.nextMediaItemIndex.takeIf { it in 0 until exo.mediaItemCount }
        ?.let { exo.getMediaItemAt(it).pitchKey() }

    fun compareSound(position: Int) = sound.compare(position)

    fun configureSound(enabled: Boolean, spatial: Int, hrtf: Int, original: Boolean) {
        sound.configure(enabled, spatial, hrtf, original)
    }

    fun configuration() = Bundle().apply {
        putBoolean("available", RustAutoMix.offlineAvailable)
        putBoolean("enabled", enabled)
        putInt("fadeSeconds", fade)
        putInt("personality", personality)
        putBoolean("usingRust", audible)
        putInt("outputSessionId", output?.track?.audioSessionId ?: 0)
        putDouble("lastStrategy", lastStrategy.toDouble())
        putDouble("lastStretchRatio", lastStretchRatio)
        putString("lastReason", when (lastReason) {
            1L -> "no_analysis"
            2L -> "bpm_drift_excessive"
            3L -> "downbeat_starvation"
            4L -> "low_confidence"
            5L -> "no_window_fit"
            6L -> "crossfade_unavailable"
            7L -> "processing_failed"
            else -> null
        })
    }

    fun configure(enabled: Boolean, fade: Int, personality: Int) {
        if (!RustAutoMix.offlineAvailable) return
        if (this.enabled == enabled && this.fade == fade && this.personality == personality) return
        this.enabled = enabled
        this.fade = fade.coerceIn(0, 12)
        this.personality = personality.takeIf { it in 0..FORCED_DJ } ?: ADAPTIVE
        preferences.edit().putBoolean("enabled", enabled).putInt("fade", this.fade)
            .putInt("personality", this.personality).apply()
        if (returning == null || exo.isPlaying || !exo.playWhenReady) beforeTransportChange()
        schedule()
    }

    fun positionMs(): Long? {
        val current = output ?: return null
        if (!audible) return null
        val transition = current.transition
        return if (transition != null && returning != null) current.incomingMs(transition) else current.outgoingMs
    }

    fun getVolume(): Float = if (output != null) volume else exo.volume

    fun setVolume(value: Float) {
        volume = value.coerceIn(0f, 1f)
        val current = output
        if (audible && current != null) {
            val fadeFrame = returning?.fadeFrame
            if (fadeFrame == null) current.track.setVolume(volume)
            else applyReturnGain(current, fadeFrame, current.headFrames)
        } else {
            setTransportVolume(volume)
        }
    }

    /** Manual seek/skip/reorder invalidates by queue entry, even for repeated track IDs. */
    fun beforeTransportChange() {
        failedPair = null
        restore()
    }

    fun pauseOutput() {
        lastHeadAt = 0
        sound.releaseTransport()
        output?.let { current ->
            returning?.let { holdOnDeck(current, it) }
            runCatching { current.track.pause() }
        }
    }

    fun close() {
        closed = true
        if (LiveStemPlayback.route === stemRoute) {
            LiveStemPlayback.onWindowChanged(null, false)
            LiveStemPlayback.route = null
        }
        if (sound.liveStemsInstalled) exo.removeListener(stemTransitions)
        main.removeCallbacks(tick)
        restore()
        if (preparations == 0) worker.shutdown()
    }

    private fun key(index: Int): Any? {
        val timeline = exo.currentTimeline
        return if (index in 0 until timeline.windowCount) timeline.getWindow(index, window).uid else null
    }

    private fun schedule(delay: Long = 0) {
        main.removeCallbacks(tick)
        if (!closed && RustAutoMix.offlineAvailable && (output != null || (enabled && (fade > 0 || personality == FORCED_DJ)))) {
            main.postDelayed(tick, delay)
        }
    }

    private fun update() {
        try {
            val current = output
            if (current != null) updateOutput(current) else maybePrepare()
        } catch (error: Exception) {
            failedPair = pair
            restore()
            Log.w("AutoMix", "Se conserva la salida de TrackPlayer", error)
        }
        schedule(if (output != null || pending) 15 else 150)
    }

    private fun maybePrepare() {
        if (pending || !exo.isPlaying || exo.playbackParameters.speed != 1f ||
            exo.playbackParameters.pitch != 1f || exo.skipSilenceEnabled) return
        val currentIndex = exo.currentMediaItemIndex
        val nextIndex = exo.nextMediaItemIndex
        if (pitch.value(exo.currentMediaItem.pitchKey()) != 0 || pitch.value(nextPitchKey()) != 0) return
        val from = key(currentIndex) ?: return
        val to = key(nextIndex) ?: return
        if (from == to) return // Repeat-one stays with the default renderer.
        val candidate = PairKey(from, to)
        if (failedPair == candidate) return
        val current = exo.getMediaItemAt(currentIndex).localConfiguration?.uri ?: return
        val next = exo.getMediaItemAt(nextIndex).localConfiguration?.uri ?: return
        if (!RustAutoMix.local(current) || !RustAutoMix.local(next)) return
        val position = exo.currentPosition + requestedLead
        if (exo.duration > 0 && position + 200 >= exo.duration) return
        val request = ++generation
        val fadeSeconds = fade
        val mode = personality
        val audioSession = exo.audioSessionId
        pending = true
        preparations++
        pair = candidate
        worker.execute {
            val result = runCatching {
                AutoMixOutput.prepare(context, worker, current, next, position, fadeSeconds, mode, audioSession, sound,
                    from, to, sound.liveStemsInstalled)
            }
            main.post {
                preparations--
                if (request != generation || closed) {
                    result.getOrNull()?.close()
                    if (closed && preparations == 0) worker.shutdown()
                } else {
                    pending = false
                    if (result.isFailure) {
                        failedPair = candidate
                        Log.i("AutoMix", "Archivos no disponibles para la mezcla")
                    } else if (key(exo.currentMediaItemIndex) != from || key(exo.nextMediaItemIndex) != to) {
                        result.getOrThrow().close()
                    } else if (exo.currentPosition > position + START_TOLERANCE_MS) {
                        if (requestedLead == 4000L) failedPair = candidate
                        requestedLead = (requestedLead * 2).coerceAtMost(4000)
                        result.getOrThrow().close()
                    } else {
                        volume = exo.volume
                        val prepared = result.getOrThrow()
                        output = prepared
                        if (sound.liveStemsInstalled) LiveStemPlayback.stageIncoming(to, prepared.incomingDraft)
                    }
                    schedule()
                }
            }
        }
    }

    private fun updateOutput(current: AutoMixOutput) {
        val expected = pair ?: return restore()
        val playingKey = key(exo.currentMediaItemIndex)
        val transition = current.transition
        if (current.failed || current.drained || (playingKey != expected.current && playingKey != expected.next) ||
            (playingKey == expected.current && key(exo.nextMediaItemIndex) != expected.next)) {
            failedPair = expected
            return restore()
        }

        // TrackPlayer may buffer the next item while the already-audible deck has both tracks.
        val mayPlay = if (audible) {
            exo.playWhenReady && exo.playbackSuppressionReason == Player.PLAYBACK_SUPPRESSION_REASON_NONE
        } else {
            exo.isPlaying
        }
        if (!mayPlay) {
            pauseOutput()
            return
        }

        val now = SystemClock.elapsedRealtime()
        if (startedAt == 0L) {
            if (playingKey != expected.current) return restore()
            val delta = exo.currentPosition - current.startMs
            if (delta < -12) return
            if (delta > START_TOLERANCE_MS) return restore()
            startedAt = now
        }
        if (current.track.playState != android.media.AudioTrack.PLAYSTATE_PLAYING) {
            current.track.play()
            underruns = current.track.underrunCount
        }
        val head = current.headFrames
        if (!audible && head > 0) {
            if (playingKey != expected.current || abs(exo.currentPosition - current.outgoingMs) > 200) {
                failedPair = expected
                return restore()
            }
            audible = true
            fadeInAt = now
            underruns = current.track.underrunCount
            Log.i("AutoMix", "PCM activo, posición=${current.outgoingMs}, sesión=${current.track.audioSessionId}")
        }
        if (!audible) {
            if (now - startedAt > 600) {
                failedPair = expected
                restore()
            }
            return
        }
        if (head != lastHead || lastHeadAt == 0L) {
            lastHead = head
            lastHeadAt = now
        }
        if (now - lastHeadAt > 180 || (!current.ended && current.track.underrunCount > underruns)) {
            failedPair = expected
            Log.i("AutoMix", "La salida PCM perdió su búfer")
            return restore()
        }
        if (returning == null) {
            val gain = ((now - fadeInAt + 8) / 30f).coerceIn(0f, 1f)
            current.track.setVolume(volume * gain)
            setTransportVolume(volume * (1f - gain))
        }

        if (transition == null || head < current.handoffFrame(transition)) return
        val transfer = returning
        if (transfer == null) {
            val nextIndex = if (playingKey == expected.next) exo.currentMediaItemIndex else exo.nextMediaItemIndex
            if (key(nextIndex) != expected.next) return restore()
            lastStrategy = transition.strategy
            lastReason = transition.reason
            lastStretchRatio = transition.stretchRatio
            val state = ReturnToTransport()
            returning = state
            current.track.setVolume(volume)
            setTransportVolume(0f)
            val position = current.incomingMs(transition, current.presentedFrames(head))
            val transport = exo.currentPosition
            if (playingKey == expected.next && exo.isPlaying &&
                abs(transport - sound.transportDelayMs - position) <= RETURN_TOLERANCE_MS) {
                state.seekPosition = transport
            } else {
                seekTransport(state, nextIndex, position, current.remainingMs(head))
            }
            Log.i("AutoMix", "Promoción estrategia=${transition.strategy}, motivo=${transition.reason}, velocidad=${transition.stretchRatio}, posición=$position")
            return
        }
        updateReturn(current, transition, transfer, playingKey == expected.next, head, now)
    }

    private fun seekTransport(state: ReturnToTransport, index: Int, position: Long, remaining: Long) {
        // Exo decodes and primes its sink while the already-playing deck owns B.
        val lead = minOf(state.lead, (remaining - RETURN_FADE_MS).coerceAtLeast(0))
        state.seekPosition = (position + lead).coerceAtLeast(0)
        state.seekCount++
        state.resetClock()
        exo.seekTo(index, state.seekPosition)
    }

    private fun updateReturn(current: AutoMixOutput, transition: AutoMixTransition, state: ReturnToTransport,
                             onIncoming: Boolean, head: Long, now: Long) {
        val remaining = current.remainingMs(head)
        val position = current.incomingMs(transition, current.presentedFrames(head))
        val transport = exo.currentPosition
        if (!onIncoming || sound.transportHeld || !exo.isPlaying || transport < state.seekPosition + RETURN_CLOCK_MS) {
            holdOnDeck(current, state)
            return
        }
        if (state.fadeFrame == null) {
            state.driftSum += transport - sound.transportDelayMs - position
            state.driftCount++
            val drift = state.driftSum / state.driftCount
            if (state.readyAt == 0L) state.readyAt = now
            if (remaining > RETURN_FADE_MS * 2) {
                if (now - state.readyAt < RETURN_CLOCK_MS) return
                if (abs(drift) > RETURN_TOLERANCE_MS) {
                    if (remaining > RETURN_RETRY_TAIL_MS && alignTransport(state, drift, position, remaining)) return
                    if (abs(drift) > RETURN_LAST_TOLERANCE_MS) {
                        state.resetClock()
                        return
                    }
                }
            }
            state.fadeFrame = head
            Log.i("AutoMix", "Retorno a TrackPlayer: diferencia=${drift}ms, intentos=${state.seekCount}")
        }
        if (applyReturnGain(current, checkNotNull(state.fadeFrame), head)) restore()
    }

    private fun alignTransport(state: ReturnToTransport, drift: Long, position: Long, remaining: Long): Boolean {
        val hold = (drift - state.holdBias).coerceIn(RETURN_MIN_HOLD_MS, remaining)
        if (drift > RETURN_MIN_AHEAD_MS && state.holdCount < RETURN_MAX_HOLDS && sound.holdTransport(hold)) {
            state.holdCount++
            state.resetClock()
            Log.d("AutoMix", "Alineación de TrackPlayer: diferencia=${drift}ms, espera=${hold}ms")
            return true
        }
        if (drift < -RETURN_LAST_TOLERANCE_MS && state.seekCount < RETURN_MAX_SEEKS) {
            // Restarting a prefilled sink also takes time. Learn that cost if the hold overshoots.
            if (state.holdCount > 0) state.holdBias = (state.holdBias - drift).coerceAtMost(80L)
            state.lead = (state.lead - drift + RETURN_INITIAL_LEAD_MS / 2).coerceAtMost(RETURN_MAX_LEAD_MS)
            Log.d("AutoMix", "Alineación de TrackPlayer: adelanto=${state.lead}ms")
            seekTransport(state, exo.currentMediaItemIndex, position, remaining)
            return true
        }
        return false
    }

    private fun holdOnDeck(current: AutoMixOutput, state: ReturnToTransport) {
        state.resetClock()
        if (state.fadeFrame == null) return
        state.fadeFrame = null
        current.track.setVolume(volume)
        setTransportVolume(0f)
    }

    private fun applyReturnGain(current: AutoMixOutput, fadeFrame: Long, head: Long): Boolean {
        val fadeMs = AutoMixOutput.millis(head - fadeFrame)
        val gain = (fadeMs.toFloat() / RETURN_FADE_MS).coerceIn(0f, 1f)
        setTransportVolume(volume * gain)
        current.track.setVolume(volume * (1f - gain))
        return gain == 1f
    }

    private fun restore() {
        ++generation
        pending = false
        pair = null
        val current = output
        output = null
        sound.releaseTransport()
        if (LiveStemPlayback.route === stemRoute) LiveStemPlayback.clearIncoming()
        if (current != null) {
            if (audible) setTransportVolume(volume)
            current.close()
            if (audible) Log.i("AutoMix", "Salida devuelta a TrackPlayer")
        }
        audible = false
        startedAt = 0
        fadeInAt = 0
        lastHead = 0
        lastHeadAt = 0
        returning = null
    }

    companion object {
        private const val ADAPTIVE = 2
        private const val FORCED_DJ = 3
        private const val START_TOLERANCE_MS = 120L
        private const val RETURN_INITIAL_LEAD_MS = 120L
        private const val RETURN_TOLERANCE_MS = 12L
        private const val RETURN_LAST_TOLERANCE_MS = 30L
        private const val RETURN_CLOCK_MS = 30L
        private const val RETURN_FADE_MS = 45L
        private const val RETURN_RETRY_TAIL_MS = 300L
        private const val RETURN_MAX_LEAD_MS = 300L
        private const val RETURN_INITIAL_HOLD_BIAS_MS = 20L
        private const val RETURN_MIN_AHEAD_MS = 20L
        private const val RETURN_MIN_HOLD_MS = 48L
        private const val RETURN_MAX_HOLDS = 6
        private const val RETURN_MAX_SEEKS = 3
    }
}

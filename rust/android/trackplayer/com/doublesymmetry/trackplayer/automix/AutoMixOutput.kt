package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTimestamp
import android.media.AudioTrack
import android.net.Uri
import java.nio.ByteBuffer
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

internal data class AutoMixTransition(val start: Long, val handoff: Long, val incomingMs: Long,
                                      val strategy: Long, val reason: Long, val stretchRatio: Double)

internal class AutoMixStemDeck(val window: Any, uri: Uri, private val incoming: Boolean) {
    private val path = uri.localStemPath()
    private val original = path?.let(LiveStemPlayback::originalPath)
    val analysisPath = original?.takeUnless { it == path }
    val draft = original?.takeIf { incoming }?.let { originalPath ->
        runCatching { LiveStemPlayback.preparedDraft?.invoke(originalPath, path != originalPath) }.getOrNull()
    }
    private var applied = draft

    fun initialSettings() = draft?.let(::settings)

    private fun settings(draft: LiveStemPlayback.Draft) =
        (draft.gains + draft.muted + (if (path == draft.approved) 1 else 0)).toIntArray()

    fun update(handle: Long) {
        val media = path ?: return
        // ExoPlayer can change windows while the hardware still has overlap queued.
        val live = LiveStemPlayback.forWindow(window, media)
        if (live === applied) return
        if (live == null && !LiveStemPlayback.isCurrentWindow(window)) return
        RustAutoMix.setDeckStems(handle, incoming, live?.directory, live?.original, live?.let(::settings))
        applied = live
    }
}

internal class AutoMixOutput private constructor(
    private val worker: ScheduledExecutorService,
    val track: AudioTrack,
    private val handle: Long,
    val startMs: Long,
    private val sound: SoundPcm,
    private val outgoingStems: AutoMixStemDeck?,
    private val incomingStems: AutoMixStemDeck?,
) {
    val incomingDraft get() = incomingStems?.draft
    private val pcm = ByteBuffer.allocateDirect(BLOCK_BYTES).apply { limit(0) }
    private val timestamp = AudioTimestamp()
    private var writtenBytes = 0L
    private var latencyFrames = 0
    private var tailQueued = false
    @Volatile var transition: AutoMixTransition? = null
        private set
    @Volatile var ended = false
        private set
    @Volatile var failed = false
        private set
    @Volatile private var closed = false

    val headFrames: Long get() = Integer.toUnsignedLong(track.playbackHeadPosition)
    val drained: Boolean get() = ended && headFrames >= writtenBytes / FRAME_BYTES
    val outgoingMs: Long get() = startMs + millis((headFrames - latencyFrames).coerceAtLeast(0))

    fun presentedFrames(head: Long): Long {
        if (!track.getTimestamp(timestamp)) return head
        val elapsed = System.nanoTime() - timestamp.nanoTime
        if (elapsed !in 0..100_000_000L) return head
        val frames = timestamp.framePosition + elapsed * RATE / 1_000_000_000L
        return frames.takeIf { kotlin.math.abs(it - head) < RATE / 10 } ?: head
    }

    fun handoffFrame(transition: AutoMixTransition): Long = transition.handoff + latencyFrames

    fun remainingMs(head: Long): Long =
        if (ended) millis((writtenBytes / FRAME_BYTES - head).coerceAtLeast(0)) else Long.MAX_VALUE

    fun incomingMs(transition: AutoMixTransition, head: Long = headFrames): Long =
        transition.incomingMs + millis((head - handoffFrame(transition)).coerceAtLeast(0))

    private fun pump() {
        try {
            writeAvailable()
        } catch (error: Exception) {
            failed = true
            android.util.Log.w("AutoMix", "Fallo en la salida PCM", error)
        }
        if (!closed && !ended && !failed) worker.schedule(::pump, 5, TimeUnit.MILLISECONDS)
    }

    private fun writeAvailable() {
        if (closed || ended) return
        repeat(8) {
            if (!pcm.hasRemaining()) {
                if (tailQueued) {
                    ended = true
                    return
                }
                pcm.clear()
                outgoingStems?.update(handle)
                incomingStems?.update(handle)
                val bytes = RustAutoMix.render(handle, pcm)
                require(bytes >= 0)
                if (bytes == 0) {
                    tailQueued = true
                    pcm.limit(sound.drain(pcm, RATE, 2))
                    if (!pcm.hasRemaining()) {
                        ended = true
                        return
                    }
                } else {
                    pcm.limit(bytes)
                    val delayed = sound.apply(pcm, pcm, bytes, RATE, 2)
                    if (writtenBytes == 0L && delayed) latencyFrames = SoundPcm.LATENCY_FRAMES
                    RustAutoMix.takeTransition(handle)?.let {
                        transition = AutoMixTransition(it[0], it[1], it[2], it[3], it[4], it[5] / 1_000_000.0)
                    }
                }
            }
            val count = track.write(pcm, pcm.remaining(), AudioTrack.WRITE_NON_BLOCKING)
            check(count >= 0) { "AudioTrack write: $count" }
            writtenBytes += count
            if (pcm.hasRemaining()) return
        }
    }

    fun close() {
        if (closed) return
        closed = true
        runCatching { track.setVolume(0f); track.pause() }
        worker.execute {
            sound.close()
            track.release()
            RustAutoMix.destroy(handle)
        }
    }

    companion object {
        private const val RATE = 48_000
        private const val BLOCK_BYTES = 4096
        private const val FRAME_BYTES = 4
        fun millis(frames: Long) = frames * 1000 / RATE

        /** Runs off the player looper. A and B must both be ready before we allocate the sink. */
        fun prepare(context: Context, worker: ScheduledExecutorService,
                    current: Uri, next: Uri, startMs: Long, fade: Int, personality: Int,
                    session: Int, settings: SoundEnhancement, currentWindow: Any, nextWindow: Any,
                    liveStems: Boolean): AutoMixOutput {
            val outgoing = if (liveStems) AutoMixStemDeck(currentWindow, current, incoming = false) else null
            val incoming = if (liveStems) AutoMixStemDeck(nextWindow, next, incoming = true) else null
            val handle = RustAutoMix.withLocalPath(context, current) { currentPath ->
                RustAutoMix.withLocalPath(context, next) { nextPath ->
                    RustAutoMix.create(currentPath, nextPath, RustAutoMix.database(context), startMs, fade, personality,
                        outgoing?.analysisPath, incoming?.analysisPath, incoming?.draft?.directory, incoming?.initialSettings())
                }
            }
            require(handle != 0L)
            var track: AudioTrack? = null
            val sound = SoundPcm(settings, dualDeck = true)
            try {
                val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
                val format = AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).setSampleRate(RATE).build()
                val minimum = AudioTrack.getMinBufferSize(RATE, format.channelMask, format.encoding)
                check(minimum > 0)
                val buffer = maxOf(minimum * 2, BLOCK_BYTES * 4)
                val builder = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
                    .setBufferSizeInBytes(buffer).setTransferMode(AudioTrack.MODE_STREAM)
                if (session > 0) builder.setSessionId(session)
                val outputTrack = builder.build()
                track = outputTrack
                check(outputTrack.state == AudioTrack.STATE_INITIALIZED)
                outputTrack.setVolume(0f)
                val output = AutoMixOutput(worker, outputTrack, handle, startMs, sound, outgoing, incoming)
                // Pre-fill the hardware buffer. ExoPlayer remains audible until the head advances.
                output.writeAvailable()
                check(output.writtenBytes > 0)
                worker.schedule(output::pump, 5, TimeUnit.MILLISECONDS)
                return output
            } catch (error: Exception) {
                sound.close()
                track?.release()
                RustAutoMix.destroy(handle)
                throw error
            }
        }
    }
}

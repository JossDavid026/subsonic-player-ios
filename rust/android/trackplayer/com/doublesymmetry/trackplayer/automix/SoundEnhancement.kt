package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.os.Bundle
import android.util.Log
import com.google.android.exoplayer2.C
import com.google.android.exoplayer2.ExoPlayer
import com.google.android.exoplayer2.MediaItem
import com.google.android.exoplayer2.Player
import com.google.android.exoplayer2.audio.AudioProcessor
import com.google.android.exoplayer2.audio.AudioSink
import com.google.android.exoplayer2.audio.BaseAudioProcessor
import com.google.android.exoplayer2.audio.DefaultAudioSink
import com.google.android.exoplayer2.audio.ForwardingAudioSink
import com.google.android.exoplayer2.audio.MediaCodecAudioRenderer
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicInteger

/** MusicService owns the settings; each output owns its PCM history and JNI handle. */
internal class SoundEnhancement(context: Context, private val pitch: PlaybackPitch? = null) {
    private val preferences = context.getSharedPreferences("sound-enhancement", Context.MODE_PRIVATE)
    val hrtfAvailable = runCatching { RustAutoMix.enhancementHrtfAvailable() }.getOrDefault(false)
    @Volatile private var flags = encode(
        preferences.getBoolean("enabled", false),
        preferences.getInt("spatial", 0),
        preferences.getInt("hrtf", 0),
        false,
    )
    @Volatile private var failedFlags: Int? = null
    private val exoTrack = AtomicInteger()
    private val exoBlocks = AtomicInteger()
    private val deckBlocks = AtomicInteger()
    private val exoMatch = AtomicInteger()
    private val deckMatch = AtomicInteger()
    @Volatile var transportDelayMs = 0L
        internal set
    private var transportSink: TransportAudioSink? = null
    val transportHeld: Boolean get() = transportSink?.held == true
    private var installed = false
    var liveStemsInstalled = false
        private set

    fun attach(player: ExoPlayer) {
        if (!RustAutoMix.available) return
        installed = runCatching {
            // KotlinAudio v2.1.0 owns construction of ExoPlayer 2.19.0.
            // Insert once, before prepare, while retaining its built-in processors.
            val renderer = (0 until player.rendererCount)
                .map(player::getRenderer).filterIsInstance<MediaCodecAudioRenderer>().single()
            val rendererSink = MediaCodecAudioRenderer::class.java.getDeclaredField("audioSink")
                .apply { isAccessible = true }
            val sink = rendererSink.get(renderer) as DefaultAudioSink
            val chainField = DefaultAudioSink::class.java.getDeclaredField("audioProcessorChain")
                .apply { isAccessible = true }
            val previous = chainField.get(sink) as com.google.android.exoplayer2.audio.AudioProcessorChain
            val transport = TransportAudioSink(sink)
            val pitchSink = pitch?.let {
                runCatching { it.attach(transport, player) }
                    .onFailure { error -> Log.w(TAG, "Control de tono no disponible", error) }.getOrNull()
            }
            val downstream = pitchSink ?: transport
            val sound = arrayOf<AudioProcessor>(EnhancementAudioProcessor(this)) + previous.audioProcessors
            val processors = if (pitchSink != null) arrayOf<AudioProcessor>(pitch!!.processor) + sound else sound
            chainField.set(sink, object : com.google.android.exoplayer2.audio.AudioProcessorChain by previous {
                override fun getAudioProcessors(): Array<AudioProcessor> = processors
            })
            rendererSink.set(renderer, downstream)
            transportSink = transport
            if (LiveStemSink.available()) {
                liveStemsInstalled = runCatching {
                    rendererSink.set(renderer, LiveStemSink(downstream, PlaybackPeriodPaths(player)))
                }.onFailure { Log.w(TAG, "Stems en vivo no disponibles", it) }.isSuccess
            }
            player.addListener(object : Player.Listener {
                override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                    exoTrack.incrementAndGet()
                    exoMatch.set(0)
                }
            })
        }.onFailure { Log.w(TAG, "La salida de TrackPlayer sigue por su ruta original", it) }.isSuccess
    }

    fun holdTransport(milliseconds: Long): Boolean {
        val sink = transportSink ?: return false
        sink.hold(milliseconds)
        return true
    }

    fun releaseTransport() {
        transportSink?.hold(0)
    }

    fun configure(enabled: Boolean, spatial: Int, hrtf: Int, original: Boolean) {
        val next = encode(enabled, spatial, hrtf, original)
        if ((next and RENDER_FLAGS) != (flags and RENDER_FLAGS)) {
            failedFlags = null
            exoMatch.set(0)
            deckMatch.set(0)
        }
        val keepMatched = !original && next and ENABLED_FLAGS != 0
        flags = next or (if (keepMatched) flags and MATCHED else 0)
        preferences.edit().putBoolean("enabled", next and 1 != 0)
            .putInt("spatial", (next shr 1) and 3)
            .putInt("hrtf", (next shr 3) and 3).apply()
    }

    fun compare(position: Int) {
        val current = flags and RENDER_FLAGS
        if (current and ENABLED_FLAGS == 0) return
        flags = current or when (position) {
            0 -> ORIGINAL
            2 -> MATCHED
            else -> 0
        }
    }

    private fun encode(enabled: Boolean, spatial: Int, hrtf: Int, original: Boolean): Int {
        val mode = when (spatial) {
            1 -> 1
            2 -> if (hrtfAvailable) 2 else 0
            else -> 0
        }
        val active = enabled || mode != 0
        val profile = if (hrtf in 0..2) hrtf else 0
        return (if (enabled) 1 else 0) or (mode shl 1) or (profile shl 3) or
            (if (active && original) ORIGINAL else 0)
    }

    fun configuration(dualDeck: Boolean) = Bundle().apply {
        val current = flags
        val match = (if (dualDeck) deckMatch else exoMatch).get()
        putBoolean("available", installed)
        putBoolean("hrtfAvailable", installed && hrtfAvailable)
        putBoolean("enabled", current and 1 != 0)
        putInt("spatial", (current shr 1) and 3)
        putInt("hrtf", (current shr 3) and 3)
        putBoolean("original", current and ORIGINAL != 0)
        putInt("comparison", when {
            current and ORIGINAL != 0 -> 0
            current and MATCHED != 0 -> 2
            else -> 1
        })
        putBoolean("matchReady", match and 1 != 0)
        putBoolean("matchLimited", match and 2 != 0)
        putBoolean("failed", failedFlags == (current and RENDER_FLAGS))
        putInt("exoBlocks", exoBlocks.get())
        putInt("deckBlocks", deckBlocks.get())
    }

    fun mode(): Int? {
        val current = flags
        return current.takeIf { installed && failedFlags != (it and RENDER_FLAGS) }
    }

    fun processingFailed(attempted: Int, error: Throwable) {
        failedFlags = attempted and RENDER_FLAGS
        Log.w(TAG, "Mejora desactivada durante la reproducción", error)
    }

    fun trackRevision(): Int = exoTrack.get()

    fun processed(dualDeck: Boolean, renderFlags: Int, revision: Int, match: Int) {
        (if (dualDeck) deckBlocks else exoBlocks).incrementAndGet()
        if ((flags and RENDER_FLAGS) == (renderFlags and RENDER_FLAGS) && (dualDeck || revision == exoTrack.get())) {
            (if (dualDeck) deckMatch else exoMatch).set(match)
        }
    }

    fun clearMatch(dualDeck: Boolean) {
        (if (dualDeck) deckMatch else exoMatch).set(0)
    }

    companion object {
        private const val TAG = "SoundEnhancement"
        // Bits 0..4 describe the chain, bits 5..6 choose its comparison output.
        private const val ENABLED_FLAGS = 7
        private const val ORIGINAL = 1 shl 5
        private const val MATCHED = 2 shl 5
        private const val RENDER_FLAGS = ORIGINAL - 1
    }
}

/** A muted sink can wait for Dual Deck without changing the player's play state or speed. */
private class TransportAudioSink(sink: AudioSink) : ForwardingAudioSink(sink) {
    @Volatile private var holdUntilNs = 0L
    val held: Boolean get() = System.nanoTime() < holdUntilNs
    private var playRequested = false
    private var stoppedForSync = false

    fun hold(milliseconds: Long) {
        holdUntilNs = System.nanoTime() + milliseconds * 1_000_000L
    }

    override fun play() {
        playRequested = true
        // The hold can expire before the renderer asks for its first position.
        // Record the deferred play here so that poll can resume the sink.
        stoppedForSync = held
        if (stoppedForSync) super.pause() else super.play()
    }

    override fun pause() {
        playRequested = false
        super.pause()
    }

    override fun getCurrentPositionUs(sourceEnded: Boolean): Long {
        val shouldStop = held
        if (playRequested && stoppedForSync != shouldStop) {
            stoppedForSync = shouldStop
            if (shouldStop) super.pause() else super.play()
        }
        return super.getCurrentPositionUs(sourceEnded)
    }
}

internal class SoundPcm(private val settings: SoundEnhancement, private val dualDeck: Boolean = false) {
    private var handle = 0L
    private var trackRevision = 0

    /** Returns false with original input intact. The caller can forward it verbatim. */
    fun apply(input: ByteBuffer, output: ByteBuffer, bytes: Int, rate: Int, channels: Int): Boolean {
        val flags = settings.mode() ?: return false
        val active = flags and 1 != 0 || (channels == 2 && flags and 6 != 0)
        if (rate !in 8_000..192_000 || bytes == 0) return false
        return try {
            if (handle == 0L) handle = RustAutoMix.enhancementCreate(rate)
            check(handle != 0L)
            if (!dualDeck) {
                val revision = settings.trackRevision()
                if (trackRevision != revision) {
                    RustAutoMix.enhancementRestartLoudness(handle)
                    trackRevision = revision
                }
            }
            val chunk = 1024 * channels * 2
            for (offset in 0 until bytes step chunk) {
                check(RustAutoMix.enhancementProcess(handle, input, output,
                    input.position() + offset, output.position() + offset,
                    minOf(chunk, bytes - offset), channels, flags))
            }
            if (active) settings.processed(
                dualDeck, flags, trackRevision, RustAutoMix.enhancementMatchStatus(handle),
            )
            true
        } catch (error: Exception) {
            close()
            settings.processingFailed(flags, error)
            false
        } catch (error: LinkageError) {
            close()
            settings.processingFailed(flags, error)
            false
        }
    }

    fun drain(output: ByteBuffer, rate: Int, channels: Int): Int {
        if (handle == 0L) return 0
        val bytes = delayedBytes(channels)
        val silence = ByteBuffer.allocateDirect(bytes)
        return if (apply(silence, output, bytes, rate, channels)) bytes else 0
    }

    fun close() {
        val previous = handle
        handle = 0
        if (previous != 0L) {
            settings.clearMatch(dualDeck)
            runCatching { RustAutoMix.enhancementDestroy(previous) }
        }
    }

    companion object {
        // Enhancement::LATENCY_FRAMES in automix-dsp.
        const val LATENCY_FRAMES = 512
        fun delayedBytes(channels: Int) = LATENCY_FRAMES * channels * 2
    }
}

private class EnhancementAudioProcessor(private val settings: SoundEnhancement) : BaseAudioProcessor() {
    private val pcm = SoundPcm(settings)
    private var drainQueued = false
    private var drainPending = false
    private var tail = AudioProcessor.EMPTY_BUFFER

    override fun onConfigure(format: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat =
        if (format.encoding == C.ENCODING_PCM_16BIT && format.channelCount in 1..2)
            format else AudioProcessor.AudioFormat.NOT_SET

    override fun onFlush() {
        pcm.close()
        drainQueued = false
        drainPending = false
        settings.transportDelayMs = 0
    }

    override fun onReset() = onFlush()

    override fun onQueueEndOfStream() {
        // ExoPlayer can signal EOS repeatedly while an upstream processor is drained.
        if (drainQueued || inputAudioFormat == AudioProcessor.AudioFormat.NOT_SET) return
        drainQueued = true
        drainPending = true
    }

    override fun isEnded() = super.isEnded() && !drainPending

    override fun getOutput(): ByteBuffer {
        val buffered = super.getOutput()
        if (buffered.hasRemaining() || !drainPending) return buffered

        // The pipeline may still hold the reused PCM buffer when EOS arrives.
        // Emit the DSP tail once, after the regular output, from a separate buffer.
        drainPending = false
        val channels = inputAudioFormat.channelCount
        val bytes = SoundPcm.delayedBytes(channels)
        if (tail.capacity() < bytes) tail = ByteBuffer.allocateDirect(bytes).order(ByteOrder.nativeOrder())
        tail.clear()
        tail.limit(pcm.drain(tail, inputAudioFormat.sampleRate, channels))
        return tail
    }

    override fun queueInput(input: ByteBuffer) {
        if (!input.hasRemaining()) return
        val bytes = input.remaining()
        val output = replaceOutputBuffer(bytes)
        if (pcm.apply(input, output, bytes, inputAudioFormat.sampleRate, inputAudioFormat.channelCount)) {
            settings.transportDelayMs = SoundPcm.LATENCY_FRAMES * 1000L / inputAudioFormat.sampleRate
            input.position(input.limit())
            output.position(bytes)
        } else {
            settings.transportDelayMs = 0
            output.put(input)
        }
        output.flip()
    }
}

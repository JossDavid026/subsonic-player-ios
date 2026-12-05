package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.os.Bundle
import android.util.Log
import com.doublesymmetry.kotlinaudio.models.AudioItemHolder
import com.doublesymmetry.trackplayer.model.TrackAudioItem
import com.google.android.exoplayer2.C
import com.google.android.exoplayer2.ExoPlayer
import com.google.android.exoplayer2.MediaItem
import com.google.android.exoplayer2.Timeline
import com.google.android.exoplayer2.audio.AudioProcessor
import com.google.android.exoplayer2.audio.AudioSink
import com.google.android.exoplayer2.audio.BaseAudioProcessor
import com.google.android.exoplayer2.audio.ForwardingAudioSink
import com.google.android.exoplayer2.source.MediaSource
import java.nio.ByteBuffer

internal fun MediaItem?.pitchKey(): String? =
    ((this?.localConfiguration?.tag as? AudioItemHolder)?.audioItem as? TrackAudioItem)
        ?.track?.originalItem?.getString("playbackPitchKey")

internal class PlaybackPitch(context: Context) {
    private val preferences = context.getSharedPreferences("playback-pitch", Context.MODE_PRIVATE)
    private var installed = false
    @Volatile var failedKey: String? = null
    val processor = PitchProcessor(this)

    fun attach(sink: AudioSink, player: ExoPlayer): AudioSink = PitchSink(sink, PitchPeriods(player), this).also {
        installed = true
    }

    fun value(key: String?): Int = if (key == null) 0 else preferences.getInt(key, 0).coerceIn(-6, 6)

    fun status(key: String) = Bundle().apply {
        putInt("semitones", value(key))
        putBoolean("available", installed)
        if (key == failedKey) putString("error", "No se pudo cambiar el tono de este audio.")
    }

    fun set(key: String, semitones: Int) {
        require(installed && key.isNotEmpty() && semitones in -6..6)
        if (key == failedKey) failedKey = null
        val edit = preferences.edit()
        if (semitones == 0) edit.remove(key) else edit.putInt(key, semitones)
        edit.apply()
    }
}

/** The renderer can prebuffer the next track while the UI still displays the previous one. */
private class PitchPeriods(player: ExoPlayer) {
    private val internalPlayer = player.javaClass.field("internalPlayer").get(player)!!
    private val queue = internalPlayer.javaClass.field("queue").get(internalPlayer)!!
    private val playbackInfo = internalPlayer.javaClass.field("playbackInfo")
    private val timeline = playbackInfo.type.field("timeline")
    private val playing = queue.javaClass.getDeclaredMethod("getPlayingPeriod").apply { isAccessible = true }
    private val holder = playing.returnType
    private val next = holder.getDeclaredMethod("getNext").apply { isAccessible = true }
    private val offset = holder.getDeclaredMethod("getRendererOffset").apply { isAccessible = true }
    private val info = holder.field("info")
    private val id = info.type.field("id")
    private val period = Timeline.Period()
    private val window = Timeline.Window()

    fun item(streamOffset: Long): MediaItem? {
        val current = timeline.get(playbackInfo.get(internalPlayer)) as Timeline
        var entry = playing.invoke(queue)
        while (entry != null) {
            if (offset.invoke(entry) == streamOffset) {
                val mediaPeriod = id.get(info.get(entry)) as MediaSource.MediaPeriodId
                val index = current.getIndexOfPeriod(mediaPeriod.periodUid)
                if (mediaPeriod.isAd || index < 0) return null
                return current.getWindow(current.getPeriod(index, period).windowIndex, window).mediaItem
            }
            entry = next.invoke(entry)
        }
        return null
    }

    private fun Class<*>.field(name: String) = getDeclaredField(name).apply { isAccessible = true }
}

private class PitchSink(sink: AudioSink, private val periods: PitchPeriods, private val pitch: PlaybackPitch) :
    ForwardingAudioSink(sink) {
    private var streamOffset = C.TIME_UNSET
    private var item: MediaItem? = null

    override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
        streamOffset = outputStreamOffsetUs
        item = null
        super.setOutputStreamOffsetUs(outputStreamOffsetUs)
    }

    override fun handleBuffer(input: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        if (item == null) item = runCatching { periods.item(streamOffset) }.getOrNull()
        pitch.processor.select(streamOffset, item.pitchKey())
        return super.handleBuffer(input, presentationTimeUs, encodedAccessUnitCount)
    }

    override fun flush() {
        item = null
        super.flush()
    }

    override fun experimentalFlushWithoutAudioTrackRelease() {
        item = null
        super.experimentalFlushWithoutAudioTrackRelease()
    }

    override fun reset() {
        item = null
        super.reset()
    }
}

internal class PitchProcessor(private val pitch: PlaybackPitch) : BaseAudioProcessor() {
    private var streamOffset = C.TIME_UNSET
    private var key: String? = null
    private var pitchHandle = 0L
    private var activeOffset = C.TIME_UNSET
    private var activeKey: String? = null
    private var semitones = 0
    private var latencyBytes = 0
    private var discardBytes = 0
    private var delayedBytes = 0
    private var endPending = false
    private var scratch = AudioProcessor.EMPTY_BUFFER
    private var silence = AudioProcessor.EMPTY_BUFFER
    private var tail = AudioProcessor.EMPTY_BUFFER

    fun select(offset: Long, songKey: String?) {
        streamOffset = offset
        key = songKey
    }

    override fun onConfigure(format: AudioProcessor.AudioFormat): AudioProcessor.AudioFormat =
        if (format.encoding == C.ENCODING_PCM_16BIT && format.channelCount in 1..2 && format.sampleRate in 8_000..192_000)
            format else AudioProcessor.AudioFormat.NOT_SET

    override fun queueInput(input: ByteBuffer) {
        if (!input.hasRemaining()) return
        val requested = pitch.value(key)
        val restart = pitchHandle != 0L && (activeOffset != streamOffset || activeKey != key || requested == 0)
        val output = replaceOutputBuffer(input.remaining() + if (restart) delayedBytes else 0)
        if (restart) finish(output)
        if (requested != 0 && pitch.failedKey != key) {
            try {
                if (pitchHandle == 0L) {
                    pitchHandle = RustAutoMix.pitchCreate(inputAudioFormat.sampleRate, requested)
                    check(pitchHandle != 0L)
                    latencyBytes = RustAutoMix.pitchLatency(pitchHandle) * inputAudioFormat.bytesPerFrame
                    discardBytes = latencyBytes
                    activeKey = key
                    activeOffset = streamOffset
                }
                semitones = requested
                render(input, output)
            } catch (error: Exception) {
                failed(error)
            } catch (error: LinkageError) {
                failed(error)
            }
        }
        if (input.hasRemaining()) output.put(input)
        output.flip()
    }

    private fun render(input: ByteBuffer, output: ByteBuffer) {
        val bytes = input.remaining()
        if (scratch.capacity() < bytes) scratch = ByteBuffer.allocateDirect(bytes)
        check(RustAutoMix.pitchProcess(pitchHandle, input, scratch, input.position(), bytes,
            inputAudioFormat.channelCount, semitones))
        val discard = minOf(discardBytes, bytes)
        discardBytes -= discard
        delayedBytes += discard
        scratch.clear()
        scratch.limit(bytes)
        scratch.position(discard)
        output.put(scratch)
        input.position(input.limit())
    }

    private fun finish(output: ByteBuffer) {
        if (pitchHandle == 0L) return
        // Emit exactly the frames withheld for lookahead, including for very short tracks.
        if (latencyBytes != 0 && delayedBytes != 0) {
            if (silence.capacity() < latencyBytes) silence = ByteBuffer.allocateDirect(latencyBytes)
            silence.clear()
            silence.limit(latencyBytes)
            try {
                render(silence, output)
            } catch (error: Exception) {
                failed(error)
            } catch (error: LinkageError) {
                failed(error)
            }
        }
        close()
    }

    override fun onQueueEndOfStream() { endPending = pitchHandle != 0L }

    override fun isEnded() = super.isEnded() && !endPending

    override fun getOutput(): ByteBuffer {
        val output = super.getOutput()
        if (output.hasRemaining() || !endPending) return output
        endPending = false
        if (tail.capacity() < delayedBytes) tail = ByteBuffer.allocateDirect(delayedBytes)
        tail.clear()
        finish(tail)
        tail.flip()
        return tail
    }

    override fun onFlush() = close()
    override fun onReset() = close()

    private fun failed(error: Throwable) {
        pitch.failedKey = activeKey ?: key
        close()
        Log.w("PlaybackPitch", "Se conserva el audio original", error)
    }

    private fun close() {
        if (pitchHandle != 0L) runCatching { RustAutoMix.pitchDestroy(pitchHandle) }
        pitchHandle = 0L
        activeKey = null
        delayedBytes = 0
        endPending = false
    }
}

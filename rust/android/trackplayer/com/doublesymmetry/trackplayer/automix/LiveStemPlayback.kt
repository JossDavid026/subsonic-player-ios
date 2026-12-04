package com.doublesymmetry.trackplayer.automix

import android.media.AudioFormat
import android.media.AudioTrack
import android.net.Uri
import android.os.Process
import android.os.SystemClock
import android.util.Log
import com.google.android.exoplayer2.C
import com.google.android.exoplayer2.ExoPlayer
import com.google.android.exoplayer2.Format
import com.google.android.exoplayer2.Timeline
import com.google.android.exoplayer2.audio.AudioSink
import com.google.android.exoplayer2.audio.ForwardingAudioSink
import com.google.android.exoplayer2.source.MediaSource
import com.google.android.exoplayer2.util.MimeTypes
import java.io.File
import java.lang.reflect.Field
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.ConcurrentHashMap

internal fun Uri.localStemPath(): String? {
    if (scheme != "file") return null
    val local = path ?: return null
    return runCatching { File(local).canonicalPath }.getOrNull()
}

/** The React bridge publishes a complete immutable snapshot per press. */
object LiveStemPlayback {
    data class Draft(
        val original: String,
        val approved: String,
        val identity: String,
        val directory: String,
        val gains: List<Int>,
        val muted: Int,
        val changedAt: Long = SystemClock.elapsedRealtime(),
    ) {
        val unity = muted == 0 && gains.all { it == 0 }
        fun matches(path: String?) = path == original || path == approved
    }

    private data class Selection(val draft: Draft, val window: Any?)
    private data class Routing(
        val window: Any? = null,
        val current: Selection? = null,
        val upcoming: Selection? = null,
    )
    @Volatile private var routing = Routing()
    val draft: Draft? get() = routing.current?.draft
    internal var route: ((Draft) -> Any?)? = null
    @Volatile var preparedDraft: ((String, Boolean) -> Draft?)? = null
    private val preparedPaths = ConcurrentHashMap.newKeySet<String>()
    private val approvedOriginals = ConcurrentHashMap<String, String>()

    fun markPrepared(path: String, ready: Boolean) {
        if (ready) preparedPaths.add(path) else preparedPaths.remove(path)
    }

    internal fun isPrepared(path: String) = path in preparedPaths

    fun registerApproved(approved: String, original: String) {
        approvedOriginals[approved] = original
    }

    internal fun originalPath(path: String) = approvedOriginals[path] ?: path

    internal fun hasSelection(): Boolean {
        val state = routing
        return state.current?.window != null || state.upcoming != null
    }

    internal fun forWindow(window: Any, path: String): Draft? {
        val state = routing
        return state.current?.takeIf { it.window == window && it.draft.matches(path) }?.draft
            ?: state.upcoming?.takeIf { it.window == window && it.draft.matches(path) }?.draft
    }

    internal fun isCurrentWindow(window: Any) = routing.window == window

    fun set(value: Draft): Boolean {
        val window = route?.invoke(value)
        val state = routing
        if (window == null && state.current?.window != null) return false
        routing = state.copy(current = Selection(value, window))
        return true
    }

    fun clear(original: String) {
        if (draft?.original != original) return
        routing = routing.copy(current = null)
    }

    internal fun stageIncoming(window: Any, draft: Draft?) {
        routing = routing.copy(upcoming = draft?.let { Selection(it, window) })
    }

    internal fun clearIncoming() {
        routing = routing.copy(upcoming = null)
    }

    internal fun onWindowChanged(window: Any?, repeat: Boolean) {
        val state = routing
        if (state.window == window && !repeat) return
        val incoming = state.upcoming?.takeIf { it.window == window && !repeat }
        val current = state.current?.takeUnless { it.window != null && (it.window != window || repeat) }
        routing = Routing(window = window, current = incoming ?: current)
    }
}

/**
 * Get the URI for the buffer's renderer offset on the playback thread.
 * Exo can queue PCM for the next period before onMediaItemTransition runs.
 */
internal class PlaybackPeriodPaths(exo: ExoPlayer) {
    private val playerInternal = exo.javaClass.field("internalPlayer").get(exo)!!
    private val queue = playerInternal.javaClass.field("queue").get(playerInternal)!!
    private val playbackInfo = playerInternal.javaClass.field("playbackInfo")
    private val timeline = playbackInfo.type.field("timeline")
    private val playing = queue.javaClass.getDeclaredMethod("getPlayingPeriod").apply { isAccessible = true }
    private val holder = playing.returnType
    private val next = holder.getDeclaredMethod("getNext").apply { isAccessible = true }
    private val offset = holder.getDeclaredMethod("getRendererOffset").apply { isAccessible = true }
    private val info = holder.field("info")
    private val id = info.type.field("id")
    private val period = Timeline.Period()
    private val window = Timeline.Window()

    data class Source(val path: String, val window: Any)

    fun source(streamOffsetUs: Long): Source? {
        val currentTimeline = timeline.get(playbackInfo.get(playerInternal)) as Timeline
        var item = playing.invoke(queue)
        while (item != null) {
            if (offset.invoke(item) == streamOffsetUs) {
                val mediaPeriod = id.get(info.get(item)) as MediaSource.MediaPeriodId
                val index = currentTimeline.getIndexOfPeriod(mediaPeriod.periodUid)
                if (index < 0 || mediaPeriod.isAd) return null
                currentTimeline.getWindow(currentTimeline.getPeriod(index, period).windowIndex, window)
                val uri = window.mediaItem.localConfiguration?.uri
                val path = uri?.localStemPath() ?: return null
                return Source(path, window.uid)
            }
            item = next.invoke(item)
        }
        return null
    }

    private fun Class<*>.field(name: String): Field = getDeclaredField(name).apply { isAccessible = true }
}

internal class LiveStemSink(private val sink: AudioSink, private val paths: PlaybackPeriodPaths) : ForwardingAudioSink(sink) {
    private var streamOffsetUs = C.TIME_UNSET
    private var streamSource: PlaybackPeriodPaths.Source? = null
    private var format: Format? = null
    private var encoding = 0
    private var input: ByteBuffer? = null
    private var pending: ByteBuffer? = null
    private var buffer = ByteBuffer.allocateDirect(0).order(ByteOrder.LITTLE_ENDIAN)
    private var reader = 0L
    private var directory: String? = null
    private var failed: LiveStemPlayback.Draft? = null
    private var lastQueued: LiveStemPlayback.Draft? = null
    private var pendingDraft: LiveStemPlayback.Draft? = null

    override fun setOutputStreamOffsetUs(outputStreamOffsetUs: Long) {
        streamOffsetUs = outputStreamOffsetUs
        streamSource = null
        super.setOutputStreamOffsetUs(outputStreamOffsetUs)
    }

    override fun configure(inputFormat: Format, specifiedBufferSize: Int, outputChannels: IntArray?) {
        format = inputFormat
        encoding = if (inputFormat.sampleMimeType == MimeTypes.AUDIO_RAW) when (inputFormat.pcmEncoding) {
            C.ENCODING_PCM_8BIT -> 1
            C.ENCODING_PCM_16BIT -> 2
            C.ENCODING_PCM_16BIT_BIG_ENDIAN -> -2
            C.ENCODING_PCM_24BIT -> 3
            C.ENCODING_PCM_32BIT -> 4
            C.ENCODING_PCM_FLOAT -> -4
            else -> 0
        } else 0
        super.configure(inputFormat, localBufferSize(inputFormat, specifiedBufferSize), outputChannels)
    }

    private fun localBufferSize(format: Format, requested: Int): Int {
        if (requested != 0 || encoding != 2 || format.channelCount !in 1..2) return requested
        val path = mediaSource()?.path ?: return requested
        if (!LiveStemPlayback.isPrepared(path)) return requested
        val mask = if (format.channelCount == 1) AudioFormat.CHANNEL_OUT_MONO else AudioFormat.CHANNEL_OUT_STEREO
        val minimum = AudioTrack.getMinBufferSize(format.sampleRate, mask, AudioFormat.ENCODING_PCM_16BIT)
        if (minimum <= 0) return requested
        val frameBytes = format.channelCount * 2
        return maxOf(2 * minimum / frameBytes, format.sampleRate * 80 / 1000) * frameBytes
    }

    private fun mediaSource(): PlaybackPeriodPaths.Source? {
        if (streamOffsetUs == C.TIME_UNSET) return null
        if (streamSource == null) streamSource = runCatching { paths.source(streamOffsetUs) }.getOrNull()
        return streamSource
    }

    override fun handleBuffer(source: ByteBuffer, presentationTimeUs: Long, encodedAccessUnitCount: Int): Boolean {
        // DefaultAudioSink insists on getting the same buffer after a partial write.
        if (input !== source) {
            input = source
            pending = remix(source, presentationTimeUs)
        }
        val outgoing = pending ?: source
        if (!super.handleBuffer(outgoing, presentationTimeUs, encodedAccessUnitCount)) return false
        pendingDraft?.let { draft ->
            if (lastQueued !== draft && Log.isLoggable(TAG, Log.DEBUG)) {
                Log.d(TAG, "PCM stems mask=${draft.muted} gains=${draft.gains} afterMs=${SystemClock.elapsedRealtime() - draft.changedAt}")
            }
            lastQueued = draft
        }
        source.position(source.limit())
        input = null
        pending = null
        pendingDraft = null
        return true
    }

    private fun remix(source: ByteBuffer, timeUs: Long): ByteBuffer? {
        val media = if (LiveStemPlayback.hasSelection()) mediaSource() else null
        val draft = media?.let { LiveStemPlayback.forWindow(it.window, it.path) }
        if (directory != null && draft?.directory != directory) closeReader()
        val configured = format ?: return null
        if (draft == null || draft === failed || encoding == 0 || configured.channelCount !in 1..2 ||
            !source.hasRemaining() || timeUs < streamOffsetUs) return null
        val replaceUnity = media?.path == draft.approved
        if (draft.unity && !replaceUnity) {
            pendingDraft = draft
            return null
        }
        return try {
            if (reader == 0L) {
                reader = RustAutoMix.openLiveStems(draft.directory, draft.original)
                check(reader != 0L)
                directory = draft.directory
            }
            val bytes = source.remaining()
            if (buffer.capacity() < bytes) buffer = ByteBuffer.allocateDirect(bytes).order(ByteOrder.LITTLE_ENDIAN)
            buffer.clear()
            buffer.put(source.duplicate())
            buffer.flip()
            val (drums, bass, other, voice) = draft.gains
            val encoderDelayUs = configured.encoderDelay * 1_000_000L / configured.sampleRate
            check(RustAutoMix.mixLiveStems(reader, buffer, bytes, timeUs - streamOffsetUs - encoderDelayUs, configured.sampleRate,
                configured.channelCount, encoding, drums, bass, other, voice, draft.muted, replaceUnity))
            pendingDraft = draft
            buffer
        } catch (error: Exception) {
            failed = draft
            closeReader()
            Log.w(TAG, "Stems no disponibles durante la reproducción", error)
            null
        } catch (error: LinkageError) {
            failed = draft
            closeReader()
            Log.w(TAG, "Motor de stems no disponible", error)
            null
        }
    }

    private fun closeReader() {
        if (reader != 0L) RustAutoMix.closeLiveStems(reader)
        reader = 0
        directory = null
    }

    private fun clearBuffers() {
        input = null
        pending = null
        pendingDraft = null
        streamSource = null
        failed = null
        closeReader()
    }

    override fun flush() {
        clearBuffers()
        super.flush()
    }

    override fun experimentalFlushWithoutAudioTrackRelease() {
        clearBuffers()
        super.experimentalFlushWithoutAudioTrackRelease()
    }

    override fun reset() {
        clearBuffers()
        super.reset()
    }

    override fun release() {
        clearBuffers()
        sink.release()
    }

    companion object {
        const val TAG = "LiveStems"
        fun available() = Process.is64Bit() && RustAutoMix.offlineAvailable
    }
}

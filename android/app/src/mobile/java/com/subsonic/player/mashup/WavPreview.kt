package com.subsonic.player.mashup

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import android.os.Process
import java.io.File
import java.io.RandomAccessFile

/** The offline renderer publishes stereo PCM16 RIFF at 48 kHz with a 44-byte header. */
internal class WavPreview(clip: File, private val startFrame: Long, attributes: AudioAttributes) {
    private val sampleRate = 48000
    private val reader = RandomAccessFile(clip, "r")
    private val bufferSize = maxOf(8192, AudioTrack.getMinBufferSize(sampleRate,
        AudioFormat.CHANNEL_OUT_STEREO, AudioFormat.ENCODING_PCM_16BIT))
    private val frames: Long
    private val output: AudioTrack
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var closed = false

    init {
        try {
            val header = ByteArray(44)
            reader.readFully(header)
            val data = java.nio.ByteBuffer.wrap(header).order(java.nio.ByteOrder.LITTLE_ENDIAN)
            require(String(header, 0, 4, Charsets.US_ASCII) == "RIFF" && String(header, 36, 4, Charsets.US_ASCII) == "data"
                && data.getShort(20).toInt() == 1 && data.getShort(22).toInt() == 2
                && data.getInt(24) == sampleRate && data.getShort(34).toInt() == 16) { "Formato de previsualización desconocido." }
            frames = (data.getInt(40).toLong() and 0xffffffffL) / 4
            check(frames > 0 && reader.length() == 44 + frames * 4 && startFrame in 0 until frames)
            reader.seek(44 + startFrame * 4)
            output = AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(AudioFormat.Builder()
                .setSampleRate(sampleRate).setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
                .setTransferMode(AudioTrack.MODE_STREAM).setBufferSizeInBytes(bufferSize).build()
        } catch (error: Exception) { reader.close(); throw error }
    }

    fun start(finished: (Exception?) -> Unit) {
        try { output.play() }
        catch (error: Exception) { closed = true; reader.close(); output.release(); throw error }
        Thread({
            var error: Exception? = null
            try {
                Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
                val block = ByteArray(bufferSize)
                while (!closed) {
                    val count = reader.read(block)
                    if (count < 0) break
                    var at = 0
                    while (!closed && at < count) {
                        val wrote = output.write(block, at, count - at, AudioTrack.WRITE_BLOCKING)
                        check(wrote >= 0) { "Android perdió la salida de audio." }
                        at += wrote
                    }
                }
                while (!closed && position() < frames) Thread.sleep(12)
            } catch (failure: Exception) { error = failure }
            finally {
                reader.close()
                main.post {
                    if (!closed) finished(error)
                    output.release()
                }
            }
        }, "Mashup preview PCM").start()
    }

    fun position(): Long = (startFrame + (output.playbackHeadPosition.toLong() and 0xffffffffL)).coerceAtMost(frames)

    fun close(): Long {
        if (closed) return startFrame
        val cursor = position().coerceAtMost(frames - 1)
        closed = true
        runCatching { output.pause(); output.flush() }
        return cursor
    }
}

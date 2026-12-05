package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.net.Uri
import java.io.File

object RustAutoMix {
    val available = runCatching { System.loadLibrary("automix_android") }.isSuccess
    val offlineAvailable = available && runCatching { supportsOffline() }.getOrDefault(false)
    @JvmStatic private external fun supportsOffline(): Boolean

    @JvmStatic external fun create(current: String, next: String, database: String, positionMs: Long,
        fadeSeconds: Int, personality: Int, currentOriginal: String? = null, nextOriginal: String? = null,
        nextDirectory: String? = null, nextSettings: IntArray? = null): Long
    @JvmStatic external fun setDeckStems(handle: Long, incoming: Boolean, directory: String?, original: String?, settings: IntArray?)
    @JvmStatic external fun render(handle: Long, output: java.nio.ByteBuffer): Int
    @JvmStatic external fun takeTransition(handle: Long): LongArray?
    @JvmStatic external fun destroy(handle: Long)
    @JvmStatic external fun analysisStatus(audio: String, database: String): Int
    @JvmStatic external fun verify(audio: String): Long
    @JvmStatic external fun analyze(audio: String, trackId: String, database: String, models: String): Int

    @androidx.annotation.Keep
    fun interface AnalysisProgress {
        fun progress(stage: Int, percent: Int): Boolean
    }

    @JvmStatic external fun verifyPreparedDownload(audio: String, progress: AnalysisProgress): Long

    @JvmStatic external fun analyzePrepared(audio: String, trackId: String, database: String,
        models: String, checkpoints: String, threads: Int, progress: AnalysisProgress): Int

    @JvmStatic external fun enhancementCreate(rate: Int): Long
    @JvmStatic external fun enhancementDestroy(handle: Long)
    @JvmStatic external fun enhancementRestartLoudness(handle: Long)
    @JvmStatic external fun enhancementMatchStatus(handle: Long): Int
    @JvmStatic external fun enhancementHrtfAvailable(): Boolean
    @JvmStatic external fun enhancementProcess(handle: Long, input: java.nio.ByteBuffer,
        output: java.nio.ByteBuffer, inputOffset: Int, outputOffset: Int,
        count: Int, channels: Int, flags: Int): Boolean

    @JvmStatic external fun pitchCreate(rate: Int, semitones: Int): Long
    @JvmStatic external fun pitchLatency(handle: Long): Int
    @JvmStatic external fun pitchDestroy(handle: Long)
    @JvmStatic external fun pitchProcess(handle: Long, input: java.nio.ByteBuffer, output: java.nio.ByteBuffer,
        offset: Int, bytes: Int, channels: Int, semitones: Int): Boolean

    @JvmStatic external fun openLiveStems(directory: String, source: String): Long
    @JvmStatic external fun closeLiveStems(handle: Long)
    @JvmStatic external fun mixLiveStems(handle: Long, output: java.nio.ByteBuffer, bytes: Int,
        timeUs: Long, rate: Int, channels: Int, encoding: Int, drums: Int, bass: Int, other: Int,
        voice: Int, muted: Int, replaceUnity: Boolean): Boolean

    fun database(context: Context) = File(context.noBackupFilesDir, "automix.sqlite3").absolutePath

    /** SAF may expose pipes. Only files with an independent, seekable descriptor can be mixed. */
    fun <T> withLocalPath(context: Context, uri: Uri, read: (String) -> T): T {
        return when (uri.scheme) {
            "file" -> read(requireNotNull(uri.path))
            "content" -> requireNotNull(context.contentResolver.openFileDescriptor(uri, "r")).use { file ->
                android.system.Os.lseek(file.fileDescriptor, 0, android.system.OsConstants.SEEK_CUR)
                read("/proc/self/fd/${file.fd}")
            }
            else -> error("El audio debe estar disponible en el dispositivo")
        }
    }

    fun local(uri: Uri): Boolean = uri.scheme == "file" || uri.scheme == "content"
}

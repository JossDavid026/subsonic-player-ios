package com.doublesymmetry.trackplayer.automix

import android.content.Context
import android.net.Uri
import android.os.Process
import android.system.Os
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReadableArray
import java.io.File
import java.util.concurrent.Executors

object AutoMixLibrary {
    private val analysis = Executors.newSingleThreadExecutor { task ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            task.run()
        }, "AutoMix analysis")
    }
    private val files = Executors.newSingleThreadExecutor { task -> Thread(task, "AutoMix files") }

    fun statuses(context: Context, uris: ReadableArray, promise: Promise) {
        val inputs = (0 until uris.size()).map { Uri.parse(uris.getString(it) ?: "") }
        files.execute {
            val statuses = Arguments.createArray()
            for (uri in inputs) {
                val status = runCatching {
                    require(RustAutoMix.offlineAvailable)
                    RustAutoMix.withLocalPath(context, uri) {
                        RustAutoMix.analysisStatus(it, RustAutoMix.database(context))
                    }
                }.getOrDefault(-1)
                statuses.pushInt(status)
            }
            promise.resolve(statuses)
        }
    }

    fun analyze(context: Context, uri: String, trackId: String, whenEnabled: Boolean, promise: Promise) {
        analysis.execute {
            try {
                val enabled = context.getSharedPreferences("automix", Context.MODE_PRIVATE)
                    .getBoolean("enabled", false)
                if (!RustAutoMix.offlineAvailable || (whenEnabled && !enabled)) {
                    promise.resolve(0)
                    return@execute
                }
                val status = RustAutoMix.withLocalPath(context, Uri.parse(uri)) {
                    RustAutoMix.analyze(it, trackId, RustAutoMix.database(context), modelDirectory(context).absolutePath)
                }
                promise.resolve(status)
            } catch (error: Exception) {
                promise.reject("automix_analysis", "No se pudo analizar la canción")
            }
        }
    }

    fun identity(uri: String, promise: Promise) {
        files.execute {
            try {
                require(RustAutoMix.offlineAvailable)
                promise.resolve(stamp(filePath(uri)))
            } catch (error: Exception) {
                promise.reject("automix_missing", "No se encuentra la descarga")
            }
        }
    }

    fun publish(temporary: String, destination: String, expectedIdentity: String, bytes: Double,
        promise: Promise, progress: RustAutoMix.AnalysisProgress? = null,
    ) {
        files.execute {
            try {
                require(RustAutoMix.offlineAvailable)
                val source = filePath(temporary)
                val target = filePath(destination)
                check(source != target)
                val verified = if (progress == null) RustAutoMix.verify(source)
                    else RustAutoMix.verifyPreparedDownload(source, progress)
                check(verified == bytes.toLong())
                check(stamp(target) == expectedIdentity)
                // POSIX rename preserves the existing inode for a player that already opened it.
                // A failed rename leaves the original at its existing path.
                check(progress?.progress(0, 100) != false)
                Os.rename(source, target)
                promise.resolve(null)
            } catch (error: Exception) {
                promise.reject("automix_verify", "La descarga original se conserva")
            }
        }
    }

    private fun stamp(path: String): String {
        val stat = Os.stat(path)
        return "${stat.st_dev}:${stat.st_ino}:${stat.st_size}:${stat.st_mtime}:${stat.st_ctime}"
    }

    private fun filePath(value: String): String {
        val uri = Uri.parse(value)
        require(uri.scheme == "file")
        return requireNotNull(uri.path)
    }

    @Synchronized
    fun modelDirectory(context: Context): File {
        val folder = File(context.noBackupFilesDir, "automix-small1-v1").apply { mkdirs() }
        for ((name, length) in listOf("mel_spectrogram.onnx" to 270742L, "beat_this_small.onnx" to 10555592L)) {
            val model = File(folder, name)
            if (model.length() == length) continue
            val staging = File(folder, "$name.tmp")
            context.assets.open(name).use { input ->
                staging.outputStream().use { output -> input.copyTo(output) }
            }
            check(staging.length() == length)
            Os.rename(staging.absolutePath, model.absolutePath)
        }
        return folder
    }
}

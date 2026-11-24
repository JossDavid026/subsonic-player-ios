package com.subsonic.player.stems

import android.net.Uri
import android.os.Process
import android.system.Os
import androidx.annotation.Keep
import com.doublesymmetry.trackplayer.automix.RustAutoMix
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.util.concurrent.Executors

@Keep
internal object DownloadAudioNative {
    @JvmStatic external fun transcode(input: String, output: String, quality: String)
}

internal class DownloadAudioModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "DownloadAudio"

    @ReactMethod
    fun transcode(input: String, output: String, quality: String, promise: Promise) {
        worker.execute {
            try {
                check(RustAutoMix.available) { "No se pudo cargar el motor de audio." }
                val source = audioFile(input)
                val destination = audioFile(output)
                require(source.isFile && source != destination && destination.parentFile?.name == ".tmp")
                DownloadAudioNative.transcode(source.path, destination.path, quality)
                promise.resolve(null)
            } catch (error: Exception) {
                promise.reject("DOWNLOAD_AUDIO", error.message, error)
            } catch (error: LinkageError) {
                promise.reject("DOWNLOAD_AUDIO", "No se pudo cargar el codificador.", error)
            }
        }
    }

    @ReactMethod
    fun publish(input: String, output: String, preserveStems: Boolean, promise: Promise) {
        try {
            val source = audioFile(input)
            val destination = audioFile(output)
            require(source.parentFile?.name == ".tmp" && source.parentFile?.parentFile == destination.parentFile)
            require(source.isFile && source.length() > 0)
            if (preserveStems) StemLibrary(context).publishTranscodedAudio(source, destination)
            else Os.rename(source.path, destination.path)
            promise.resolve(null)
        } catch (error: Exception) {
            promise.reject("DOWNLOAD_AUDIO", "No se pudo guardar el audio.", error)
        }
    }

    private fun audioFile(value: String): File {
        val uri = Uri.parse(value)
        require(uri.scheme == "file")
        val file = File(requireNotNull(uri.path)).canonicalFile
        val parent = requireNotNull(file.parentFile)
        val directory = if (parent.name == ".tmp") requireNotNull(parent.parentFile) else parent
        require(directory.parentFile == context.filesDir.canonicalFile &&
            directory.name.matches(Regex("music_cache(\\.tv\\.[0-9a-f]{24})?")))
        return file
    }

    companion object {
        private val worker = Executors.newSingleThreadExecutor { action ->
            Thread {
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
                action.run()
            }.apply { name = "DownloadAudio" }
        }
    }
}

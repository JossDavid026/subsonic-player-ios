package com.subsonic.player.mashup

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InterruptedIOException
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.net.ssl.HttpsURLConnection

internal class WhisperModel(context: Context) {
    companion object {
        const val NAME = "Tiny multilingüe Q5_1"
        const val BYTES = 32152673L
        private const val HASH = "818710568da3ca15689e31a743197b520007872ff9576237bda97bd1b469c3d7"
        private const val URL_STRING = "https://huggingface.co/ggerganov/whisper.cpp/resolve/" +
            "5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny-q5_1.bin"
        private const val SPACE = BYTES + 1048576L
    }

    private val dir = File(context.noBackupFilesDir, "whisper").apply { mkdirs() }
    private val model = File(dir, "ggml-tiny-q5_1.bin")
    private val staged = File(dir, "${model.name}.part")
    private val worker = Executors.newSingleThreadExecutor()
    private var transfer: Transfer? = null
    private var failure: String? = null
    @Volatile private var verified: Pair<Long, Long>? = null

    private class Transfer(val allowed: () -> Boolean) {
        @Volatile var bytes = 0L
        @Volatile var cancelled = false
        @Volatile var connection: HttpsURLConnection? = null

        fun checkActive() {
            if (cancelled || !allowed()) throw InterruptedIOException()
        }
    }

    fun installed() = model.isFile && model.length() == BYTES

    @Synchronized fun status() = JSONObject()
        .put("name", NAME).put("bytes", BYTES).put("requiredBytes", SPACE).put("availableBytes", dir.usableSpace)
        .put("downloadedBytes", transfer?.bytes ?: if (installed()) BYTES else 0L)
        .put("state", when {
            transfer?.cancelled == true -> "cancelling"
            transfer != null -> "downloading"
            installed() -> "installed"
            failure != null -> "error"
            else -> "missing"
        }).put("error", failure)

    @Synchronized fun download(allowed: () -> Boolean) {
        check(allowed()) { "Activa Con Whisper para descargar el modelo." }
        if (installed() || transfer != null) return
        check(dir.usableSpace >= SPACE) { "Espacio insuficiente para Tiny Q5_1." }
        failure = null
        val task = Transfer(allowed)
        transfer = task
        worker.execute { fetch(task) }
    }

    private fun fetch(task: Transfer) {
        try {
            task.checkActive()
            val connection = URL(URL_STRING).openConnection() as HttpsURLConnection
            task.connection = connection
            connection.connectTimeout = 12000
            connection.readTimeout = 12000
            task.checkActive()
            check(connection.responseCode == 200) { "El servidor no pudo entregar Tiny Q5_1." }
            val digest = MessageDigest.getInstance("SHA-256")
            connection.inputStream.use { input ->
                FileOutputStream(staged).use { output ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        task.checkActive()
                        val read = input.read(buffer)
                        if (read < 0) break
                        check(task.bytes + read <= BYTES) { "Tamaño de modelo incorrecto." }
                        output.write(buffer, 0, read)
                        digest.update(buffer, 0, read)
                        task.bytes += read
                    }
                    output.fd.sync()
                }
            }
            check(task.bytes == BYTES && digest.hex() == HASH) { "El tamaño o SHA-256 del modelo no coincide." }
            synchronized(this) {
                task.checkActive()
                check(staged.renameTo(model)) { "No se pudo instalar el modelo." }
                verified = model.lastModified() to model.length()
            }
        } catch (_: InterruptedIOException) {
            synchronized(this) {
                if (!task.cancelled && task.allowed()) failure = "Se interrumpió la descarga. Puedes reintentar."
            }
        } catch (error: Exception) {
            synchronized(this) {
                if (!task.cancelled && task.allowed()) failure =
                    if (error is IOException) "No se pudo descargar el modelo. Comprueba la conexión." else error.message
            }
        } finally {
            task.connection?.disconnect()
            synchronized(this) {
                staged.delete()
                if (transfer === task) transfer = null
            }
        }
    }

    fun cancel() {
        val task = synchronized(this) { transfer?.apply { cancelled = true } }
        task?.connection?.disconnect()
    }

    fun remove() {
        cancel()
        synchronized(this) {
            check(!model.exists() || model.delete()) { "No se pudo borrar el modelo." }
            verified = null
            failure = null
        }
    }

    fun checkedFile(abort: () -> Boolean): File {
        if (abort()) throw InterruptedIOException()
        check(installed()) { "Instala el modelo Tiny Q5_1." }
        val identity = model.lastModified() to model.length()
        if (verified == identity) return model
        val digest = MessageDigest.getInstance("SHA-256")
        model.inputStream().use { input ->
            val buffer = ByteArray(65536)
            while (true) {
                if (abort()) throw InterruptedIOException()
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        if (abort()) throw InterruptedIOException()
        synchronized(this) {
            if (identity != (model.lastModified() to model.length())) throw InterruptedIOException()
            if (digest.hex() != HASH) {
                model.delete()
                failure = "El modelo instalado está dañado. Vuelve a descargarlo."
                error(requireNotNull(failure))
            }
            verified = identity
        }
        return model
    }

    private fun MessageDigest.hex() = digest().joinToString("") { "%02x".format(it) }
}

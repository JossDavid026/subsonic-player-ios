package com.subsonic.player.update

import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

internal class ApkDownload(
    private val url: HttpUrl,
    private val sha256: String,
    private val size: Long,
    private val directory: File,
) {
    @Volatile private var call: Call? = null
    @Volatile var paused = false
        private set

    fun pause() {
        paused = true
        call?.cancel()
    }

    fun checkActive() {
        if (paused) throw IOException("Descarga pausada.")
    }

    fun download(verifyPackage: (File) -> Unit): File {
        checkActive()
        val verifiedDirectory = File(directory, "verified")
        if (!verifiedDirectory.isDirectory && !verifiedDirectory.mkdirs()) {
            throw IOException("No se pudo preparar la caché.")
        }
        val apk = File(verifiedDirectory, "$sha256.apk")
        val partial = File(directory, "$sha256.part")
        directory.listFiles()?.filter { it.isFile && it != partial }?.forEach { it.delete() }
        verifiedDirectory.listFiles()?.filter { it != apk }?.forEach { it.delete() }
        if (!apk.isFile || apk.length() != size || !matchesHash(apk)) {
            apk.delete()
            if (partial.length() > size) partial.delete()
            if (partial.length() < size) transfer(partial)
            if (!matchesHash(partial)) {
                partial.delete()
                throw IOException("El SHA-256 del APK no coincide.")
            }
            checkActive()
            if (!partial.renameTo(apk)) throw IOException("No se pudo guardar el APK.")
        }
        try {
            verifyPackage(apk)
            return apk
        } catch (error: Exception) {
            apk.delete()
            throw error
        }
    }

    private fun transfer(partial: File) {
        val offset = partial.length()
        openResponse(offset).use { response ->
            val start = when (response.code) {
                200 -> 0L
                206 -> {
                    if (offset == 0L || response.header("Content-Range") != "bytes $offset-${size - 1}/$size") {
                        partial.delete()
                        throw IOException("Android recibió un rango de descarga inválido.")
                    }
                    offset
                }
                416 -> {
                    partial.delete()
                    throw IOException("El servidor rechazó el rango de descarga.")
                }
                else -> throw IOException("La descarga respondió con HTTP ${response.code}.")
            }
            val body = response.body ?: throw IOException("No se recibió el APK.")
            val length = body.contentLength()
            if ((length >= 0 && length != size - start) ||
                (response.header("Content-Encoding") ?: "identity") != "identity") {
                partial.delete()
                throw IOException("El tamaño o la codificación del APK no coincide.")
            }
            body.byteStream().use { input ->
                FileOutputStream(partial, start > 0).use { output ->
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    var written = start
                    while (written < size) {
                        checkActive()
                        val count = input.read(buffer, 0, minOf(buffer.size.toLong(), size - written).toInt())
                        if (count < 0) break
                        checkActive()
                        output.write(buffer, 0, count)
                        written += count
                    }
                    if (written != size) throw IOException("La descarga quedó incompleta.")
                    if (input.read() != -1) {
                        partial.delete()
                        throw IOException("El APK excede el tamaño anunciado.")
                    }
                }
            }
        }
    }

    private fun openResponse(offset: Long): Response {
        var destination = url
        repeat(6) {
            checkActive()
            val request = Request.Builder().url(destination)
                .header("Accept-Encoding", "identity")
                .apply { if (offset > 0) header("Range", "bytes=$offset-") }
                .build()
            val activeCall = client.newCall(request)
            call = activeCall
            checkActive()
            val response = activeCall.execute()
            if (response.code !in redirects) return response
            response.use {
                val next = it.header("Location")?.let(destination::resolve)
                if (next == null || !isSecure(next)) throw IOException("La redirección del APK debe usar HTTPS.")
                destination = next
            }
        }
        throw IOException("Demasiadas redirecciones del APK.")
    }

    private fun matchesHash(file: File): Boolean {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            while (true) {
                checkActive()
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) } == sha256
    }

    companion object {
        private val redirects = setOf(301, 302, 303, 307, 308)
        private val client = OkHttpClient.Builder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .build()

        fun isSecure(url: HttpUrl): Boolean =
            url.isHttps && url.username.isEmpty() && url.password.isEmpty() && url.fragment == null
    }
}

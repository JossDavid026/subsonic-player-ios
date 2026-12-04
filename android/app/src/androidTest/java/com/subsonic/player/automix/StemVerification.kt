package com.subsonic.player.automix

import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import com.doublesymmetry.trackplayer.automix.StemPlaybackGate
import com.subsonic.player.MainActivity
import com.subsonic.player.stems.PlaylistStemQueue
import com.subsonic.player.stems.PreparationKind
import com.subsonic.player.stems.StemAudio
import com.subsonic.player.stems.PreparationService
import com.subsonic.player.stems.StemLibrary
import org.json.JSONArray
import org.json.JSONObject
import java.io.DataInputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.util.UUID
import kotlin.math.abs

internal fun verifyStems(instrumentation: Instrumentation, report: Bundle) {
    val context = instrumentation.targetContext
    check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
    val library = StemLibrary(context)
    val fixture = File(context.cacheDir, "stems-fixture.wav")
    check(fixture.isFile) { "Falta stems-fixture.wav en el directorio de caché" }
    val audioDir = File(context.filesDir, "music_cache").apply { mkdirs() }
    val source = File.createTempFile("test-stems-", ".wav", audioDir)
    fixture.copyTo(source, overwrite = true)
    val hash = MessageDigest.getInstance("SHA-256").digest(source.readBytes()).joinToString("") { "%02x".format(it) }

    fun until(label: String, timeout: Long, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + timeout
        do {
            val entry = library.entry(source)
            check(entry?.phase != "failed") { entry?.error ?: "Fallo de stems" }
            if (condition()) return
            Thread.sleep(100)
        } while (SystemClock.elapsedRealtime() < deadline)
        error("$label: ${library.entry(source)}")
    }

    val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    var started = SystemClock.elapsedRealtime()
    instrumentation.runOnMainSync { library.enqueue(source, "Tono de prueba de stems") }
    until("Separación en primer plano", 240_000) { library.entry(source)?.phase == "ready" }
    val elapsed = (SystemClock.elapsedRealtime() - started) / 1000.0
    val prepared = checkNotNull(library.entry(source))
    check(prepared.hash == hash && prepared.done == prepared.total && prepared.done > 0)
    val peak = File("/proc/self/status").readLines().first { it.startsWith("VmHWM:") }.substringAfter(':').trim()
    report.putDouble("jobSeconds", elapsed)
    report.putInt("separationChunks", prepared.total)
    report.putString("appVmHWM", peak)

    // An identical original under a different path must reuse the same inference.
    val duplicate = File.createTempFile("test-stems-copy-", ".wav", audioDir)
    fixture.copyTo(duplicate, overwrite = true)
    val firstChunk = File(library.cache, "$hash/chunk-0.f32")
    val previousMtime = firstChunk.lastModified()
    instrumentation.runOnMainSync { library.enqueue(duplicate, "Copia del tono") }
    until("Reuso por hash", 60_000) { library.entry(duplicate)?.phase == "ready" }
    check(library.entry(duplicate)?.hash == hash && firstChunk.lastModified() == previousMtime)
    report.putBoolean("cacheReused", true)

    // Advertise a playback start before the job. It must remain queued and
    // respect Android's backoff after playback releases the gate.
    instrumentation.runOnMainSync { StemPlaybackGate.beforePlay() }
    instrumentation.runOnMainSync { library.requestMix(source, listOf(0, 0, 0, 6)) }
    Thread.sleep(700)
    val waiting = checkNotNull(library.entry(source))
    check(waiting.phase == "render" && !PreparationService.active(waiting.task))
    Thread.sleep(1200)
    until("Render offline A/B", 45_000) { library.entry(source)?.phase == "compare" }
    val compare = checkNotNull(library.entry(source))
    check(library.resolve(source) == null && runCatching { library.approve(source) }.isFailure)
    val candidate = library.candidate(compare)
    check(File(candidate, "ab.wav").length() > 44 && File(candidate, "mix.wav").length() > 44)
    try {
        started = SystemClock.elapsedRealtime()
        var playbackFailure: Throwable? = null
        instrumentation.runOnMainSync {
            try {
                StemAudio.play(context, File(candidate, "ab.wav"), compare.task) { library.markCompared(source, compare) }
            } catch (error: Throwable) {
                playbackFailure = error
            }
        }
        playbackFailure?.let { throw it }
        until("Clip A/B reproducido", 25_000) { library.entry(source)?.compared == true }
        report.putDouble("comparisonSeconds", (SystemClock.elapsedRealtime() - started) / 1000.0)
        library.approve(source)
        val resolved = checkNotNull(library.resolve(source))
        check(File(checkNotNull(Uri.parse(resolved).path)).isFile)
        library.useOriginal(source)
        check(library.resolve(source) == null)
        check(MessageDigest.getInstance("SHA-256").digest(source.readBytes()).joinToString("") { "%02x".format(it) } == hash)
        report.putBoolean("originalPreserved", true)
        report.putBoolean("saveRequiresComparison", true)
        report.putBoolean("renderWaitsForPlayback", true)
    } finally {
        instrumentation.runOnMainSync { StemAudio.stop(); activity.finish() }
        source.delete()
        duplicate.delete()
    }
}

internal fun verifyStemEngines(instrumentation: Instrumentation, report: Bundle, fixture: File) {
    val context = instrumentation.targetContext
    check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
    val library = StemLibrary(context)
    val playlist = PlaylistStemQueue(context)
    val audioDir = File(context.filesDir, "music_cache").apply { mkdirs() }
    val source = File.createTempFile("test-stem-engines-", ".wav", audioDir).canonicalFile
    val scope = "test-stem-engines-${UUID.randomUUID()}"
    fixture.copyTo(source, overwrite = true)
    val settings = context.getSharedPreferences("audio-preparation", Context.MODE_PRIVATE)
    val previousAcceleration = if (settings.contains("stems-nnapi")) settings.getBoolean("stems-nnapi", true) else null
    val previousFast = PreparationService.fast(context, PreparationKind.STEMS)
    check(PreparationService.prefersNnapi(context) == (previousAcceleration ?: true))
    val activity = instrumentation.startActivitySync(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    val playback = MediaPlayer.create(context, Uri.fromFile(fixture))
    val audio = context.getSystemService(AudioManager::class.java)
    var firstDirectory: File? = null
    var secondDirectory: File? = null

    fun until(label: String, timeout: Long, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + timeout
        do {
            val entry = library.entry(source)
            check(entry?.phase != "failed") { entry?.error ?: "Falló la preparación de stems" }
            if (condition()) return
            SystemClock.sleep(80)
        } while (SystemClock.elapsedRealtime() < deadline)
        error("$label: ${library.entry(source)}")
    }

    try {
        instrumentation.runOnMainSync {
            PreparationService.setFast(context, PreparationKind.STEMS, true)
            PreparationService.setStemAcceleration(context, true)
            playback.isLooping = true
            playback.start()
        }
        until("Reproducción activa", 10_000) { audio.isMusicActive }
        instrumentation.runOnMainSync { library.enqueue(source, "Prueba de NNAPI") }
        val pending = checkNotNull(library.entry(source))
        SystemClock.sleep(1800)
        check(audio.isMusicActive && library.entry(source)?.phase == "separate" && !PreparationService.active(pending.task))

        instrumentation.runOnMainSync { playback.pause() }
        until("Inferencia iniciada", 60_000) {
            PreparationService.progress(PreparationKind.STEMS)?.let { it.task == pending.task && it.stage == "Separando stems" } == true
        }
        instrumentation.runOnMainSync {
            StemPlaybackGate.beforePlay()
            playback.start()
        }
        until("Pausa del trabajo con reproducción", 10_000) {
            audio.isMusicActive && !PreparationService.active(pending.task)
        }
        until("Guardado del tiempo antes de la pausa", 60_000) { library.entry(source)?.preparation != null }
        val paused = checkNotNull(library.entry(source))
        check(paused.phase == "separate")
        val elapsedBeforePause = checkNotNull(paused.preparation).elapsedMs
        instrumentation.runOnMainSync { playback.pause() }
        until("Separación con NNAPI habilitado", 300_000) { library.entry(source)?.phase == "ready" }
        val first = checkNotNull(library.entry(source))
        val firstPreparation = checkNotNull(first.preparation)
        check(firstPreparation.elapsedMs > elapsedBeforePause && firstPreparation.engine in setOf("nnapi", "xnnpack", "cpu", "mixed"))
        check(firstPreparation.reason !in listOf(null, "disabled", "cache_hit"))
        val firstOutput = library.stemDirectory(first).also { firstDirectory = it }

        instrumentation.runOnMainSync {
            PreparationService.setStemAcceleration(context, false)
            playlist.activate(scope)
            playlist.enqueue("engine-test", "Prueba de motores", JSONArray().put(
                JSONObject().put("song", JSONObject().put("id", "engine-test-song").put("title", "Prueba de CPU"))
                    .put("uri", Uri.fromFile(source).toString()),
            ), force = true)
            PreparationService.playlistChanged(context)
        }
        check(!PreparationService.prefersNnapi(context))
        until("Reprocesado por playlist con NNAPI deshabilitado", 300_000) {
            val track = playlist.read().singleOrNull { it.id == "engine-test" }?.tracks?.single()
            check(track?.state != "failed") { track?.reason ?: "Falló la cola de stems" }
            track?.state == "ready"
        }
        playlist.activate("$scope-reload")
        playlist.activate(scope)
        val track = playlist.read().single().tracks.single()
        val second = checkNotNull(library.entry(source))
        val secondPreparation = checkNotNull(second.preparation)
        check(secondPreparation == track.preparation && !track.skipped)
        check(secondPreparation.elapsedMs > 0 && secondPreparation.engine in setOf("xnnpack", "cpu"))
        check(secondPreparation.reason in setOf("disabled", "xnnpack_unavailable"))
        check(first.hash == second.hash && first.total == second.total && first.total > 0)
        val secondOutput = library.stemDirectory(second).also { secondDirectory = it }
        val maxDifference = compareStemChunks(firstOutput, secondOutput, first.total)
        check(maxDifference <= 0.000002f) { "Los stems variaron hasta $maxDifference" }

        report.putString("acceleratedEngine", firstPreparation.engine)
        report.putString("acceleratedReason", firstPreparation.reason)
        report.putLong("acceleratedPreparationMs", firstPreparation.elapsedMs)
        report.putString("cpuEngine", secondPreparation.engine)
        report.putString("cpuReason", secondPreparation.reason)
        report.putLong("cpuPreparationMs", secondPreparation.elapsedMs)
        report.putFloat("maxSampleDifference", maxDifference)
        report.putBoolean("waitedAndPausedForMusic", true)
    } finally {
        instrumentation.runOnMainSync {
            playback.release()
            playlist.action("engine-test", "cancelled")
            library.cancel(source)
            PreparationService.setFast(context, PreparationKind.STEMS, previousFast)
            if (previousAcceleration == null) settings.edit().remove("stems-nnapi").commit()
            else PreparationService.setStemAcceleration(context, previousAcceleration)
            activity.finish()
        }
        firstDirectory?.deleteRecursively()
        secondDirectory?.deleteRecursively()
        source.delete()
    }
}

private fun compareStemChunks(first: File, second: File, chunks: Int): Float {
    val firstBytes = ByteArray(65536)
    val secondBytes = ByteArray(firstBytes.size)
    val firstSamples = ByteBuffer.wrap(firstBytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
    val secondSamples = ByteBuffer.wrap(secondBytes).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer()
    var maxDifference = 0f
    for (index in 0 until chunks) {
        val firstChunk = File(first, "chunk-$index.f32")
        val secondChunk = File(second, "chunk-$index.f32")
        var remaining = firstChunk.length()
        check(remaining > 0 && remaining == secondChunk.length() && remaining % Float.SIZE_BYTES == 0L)
        DataInputStream(firstChunk.inputStream()).use { firstInput ->
            DataInputStream(secondChunk.inputStream()).use { secondInput ->
                while (remaining > 0) {
                    val bytes = minOf(remaining, firstBytes.size.toLong()).toInt()
                    firstInput.readFully(firstBytes, 0, bytes)
                    secondInput.readFully(secondBytes, 0, bytes)
                    for (sample in 0 until bytes / Float.SIZE_BYTES) {
                        maxDifference = maxOf(maxDifference, abs(firstSamples[sample] - secondSamples[sample]))
                    }
                    remaining -= bytes
                }
            }
        }
    }
    return maxDifference
}

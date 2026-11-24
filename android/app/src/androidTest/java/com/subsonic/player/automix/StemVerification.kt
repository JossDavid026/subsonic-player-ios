package com.subsonic.player.automix

import android.app.Instrumentation
import android.content.Intent
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Bundle
import android.os.SystemClock
import com.doublesymmetry.trackplayer.automix.StemPlaybackGate
import com.subsonic.player.MainActivity
import com.subsonic.player.stems.StemAudio
import com.subsonic.player.stems.PreparationService
import com.subsonic.player.stems.StemLibrary
import java.io.File
import java.security.MessageDigest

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

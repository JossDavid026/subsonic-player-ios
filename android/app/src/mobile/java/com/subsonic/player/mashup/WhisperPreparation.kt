package com.subsonic.player.mashup

import android.app.ActivityManager
import android.content.Context
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Process
import androidx.annotation.Keep
import com.doublesymmetry.trackplayer.automix.RustAutoMix
import com.subsonic.player.stems.OptionalPreparation
import com.subsonic.player.stems.PreparationKind
import com.subsonic.player.stems.PreparationService
import com.subsonic.player.stems.StemAudio
import java.io.File
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.locks.ReentrantLock
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.withLock

@Keep internal class WhisperControl(private val abort: () -> Boolean, private val report: (Int) -> Unit) {
    @Keep fun shouldAbort() = abort()
    @Keep fun progress(percent: Int) = report(percent)
}

@Keep internal object WhisperNative {
    @JvmStatic external fun read(db: String, scope: String, audioPath: String, fingerprint: String): String?
    @JvmStatic external fun readLrc(db: String, scope: String, audioPath: String, fingerprint: String): String?
    @JvmStatic external fun storeLrc(db: String, scope: String, audioPath: String, fingerprint: String, encoded: String): String
    @JvmStatic external fun storeEvents(db: String, scope: String, audioPath: String, fingerprint: String,
        source: String, encoded: String): String?
    @JvmStatic external fun transcribe(db: String, scope: String, audioPath: String, fingerprint: String,
        stemDirectory: String?, model: String, control: WhisperControl): String
}

/** Render and uncached musical analysis have priority over optional recognition. */
internal object MashupResources {
    private val lock = ReentrantLock()
    private val priority = AtomicInteger()
    @Volatile var preview = false
    val waiting: Boolean get() = priority.get() > 0

    fun <T> musical(run: () -> T): T {
        priority.incrementAndGet()
        PreparationService.interruptOptional()
        try { return lock.withLock(run) }
        finally { priority.decrementAndGet() }
    }

    fun transcribe(run: () -> Unit) {
        if (!lock.tryLock()) return
        try { if (!waiting) run() }
        finally { lock.unlock() }
    }
}

internal class WhisperPreparation(
    private val context: Context,
    private val stemDirectory: (Uri, String) -> File?,
) {
    val supported = Process.is64Bit() && Build.SUPPORTED_64_BIT_ABIS.any { it == "arm64-v8a" || it == "x86_64" }
        && RustAutoMix.available
    private val preferences = context.getSharedPreferences("mashup-language-preparation", Context.MODE_PRIVATE)
    private val model = WhisperModel(context)
    private val audio = context.getSystemService(AudioManager::class.java)
    private val memory = context.getSystemService(ActivityManager::class.java)
    private var scope: String? = null
    private var quality = "rapid"
    private var mode = "off"
    private val jobs = linkedMapOf<String, Job>()
    private data class Job(val id: String, val uri: String, val fingerprint: String, val title: String,
        val automatic: Boolean, val state: String = "pending", val percent: Int = 0, val error: String? = null)
    val provider: () -> List<OptionalPreparation> = { work() }

    fun activate(next: String) {
        require(next.isEmpty() || next.matches(Regex("[a-f0-9]{32}")))
        val changed = synchronized(this) {
            if (scope == next) false else {
                scope = next
                quality = preferences.getString("quality-$next", "rapid") ?: "rapid"
                mode = preferences.getString("mode-$next", "off") ?: "off"
                enabledScope = enabled(next, mode)
                jobs.clear()
                val saved = JSONArray(preferences.getString("queue-$next", "[]"))
                for (index in 0 until saved.length()) {
                    val value = saved.getJSONObject(index)
                    val job = Job(value.getString("id"), value.getString("uri"), value.getString("fingerprint"),
                        value.getString("title"), value.getBoolean("automatic"), value.getString("state"),
                        value.optInt("percent"), value.optString("error").takeIf { it.isNotEmpty() })
                    jobs[job.fingerprint] = job
                }
                true
            }
        }
        if (changed) {
            model.cancel()
            PreparationService.interruptOptional()
            PreparationService.resume(context)
        }
    }

    @Synchronized fun status(key: String): String {
        checkScope(key)
        val status = JSONObject().put("quality", quality).put("mode", mode).put("model", model.status())
        val tracks = JSONObject()
        val live = PreparationService.progress(PreparationKind.OPTIONAL)
        jobs.values.forEach { job ->
            val progress = live?.takeIf { it.task == job.id }
            val state = if (progress != null) "processing" else job.state
            tracks.put(job.fingerprint, JSONObject().put("state", state)
                .put("percent", progress?.percent ?: job.percent).put("error", job.error))
        }
        return status.put("tracks", tracks).put("supported", supported).toString()
    }

    fun configure(key: String, field: String, value: String) {
        var stop = false
        synchronized(this) {
            checkScope(key)
            when (field) {
                "quality" -> {
                    require(value in listOf("rapid", "detailed"))
                    check(preferences.edit().putString("quality-$key", value).commit())
                    quality = value
                }
                "mode" -> {
                    require(value in listOf("off", "demand", "automatic"))
                    check(value == "off" || supported) { "Whisper requiere Android móvil de 64 bits." }
                    check(preferences.edit().putString("mode-$key", value).commit())
                    mode = value
                    enabledScope = enabled(key, mode)
                    if (value != "automatic") {
                        jobs.replaceAll { _, job ->
                            if (job.state == "pending" && (value == "off" || job.automatic))
                                job.copy(state = "cancelled") else job
                        }
                        persist()
                        stop = true
                    }
                }
                else -> error("Ajuste desconocido.")
            }
        }
        if (value == "off") model.cancel()
        if (stop) PreparationService.interruptOptional()
        PreparationService.resume(context)
    }

    fun modelAction(key: String, action: String) {
        synchronized(this) { checkScope(key) }
        when (action) {
            "download" -> model.download { allowed(key, false) }
            "cancel" -> model.cancel()
            "remove" -> {
                model.remove()
                synchronized(this) {
                    checkScope(key)
                    jobs.replaceAll { _, job -> if (job.state == "pending") job.copy(state = "cancelled") else job }
                    persist()
                }
                PreparationService.interruptOptional()
            }
            else -> error("Acción del modelo desconocida.")
        }
        PreparationService.resume(context)
    }

    @Synchronized fun enqueue(key: String, uri: String, fingerprint: String, title: String, automatic: Boolean) {
        checkScope(key)
        check(allowed(key, automatic) && model.installed()) { "Activa Con Whisper e instala el modelo primero." }
        require(Uri.parse(uri).scheme in listOf("file", "content") && fingerprint.matches(Regex("[a-f0-9]{64}")))
        val previous = jobs[fingerprint]
        if (previous?.state == "pending" && (!previous.automatic || automatic)) return
        if (automatic && previous != null) return
        if (previous == null && jobs.size >= 48) {
            val old = checkNotNull(jobs.entries.firstOrNull { it.value.state != "pending" }) { "La cola de Whisper está llena." }
            jobs.remove(old.key)
        }
        jobs[fingerprint] = Job(UUID.randomUUID().toString(), uri, fingerprint, title.take(200), automatic)
        persist()
        PreparationService.resume(context)
    }

    fun cancel(key: String, fingerprint: String) {
        val ticket = synchronized(this) {
            checkScope(key)
            val job = jobs[fingerprint]?.takeIf { it.state == "pending" } ?: return
            jobs[fingerprint] = job.copy(state = "cancelled")
            persist()
            job.id
        }
        PreparationService.interrupt(ticket)
        PreparationService.resume(context)
    }

    private fun checkScope(key: String) = check(key.isNotEmpty() && key == scope) { "Cambió la biblioteca." }
    @Synchronized fun isScope(key: String) = key.isNotEmpty() && key == scope
    fun canRead(key: String) = allowed(key, false)

    @Volatile private var enabledScope: String? = null
    private fun enabled(scope: String, mode: String) = if (scope.isNotEmpty() && mode != "off") "$scope/$mode" else null
    private fun allowed(key: String, automatic: Boolean): Boolean {
        // Use the volatile snapshot also from the downloader, which holds its own monitor.
        val snapshot = enabledScope
        return supported && snapshot != null && snapshot.startsWith("$key/") &&
            (!automatic || snapshot.endsWith("/automatic"))
    }

    @Synchronized private fun work(): List<OptionalPreparation> {
        val key = scope ?: return emptyList()
        if (!allowed(key, false) || !model.installed()) return emptyList()
        return jobs.values.filter { it.state == "pending" && allowed(key, it.automatic) }.map { job ->
            OptionalPreparation(job.id, job.title,
                { powered, playing -> !playing && !MashupResources.preview && !MashupResources.waiting &&
                    (!job.automatic || powered) && hasMemory() },
                { current(key, job) },
                { stopped, report -> execute(key, job, stopped, report) })
        }
    }

    @Synchronized private fun current(key: String, job: Job) = allowed(key, job.automatic) &&
        jobs[job.fingerprint]?.let { it.state == "pending" && it.id == job.id } == true

    private fun hasMemory(): Boolean {
        val info = ActivityManager.MemoryInfo()
        memory.getMemoryInfo(info)
        return !info.lowMemory && info.availMem > info.threshold + 280L * 1024 * 1024
    }

    fun lyricsStatus(): String = model.status().put("supported", supported).toString()

    fun downloadLyricsModel() = model.download { supported }

    fun transcribeLyrics(key: String, uri: Uri, cancelled: () -> Boolean): String {
        require(key.matches(Regex("[a-f0-9]{32}")) && uri.scheme in listOf("file", "content"))
        check(supported) { "Whisper para letras requiere Android de 64 bits." }
        check(hasMemory()) { "No hay memoria suficiente para generar la letra." }
        check(!StemAudio.busy(audio)) { "Pausa la reproducción para generar la letra." }
        var result: String? = null
        MashupResources.transcribe {
            var nextAudioCheck = 0L
            var playing = false
            val abort = {
                val now = android.os.SystemClock.elapsedRealtime()
                if (now >= nextAudioCheck) {
                    playing = StemAudio.busy(audio)
                    nextAudioCheck = now + 120
                }
                cancelled() || MashupResources.waiting || MashupResources.preview || playing
            }
            val modelFile = model.checkedFile(abort)
            result = RustAutoMix.withLocalPath(context, uri) { source ->
                val digest = MessageDigest.getInstance("SHA-256")
                File(source).inputStream().use { input ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        if (abort()) throw InterruptedIOException("Se interrumpió la generación de la letra.")
                        val read = input.read(buffer)
                        if (read < 0) break
                        digest.update(buffer, 0, read)
                    }
                }
                val fingerprint = digest.digest().joinToString("") { "%02x".format(it) }
                try {
                    WhisperNative.transcribe(RustAutoMix.database(context), key, source, fingerprint,
                        stemDirectory(uri, source)?.path, modelFile.path, WhisperControl(abort) {})
                } catch (error: Exception) {
                    if (abort()) throw InterruptedIOException("Se interrumpió la generación de la letra.")
                    throw error
                }
            }
        }
        return checkNotNull(result) { "El motor de audio está ocupado. Vuelve a intentarlo." }
    }

    private fun execute(key: String, job: Job, stopped: () -> Boolean, report: (Int) -> Unit) =
        MashupResources.transcribe {
            var nextAudioCheck = 0L
            var playing = false
            val abort = {
                val now = android.os.SystemClock.elapsedRealtime()
                if (now >= nextAudioCheck) {
                    playing = StemAudio.busy(audio)
                    nextAudioCheck = now + 120
                }
                stopped() || MashupResources.waiting || MashupResources.preview || playing
            }
            var percent = job.percent
            try {
                val path = model.checkedFile(abort).path
                val uri = Uri.parse(job.uri)
                val record = RustAutoMix.withLocalPath(context, uri) { source ->
                    WhisperNative.transcribe(RustAutoMix.database(context), key, source, job.fingerprint,
                        stemDirectory(uri, source)?.path, path, WhisperControl(abort) {
                            percent = it
                            report(it)
                        })
                }
                finish(key, job, if (JSONObject(record).getString("state") == "ready") "ready" else "partial", percent)
            } catch (_: InterruptedIOException) {
                finish(key, job, "pending", percent)
            } catch (error: Exception) {
                if (!abort()) finish(key, job, "error", percent, error.message)
            } catch (_: LinkageError) {
                finish(key, job, "error", percent, "No se pudo cargar whisper.cpp.")
            }
        }

    @Synchronized private fun finish(key: String, job: Job, state: String, percent: Int, error: String? = null) {
        if (!allowed(key, job.automatic) ||
            jobs[job.fingerprint]?.let { it.state == "pending" && it.id == job.id } != true) return
        jobs[job.fingerprint] = job.copy(state = state, percent = percent, error = error)
        persist()
    }

    private fun persist() {
        val key = scope ?: return
        val data = JSONArray()
        jobs.values.forEach { job ->
            data.put(JSONObject().put("id", job.id).put("uri", job.uri).put("fingerprint", job.fingerprint)
                .put("title", job.title).put("automatic", job.automatic).put("state", job.state)
                .put("percent", job.percent).put("error", job.error))
        }
        check(preferences.edit().putString("queue-$key", data.toString()).commit())
    }
}

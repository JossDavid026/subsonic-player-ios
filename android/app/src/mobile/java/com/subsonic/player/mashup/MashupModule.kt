package com.subsonic.player.mashup

import android.app.ActivityManager
import android.system.Os
import android.system.OsConstants
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.Process
import androidx.annotation.Keep
import com.doublesymmetry.trackplayer.automix.AutoMixLibrary
import com.doublesymmetry.trackplayer.automix.RustAutoMix
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import com.subsonic.player.stems.PreparationService
import com.subsonic.player.stems.StemLibrary
import com.subsonic.player.stems.StemNative
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

@Keep
class MashupPackage : ReactPackage {
    override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> = listOf(MashupModule(context))
    override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

@Keep
internal object MashupNative {
    @Keep fun interface Progress { fun progress(done: Long, total: Long): Boolean }
    @JvmStatic external fun readProfile(path: String, database: String): String
    @JvmStatic external fun finishPending(path: String, id: String, database: String, progress: Progress): String
    @JvmStatic external fun render(planJson: String, outputPath: String, progress: Progress): String
}

internal class MashupModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {
    override fun getName() = "Mashup"
    override fun getConstants(): Map<String, Any> = mapOf("stemSupport" to StemNative.available)
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { action ->
        Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); action.run() }, "Mashup")
    }
    // Cached reads must remain available while an editor render or a missing analysis is running.
    private val profileReader = Executors.newSingleThreadExecutor { task ->
        Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); task.run() }, "Radio profiles")
    }
    private val languageReader = Executors.newSingleThreadExecutor { task ->
        Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); task.run() }, "Mashup lyrics")
    }
    private val lyricsWorker = Executors.newSingleThreadExecutor { task ->
        Thread({ Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND); task.run() }, "Whisper lyrics")
    }
    private val lyricsJob = AtomicReference<String?>(null)
    private val preview = MashupPreview(context)
    private val stems = StemLibrary(context)
    private val whisper = WhisperPreparation(context.applicationContext, ::stemDirectory)
    private val sessions = ConcurrentHashMap<String, AtomicLong>()
    private fun files(scope: String) = MashupFiles(context.cacheDir, context.filesDir, scope)
    init {
        context.addLifecycleEventListener(this)
        PreparationService.optionalQueue = whisper.provider
    }
    private fun call(promise: Promise, action: () -> Any?) {
        try { promise.resolve(action()) }
        catch (error: Exception) { promise.reject("MASHUP", error.message, error) }
        catch (error: LinkageError) { promise.reject("MASHUP", "El motor Mashup no está disponible.", error) }
    }

    @ReactMethod fun begin(scope: String, session: String, promise: Promise) {
        sessions[session] = AtomicLong()
        worker.execute { call(promise) { files(scope).prune(System.currentTimeMillis()); null } }
    }

    @ReactMethod fun cancel(session: String) { sessions[session]?.incrementAndGet() }

    private fun job(session: String, promise: Promise, work: (() -> Boolean) -> Any?) {
        val epoch = sessions[session]
        val version = epoch?.get()
        val active = { epoch != null && epoch === sessions[session] && epoch.get() == version }
        worker.execute { call(promise) { check(active()) { "Operación cancelada." }; work(active) } }
    }

    private fun stemDirectory(uri: Uri, path: String): File? {
        val file = File(path)
        val keys = if (uri.scheme == "content") listOf(uri.toString()) else {
            val original = File(requireNotNull(uri.path))
            listOf(original.canonicalPath, original.path).distinct()
        }
        val item = keys.firstNotNullOfOrNull { key -> stems.entry(file, key) } ?: return null
        return stems.stemDirectory(item).takeIf { stems.hasStems(item) }
    }

    @ReactMethod fun cachedProfile(uriString: String, promise: Promise) {
        profileReader.execute { call(promise) {
            val uri = Uri.parse(uriString)
            require(uri.scheme in listOf("file", "content"))
            check(RustAutoMix.available)
            RustAutoMix.withLocalPath(context, uri) { path ->
                MashupNative.readProfile(path, RustAutoMix.database(context))
            }
        } }
    }

    @ReactMethod fun readableAudio(uriString: String, promise: Promise) {
        profileReader.execute { call(promise) {
            val uri = Uri.parse(uriString)
            uri.scheme in listOf("file", "content") && runCatching {
                context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize != 0L } == true
            }.getOrDefault(false)
        } }
    }

    @ReactMethod fun inspect(session: String, uriString: String, songId: String, promise: Promise) =
        job(session, promise) { active ->
            val uri = Uri.parse(uriString)
            check(RustAutoMix.available)
            val database = RustAutoMix.database(context)
            RustAutoMix.withLocalPath(context, uri) { path ->
                var profile = MashupNative.readProfile(path, database)
                if (profile != "null" && JSONObject(profile).optString("deep_status") == "Pending") {
                    profile = MashupResources.musical {
                        check(active()) { "Operación cancelada." }
                        MashupNative.finishPending(path, songId, database, MashupNative.Progress { _, _ -> active() })
                    }
                }
                if (profile == "null") {
                    val progress = RustAutoMix.AnalysisProgress { _, _ -> active() }
                    val status = MashupResources.musical {
                        check(active()) { "Operación cancelada." }
                        RustAutoMix.analyzePrepared(path, songId, database, AutoMixLibrary.modelDirectory(context).path,
                            File(context.cacheDir, "mashup/beat-checkpoints").path, minOf(2, Runtime.getRuntime().availableProcessors()), progress)
                    }
                    check(status >= 0 && active()) { "No se pudo analizar el archivo o se canceló el análisis." }
                    profile = MashupNative.readProfile(path, database)
                }
                check(profile != "null") { "El archivo cambió durante el análisis. Vuelve a intentarlo." }
                JSONObject().put("profile", JSONObject(profile)).put("hasStems", stemDirectory(uri, path) != null).toString()
            }
        }

    /** Estimate the working set of concurrently active decoders. Sequential clips reuse the budget. */
    private fun checkCapacity(clips: JSONArray, sourceCount: Int) {
        data class Change(val at: Double, val streams: Int, val clips: Int)
        val changes = mutableListOf<Change>()
        for (i in 0 until clips.length()) {
            val clip = clips.getJSONObject(i)
            // A stored SCNet cache opens the original and four independently compressed streams.
            val count = if (clip.getString("stem") == "mix") 1 else 5
            val at = clip.getDouble("timelineStartSeconds")
            changes.add(Change(at, count, 1))
            changes.add(Change(at + clip.getDouble("durationSeconds"), -count, -1))
        }
        val memory = ActivityManager.MemoryInfo()
        context.getSystemService(ActivityManager::class.java).getMemoryInfo(memory)
        val headroom = (memory.availMem - memory.threshold).coerceAtLeast(0)
        val fdLimit = Os.sysconf(OsConstants._SC_OPEN_MAX)
        val existing = File("/proc/self/fd").list()?.size ?: 0
        var readers = 0
        var active = 0
        for (event in changes.sortedWith(compareBy<Change> { it.at }.thenBy { it.streams })) {
            readers += event.streams
            active += event.clips
            // Conservative allowance for codec buffers, resampling and per-clip stretch FFT.
            val estimatedBytes = (readers * 2L + active * 4L) * 1024 * 1024
            check(estimatedBytes <= headroom && (fdLimit <= 0 || existing + sourceCount + readers + 4 < fdLimit)) {
                "El dispositivo necesita más recursos para estas capas. Escalona sus entradas o reduce los solapamientos."
            }
        }
    }

    @ReactMethod fun render(scope: String, session: String, renderId: String, encoded: String, promise: Promise) =
        job(session, promise) { active ->
            val output = files(scope).preview(session, renderId)
            val staged = File(output.parentFile, "${output.name}.part")
            val plan = JSONObject(encoded)
            val duration = plan.getDouble("durationSeconds")
            require(duration.isFinite() && duration > 0 && duration * 48000 * 8 + 44 < output.parentFile!!.usableSpace) {
                "Duración inválida o espacio insuficiente para la mezcla."
            }
            val descriptors = mutableListOf<ParcelFileDescriptor>()
            try {
                val sources = plan.getJSONArray("sources")
                val clips = plan.getJSONArray("clips")
                checkCapacity(clips, sources.length())
                val resolved = mutableMapOf<String, Pair<String, File?>>()
                for (i in 0 until sources.length()) {
                    check(active()) { "Operación cancelada." }
                    val source = sources.getJSONObject(i)
                    val uri = Uri.parse(source.getString("uri"))
                    require(uri.scheme in listOf("content", "file"))
                    val descriptor = requireNotNull(context.contentResolver.openFileDescriptor(uri, "r"))
                    descriptors.add(descriptor)
                    val path = "/proc/self/fd/${descriptor.fd}"
                    val profile = MashupNative.readProfile(path, RustAutoMix.database(context))
                    check(profile != "null" && JSONObject(profile).getString("audio_fingerprint") == source.getString("fingerprint")) {
                        "La fuente cambió. Vuelve a analizar la canción."
                    }
                    val directory = stemDirectory(uri, path)
                    resolved[source.getString("id")] = path to directory
                }
                for (i in 0 until clips.length()) {
                    val clip = clips.getJSONObject(i)
                    val (path, directory) = requireNotNull(resolved[clip.getString("trackId")])
                    clip.put("sourcePath", path)
                    if (clip.getString("stem") != "mix") {
                        checkNotNull(directory) { "Faltan stems preparados para esta capa." }
                        clip.put("stemDirectory", directory.path)
                    }
                }
                val result = MashupResources.musical {
                    check(active()) { "Operación cancelada." }
                    JSONObject(MashupNative.render(plan.toString(), staged.path, MashupNative.Progress { _, _ -> active() }))
                }
                check(active() && !output.exists() && staged.renameTo(output)) { "No se pudo publicar la previsualización." }
                result.put("uri", Uri.fromFile(output).toString()).toString()
            } finally { descriptors.forEach { it.close() }; staged.delete() }
        }

    private fun audio(scope: String, session: String, key: String, saved: Boolean) =
        if (saved) files(scope).audio(key) else files(scope).preview(session, key)

    @ReactMethod fun available(scope: String, session: String, key: String, saved: Boolean, promise: Promise) = job(session, promise) {
        audio(scope, session, key, saved).length() > 44
    }
    @ReactMethod fun save(scope: String, session: String, key: String, saved: Boolean, id: String, project: String, promise: Promise) =
        job(session, promise) { files(scope).save(id, audio(scope, session, key, saved), project); null }
    @ReactMethod fun list(scope: String, session: String, promise: Promise) = job(session, promise) {
        val storage = files(scope)
        val list = JSONArray()
        for (key in storage.list()) {
            val header = JSONObject(storage.metadata(key).readText()).getJSONObject("header")
            list.put(header)
        }
        list.toString()
    }
    @ReactMethod fun open(scope: String, session: String, key: String, promise: Promise) = job(session, promise) {
        val storage = files(scope)
        val audio = storage.audio(key)
        JSONObject().put("project", JSONObject(storage.metadata(key).readText()))
            .put("uri", if (audio.length() > 44) Uri.fromFile(audio).toString() else JSONObject.NULL).toString()
    }
    @ReactMethod fun remove(scope: String, session: String, key: String, promise: Promise) = job(session, promise) {
        files(scope).remove(key); null
    }
    @ReactMethod fun drop(scope: String, session: String, key: String, promise: Promise) = job(session, promise) {
        files(scope).preview(session, key).delete(); null
    }
    @ReactMethod fun listen(scope: String, session: String, key: String, saved: Boolean, restart: Boolean, promise: Promise) {
        main.post { call(promise) { check(sessions.containsKey(session)); preview.play(session, audio(scope, session, key, saved), restart); null } }
    }
    @ReactMethod fun control(session: String, action: String, promise: Promise) {
        main.post { call(promise) {
            if (preview.owner == session) when (action) { "stop" -> preview.stop(); "pause" -> preview.pause() }
            preview.state(session)
        } }
    }

    @ReactMethod fun activateLanguage(scope: String, promise: Promise) = call(promise) {
        whisper.activate(scope); null
    }

    @ReactMethod fun languageStatus(scope: String, promise: Promise) = call(promise) { whisper.status(scope) }

    @ReactMethod fun configureLanguage(scope: String, field: String, value: String, promise: Promise) =
        call(promise) { whisper.configure(scope, field, value); null }

    @ReactMethod fun whisperModel(scope: String, action: String, promise: Promise) =
        call(promise) { whisper.modelAction(scope, action); null }

    @ReactMethod fun lyricsWhisperStatus(promise: Promise) = call(promise) { whisper.lyricsStatus() }

    @ReactMethod fun downloadLyricsWhisperModel(promise: Promise) = call(promise) { whisper.downloadLyricsModel(); null }

    @ReactMethod fun generateLyrics(scope: String, uri: String, id: String, promise: Promise) {
        if (!lyricsJob.compareAndSet(null, id)) {
            promise.reject("LYRICS", "Ya se está generando otra letra.")
            return
        }
        lyricsWorker.execute {
            call(promise) {
                try { whisper.transcribeLyrics(scope, Uri.parse(uri)) { lyricsJob.get() != id } }
                finally { lyricsJob.compareAndSet(id, null) }
            }
        }
    }

    @ReactMethod fun cancelLyricsWhisper(id: String) { lyricsJob.compareAndSet(id, null) }

    @ReactMethod fun queueWhisper(scope: String, uri: String, fingerprint: String, title: String,
        automatic: Boolean, promise: Promise) = call(promise) {
        whisper.enqueue(scope, uri, fingerprint, title, automatic); null
    }

    @ReactMethod fun cancelWhisper(scope: String, fingerprint: String, promise: Promise) =
        call(promise) { whisper.cancel(scope, fingerprint); null }

    @ReactMethod fun languageEvidence(scope: String, uri: String, fingerprint: String, includeWhisper: Boolean,
        promise: Promise) {
        languageReader.execute { call(promise) {
            check(RustAutoMix.available)
            val source = Uri.parse(uri)
            require(source.scheme in listOf("file", "content"))
            RustAutoMix.withLocalPath(context, source) { path ->
                val db = RustAutoMix.database(context)
                // Turning recognition off leaves this recording's saved timing evidence available.
                val transcript = if (includeWhisper && whisper.isScope(scope)) WhisperNative.read(db, scope, path, fingerprint) else null
                JSONObject().put("whisper", transcript?.let(::JSONObject))
                    .put("lrc", WhisperNative.readLrc(db, scope, path, fingerprint)?.let(::JSONObject)).toString()
            }
        } }
    }

    @ReactMethod fun storeMashupLrc(scope: String, uri: String, fingerprint: String, record: String, promise: Promise) {
        languageReader.execute { call(promise) {
            check(RustAutoMix.available && whisper.isScope(scope))
            val source = Uri.parse(uri)
            require(source.scheme in listOf("file", "content"))
            RustAutoMix.withLocalPath(context, source) { path ->
                WhisperNative.storeLrc(RustAutoMix.database(context), scope, path, fingerprint, record)
            }
        } }
    }

    @ReactMethod fun storeLanguageEvents(scope: String, uri: String, fingerprint: String, kind: String, events: String, promise: Promise) {
        languageReader.execute { call(promise) {
            check(RustAutoMix.available && whisper.isScope(scope) && (kind == "lrc" || whisper.canRead(scope)))
            val source = Uri.parse(uri)
            require(source.scheme in listOf("file", "content"))
            RustAutoMix.withLocalPath(context, source) { path ->
                WhisperNative.storeEvents(RustAutoMix.database(context), scope, path, fingerprint, kind, events)
            }
        } }
    }

    @ReactMethod fun readMashupLrc(uriString: String, sidecar: Boolean, promise: Promise) {
        languageReader.execute { call(promise) {
            val uri = Uri.parse(uriString)
            val input = if (sidecar) {
                val original = uri.path?.takeIf { uri.scheme == "file" }?.let(::File)
                original?.let { file ->
                    listOf("lrc", "LRC").firstNotNullOfOrNull { extension ->
                        File(file.parentFile, file.nameWithoutExtension + "." + extension).takeIf { it.isFile }
                    }
                }?.inputStream()
            } else {
                require(uri.scheme in listOf("file", "content"))
                context.contentResolver.openInputStream(uri)
            }
            input?.buffered()?.use {
                val buffer = ByteArray(524289)
                var size = 0
                while (size < buffer.size) {
                    val read = it.read(buffer, size, buffer.size - size)
                    if (read < 0) break
                    size += read
                }
                require(size < buffer.size) { "El archivo LRC supera 512 KiB." }
                String(buffer, 0, size, Charsets.UTF_8)
            }
        } }
    }
    @ReactMethod fun release(scope: String, session: String) {
        sessions.remove(session)
        main.post { if (preview.owner == session) preview.stop() }
        worker.execute { files(scope).release(session) }
    }
    override fun onHostResume() {}
    override fun onHostPause() { main.post { preview.stop() } }
    override fun onHostDestroy() { main.post { preview.stop() } }
    override fun invalidate() {
        sessions.clear()
        lyricsJob.set(null)
        lyricsWorker.shutdown()
        if (PreparationService.optionalQueue === whisper.provider) {
            PreparationService.optionalQueue = null
            whisper.activate("")
        }
        context.removeLifecycleEventListener(this)
        main.post { preview.stop() }
        worker.shutdown()
        profileReader.shutdown()
        languageReader.shutdown()
        super.invalidate()
    }
}

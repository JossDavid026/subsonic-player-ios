package com.subsonic.player.stems

import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.Process
import com.doublesymmetry.trackplayer.automix.AutoMixLibrary
import com.doublesymmetry.trackplayer.automix.LiveStemPlayback
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.facebook.react.uimanager.ViewManager
import com.subsonic.player.BuildConfig
import java.io.File
import java.util.concurrent.Executors
import org.json.JSONArray
import org.json.JSONObject

class StemPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(StemModule(reactContext), DownloadAudioModule(reactContext))
    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

internal class StemModule(private val context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val library = StemLibrary(context.applicationContext)
    private val playlists = PlaylistStemQueue(context)
    private val main = Handler(Looper.getMainLooper())
    private val audio = context.getSystemService(AudioManager::class.java)

    init {
        LiveStemPlayback.preparedDraft = library::playbackDraft
    }

    override fun getName() = "OfflineStems"

    private fun call(promise: Promise, action: () -> Any?) {
        main.post {
            try {
                promise.resolve(action())
            } catch (error: Exception) {
                promise.reject("STEMS", error.message, error)
            }
        }
    }

    @ReactMethod
    fun status(uri: String?, promise: Promise) = call(promise) { stemStatus(uri, null) }

    @ReactMethod
    fun stemSongStatus(uri: String?, songId: String, promise: Promise) = call(promise) { stemStatus(uri, songId) }

    private fun stemStatus(uri: String?, songId: String?): WritableMap {
        val file = uri?.let(library::localFile)
        val item = file?.let { library.entry(it) }
        val single = playlists.singleTrack(songId)
        val pendingSingle = single?.done == false
        val draft = LiveStemPlayback.draft?.takeIf { it.original == file?.path && it.identity == item?.identity }
        return Arguments.createMap().apply {
            putBoolean("available", StemNative.available)
            putString("phase", if (pendingSingle) "separate" else item?.phase ?: "none")
            putInt("done", item?.done ?: 0)
            putInt("total", item?.total ?: 0)
            putString("error", if (item?.phase in listOf("separate", "ready")) item?.error else single?.reason ?: item?.error)
            putBoolean("hasStems", library.hasStems(item))
            putString("quality", item?.let(library::storageQuality))
            putBoolean("active", item != null && PreparationService.active(item.task))
            putBoolean("fast", PreparationService.fast(context, PreparationKind.STEMS))
            if (!BuildConfig.TV_RELEASE) {
                putBoolean("accelerated", PreparationService.prefersNnapi(context))
                putBoolean("whilePlaying", PreparationService.stemsWhilePlaying(context))
                val preparation = item?.preparation?.takeIf { it.engine != null }
                putString("engine", preparation?.engine)
                putString("engineReason", preparation?.reason)
                if (preparation == null) putNull("preparationMs") else putDouble("preparationMs", preparation.elapsedMs.toDouble())
            }
            putBoolean("plugged", PreparationService.plugged(context))
            putInt("remaining", library.pending().size + if (pendingSingle || PreparationService.transferring()) 1 else 0)
            putProgress(PreparationService.progress(PreparationKind.STEMS))
            putArray("gains", Arguments.createArray().apply { item?.gains?.forEach { pushInt(it) } })
            putInt("muted", item?.muted ?: 0)
            putArray("editedGains", Arguments.createArray().apply {
                (draft?.gains ?: item?.takeIf { it.saved }?.approvedGains).orEmpty().forEach { pushInt(it) }
            })
            putInt("editedMuted", draft?.muted ?: item?.takeIf { it.saved }?.approvedMuted ?: 0)
            putBoolean("playing", item != null && StemAudio.playing(item.task))
            putBoolean("waitingForPlayback", StemAudio.busy(audio) &&
                (item?.isRender == true || !PreparationService.stemsWhilePlaying(context)))
            putBoolean("compared", item?.compared == true)
            putBoolean("saved", item?.saved == true)
        }
    }

    private fun emit(event: String, value: Any): Boolean {
        if (!context.hasActiveReactInstance()) return false
        context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(event, value)
        return true
    }

    @ReactMethod
    fun configurePlaylistStems(scope: String, waiting: String?, promise: Promise) = call(promise) {
        PreparationService.configurePlaylist(context, scope, waiting, { ticket, song ->
            if (!context.hasActiveReactInstance()) return@configurePlaylist false
            val payload = Arguments.createMap().apply {
                putString("ticket", ticket)
                putString("scope", scope)
                putString("song", song)
            }
            HeadlessJsTaskContext.getInstance(context).startTask(HeadlessJsTaskConfig("PlaylistStemDownload", payload, 0, true))
            true
        }, { ticket -> emit("StemTransferPaused", ticket) })
        null
    }

    @ReactMethod
    fun enqueuePlaylistStems(id: String, name: String, entries: String, force: Boolean, promise: Promise) = call(promise) {
        check(StemNative.available) { "Stems requiere Android de 64 bits." }
        playlists.enqueue(id, name, JSONArray(entries), force)
        PreparationService.playlistChanged(context)
        null
    }

    @ReactMethod
    fun controlPlaylistStems(id: String, mode: String, promise: Promise) = call(promise) {
        playlists.action(id, mode)
        PreparationService.playlistChanged(context)
        null
    }

    @ReactMethod
    fun prioritizePlaylistStem(id: String, task: String, promise: Promise) = call(promise) {
        playlists.prioritize(id, task)
        PreparationService.playlistChanged(context)
        null
    }

    @ReactMethod
    fun enqueueStemSong(encoded: String, uri: String?, quality: String, promise: Promise) = call(promise) {
        check(StemNative.available) { "Stems requiere Android de 64 bits." }
        val song = JSONObject(encoded)
        val file = uri?.takeUnless { song.getString("id").startsWith("local-") }?.let(library::localFile)
        if (file?.isFile == true) {
            library.enqueue(file, song.getString("title"), quality = quality, prioritize = true)
        } else {
            playlists.enqueueSingle(song, uri, quality)
            PreparationService.playlistChanged(context)
        }
        null
    }

    @ReactMethod
    fun finishPlaylistStemDownload(ticket: String, uri: String?, error: String?, promise: Promise) = call(promise) {
        if (uri != null) library.localFile(uri)
        PreparationService.finishPlaylistTransfer(context, ticket, uri, error)
        null
    }

    @ReactMethod
    fun playlistStemsStatus(selected: String?, promise: Promise) = call(promise) {
        val (active, progress) = PreparationService.playlistWork() ?: (null to null)
        JSONObject().apply {
            put("available", StemNative.available)
            put("fast", PreparationService.fast(context, PreparationKind.STEMS))
            if (!BuildConfig.TV_RELEASE) {
                put("accelerated", PreparationService.prefersNnapi(context))
                put("whilePlaying", PreparationService.stemsWhilePlaying(context))
            }
            put("plugged", PreparationService.plugged(context))
            put("playing", StemAudio.busy(audio))
            put("networkWaiting", PreparationService.playlistNetworkWaiting())
            val batches = playlists.read()
            val priority = playlists.prioritized(batches.filter { it.pending })?.track?.task
            put("batches", JSONArray(batches.filter { !it.single || it.id == selected }.map { batch ->
                val item = active?.takeIf { it.batch.id == batch.id && playlists.isCurrent(it) }
                val position = item?.index ?: batch.tracks.indexOfFirst { !it.done }.takeIf { it >= 0 }
                val percent = batch.percent(item?.index, progress?.percent)
                JSONObject().put("id", batch.id).put("name", batch.name).put("mode", batch.mode)
                    .put("total", batch.tracks.size).put("ready", batch.tracks.count { it.state == "ready" })
                    .put("failed", batch.tracks.count { it.state == "failed" }).put("percent", percent)
                    .put("missing", batch.tracks.count { !it.done && it.uri == null })
                    .put("position", position?.plus(1)).put("active", item != null)
                    .put("stage", if (item != null) progress?.stage else null)
                    .apply {
                        if (selected == batch.id) put("tracks", JSONArray(batch.tracks.mapIndexed { index, track ->
                            val state = when {
                                track.done -> track.state
                                item?.index == index -> "processing"
                                batch.mode == "cancelled" -> "cancelled"
                                track.uri == null -> "missing"
                                else -> "pending"
                            }
                            JSONObject().put("id", track.task).put("title", track.title).put("state", state)
                                .put("priority", track.task == priority)
                                .put("skipped", track.skipped).put("reason", track.reason)
                                .put("percent", if (item?.index == index) maxOf(track.percent, progress?.percent ?: 0) else track.percent)
                                .apply {
                                    if (!BuildConfig.TV_RELEASE) putStemPreparation(track.preparation?.takeIf { it.engine != null })
                                }
                        }))
                    }
            }))
        }.toString()
    }

    @ReactMethod
    fun beginStemTransfer(title: String, promise: Promise) = call(promise) {
        PreparationService.beginTransfer(context, title) { ticket ->
            if (context.hasActiveReactInstance()) {
                context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("StemTransferPaused", ticket)
            }
        }
    }

    @ReactMethod
    fun stemTransferProgress(ticket: String, percent: Int, promise: Promise) = call(promise) {
        PreparationService.reportTransfer(ticket, 4, percent)
    }

    @ReactMethod
    fun endStemTransfer(ticket: String, promise: Promise) = call(promise) {
        PreparationService.endTransfer(ticket)
        null
    }

    @ReactMethod
    fun publishStemDownload(ticket: String, temporary: String, destination: String, expected: String, bytes: Double, promise: Promise) {
        AutoMixLibrary.publish(temporary, destination, expected, bytes, promise) { stage, percent ->
            PreparationService.reportTransfer(ticket, stage, percent)
        }
    }

    @ReactMethod
    fun setAutoMixScope(scope: String, promise: Promise) = call(promise) {
        if (AutoMixQueue(context).activate(scope)) {
            PreparationService.progress(PreparationKind.AUTOMIX)?.let { PreparationService.interrupt(it.task) }
            PreparationService.resume(context)
        }
        null
    }

    @ReactMethod
    fun setFast(kind: String, fast: Boolean, promise: Promise) = call(promise) {
        PreparationService.setFast(context, PreparationKind.valueOf(kind), fast)
        null
    }

    @ReactMethod
    fun setStemAcceleration(enabled: Boolean, promise: Promise) = call(promise) {
        PreparationService.setStemAcceleration(context, enabled)
        null
    }

    @ReactMethod
    fun setStemsWhilePlaying(enabled: Boolean, promise: Promise) = call(promise) {
        PreparationService.setStemsWhilePlaying(context, enabled)
        null
    }

    @ReactMethod
    fun autoMixStatus(promise: Promise) = call(promise) {
        val state = AutoMixQueue(context).read()
        Arguments.createMap().apply {
            putBoolean("fast", PreparationService.fast(context, PreparationKind.AUTOMIX))
            putBoolean("plugged", PreparationService.plugged(context))
            putBoolean("paused", state.paused)
            putInt("total", state.total)
            putInt("remaining", state.items.size)
            putInt("failures", state.failures)
            putProgress(PreparationService.progress(PreparationKind.AUTOMIX))
        }
    }

    @ReactMethod
    fun prepareAutoMix(songs: ReadableArray, promise: Promise) = call(promise) {
        val items = (0 until songs.size()).map { index ->
            val song = requireNotNull(songs.getMap(index))
            val uri = requireNotNull(song.getString("uri"))
            library.localFile(uri)
            AnalysisItem(uri, requireNotNull(song.getString("id")), requireNotNull(song.getString("title")))
        }
        AutoMixQueue(context).enqueue(items, start = true)
        PreparationService.resume(context)
        null
    }

    @ReactMethod
    fun onAutoMixDownload(uri: String, id: String, title: String, promise: Promise) = call(promise) {
        if (PreparationService.autoMixEnabled(context)) {
            library.localFile(uri)
            AutoMixQueue(context).enqueue(listOf(AnalysisItem(uri, id, title)), start = false)
            PreparationService.resume(context)
        }
        null
    }

    @ReactMethod
    fun pauseAutoMix(promise: Promise) = call(promise) {
        AutoMixQueue(context).pause()
        PreparationService.progress(PreparationKind.AUTOMIX)?.let { PreparationService.interrupt(it.task) }
        null
    }

    private fun WritableMap.putProgress(progress: PreparationProgress?) {
        if (progress == null) {
            putNull("progress")
            return
        }
        putMap("progress", Arguments.createMap().apply {
            putString("stage", progress.stage)
            putString("title", progress.title)
            putInt("percent", progress.percent)
            if (progress.seconds == null) putNull("seconds") else putInt("seconds", progress.seconds)
        })
    }

    @ReactMethod
    fun enqueue(uri: String, title: String, promise: Promise) = call(promise) {
        check(StemNative.available) { "Stems requiere Android de 64 bits." }
        library.enqueue(library.localFile(uri), title)
        null
    }

    @ReactMethod
    fun enqueueDownloaded(uri: String, title: String, ticket: String?, promise: Promise) = call(promise) {
        check(StemNative.available) { "Stems requiere Android de 64 bits." }
        if (ticket != null && !PreparationService.validTransfer(ticket)) return@call false
        library.enqueue(library.localFile(uri), title, downloaded = true)
        if (ticket != null) PreparationService.endTransfer(ticket)
        true
    }

    @ReactMethod
    fun enqueueQuality(uri: String, title: String, quality: String, ticket: String?, promise: Promise) = call(promise) {
        check(StemNative.available) { "Stems requiere Android de 64 bits." }
        if (ticket != null && !PreparationService.validTransfer(ticket)) return@call false
        require(quality in setOf("flac", "opus192", "opus128"))
        library.enqueue(library.localFile(uri), title, downloaded = ticket != null, quality = quality)
        if (ticket != null) PreparationService.endTransfer(ticket)
        true
    }

    @ReactMethod
    fun setLiveMix(uri: String, gains: ReadableArray, muted: Int, promise: Promise) = call(promise) {
        val file = library.localFile(uri)
        val item = library.entry(file)
        if (item == null || !library.hasStems(item) || item.phase in listOf("separate", "render", "compare")) return@call false
        LiveStemPlayback.set(library.liveDraft(file, item, gains.integers(), muted))
    }

    @ReactMethod
    fun saveLiveMix(uri: String, gains: ReadableArray, muted: Int, promise: Promise) {
        main.post {
            try {
                val file = library.localFile(uri)
                check(file !in pendingSaves) { "Ya se está guardando una remezcla." }
                val item = requireNotNull(library.entry(file))
                require(library.hasStems(item) && item.phase in listOf("ready", "failed")) {
                    "Prepara los stems de esta descarga."
                }
                val draft = library.liveDraft(file, item, gains.integers(), muted)
                if (draft.unity) {
                    library.useOriginal(file)
                    promise.resolve(null)
                    return@post
                }
                val ticket = Any()
                pendingSaves[file] = ticket
                saveWorker.execute {
                    val staged = runCatching { library.renderSave(draft) }
                    main.post {
                        try {
                            check(pendingSaves[file] === ticket) { "El guardado se canceló." }
                            library.publishSave(file, item, draft, staged.getOrThrow())
                            promise.resolve(null)
                        } catch (error: Exception) {
                            promise.reject("STEMS", error.message, error)
                        } catch (error: LinkageError) {
                            promise.reject("STEMS", "No se pudo cargar el motor de stems.", error)
                        } finally {
                            staged.getOrNull()?.delete()
                            if (pendingSaves[file] === ticket) pendingSaves.remove(file)
                        }
                    }
                }
            } catch (error: Exception) {
                promise.reject("STEMS", error.message, error)
            }
        }
    }

    private fun ReadableArray.integers() = List(size()) { getInt(it) }

    @ReactMethod
    fun requestMix(uri: String, gains: ReadableArray, promise: Promise) = call(promise) {
        check(!StemAudio.busy(audio)) { "Pausa la reproducción para preparar la comparación." }
        library.requestMix(library.localFile(uri), gains.integers())
        null
    }

    @ReactMethod
    fun requestStemComparison(uri: String, gains: ReadableArray, muted: Int, promise: Promise) = call(promise) {
        check(!StemAudio.busy(audio)) { "Pausa la reproducción para preparar la comparación." }
        library.requestMix(library.localFile(uri), gains.integers(), muted)
        null
    }

    @ReactMethod
    fun compare(uri: String, promise: Promise) = call(promise) {
        val file = library.localFile(uri)
        val item = requireNotNull(library.entry(file))
        check(item.phase == "compare") { "Prepara primero la comparación." }
        StemAudio.play(context, File(library.candidate(item), "ab.wav"), item.task) {
            library.markCompared(file, item)
        }
        null
    }

    @ReactMethod
    fun stopComparison(promise: Promise) = call(promise) { StemAudio.stop(); null }

    @ReactMethod
    fun approve(uri: String, promise: Promise) = call(promise) { library.approve(library.localFile(uri)); null }

    @ReactMethod
    fun cancel(uri: String, promise: Promise) = call(promise) {
        StemAudio.stop()
        library.cancel(library.localFile(uri))
        null
    }

    @ReactMethod
    fun useOriginal(uri: String, promise: Promise) = call(promise) {
        val file = library.localFile(uri)
        pendingSaves.remove(file)
        val item = library.entry(file)
        library.useOriginal(file)
        if (item != null && library.hasStems(item)) {
            LiveStemPlayback.set(library.liveDraft(file, item, List(4) { 0 }, 0))
        } else {
            LiveStemPlayback.clear(file.path)
        }
        null
    }

    @ReactMethod
    fun resolve(uri: String, promise: Promise) = call(promise) {
        if (StemNative.available) library.resolve(library.localFile(uri)) else null
    }

    companion object {
        private val saveWorker = Executors.newSingleThreadExecutor { run ->
            Thread({
                Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
                run.run()
            }, "SaveStemMix")
        }
        private val pendingSaves = mutableMapOf<File, Any>() // Main looper only.
    }
}

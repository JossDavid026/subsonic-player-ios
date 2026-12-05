package com.subsonic.player.stems

import android.content.Context
import android.net.Uri
import android.system.Os
import com.doublesymmetry.trackplayer.automix.LiveStemPlayback
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.util.UUID

internal data class StemPreparation(val elapsedMs: Long, val engine: String? = null, val reason: String? = null)

internal fun JSONObject.putStemPreparation(preparation: StemPreparation?) =
    put("preparationMs", preparation?.elapsedMs).put("engine", preparation?.engine).put("engineReason", preparation?.reason)

internal fun JSONObject.stemPreparation(): StemPreparation? = optLong("preparationMs", -1).takeIf { it >= 0 }?.let {
    StemPreparation(it, optString("engine").takeIf(String::isNotEmpty), optString("engineReason").takeIf(String::isNotEmpty))
}

internal data class StemEntry(
    val identity: String,
    val task: String,
    val title: String,
    val phase: String,
    val hash: String = "",
    val gains: List<Int> = emptyList(),
    val done: Int = 0,
    val total: Int = 0,
    val error: String = "",
    val compared: Boolean = false,
    val saved: Boolean = false,
    val downloaded: Boolean = false,
    val cacheRun: String = "",
    val muted: Int = 0,
    val approvedGains: List<Int> = emptyList(),
    val approvedMuted: Int = 0,
    val quality: String? = null,
    val approvedIdentity: String? = null,
    val preparation: StemPreparation? = null,
    val priority: Long = 0,
) {
    val isRender: Boolean get() = phase == "render"

    fun encode() = JSONObject()
        .put("identity", identity).put("task", task).put("title", title).put("phase", phase)
        .put("hash", hash).put("gains", JSONArray(gains)).put("done", done).put("total", total)
        .put("error", error).put("compared", compared).put("saved", saved).put("downloaded", downloaded)
        .put("cacheRun", cacheRun).put("muted", muted)
        .put("approvedGains", JSONArray(approvedGains)).put("approvedMuted", approvedMuted).put("quality", quality).put("approvedIdentity", approvedIdentity)
        .putStemPreparation(preparation).put("priority", priority).toString()

    companion object {
        fun decode(json: String): StemEntry = JSONObject(json).run {
            val values = getJSONArray("gains")
            val approved = optJSONArray("approvedGains")
            StemEntry(getString("identity"), getString("task"), getString("title"), getString("phase"),
                getString("hash"), List(values.length()) { values.getInt(it) },
                getInt("done"), getInt("total"), getString("error"), getBoolean("compared"), getBoolean("saved"),
                optBoolean("downloaded"), optString("cacheRun"), optInt("muted"),
                if (approved == null) emptyList() else List(approved.length()) { approved.getInt(it) }, optInt("approvedMuted"), optString("quality").takeIf(String::isNotEmpty), optString("approvedIdentity").takeIf(String::isNotEmpty),
                stemPreparation(), optLong("priority"))
        }
    }
}

internal class StemLibrary(private val context: Context) {
    private val preferences = context.getSharedPreferences("stems-scnet-v1", Context.MODE_PRIVATE)
    val cache = File(context.cacheDir, "stems/scnet-int8-98228931-v1")
    private val candidates = File(context.cacheDir, "stems/candidates")
    private val approved = File(context.noBackupFilesDir, "stems/approved")

    fun localFile(uri: String): File {
        val parsed = Uri.parse(uri)
        require(parsed.scheme == "file")
        val file = File(requireNotNull(parsed.path)).canonicalFile
        val downloadDir = File(context.filesDir, "music_cache").canonicalFile
        val parent = file.parentFile
        val profileDownloadDir = parent != null && parent.parentFile == downloadDir.parentFile &&
            parent.name.matches(Regex("music_cache\\.tv\\.[0-9a-f]{24}"))
        require(parent == downloadDir || profileDownloadDir) { "Elige una descarga local de Disaylix." }
        return file
    }

    fun entry(file: File, key: String = file.path): StemEntry? = synchronized(lock) {
        val item = raw(key) ?: return null
        if (item.identity != identity(file)) return null
        item
    }

    fun cacheFor(run: String): File = if (run.isEmpty()) cache else File(cache, "reprocessed/$run")

    fun stemDirectory(item: StemEntry): File = File(cacheFor(item.cacheRun), item.hash)

    fun storageQuality(item: StemEntry): String? = runCatching {
        val directory = stemDirectory(item)
        val quality = JSONObject(File(directory, "storage.json").readText()).getString("quality")
        val extension = when (quality) {
            "flac" -> "flac"
            "opus192", "opus128" -> "opus"
            else -> return null
        }
        if (listOf("drums", "bass", "other", "vocals").all { File(directory, "$quality-$it.$extension").length() > 0 }) quality
        else null
    }.getOrNull()

    fun hasStems(item: StemEntry?): Boolean {
        if (item == null || item.hash.isEmpty() || item.total <= 0 || item.done != item.total) return false
        val directory = stemDirectory(item)
        return storageQuality(item) != null || File(directory, "audio.json").isFile && File(directory, "source.f32").isFile &&
            (0 until item.total).all { File(directory, "chunk-$it.f32").isFile }
    }

    fun publishPlaylist(file: File, key: String, original: String, track: PlaylistStemTrack,
        hash: String, chunks: Int, preparation: StemPreparation?,
    ): Boolean = synchronized(lock) {
        check(identity(file) == original) { "El archivo cambió durante la preparación." }
        val current = entry(file, key)
        if (current?.phase == "separate" || current?.phase == "render") return false
        val cacheRun = if (track.force) track.task else current?.cacheRun.orEmpty()
        save(key, StemEntry(original, track.task, track.title, "ready", hash, done = chunks,
            total = chunks, saved = current?.saved == true, cacheRun = cacheRun,
            approvedGains = current?.approvedGains.orEmpty(), approvedMuted = current?.approvedMuted ?: 0, quality = track.quality, approvedIdentity = current?.approvedIdentity,
            preparation = preparation))
        current?.let {
            candidate(it).deleteRecursively()
            if (it.cacheRun.isNotEmpty() && it.cacheRun != cacheRun) cacheFor(it.cacheRun).deleteRecursively()
        }
        true
    }

    fun enqueue(file: File, title: String, downloaded: Boolean = false, quality: String? = null, prioritize: Boolean = false): Unit = synchronized(lock) {
        val identity = requireNotNull(identity(file)) { "La descarga ya no está disponible." }
        val current = entry(file)
        val priority = if (prioritize) System.currentTimeMillis() else 0L
        if (current?.phase == "separate") {
            if (prioritize) save(file, current.copy(priority = priority))
            PreparationService.resume(context)
            return
        }
        val task = UUID.randomUUID().toString()
        val next = current?.takeIf { quality != null && hasStems(it) }?.copy(
            task = task, phase = "separate", quality = quality, compared = false, error = "", downloaded = downloaded,
        ) ?: StemEntry(identity, task, title, "separate", saved = current?.saved == true, downloaded = downloaded,
            approvedGains = current?.approvedGains.orEmpty(), approvedMuted = current?.approvedMuted ?: 0, quality = quality, approvedIdentity = current?.approvedIdentity)
        save(file, next.copy(priority = priority))
        try {
            PreparationService.resume(context)
        } catch (error: Exception) {
            save(file, current)
            throw error
        }
        current?.let { candidate(it).deleteRecursively() }
    }

    fun publishTranscodedAudio(source: File, destination: File) = synchronized(lock) {
        val item = entry(destination)
        check(item?.phase !in listOf("separate", "render")) { "Espera a que termine la preparación de stems." }
        Os.rename(source.path, destination.path)
        if (item != null) {
            runCatching {
                save(destination, item.copy(
                    identity = requireNotNull(identity(destination)),
                    approvedIdentity = item.approvedIdentity ?: item.identity,
                ))
            }.onFailure { android.util.Log.w("Stems", "No se pudo asociar los stems a la descarga convertida", it) }
        }
    }

    fun requestMix(file: File, gains: List<Int>, muted: Int = 0) = synchronized(lock) {
        validateMix(gains, muted)
        require(muted != 0 || gains.any { it != 0 })
        val item = requireNotNull(entry(file)) { "Prepara los stems de esta descarga." }
        require(hasStems(item)) { "La caché de stems se liberó." }
        require(item.phase != "separate" && item.phase != "render") { "Ya hay trabajo en curso." }
        save(file, item.copy(task = UUID.randomUUID().toString(), phase = "render", gains = gains, muted = muted, compared = false, error = ""))
        try {
            PreparationService.resume(context)
        } catch (error: Exception) {
            save(file, item)
            throw error
        }
        candidate(item).deleteRecursively()
    }

    fun candidate(item: StemEntry) = File(candidates, item.task)

    fun markCompared(file: File, item: StemEntry) {
        update(file, item) { it.copy(compared = true) }
    }

    fun approve(file: File) = synchronized(lock) {
        val item = requireNotNull(entry(file))
        require(item.phase == "compare" && item.compared) { "Escucha la comparación antes de guardar." }
        val staged = File(candidate(item), "mix.wav")
        require(staged.isFile) { "La vista previa caducó. Prepárala de nuevo." }
        val destination = approvedFile(file, item)
        check(approved.isDirectory || approved.mkdirs())
        Os.rename(staged.absolutePath, destination.absolutePath)
        save(file, item.copy(phase = "ready", compared = false, saved = true,
            approvedGains = item.gains, approvedMuted = item.muted))
        candidate(item).deleteRecursively()
    }

    fun liveDraft(file: File, item: StemEntry, gains: List<Int>, muted: Int): LiveStemPlayback.Draft {
        validateMix(gains, muted)
        return LiveStemPlayback.Draft(file.path, approvedFile(file, item).canonicalPath, item.identity,
            stemDirectory(item).path, gains, muted)
    }

    fun renderSave(draft: LiveStemPlayback.Draft): File {
        check(approved.isDirectory || approved.mkdirs() || approved.isDirectory)
        val temporary = File.createTempFile("stem-mix-", ".part", approved)
        try {
            val (drums, bass, other, voice) = draft.gains
            StemNative.saveMix(draft.directory, draft.original, temporary.path, drums, bass, other, voice, draft.muted)
            return temporary
        } catch (error: Exception) {
            temporary.delete()
            throw error
        } catch (error: LinkageError) {
            temporary.delete()
            throw error
        }
    }

    fun publishSave(file: File, expected: StemEntry, draft: LiveStemPlayback.Draft, temporary: File) = synchronized(lock) {
        val current = entry(file)
        check(current == expected) { "Los stems cambiaron durante el guardado. Inténtalo de nuevo." }
        Os.rename(temporary.path, draft.approved)
        save(file, expected.copy(approvedGains = draft.gains, approvedMuted = draft.muted, saved = true))
    }

    private fun validateMix(gains: List<Int>, muted: Int) {
        require(gains.size == 4 && gains.all { it in -6..6 } && muted in 0..15)
    }

    fun useOriginal(file: File) = synchronized(lock) {
        val item = raw(file.path) ?: return
        // Leaving the saved file in place lets already built playback queues finish.
        save(file, item.copy(saved = false))
    }

    fun cancel(file: File): Unit = synchronized(lock) {
        val item = entry(file) ?: return
        if (item.phase !in listOf("separate", "render", "compare")) return
        save(file, item.copy(task = UUID.randomUUID().toString(),
            phase = if (item.hash.isEmpty()) "none" else "ready", compared = false, error = ""))
        if (PreparationService.active(item.task)) PreparationService.interrupt(item.task)
        else candidate(item).deleteRecursively()
    }

    fun resolve(file: File): String? = synchronized(lock) {
        val item = entry(file)
        val prepared = hasStems(item)
        LiveStemPlayback.markPrepared(file.path, prepared)
        if (item?.saved != true) return null
        val mix = approvedFile(file, item)
        if (!mix.isFile) return null
        val path = mix.canonicalPath
        LiveStemPlayback.registerApproved(path, file.path)
        LiveStemPlayback.markPrepared(path, prepared)
        Uri.fromFile(mix).toString()
    }

    fun playbackDraft(original: String, usingApproved: Boolean): LiveStemPlayback.Draft? = synchronized(lock) {
        val file = File(original)
        val item = entry(file) ?: return null
        if (!hasStems(item)) return null
        val saved = item.saved && item.approvedGains.size == 4
        // Older saved WAVs can exist without the gain metadata needed to reconstruct them.
        if (usingApproved && !saved) return null
        if (saved) liveDraft(file, item, item.approvedGains, item.approvedMuted)
        else liveDraft(file, item, List(4) { 0 }, 0)
    }

    fun pending(): List<Pair<File, StemEntry>> = synchronized(lock) {
        preferences.all.mapNotNull { (path, value) ->
            val file = File(path)
            val item = runCatching { StemEntry.decode(value as String) }.getOrNull() ?: return@mapNotNull null
            if (item.phase != "separate" && item.phase != "render") return@mapNotNull null
            if (item.identity == identity(file)) file to item
            else {
                save(file, null)
                null
            }
        }
    }

    fun update(file: File, expected: StemEntry, change: (StemEntry) -> StemEntry): Boolean = synchronized(lock) {
        val current = entry(file)
        if (current?.task != expected.task) return false
        save(file, change(current))
        true
    }

    fun model(): File {
        val directory = File(context.noBackupFilesDir, "stems/model")
        val name = "scnet.int8.onnx"
        val target = File(directory, name)
        if (target.length() == 12_900_277L) return target
        check(directory.isDirectory || directory.mkdirs())
        val temporary = File(directory, "$name.part")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            context.assets.open("stems/$name").use { input ->
                java.security.DigestInputStream(input, digest).use { verified ->
                    temporary.outputStream().use { verified.copyTo(it) }
                }
            }
            check(digest.digest().toHex() == "98228931494151762a1c4ab1ec7899a894b1f81fd4a509921a9d2f9bacc50845") {
                "El SHA-256 de SCNet no coincide."
            }
            Os.rename(temporary.absolutePath, target.absolutePath)
            return target
        } finally {
            temporary.delete()
        }
    }

    private fun raw(key: String): StemEntry? =
        preferences.getString(key, null)?.let { runCatching { StemEntry.decode(it) }.getOrNull() }

    private fun save(file: File, item: StemEntry?) = save(file.path, item)

    private fun save(key: String, item: StemEntry?) {
        val ok = preferences.edit().putString(key, item?.encode()).commit()
        check(ok) { "No se pudo guardar el estado de stems." }
    }

    private fun approvedFile(file: File, item: StemEntry): File = File(approved,
        MessageDigest.getInstance("SHA-256").digest("${file.path}\n${item.approvedIdentity ?: item.identity}".toByteArray()).toHex() + ".wav")

    companion object {
        private val lock = Any()

        fun identity(file: File): String? = runCatching {
            if (!file.isFile) return null
            val stat = Os.stat(file.absolutePath)
            "${stat.st_dev}:${stat.st_ino}:${stat.st_size}:${file.lastModified()}"
        }.getOrNull()

        private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
    }
}

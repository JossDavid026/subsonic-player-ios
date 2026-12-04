package com.subsonic.player.stems

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class PlaylistStemTrack(
    val song: JSONObject,
    val uri: String?,
    val force: Boolean,
    val task: String = UUID.randomUUID().toString(),
    val state: String = "pending",
    val reason: String? = null,
    val skipped: Boolean = false,
    val downloaded: Boolean = false,
    val blocks: Int = 0,
    val totalBlocks: Int = 0,
    val quality: String? = null,
    val preparation: StemPreparation? = null,
    val priority: Long = 0,
) {
    val title: String get() = song.getString("title")
    val done: Boolean get() = state == "ready" || state == "failed"
    val local: Boolean get() = song.getString("id").startsWith("local-")
    val percent: Int get() {
        val base = if (downloaded) 30 else 0
        return if (totalBlocks == 0) base else base + (10 + blocks * 89 / totalBlocks) * (100 - base) / 100
    }

    fun encode() = JSONObject().put("song", song).put("uri", uri).put("force", force)
        .put("task", task).put("state", state).put("reason", reason).put("skipped", skipped)
        .put("downloaded", downloaded).put("blocks", blocks).put("totalBlocks", totalBlocks).put("quality", quality)
        .putStemPreparation(preparation).put("priority", priority)

    companion object {
        fun decode(value: JSONObject) = PlaylistStemTrack(value.getJSONObject("song"),
            value.optionalString("uri"), value.getBoolean("force"), value.getString("task"),
            value.getString("state"), value.optionalString("reason"), value.optBoolean("skipped"),
            value.optBoolean("downloaded"), value.optInt("blocks"), value.optInt("totalBlocks"), value.optionalString("quality"),
            value.stemPreparation(), value.optLong("priority"))
    }
}

internal data class PlaylistStemBatch(
    val id: String,
    val name: String,
    val tracks: List<PlaylistStemTrack>,
    val mode: String = "running",
    val single: Boolean = false,
) {
    val pending: Boolean get() = mode == "running" && tracks.any { !it.done }

    fun percent(index: Int?, progress: Int?) = tracks.withIndex().sumOf { (row, track) ->
        if (track.done) 100 else maxOf(track.percent, if (row == index) progress ?: 0 else 0)
    } / tracks.size

    fun encode() = JSONObject().put("id", id).put("name", name).put("mode", mode).put("single", single)
        .put("tracks", JSONArray(tracks.map { it.encode() }))

    companion object {
        fun decode(value: JSONObject) = PlaylistStemBatch(value.getString("id"), value.getString("name"),
            value.getJSONArray("tracks").objects().map(PlaylistStemTrack::decode), value.getString("mode"), value.optBoolean("single"))
    }
}

internal data class PlaylistStemWork(val batch: PlaylistStemBatch, val index: Int) {
    val track: PlaylistStemTrack get() = batch.tracks[index]
}

internal class PlaylistStemQueue(context: Context) {
    private val prefs = context.getSharedPreferences("playlist-stems-v1", Context.MODE_PRIVATE)

    fun activate(scope: String) = synchronized(lock) {
        if (activeScope == scope) return@synchronized
        val saved = prefs.getString(scope, null)
        batches = saved?.let { JSONArray(it).objects().map(PlaylistStemBatch::decode) }.orEmpty()
        activeScope = scope
    }

    fun read() = synchronized(lock) { batches }

    fun singleTrack(songId: String?) = synchronized(lock) {
        if (songId == null) null else batches.firstOrNull { it.single && it.id == "song:$songId" }?.tracks?.singleOrNull()
    }

    fun prioritized(batches: List<PlaylistStemBatch>): PlaylistStemWork? = batches.asSequence().flatMap { batch ->
        batch.tracks.indices.asSequence().filter { !batch.tracks[it].done && batch.tracks[it].priority > 0 }
            .map { PlaylistStemWork(batch, it) }
    }.maxByOrNull { it.track.priority }

    fun prioritize(id: String, task: String) = synchronized(lock) {
        val batch = batches.find { it.id == id && it.mode == "running" } ?: return@synchronized
        val track = batch.tracks.find { it.task == task && it.state != "ready" } ?: return@synchronized
        val tracks = batch.tracks.map {
            if (it == track) it.copy(state = "pending", reason = null, priority = System.currentTimeMillis()) else it
        }
        save(batches.map { if (it.id == batch.id) it.copy(tracks = tracks) else it })
    }

    fun enqueueSingle(song: JSONObject, uri: String?, quality: String) = synchronized(lock) {
        checkNotNull(activeScope) { "Espera a que se cargue la biblioteca." }
        require(quality in setOf("flac", "opus192", "opus128"))
        val songId = song.getString("id")
        require(!songId.startsWith("local-") || uri != null) { "El archivo local no está disponible." }
        if (uri != null) require(android.net.Uri.parse(uri).scheme in listOf("file", "content"))
        val id = "song:$songId"
        val old = batches.find { it.id == id && it.single }?.tracks?.singleOrNull()
        val track = old?.takeIf { !it.done && it.quality == quality } ?: PlaylistStemTrack(song, uri, false, quality = quality)
        val requested = track.copy(priority = System.currentTimeMillis())
        save(batches.filterNot { it.id == id || (it.single && !it.pending) } + PlaylistStemBatch(id, track.title, listOf(requested), single = true))
    }

    fun enqueue(id: String, name: String, entries: JSONArray, force: Boolean) = synchronized(lock) {
        checkNotNull(activeScope) { "Espera a que se cargue la biblioteca." }
        require(entries.length() > 0) { "La playlist está vacía." }
        val previous = batches.find { it.id == id }
        check(previous == null || previous.mode == "cancelled" || previous.tracks.all { it.done }) { "La playlist ya está en cola." }
        val seen = mutableSetOf<String>()
        val tracks = entries.objects().map { entry ->
            val song = entry.getJSONObject("song")
            val uri = entry.optionalString("uri")
            val first = seen.add(song.getString("id"))
            val quality = entry.optionalString("quality")
            require(quality == null || quality in setOf("flac", "opus192", "opus128"))
            if (uri != null) require(android.net.Uri.parse(uri).scheme in listOf("file", "content"))
            if (uri == null && song.getString("id").startsWith("local-")) {
                PlaylistStemTrack(song, null, false, state = "failed", reason = "El archivo local no está disponible.")
            } else PlaylistStemTrack(song, uri, force && first, quality = quality)
        }
        save(batches.filterNot { it.id == id } + PlaylistStemBatch(id, name, tracks))
    }

    fun action(id: String, mode: String) = synchronized(lock) {
        require(mode in listOf("running", "paused", "cancelled"))
        val batch = batches.find { it.id == id } ?: return@synchronized
        if (batch.mode == "cancelled" || batch.tracks.all { it.done } || batch.mode == mode) return@synchronized
        save(batches.map { if (it.id == id) it.copy(mode = mode) else it })
    }

    fun isCurrent(work: PlaylistStemWork) = synchronized(lock) { find(work) != null }

    fun update(work: PlaylistStemWork, allowPaused: Boolean = false, change: (PlaylistStemTrack) -> PlaylistStemTrack): PlaylistStemBatch? = synchronized(lock) {
        val batch = find(work, allowPaused) ?: return@synchronized null
        val tracks = batch.tracks.toMutableList()
        val updated = change(tracks[work.index])
        if (updated == tracks[work.index]) return@synchronized null
        tracks[work.index] = updated
        val next = batch.copy(tracks = tracks)
        save(batches.map { if (it.id == batch.id) next else it })
        next.takeIf { it.tracks.all(PlaylistStemTrack::done) }
    }

    private fun find(work: PlaylistStemWork, allowPaused: Boolean = false) = batches.find {
        it.id == work.batch.id && (it.mode == "running" || (allowPaused && it.mode == "paused")) && it.tracks.getOrNull(work.index)?.let { track ->
            track.task == work.track.task && !track.done
        } == true
    }

    private fun save(next: List<PlaylistStemBatch>) {
        val scope = checkNotNull(activeScope)
        check(prefs.edit().putString(scope, JSONArray(next.map { it.encode() }).toString()).commit()) {
            "No se pudo guardar la cola de stems."
        }
        batches = next
    }

    companion object {
        private val lock = Any()
        private var activeScope: String? = null
        private var batches = emptyList<PlaylistStemBatch>()
    }
}

private fun JSONObject.optionalString(key: String) = if (isNull(key)) null else getString(key)
private fun JSONArray.objects() = List(length()) { getJSONObject(it) }

package com.subsonic.player.stems

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class AnalysisItem(val uri: String, val id: String, val title: String, val ticket: String = UUID.randomUUID().toString())

internal data class AnalysisQueue(
    val items: List<AnalysisItem> = emptyList(),
    val total: Int = 0,
    val failures: Int = 0,
    val paused: Boolean = false,
)

internal class AutoMixQueue(context: Context) {
    private val prefs = context.getSharedPreferences("automix-preparation", Context.MODE_PRIVATE)

    fun activate(scope: String): Boolean = synchronized(lock) {
        if (prefs.getString("scope", null) == scope) return false
        check(prefs.edit().putString("scope", scope).commit())
        true
    }

    private fun key() = "queue:" + prefs.getString("scope", "")

    fun read(): AnalysisQueue = synchronized(lock) {
        val saved = prefs.getString(key(), null)?.let(::JSONObject) ?: return AnalysisQueue()
        val items = saved.getJSONArray("items")
        AnalysisQueue(List(items.length()) { index ->
            val item = items.getJSONObject(index)
            AnalysisItem(item.getString("uri"), item.getString("id"), item.getString("title"), item.getString("ticket"))
        }, saved.getInt("total"), saved.getInt("failures"), saved.getBoolean("paused"))
    }

    fun enqueue(items: List<AnalysisItem>, start: Boolean) = synchronized(lock) {
        val state = read()
        val known = state.items.map { it.uri }.toSet()
        val added = items.distinctBy { it.uri }.filterNot { it.uri in known }
        if (state.items.isEmpty()) {
            save(AnalysisQueue(added, added.size))
        } else {
            save(state.copy(items = state.items + added, total = state.total + added.size, paused = !start && state.paused))
        }
    }

    fun pause() = synchronized(lock) { save(read().copy(paused = true)) }

    fun finish(item: AnalysisItem, failed: Boolean) = synchronized(lock) {
        val state = read()
        if (item !in state.items) return@synchronized
        save(state.copy(items = state.items - item, failures = state.failures + if (failed) 1 else 0))
    }

    private fun save(state: AnalysisQueue) {
        val items = JSONArray()
        state.items.forEach {
            items.put(JSONObject().put("uri", it.uri).put("id", it.id).put("title", it.title).put("ticket", it.ticket))
        }
        val value = JSONObject().put("items", items).put("total", state.total)
            .put("failures", state.failures).put("paused", state.paused)
        check(prefs.edit().putString(key(), value.toString()).commit()) { "No se pudo guardar la cola de AutoMix." }
    }

    companion object {
        private val lock = Any()
    }
}

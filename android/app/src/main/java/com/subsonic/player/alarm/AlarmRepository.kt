package com.subsonic.player.alarm

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One versioned, committed snapshot. Access is serialized with the scheduler and service. */
class AlarmRepository(context: Context) {
    companion object {
        val lock = Any()
        const val VERSION = 1
    }

    // Intentionally credential protected: Direct Boot needs separate device validation.
    private val prefs = context.applicationContext.getSharedPreferences("AlarmAgenda", Context.MODE_PRIVATE)

    fun read(): JSONObject {
        val raw = prefs.getString("state", null)
        if (raw != null) {
            val state = JSONObject(raw)
            check(state.getInt("version") == VERSION) { "Versión de agenda no compatible" }
            return state
        }
        return JSONObject().put("version", VERSION).put("migrated", false)
            .put("alarms", JSONObject()).put("sessions", JSONArray())
    }

    fun save(state: JSONObject) {
        check(prefs.edit().putString("state", state.toString()).commit()) { "No se pudo guardar la agenda" }
    }

    fun active(): JSONObject? = synchronized(lock) { read().getJSONArray("sessions").optJSONObject(0) }

    fun updateActive(id: String, update: (JSONObject) -> Unit): Boolean = synchronized(lock) {
        val state = read()
        val session = state.getJSONArray("sessions").optJSONObject(0)
        if (session?.optString("sessionId") != id) return@synchronized false
        update(session)
        save(state)
        true
    }
}

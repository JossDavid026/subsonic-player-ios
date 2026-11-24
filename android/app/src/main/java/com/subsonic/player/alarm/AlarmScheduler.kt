package com.subsonic.player.alarm

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import com.subsonic.player.MainActivity
import com.subsonic.player.NotificationHelper
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.UUID

class AlarmScheduler(private val context: Context) {
    private val repository = AlarmRepository(context)
    private val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager

    companion object {
        const val ACTION_FIRE = "com.subsonic.player.alarm.FIRE"

        // Keep symmetric with calculateNextFireTime in alarmStore (wall clock, Sun = 0).
        fun nextFire(alarm: JSONObject, now: Long = System.currentTimeMillis()): Long {
            val days = alarm.optJSONArray("days") ?: JSONArray()
            val recurring = (0..6).any { days.optBoolean(it, false) }
            for (offset in 0..7) {
                val target = Calendar.getInstance().apply {
                    timeInMillis = now
                    add(Calendar.DAY_OF_YEAR, offset)
                    set(Calendar.HOUR_OF_DAY, alarm.getInt("hour"))
                    set(Calendar.MINUTE, alarm.getInt("minute"))
                    set(Calendar.SECOND, 0)
                    set(Calendar.MILLISECOND, 0)
                }
                // Calendar chooses the later offset in an autumn overlap; JS Date chooses
                // the earlier one. Prefer that same first occurrence (also for 30 min DST).
                val at = target.timeInMillis
                val overlap = target.timeZone.getOffset(at - 86_400_000L) - target.timeZone.getOffset(at)
                if (overlap > 0) {
                    val earlier = (target.clone() as Calendar).apply { timeInMillis = at - overlap }
                    if (earlier.get(Calendar.DAY_OF_YEAR) == target.get(Calendar.DAY_OF_YEAR) &&
                        earlier.get(Calendar.HOUR_OF_DAY) == target.get(Calendar.HOUR_OF_DAY) &&
                        earlier.get(Calendar.MINUTE) == target.get(Calendar.MINUTE)) target.timeInMillis = earlier.timeInMillis
                }
                if ((!recurring || days.optBoolean(target.get(Calendar.DAY_OF_WEEK) - 1)) && target.timeInMillis > now) {
                    return target.timeInMillis
                }
            }
            error("No hay una fecha válida para la alarma")
        }

        fun identity(id: String, kind: String): Uri = Uri.Builder().scheme("subsonic-alarm")
            .authority(kind).appendPath(id).build()
    }

    private fun pending(id: String, kind: String, at: Long, flags: Int): PendingIntent? =
        PendingIntent.getBroadcast(context, 0, Intent(context, AlarmReceiver::class.java).apply {
            action = ACTION_FIRE
            data = identity(id, kind)
            putExtra("ALARM_ID", id)
            putExtra("KIND", kind)
            putExtra("FIRE_AT", at)
        }, PendingIntent.FLAG_IMMUTABLE or flags)

    private fun schedule(id: String, kind: String, at: Long) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
            throw SecurityException("Permite Alarmas y recordatorios en Ajustes")
        }
        val show = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).apply {
            data = identity(id, "show")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.setAlarmClock(AlarmManager.AlarmClockInfo(at, show), pending(id, kind, at, PendingIntent.FLAG_UPDATE_CURRENT)!!)
    }

    private fun cancel(id: String, kind: String) {
        pending(id, kind, 0, PendingIntent.FLAG_NO_CREATE)?.let { manager.cancel(it); it.cancel() }
    }

    private fun cancelLegacy(id: String) {
        var hash = 0
        id.forEach { hash = 31 * hash + it.code }
        val codes = listOf((kotlin.math.abs(hash.toLong()) % 1_000_000 + 100_000).toInt(), 99_099)
        codes.forEach { code ->
            PendingIntent.getBroadcast(context, code, Intent(context, AlarmReceiver::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_NO_CREATE)?.let { manager.cancel(it); it.cancel() }
        }
    }

    private fun normalize(input: JSONObject): JSONObject {
        require(input.getString("id").isNotBlank())
        require(input.getInt("hour") in 0..23 && input.getInt("minute") in 0..59)
        val days = input.optJSONArray("days") ?: JSONArray()
        return JSONObject(input.toString()).apply {
            put("days", JSONArray((0..6).map { days.optBoolean(it, false) }))
            put("soundEnabled", optBoolean("soundEnabled", true))
            put("snoozeEnabled", optBoolean("snoozeEnabled", true))
            put("snoozeMinutes", optInt("snoozeMinutes", 5).coerceIn(1, 30))
            put("vibrationEnabled", optBoolean("vibrationEnabled", true))
            put("maxRingMinutes", optInt("maxRingMinutes", 0).coerceAtLeast(0))
        }
    }

    fun upsert(input: JSONObject): JSONObject = synchronized(AlarmRepository.lock) {
        val state = repository.read()
        val alarm = normalize(input)
        val id = alarm.getString("id")
        val previous = state.getJSONObject("alarms").optJSONObject(id)
        val at = if (alarm.optBoolean("enabled")) nextFire(alarm) else 0L
        // Do not change persisted/UI state until Android has accepted the occurrence.
        if (at > 0) schedule(id, "regular", at) else cancel(id, "regular")
        alarm.put("nextFireTime", at).put("snoozeAt", 0).put("schedulingError", JSONObject.NULL)
        state.getJSONObject("alarms").put(id, alarm)
        try {
            repository.save(state)
        } catch (e: Exception) {
            // Android and SharedPreferences cannot share a transaction. Restore the old
            // operation if committing the accepted replacement fails.
            runCatching {
                if (previous?.optBoolean("enabled") == true && previous.optLong("nextFireTime") > 0) {
                    schedule(id, "regular", previous.getLong("nextFireTime"))
                } else cancel(id, "regular")
            }.onFailure { Log.e("AlarmScheduler", "Could not restore previous occurrence", it) }
            throw e
        }
        cancel(id, "snooze")
        cancelLegacy(id)
        refreshNotification()
        alarm
    }

    fun remove(id: String) = synchronized(AlarmRepository.lock) {
        cancel(id, "regular")
        cancel(id, "snooze")
        cancelLegacy(id)
        val state = repository.read()
        state.getJSONObject("alarms").remove(id)
        repository.save(state)
        refreshNotification()
    }

    fun reconcile(imports: JSONArray = JSONArray(), clockChanged: Boolean = false, migrate: Boolean = false): JSONArray = synchronized(AlarmRepository.lock) {
        val state = repository.read()
        val alarms = state.getJSONObject("alarms")
        if (!state.optBoolean("migrated") && migrate) {
            val legacy = context.getSharedPreferences("AlarmPrefs", Context.MODE_PRIVATE)
            val pendingLegacyId = if (legacy.getBoolean("isAlarmTriggered", false)) legacy.getString("triggeredAlarmId", null) else null
            val consumed = state.optJSONObject("legacyConsumed") ?: JSONObject()
            if (pendingLegacyId != null) consumed.put(pendingLegacyId, true)
            for (i in 0 until imports.length()) {
                val alarm = normalize(imports.getJSONObject(i))
                val id = alarm.getString("id")
                if (!alarms.has(id)) {
                    if (consumed.optBoolean(id) && !(0..6).any { alarm.getJSONArray("days").optBoolean(it) }) alarm.put("enabled", false)
                    alarms.put(id, alarm)
                }
                // An old receiver may have rung before the first post-update JS hydration.
                val sessions = state.getJSONArray("sessions")
                if (id == pendingLegacyId && (0 until sessions.length()).none { sessions.getJSONObject(it).optString("alarmId") == id }) {
                    sessions.put(session(alarm))
                }
                for (s in 0 until sessions.length()) {
                    val session = sessions.getJSONObject(s)
                    if (session.optString("alarmId") == id && session.optBoolean("legacy")) {
                        session.put("alarm", JSONObject(alarm.toString())).put("legacy", false)
                    }
                }
            }
            state.put("migrated", true)
        }
        val now = System.currentTimeMillis()
        alarms.keys().forEach { id ->
            val alarm = alarms.getJSONObject(id)
            try {
                if (alarm.optBoolean("enabled")) {
                    var at = alarm.optLong("nextFireTime")
                    if (clockChanged || at == 0L) at = nextFire(alarm, now)
                    // A missed occurrence is delivered promptly after boot/open, not skipped a day.
                    schedule(id, "regular", if (at <= now) now + 1000 else at)
                    alarm.put("nextFireTime", if (at <= now) now + 1000 else at)
                } else cancel(id, "regular")
                val snoozeAt = alarm.optLong("snoozeAt")
                if (snoozeAt > 0) {
                    val at = maxOf(snoozeAt, now + 1000)
                    schedule(id, "snooze", at)
                    alarm.put("snoozeAt", at)
                }
                alarm.put("schedulingError", JSONObject.NULL)
            } catch (e: Exception) {
                alarm.put("schedulingError", e.message ?: "No se pudo programar")
                Log.e("AlarmScheduler", "Reconcile failed for $id", e)
            }
        }
        repository.save(state)
        // Cancel old identities only after the new agenda and occurrences are committed.
        alarms.keys().forEach { id ->
            if (alarms.getJSONObject(id).isNull("schedulingError")) cancelLegacy(id)
        }
        if (migrate) context.getSharedPreferences("AlarmPrefs", Context.MODE_PRIVATE).edit()
            .remove("isAlarmTriggered").remove("triggeredAlarmId").apply()
        refreshNotification()
        JSONArray().apply { alarms.keys().forEach { put(alarms.getJSONObject(it)) } }
    }

    private fun session(alarm: JSONObject, legacy: Boolean = false): JSONObject = JSONObject()
        .put("sessionId", UUID.randomUUID().toString()).put("alarmId", alarm.getString("id"))
        .put("alarm", JSONObject(alarm.toString())).put("startedAt", System.currentTimeMillis())
        .put("muted", false).put("music", false).put("legacy", legacy)

    fun fire(intent: Intent): JSONObject? = synchronized(AlarmRepository.lock) {
        val state = repository.read()
        val id = intent.getStringExtra("ALARM_ID") ?: return@synchronized null
        val alarms = state.getJSONObject("alarms")
        val alarm = alarms.optJSONObject(id)
        val sessions = state.getJSONArray("sessions")
        if (alarm == null) {
            if (intent.action != null || state.optBoolean("migrated")) return@synchronized null
            val legacyAlarm = JSONObject().put("id", id).put("name", intent.getStringExtra("ALARM_LABEL") ?: "Alarma")
                .put("snoozeMinutes", intent.getIntExtra("SNOOZE_MINUTES", 5))
                .put("vibrationEnabled", intent.getBooleanExtra("VIBRATION_ENABLED", true))
                .put("soundEnabled", false).put("snoozeEnabled", true)
            val consumed = state.optJSONObject("legacyConsumed") ?: JSONObject()
            state.put("legacyConsumed", consumed.put(id, true))
            sessions.put(session(legacyAlarm, true))
        } else {
            val kind = intent.getStringExtra("KIND") ?: "regular"
            val field = if (kind == "snooze") "snoozeAt" else "nextFireTime"
            val expected = alarm.optLong(field)
            if (expected == 0L || intent.getLongExtra("FIRE_AT", 0) != expected) return@synchronized null
            // Stale/early intents cannot ring or consume the next occurrence.
            if (expected > System.currentTimeMillis() + 1000) return@synchronized null
            if (kind == "regular" && !alarm.optBoolean("enabled")) return@synchronized null
            sessions.put(session(alarm))
            alarm.put(field, 0)
            if (kind == "regular") {
                val recurring = (0..6).any { alarm.getJSONArray("days").optBoolean(it) }
                if (recurring) {
                    val next = nextFire(alarm)
                    alarm.put("nextFireTime", next)
                    try {
                        schedule(id, "regular", next)
                        alarm.put("schedulingError", JSONObject.NULL)
                    } catch (e: Exception) {
                        alarm.put("schedulingError", e.message)
                    }
                } else alarm.put("enabled", false)
            }
        }
        repository.save(state)
        refreshNotification()
        sessions.optJSONObject(0)
    }

    fun finish(sessionId: String): JSONObject? = synchronized(AlarmRepository.lock) {
        val state = repository.read()
        val sessions = state.getJSONArray("sessions")
        val active = sessions.optJSONObject(0)
        if (active?.optString("sessionId") != sessionId) return@synchronized null
        sessions.remove(0)
        repository.save(state)
        active
    }

    fun snooze(sessionId: String, minutes: Int): Long = synchronized(AlarmRepository.lock) {
        val state = repository.read()
        val active = state.getJSONArray("sessions").optJSONObject(0) ?: error("La alarma terminó")
        check(active.getString("sessionId") == sessionId) { "La sesión cambió" }
        check(active.getJSONObject("alarm").optBoolean("snoozeEnabled", true)) { "Posposición desactivada" }
        val id = active.getString("alarmId")
        val alarm = state.getJSONObject("alarms").optJSONObject(id) ?: error("La alarma ya no existe")
        val at = System.currentTimeMillis() + minutes.coerceIn(1, 30) * 60_000L
        schedule(id, "snooze", at)
        alarm.put("snoozeAt", at)
        repository.save(state)
        refreshNotification()
        at
    }

    fun refreshNotification() = synchronized(AlarmRepository.lock) {
        val alarms = repository.read().getJSONObject("alarms")
        var next = Long.MAX_VALUE
        alarms.keys().forEach { id ->
            val a = alarms.getJSONObject(id)
            if (a.isNull("schedulingError")) {
                if (a.optBoolean("enabled") && a.optLong("nextFireTime") > 0) next = minOf(next, a.getLong("nextFireTime"))
                if (a.optLong("snoozeAt") > 0) next = minOf(next, a.getLong("snoozeAt"))
            }
        }
        if (next == Long.MAX_VALUE) NotificationHelper.cancelAlarmNotification(context)
        else NotificationHelper.showAlarmNotification(context, next)
    }
}

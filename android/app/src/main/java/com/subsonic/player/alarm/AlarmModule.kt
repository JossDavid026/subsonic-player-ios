package com.subsonic.player.alarm

import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Handler
import android.os.Looper
import org.json.JSONArray
import org.json.JSONObject
import android.provider.Settings
import android.util.Log
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableNativeMap

class AlarmModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val NAME = "AlarmModule"
        const val REQUEST_CODE = 99_099
    }

    override fun getName(): String = NAME

    override fun initialize() {
        super.initialize()
        AlarmEvents.attach(reactApplicationContext)
    }

    private fun call(promise: Promise, action: () -> Any?) {
        Handler(Looper.getMainLooper()).post {
            try { promise.resolve(action()) }
            catch (e: Exception) { promise.reject("ALARM_ERROR", e.message, e) }
        }
    }

    @ReactMethod
    fun addListener(eventName: String) { /* NativeEventEmitter contract */ }

    @ReactMethod
    fun removeListeners(count: Double) { /* NativeEventEmitter contract */ }

    @ReactMethod
    fun upsertAlarm(definition: String, promise: Promise) = call(promise) {
        AlarmScheduler(reactApplicationContext).upsert(JSONObject(definition)).toString()
    }

    @ReactMethod
    fun removeAlarm(id: String, promise: Promise) = call(promise) {
        AlarmScheduler(reactApplicationContext).remove(id)
        true
    }

    @ReactMethod
    fun reconcileAlarms(definitions: String, promise: Promise) = call(promise) {
        AlarmScheduler(reactApplicationContext).reconcile(JSONArray(definitions), migrate = true).toString()
    }

    @ReactMethod
    fun checkPendingAlarm(promise: Promise) = call(promise) {
        // Peek, never consume. A JS crash/hydration delay must not erase the session.
        val session = AlarmRepository(reactApplicationContext).active()
        if (session != null && AlarmRingingService.current() == null) AlarmRingingService.start(reactApplicationContext)
        session?.toString()
    }

    @ReactMethod
    fun isSessionActive(id: String, promise: Promise) = call(promise) {
        AlarmRepository(reactApplicationContext).active()?.optString("sessionId") == id
    }

    @ReactMethod
    fun finishSession(id: String, promise: Promise) = call(promise) {
        AlarmRingingService.finish(reactApplicationContext, id)
    }

    @ReactMethod
    fun snoozeSession(id: String, minutes: Double, promise: Promise) = call(promise) {
        val at = AlarmScheduler(reactApplicationContext).snooze(id, minutes.toInt())
        AlarmRingingService.finish(reactApplicationContext, id)
        at.toDouble()
    }

    @ReactMethod
    fun acknowledgeStop(id: String, promise: Promise) = call(promise) {
        AlarmMusicController.acknowledge(id)
        true
    }

    @ReactMethod
    fun prepareMusic(id: String, promise: Promise) = call(promise) {
        AlarmRingingService.current()?.prepareMusic(id) ?: false
    }

    @ReactMethod
    fun confirmMusic(id: String, promise: Promise) = call(promise) {
        AlarmRingingService.current()?.confirmMusic(id) ?: false
    }

    @ReactMethod
    fun resumeTone(id: String, promise: Promise) = call(promise) {
        AlarmRingingService.current()?.resumeTone(id) ?: false
    }

    @ReactMethod
    fun setSessionMuted(id: String, muted: Boolean, promise: Promise) = call(promise) {
        AlarmRingingService.current()?.setMuted(id, muted) ?: false
    }

    @ReactMethod
    fun canScheduleExactAlarms(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val alarmManager = reactApplicationContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                promise.resolve(alarmManager.canScheduleExactAlarms())
            } else {
                // Pre-Android 12 always has permission  
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Open the system screen to grant the exact alarm permission (Android 12+).
     * This does not grant automatically; it only launches Settings so the user can enable it.
     */
    @ReactMethod
    fun openExactAlarmSettings(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val intent = Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(intent)
            }
            promise.resolve(true)
        } catch (e: Exception) {
            Log.e(NAME, "Error opening exact alarm settings", e)
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Check if the app has the USE_FULL_SCREEN_INTENT permission.
     * On Android 14+ (API 34), this is a runtime permission that must be granted
     * by the user in Settings for non-phone/alarm apps.
     */
    @ReactMethod
    fun hasFullScreenIntentPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val notificationManager = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                promise.resolve(notificationManager.canUseFullScreenIntent())
            } else {
                // Pre-Android 14 always has permission
                promise.resolve(true)
            }
        } catch (e: Exception) {
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Open the system settings for full-screen intent permission.
     */
    @ReactMethod
    fun requestFullScreenIntentPermission(promise: Promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val notificationManager = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                if (!notificationManager.canUseFullScreenIntent()) {
                    val intent = Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT).apply {
                        data = Uri.parse("package:${reactApplicationContext.packageName}")
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    reactApplicationContext.startActivity(intent)
                    promise.resolve(false) // Opened settings, user needs to grant
                } else {
                    promise.resolve(true) // Already granted
                }
            } else {
                promise.resolve(true)
            }
        } catch (e: Exception) {
            Log.e(NAME, "Error requesting full screen intent permission", e)
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Check if the app is exempt from battery optimizations.
     */
    @ReactMethod
    fun isIgnoringBatteryOptimizations(promise: Promise) {
        try {
            val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            promise.resolve(pm.isIgnoringBatteryOptimizations(reactApplicationContext.packageName))
        } catch (e: Exception) {
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Request battery optimization exemption.
     * This shows a direct system dialog asking the user to exempt the app.
     */
    @ReactMethod
    fun requestBatteryOptimizationExemption(promise: Promise) {
        try {
            val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            if (!pm.isIgnoringBatteryOptimizations(reactApplicationContext.packageName)) {
                val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                    data = Uri.parse("package:${reactApplicationContext.packageName}")
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                reactApplicationContext.startActivity(intent)
                promise.resolve(false) // Opened dialog, waiting for user
            } else {
                promise.resolve(true) // Already exempted
            }
        } catch (e: Exception) {
            Log.e(NAME, "Error requesting battery optimization exemption", e)
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }

    /**
     * Check all alarm-related permissions and return their status.
     */
    @ReactMethod
    fun checkAllAlarmPermissions(promise: Promise) {
        try {
            val result = WritableNativeMap()

            // 1. Exact alarm permission
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val alarmManager = reactApplicationContext.getSystemService(Context.ALARM_SERVICE) as AlarmManager
                result.putBoolean("canScheduleExactAlarms", alarmManager.canScheduleExactAlarms())
            } else {
                result.putBoolean("canScheduleExactAlarms", true)
            }

            // 2. Full screen intent permission (Android 14+)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                val notificationManager = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                result.putBoolean("canUseFullScreenIntent", notificationManager.canUseFullScreenIntent())
            } else {
                result.putBoolean("canUseFullScreenIntent", true)
            }

            // 3. Battery optimization exemption
            val pm = reactApplicationContext.getSystemService(Context.POWER_SERVICE) as PowerManager
            result.putBoolean("isIgnoringBatteryOptimizations", pm.isIgnoringBatteryOptimizations(reactApplicationContext.packageName))

            // 4. Notification permission (Android 13+)
            val notifManager = reactApplicationContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            result.putBoolean("areNotificationsEnabled", notifManager.areNotificationsEnabled())

            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("ALARM_ERROR", e.message, e)
        }
    }
}

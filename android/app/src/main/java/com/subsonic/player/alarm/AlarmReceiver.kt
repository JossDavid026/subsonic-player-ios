package com.subsonic.player.alarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.util.Log
import com.subsonic.player.MainActivity

class AlarmReceiver : BroadcastReceiver() {
    companion object {
        const val CHANNEL_ID = "subsonic_alarm_trigger"
        const val NOTIFICATION_ID = 2001
    }

    override fun onReceive(context: Context, intent: Intent) {
        val alarmId = intent.getStringExtra("ALARM_ID") ?: ""
        Log.i("AlarmModule", "⏰ PASO 1/4: Alarma recibida en Receiver, id=$alarmId")
        
        // Save flag + alarm ID in SharedPreferences so JS layer can read it
        val prefs = context.getSharedPreferences("AlarmPrefs", Context.MODE_PRIVATE)
        prefs.edit()
            .putBoolean("isAlarmTriggered", true)
            .putString("triggeredAlarmId", alarmId)
            .apply()
        Log.i("AlarmModule", "⏰ PASO 2/4: Flag guardado con alarmId=$alarmId")

        // Start audible native fallback immediately. JS hands over to the selected
        // music once React Native and (if needed) the network are ready.
        val serviceIntent = Intent(context, AlarmRingingService::class.java).apply {
            action = AlarmRingingService.ACTION_START
            putExtras(intent)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(serviceIntent)
        } else {
            context.startService(serviceIntent)
        }

        // The foreground service owns the full-screen notification and actions.
        Log.i("AlarmModule", "⏰ PASO 3/4: Lanzando la aplicación principal con full-screen intent...")
        val activityIntent = Intent(context, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("ALARM_TRIGGERED", true)
        }

        // Also try to start the activity directly as a fallback (works on some devices)
        try {
            context.startActivity(activityIntent)
        } catch (e: Exception) {
            Log.w("AlarmModule", "Direct startActivity failed (expected on Android 14+), full-screen intent will handle it", e)
        }
    }

}

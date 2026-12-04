package com.subsonic.player.alarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import com.subsonic.player.MainActivity

class AlarmReceiver : BroadcastReceiver() {
    companion object {
        const val CHANNEL_ID = "subsonic_alarm_trigger"
        const val NOTIFICATION_ID = 2001
    }

    override fun onReceive(context: Context, intent: Intent) {
        val session = try {
            AlarmScheduler(context).fire(intent)
        } catch (e: Exception) {
            Log.e("AlarmModule", "Could not record alarm occurrence", e)
            null
        } ?: return

        // Recurrence/one-shot consumption is committed before starting any JS.
        AlarmEvents.publish(context, session.getString("sessionId"), "started")
        AlarmRingingService.start(context)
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

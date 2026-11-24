package com.subsonic.player.alarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/** Boot/time/package broadcasts only rebuild AlarmManager; never start a foreground service. */
class AlarmRescheduleReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val clockChanged = intent.action == Intent.ACTION_TIME_CHANGED || intent.action == Intent.ACTION_TIMEZONE_CHANGED
        try {
            AlarmScheduler(context).reconcile(clockChanged = clockChanged)
        } catch (e: Exception) {
            Log.e("AlarmScheduler", "Could not restore agenda", e)
        }
    }
}

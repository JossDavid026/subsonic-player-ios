package com.subsonic.player.remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import com.subsonic.player.MainActivity
import com.subsonic.player.R
import com.facebook.react.HeadlessJsTaskService
import com.facebook.react.bridge.Arguments
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.modules.core.DeviceEventManagerModule

/** The task keeps React Native timers running while the user enables availability. */
class RemotePlaybackService : HeadlessJsTaskService() {
    private var taskStarted = false
    companion object {
        @Volatile var isRunning = false
            private set
        const val CHANNEL_ID = "subsonic_remote_playback_v1"
        const val NOTIFICATION_ID = 3010
        const val ACTION_START = "com.subsonic.player.remote.START"
        const val ACTION_STOP = "com.subsonic.player.remote.STOP"
        const val EXTRA_MODE = "mode"

        private fun createChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Control remoto",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Mantiene disponible el reproductor para recibir órdenes de Jarvis"
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
            }
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }

        private fun notification(context: Context, mode: String): Notification {
            createChannel(context)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            val pendingIntent = PendingIntent.getActivity(
                context,
                10,
                openIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
            )
            val text = if (mode == "playback") {
                "Jarvis puede controlar este reproductor mientras hay música sonando"
            } else {
                "Jarvis puede enviar música a este dispositivo"
            }
            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_media_play)
                .setContentTitle(context.getString(R.string.remote_playback_available, context.getString(R.string.app_name)))
                .setContentText(text)
                .setContentIntent(pendingIntent)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .build()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        val mode = intent?.getStringExtra(EXTRA_MODE) ?: "always"
        isRunning = true
        val notification = notification(this, mode)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        if (!taskStarted) {
            taskStarted = true
            startTask(HeadlessJsTaskConfig("RemotePlaybackAvailability", Arguments.createMap(), 0, true))
        }
        // Availability needs the initialized account/player. Do not revive an
        // empty process with a notification that falsely promises connectivity.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        reactContext?.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            ?.emit("remotePlaybackAvailabilityStopped", null)
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}

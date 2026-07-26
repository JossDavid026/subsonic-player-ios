package com.subsonic.player.alarm

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import com.subsonic.player.MainActivity
import com.subsonic.player.R

/** Native fallback that makes an alarm audible before React Native/network startup completes. */
class AlarmRingingService : Service() {
    companion object {
        const val CHANNEL_ID = "subsonic_alarm_ringing_v1"
        const val NOTIFICATION_ID = 2001
        const val ACTION_START = "com.subsonic.player.alarm.START"
        const val ACTION_STOP = "com.subsonic.player.alarm.STOP"
        const val ACTION_SNOOZE = "com.subsonic.player.alarm.SNOOZE"

        fun stop(context: Context) {
            context.stopService(Intent(context, AlarmRingingService::class.java))
        }
    }

    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> stopAlarm(clearTrigger = true)
            ACTION_SNOOZE -> snooze(intent)
            else -> startAlarm(intent ?: Intent())
        }
        return START_NOT_STICKY
    }

    private fun startAlarm(intent: Intent) {
        createChannel()
        val alarmId = intent.getStringExtra("ALARM_ID") ?: ""
        val label = intent.getStringExtra("ALARM_LABEL").orEmpty().ifBlank { "Alarma musical" }
        val requestCode = intent.getIntExtra("REQUEST_CODE", AlarmModule.REQUEST_CODE)
        val snoozeMinutes = intent.getIntExtra("SNOOZE_MINUTES", 5).coerceIn(1, 30)
        val vibrationEnabled = intent.getBooleanExtra("VIBRATION_ENABLED", true)

        val openIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("ALARM_TRIGGERED", true)
        }
        val openPendingIntent = PendingIntent.getActivity(
            this, requestCode + 1, openIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopPendingIntent = PendingIntent.getService(
            this, requestCode + 2,
            Intent(this, AlarmRingingService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val snoozePendingIntent = PendingIntent.getService(
            this, requestCode + 3,
            Intent(this, AlarmRingingService::class.java).apply {
                action = ACTION_SNOOZE
                putExtra("ALARM_ID", alarmId)
                putExtra("ALARM_LABEL", label)
                putExtra("REQUEST_CODE", requestCode)
                putExtra("SNOOZE_MINUTES", snoozeMinutes)
                putExtra("VIBRATION_ENABLED", vibrationEnabled)
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val notification = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(label)
            .setContentText("La alarma está sonando")
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setFullScreenIntent(openPendingIntent, true)
            .setContentIntent(openPendingIntent)
            .addAction(0, "Posponer $snoozeMinutes min", snoozePendingIntent)
            .addAction(0, "Detener", stopPendingIntent)
            .build()
        startForeground(NOTIFICATION_ID, notification)

        if (player == null) {
            val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
            runCatching {
                MediaPlayer().apply {
                    setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                    )
                    setDataSource(applicationContext, alarmUri)
                    isLooping = true
                    prepare()
                    start()
                    player = this
                }
            }
        }
        if (vibrationEnabled) startVibration()
    }

    private fun snooze(intent: Intent) {
        val minutes = intent.getIntExtra("SNOOZE_MINUTES", 5).coerceIn(1, 30)
        val requestCode = intent.getIntExtra("REQUEST_CODE", AlarmModule.REQUEST_CODE)
        val receiverIntent = Intent(this, AlarmReceiver::class.java).apply {
            putExtras(intent)
        }
        val pendingIntent = PendingIntent.getBroadcast(
            this, requestCode, receiverIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val alarmManager = getSystemService(Context.ALARM_SERVICE) as AlarmManager
        alarmManager.setExactAndAllowWhileIdle(
            AlarmManager.RTC_WAKEUP,
            System.currentTimeMillis() + minutes * 60_000L,
            pendingIntent
        )
        stopAlarm(clearTrigger = true)
    }

    private fun startVibration() {
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        val pattern = longArrayOf(0, 700, 350, 700)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vibrator?.vibrate(pattern, 0)
        }
    }

    private fun stopAlarm(clearTrigger: Boolean) {
        player?.runCatching { stop() }
        player?.release()
        player = null
        vibrator?.cancel()
        vibrator = null
        if (clearTrigger) {
            getSharedPreferences("AlarmPrefs", Context.MODE_PRIVATE).edit()
                .putBoolean("isAlarmTriggered", false)
                .remove("triggeredAlarmId")
                .apply()
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID, "Alarmas en curso", NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alarmas musicales activas y controles de posposición"
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
            setBypassDnd(true)
            setSound(null, null) // Audio is owned by this service to allow a clean handoff.
            enableVibration(false)
        }
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .createNotificationChannel(channel)
    }

    override fun onDestroy() {
        player?.release()
        player = null
        vibrator?.cancel()
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}

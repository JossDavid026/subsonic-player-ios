package com.subsonic.player.download

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.subsonic.player.MainActivity

/**
 * Mantiene viva —y visible— la descarga offline cuando el usuario sale de la app.
 *
 * El bucle de descarga vive en JS (`downloadStore`); este servicio en primer plano
 * existe para que el sistema no mate el proceso y para que el progreso se vea en
 * la barra de notificaciones aunque la app esté en segundo plano.
 */
class DownloadNotificationService : Service() {
    private var backgroundTaskStarted = false
    private var wakeLock: PowerManager.WakeLock? = null

    companion object {
        const val CHANNEL_ID = "subsonic_downloads_v1"
        const val PROGRESS_NOTIFICATION_ID = 3001
        const val SUMMARY_NOTIFICATION_ID = 3002

        const val ACTION_SHOW = "com.subsonic.player.download.SHOW"
        const val ACTION_STOP = "com.subsonic.player.download.STOP"
        const val ACTION_CANCEL = "com.subsonic.player.download.CANCEL"

        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"
        const val EXTRA_TOTAL = "total"
        const val EXTRA_COMPLETED = "completed"
        const val EXTRA_INDETERMINATE = "indeterminate"
        const val EXTRA_CANCELABLE = "cancelable"
        const val EXTRA_SUMMARY = "summary"

        fun createChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val channel = NotificationChannel(
                CHANNEL_ID, "Descargas", NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Progreso de las descargas para escuchar sin conexión"
                setShowBadge(false)
                setSound(null, null)
                enableVibration(false)
                lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
            }
            (context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(channel)
        }

        /**
         * Construye la notificación de progreso a partir de los extras del intent.
         * La usa el servicio y también el módulo como plan B cuando el sistema no
         * permite arrancar un servicio en primer plano (app ya en background).
         */
        fun buildProgressNotification(context: Context, intent: Intent): Notification {
            val title = intent.getStringExtra(EXTRA_TITLE) ?: "Descargando"
            val text = intent.getStringExtra(EXTRA_TEXT).orEmpty()
            val total = intent.getIntExtra(EXTRA_TOTAL, 0)
            val completed = intent.getIntExtra(EXTRA_COMPLETED, 0)
            val indeterminate = intent.getBooleanExtra(EXTRA_INDETERMINATE, total <= 0)
            val cancelable = intent.getBooleanExtra(EXTRA_CANCELABLE, false)

            val openIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            val openPendingIntent = PendingIntent.getActivity(
                context, 0, openIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )

            val builder = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(openPendingIntent)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .setCategory(NotificationCompat.CATEGORY_PROGRESS)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setOngoing(true)
                .setAutoCancel(false)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setProgress(if (indeterminate) 0 else total, completed, indeterminate)

            if (!indeterminate && total > 0) {
                builder.setSubText("$completed/$total")
            }

            if (cancelable) {
                val cancelPendingIntent = PendingIntent.getService(
                    context, 1,
                    Intent(context, DownloadNotificationService::class.java).setAction(ACTION_CANCEL),
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                )
                builder.addAction(0, "Cancelar", cancelPendingIntent)
            }

            return builder.build()
        }

        private fun buildSummaryNotification(context: Context, summary: String): Notification {
            val openIntent = Intent(context, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            }
            val openPendingIntent = PendingIntent.getActivity(
                context, 2, openIntent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
            return NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("Descarga terminada")
                .setContentText(summary)
                .setContentIntent(openPendingIntent)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .build()
        }

        fun postSummary(context: Context, summary: String) {
            createChannel(context)
            runCatching {
                NotificationManagerCompat.from(context)
                    .notify(SUMMARY_NOTIFICATION_ID, buildSummaryNotification(context, summary))
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_CANCEL -> handleCancel()
            ACTION_STOP -> handleStop(intent.getStringExtra(EXTRA_SUMMARY))
            else -> handleShow(intent ?: Intent())
        }
        return START_NOT_STICKY
    }

    private fun handleShow(intent: Intent) {
        createChannel(this)
        val notification = buildProgressNotification(this, intent)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(PROGRESS_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else {
                startForeground(PROGRESS_NOTIFICATION_ID, notification)
            }
        } catch (error: IllegalStateException) {
            Log.w(CHANNEL_ID, "Android pausó las descargas", error)
            pauseDownloads()
            return
        }
        if (!backgroundTaskStarted) backgroundTaskStarted = DownloadNotificationModule.keepDownloadRuntime()
        if (wakeLock == null) {
            wakeLock = getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Subsonic:OfflineDownloads")
                .apply { acquire(6 * 60 * 60 * 1000L) }
        }
    }

    override fun onTimeout(startId: Int, fgsType: Int) = pauseDownloads()

    private fun pauseDownloads() {
        DownloadNotificationModule.emitInterrupted()
        handleStop(null)
    }

    private fun handleCancel() {
        // El bucle de descarga está en JS: le pedimos que pare y él llamará a stop().
        val delivered = DownloadNotificationModule.emitCancelRequested()
        if (!delivered) {
            // Sin contexto JS vivo no hay nada que cancelar: limpiamos la notificación.
            handleStop(null)
        }
    }

    private fun handleStop(summary: String?) {
        stopForeground(STOP_FOREGROUND_REMOVE)
        NotificationManagerCompat.from(this).cancel(PROGRESS_NOTIFICATION_ID)
        if (!summary.isNullOrBlank()) postSummary(this, summary)
        stopSelf()
    }

    override fun onDestroy() {
        wakeLock?.let { if (it.isHeld) it.release() }
        wakeLock = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}

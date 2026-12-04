package com.subsonic.player.download

import android.content.Intent
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationManagerCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Puente JS ↔ [DownloadNotificationService].
 *
 * `show` arranca (o actualiza) la notificación de progreso en primer plano y
 * `stop` la retira, opcionalmente dejando un resumen. Si el sistema no deja
 * arrancar un servicio en primer plano —Android 12+ bloquea el arranque desde
 * segundo plano— se cae a una notificación normal para no perder el aviso.
 */
class DownloadNotificationModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    companion object {
        const val NAME = "DownloadNotificationModule"
        const val EVENT_CANCEL_REQUESTED = "DownloadNotificationCancelRequested"
        private const val EVENT_INTERRUPTED = "DownloadNotificationInterrupted"
        private const val TAG = "DownloadNotification"

        @Volatile
        private var instance: DownloadNotificationModule? = null

        /** Avisa a JS de que el usuario pulsó "Cancelar". `false` si no hay JS vivo. */
        fun emitCancelRequested() = emit(EVENT_CANCEL_REQUESTED)

        fun emitInterrupted() = emit(EVENT_INTERRUPTED)

        private fun emit(event: String): Boolean {
            val module = instance ?: return false
            val context = module.reactApplicationContext
            if (!context.hasActiveReactInstance()) return false
            return runCatching {
                context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit(event, null)
                true
            }.getOrDefault(false)
        }

        fun keepDownloadRuntime(): Boolean {
            val context = instance?.reactApplicationContext ?: return false
            if (!context.hasActiveReactInstance()) return false
            HeadlessJsTaskContext.getInstance(context)
                .startTask(HeadlessJsTaskConfig("KeepOfflineDownloads", Arguments.createMap(), 0, true))
            return true
        }
    }

    init {
        instance = this
    }

    override fun getName(): String = NAME

    override fun invalidate() {
        if (instance === this) instance = null
        super.invalidate()
    }

    @ReactMethod
    fun show(options: ReadableMap) {
        val intent = Intent(reactApplicationContext, DownloadNotificationService::class.java).apply {
            action = DownloadNotificationService.ACTION_SHOW
            putExtra(
                DownloadNotificationService.EXTRA_TITLE,
                if (options.hasKey("title")) options.getString("title") else null
            )
            putExtra(
                DownloadNotificationService.EXTRA_TEXT,
                if (options.hasKey("text")) options.getString("text") else null
            )
            putExtra(
                DownloadNotificationService.EXTRA_TOTAL,
                if (options.hasKey("total")) options.getInt("total") else 0
            )
            putExtra(
                DownloadNotificationService.EXTRA_COMPLETED,
                if (options.hasKey("completed")) options.getInt("completed") else 0
            )
            putExtra(
                DownloadNotificationService.EXTRA_INDETERMINATE,
                if (options.hasKey("indeterminate")) options.getBoolean("indeterminate") else false
            )
            putExtra(
                DownloadNotificationService.EXTRA_CANCELABLE,
                if (options.hasKey("cancelable")) options.getBoolean("cancelable") else false
            )
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactApplicationContext.startForegroundService(intent)
            } else {
                reactApplicationContext.startService(intent)
            }
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo iniciar el servicio en primer plano, usando notificación simple", e)
            DownloadNotificationService.createChannel(reactApplicationContext)
            runCatching {
                NotificationManagerCompat.from(reactApplicationContext).notify(
                    DownloadNotificationService.PROGRESS_NOTIFICATION_ID,
                    DownloadNotificationService.buildProgressNotification(reactApplicationContext, intent)
                )
            }
        }
    }

    @ReactMethod
    fun stop(summary: String?) {
        val intent = Intent(reactApplicationContext, DownloadNotificationService::class.java).apply {
            action = DownloadNotificationService.ACTION_STOP
            putExtra(DownloadNotificationService.EXTRA_SUMMARY, summary)
        }
        try {
            reactApplicationContext.startService(intent)
        } catch (e: Exception) {
            // El servicio puede no estar corriendo (plan B de arriba): limpiamos a mano.
            Log.w(TAG, "No se pudo parar el servicio, cancelando notificación directamente", e)
            runCatching {
                NotificationManagerCompat.from(reactApplicationContext)
                    .cancel(DownloadNotificationService.PROGRESS_NOTIFICATION_ID)
            }
            if (!summary.isNullOrBlank()) {
                DownloadNotificationService.postSummary(reactApplicationContext, summary)
            }
        }
    }

    // Requeridos por NativeEventEmitter en el lado JS.
    @ReactMethod
    fun addListener(eventName: String) = Unit

    @ReactMethod
    fun removeListeners(count: Int) = Unit
}

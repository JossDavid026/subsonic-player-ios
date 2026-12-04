package com.subsonic.player.widget

import android.content.Context
import android.content.Intent
import android.content.BroadcastReceiver
import android.content.IntentFilter
import android.content.ComponentName
import android.appwidget.AppWidgetManager
import android.os.Build
import android.os.PowerManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.WritableMap
import com.facebook.react.ReactApplication
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.net.URL
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.min

/**
 * Publica la pista actual en el widget.
 *
 * Aquí sólo se guarda la carátula **original** (reescalada) en almacenamiento
 * interno. Los recortes —círculo, cuadrado redondeado, fondo desenfocado— los
 * hace [MusicWidgetProvider] al pintar, porque dependen del estilo elegido y del
 * tamaño real de cada instancia del widget, cosas que este módulo no conoce.
 */
class WidgetModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = NAME
    private val artworkExecutor = Executors.newSingleThreadExecutor()
    private val artworkGeneration = AtomicLong()
    private var pendingCoverUrl: String? = null
    private var lastProgressStep = -1
    private var lastModes = ""
    private var lastDuration = -1.0
    private var receiverRegistered = false
    private val screenReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            notifyConsumers(context)
        }
    }

    override fun initialize() {
        super.initialize()
        val filter = IntentFilter().apply {
            addAction(Intent.ACTION_SCREEN_ON)
            addAction(Intent.ACTION_SCREEN_OFF)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            reactApplicationContext.registerReceiver(screenReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            reactApplicationContext.registerReceiver(screenReceiver, filter)
        }
        receiverRegistered = true
    }

    override fun invalidate() {
        if (receiverRegistered) reactApplicationContext.unregisterReceiver(screenReceiver)
        receiverRegistered = false
        artworkGeneration.incrementAndGet()
        artworkExecutor.shutdown()
        super.invalidate()
    }

    @ReactMethod
    fun getWidgetConsumers(promise: Promise) {
        promise.resolve(consumerState(reactApplicationContext))
    }

    companion object {
        const val NAME = "WidgetModule"
        private const val TAG = "WidgetModule"
        private const val COVER_FILE = "widget_cover_src.png"

        fun hasWidgets(context: Context): Boolean = widgetCount(context) > 0

        private fun widgetCount(context: Context): Int = AppWidgetManager.getInstance(context)
            .getAppWidgetIds(ComponentName(context, MusicWidgetProvider::class.java)).size

        private fun screenOn(context: Context): Boolean =
            (context.getSystemService(Context.POWER_SERVICE) as PowerManager).isInteractive

        private fun consumerState(context: Context): WritableMap = Arguments.createMap().apply {
            val count = widgetCount(context)
            putInt("count", count)
            putBoolean("hasLyrics", count > 0 && context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE).getString("style", null) == "lyrics")
            putBoolean("screenOn", screenOn(context))
        }

        fun notifyConsumers(context: Context) {
            val application = context.applicationContext as? ReactApplication
            val reactContext = application?.reactNativeHost?.reactInstanceManager?.currentReactContext
            if (reactContext?.hasActiveReactInstance() == true) {
                reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("WidgetConsumersChanged", consumerState(context))
            }
        }

        fun dispatchControl(context: Context, action: String) {
            val application = context.applicationContext as? ReactApplication
            val reactContext = application?.reactNativeHost?.reactInstanceManager?.currentReactContext
            if (reactContext?.hasActiveReactInstance() == true) {
                reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("WidgetControl", action)
            } else {
                // Sin una sesión activa se abre el reproductor; nunca se envían
                // teclas multimedia a otra app que esté sonando en el teléfono.
                context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
                    context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                }
            }
        }
    }

    @ReactMethod
    @Synchronized
    fun updateWidget(
        title: String,
        artist: String,
        isPlaying: Boolean,
        coverArtUrl: String?,
        primaryColor: String?,
        style: String?
    ) {
        val context = reactApplicationContext
        if (!hasWidgets(context) || !screenOn(context)) return

        val prefs = context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE)
        val coverChanged = prefs.getString("coverSourceUrl", null) != coverArtUrl
        val editor = prefs.edit()
                .putString("title", title)
                .putString("artist", artist)
                .putBoolean("isPlaying", isPlaying)
                .putString("primaryColor", primaryColor)
                .putString("style", style)
        if (coverChanged) {
            artworkGeneration.incrementAndGet()
            pendingCoverUrl = null
            editor.putString("coverSourceUrl", coverArtUrl).remove("coverSourcePath")
        }
        editor.apply()
        MusicWidgetProvider.refreshAll(context)

        if (coverArtUrl == null || pendingCoverUrl == coverArtUrl) return
        if (!coverChanged && prefs.getString("coverSourcePath", null)?.let { File(it).exists() } == true) return
        pendingCoverUrl = coverArtUrl
        val generation = artworkGeneration.get()
        artworkExecutor.execute {
            if (generation != artworkGeneration.get()) return@execute
            val prepared = cacheCover(context, coverArtUrl, generation)
            synchronized(this) {
                if (generation != artworkGeneration.get()) {
                    prepared?.delete()
                    return@synchronized
                }
                pendingCoverUrl = null
                val target = File(context.filesDir, COVER_FILE)
                val path = if (prepared?.renameTo(target) == true) target.absolutePath else null
                prepared?.delete()
                prefs.edit().putString("coverSourcePath", path).apply()
                MusicWidgetProvider.refreshAll(context)
            }
        }
    }

    @ReactMethod
    @Synchronized
    fun updateLyrics(current: String, next: String, status: String) {
        val context = reactApplicationContext
        if (!hasWidgets(context) || !screenOn(context)) return
        val prefs = context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE)
        if (prefs.getString("style", null) != "lyrics") return
        if (prefs.getString("lyricCurrent", null) == current && prefs.getString("lyricNext", null) == next && prefs.getString("lyricStatus", null) == status) return
        prefs.edit().putString("lyricCurrent", current).putString("lyricNext", next).putString("lyricStatus", status).apply()
        if (prefs.getString("style", null) == "lyrics") MusicWidgetProvider.refreshProgress(context)
    }

    @ReactMethod
    @Synchronized
    fun updatePlayback(position: Double, duration: Double, repeatMode: String, shuffleMode: Boolean) {
        val context = reactApplicationContext
        if (!hasWidgets(context) || !screenOn(context)) return
        val safeDuration = if (duration.isFinite()) duration.coerceAtLeast(0.0) else 0.0
        val safePosition = if (position.isFinite()) position.coerceIn(0.0, safeDuration) else 0.0
        val step = if (safeDuration > 0) (safePosition / safeDuration * 100).toInt() else 0
        val modes = "$repeatMode:$shuffleMode"
        if (step == lastProgressStep && modes == lastModes && safeDuration == lastDuration) return
        lastProgressStep = step
        lastModes = modes
        lastDuration = safeDuration
        context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE).edit()
            .putFloat("position", safePosition.toFloat())
            .putFloat("duration", safeDuration.toFloat())
            .putString("repeatMode", repeatMode)
            .putBoolean("shuffleMode", shuffleMode)
            .apply()
        MusicWidgetProvider.refreshProgress(context)
    }

    /**
     * Cambia el estilo sin esperar a que suene algo.
     *
     * Antes el estilo sólo llegaba al widget dentro de [updateWidget], así que
     * elegirlo en Ajustes no repintaba nada hasta el siguiente evento de
     * reproducción: parecía que el selector no funcionaba.
     */
    @ReactMethod
    @Synchronized
    fun setStyle(style: String?) {
        val context = reactApplicationContext
        context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE).edit()
            .putString("style", style)
            .apply()
        MusicWidgetProvider.refreshAll(context)
        notifyConsumers(context)
    }

    /**
     * Descarga o lee la portada, la reescala y la deja en un fichero fijo.
     * Devuelve la ruta, o null si no se pudo obtener: en ese caso el widget
     * enseña el marcador de posición en vez de la portada de la canción anterior.
     */
    private fun cacheCover(context: Context, coverArtUrl: String, generation: Long): File? {
        return try {
            val bitmap = decodeCover(coverArtUrl) ?: return null
            val scaled = downscale(bitmap, WidgetArtwork.SOURCE_MAX_SIZE)

            // Se escribe aparte y se renombra: el proveedor puede estar leyendo el
            // fichero anterior justo mientras se cambia de canción.
            val temp = File(context.filesDir, "$COVER_FILE.$generation.tmp")
            FileOutputStream(temp).use { out -> scaled.compress(Bitmap.CompressFormat.PNG, 100, out) }
            if (scaled !== bitmap) scaled.recycle()
            bitmap.recycle()

            temp
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo preparar la carátula del widget", e)
            null
        }
    }

    private fun decodeCover(coverArtUrl: String): Bitmap? = when {
        coverArtUrl.startsWith("http") ->
            URL(coverArtUrl).openConnection().apply {
                connectTimeout = 5000
                readTimeout = 5000
            }.getInputStream().use { BitmapFactory.decodeStream(it) }
        coverArtUrl.startsWith("content://") ->
            reactApplicationContext.contentResolver.openInputStream(Uri.parse(coverArtUrl))?.use { BitmapFactory.decodeStream(it) }
        coverArtUrl.startsWith("file://") ->
            Uri.parse(coverArtUrl).path?.let { BitmapFactory.decodeFile(it) }
        else -> BitmapFactory.decodeFile(coverArtUrl)
    }

    private fun downscale(bitmap: Bitmap, maxSize: Int): Bitmap {
        val largest = maxOf(bitmap.width, bitmap.height)
        if (largest <= maxSize) return bitmap
        val ratio = maxSize.toFloat() / largest
        val width = min(maxSize, (bitmap.width * ratio).toInt()).coerceAtLeast(1)
        val height = min(maxSize, (bitmap.height * ratio).toInt()).coerceAtLeast(1)
        return Bitmap.createScaledBitmap(bitmap, width, height, true)
    }
}

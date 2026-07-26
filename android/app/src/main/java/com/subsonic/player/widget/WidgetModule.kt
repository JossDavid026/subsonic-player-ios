package com.subsonic.player.widget

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.util.Log
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.io.FileOutputStream
import java.net.URL
import kotlin.concurrent.thread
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

    companion object {
        const val NAME = "WidgetModule"
        private const val TAG = "WidgetModule"
        private const val COVER_FILE = "widget_cover_src.png"
    }

    @ReactMethod
    fun updateWidget(
        title: String,
        artist: String,
        isPlaying: Boolean,
        coverArtUrl: String?,
        primaryColor: String?,
        style: String?
    ) {
        val context = reactApplicationContext

        thread {
            val coverPath = coverArtUrl?.let { cacheCover(context, it) }

            context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE).edit()
                .putString("title", title)
                .putString("artist", artist)
                .putBoolean("isPlaying", isPlaying)
                .putString("coverSourcePath", coverPath)
                .putString("primaryColor", primaryColor)
                .putString("style", style)
                .apply()

            MusicWidgetProvider.refreshAll(context)
        }
    }

    /**
     * Cambia el estilo sin esperar a que suene algo.
     *
     * Antes el estilo sólo llegaba al widget dentro de [updateWidget], así que
     * elegirlo en Ajustes no repintaba nada hasta el siguiente evento de
     * reproducción: parecía que el selector no funcionaba.
     */
    @ReactMethod
    fun setStyle(style: String?) {
        val context = reactApplicationContext
        context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE).edit()
            .putString("style", style)
            .apply()
        MusicWidgetProvider.refreshAll(context)
    }

    /**
     * Descarga o lee la portada, la reescala y la deja en un fichero fijo.
     * Devuelve la ruta, o null si no se pudo obtener: en ese caso el widget
     * enseña el marcador de posición en vez de la portada de la canción anterior.
     */
    private fun cacheCover(context: Context, coverArtUrl: String): String? {
        return try {
            val bitmap = decodeCover(coverArtUrl) ?: return null
            val scaled = downscale(bitmap, WidgetArtwork.SOURCE_MAX_SIZE)

            // Se escribe aparte y se renombra: el proveedor puede estar leyendo el
            // fichero anterior justo mientras se cambia de canción.
            val target = File(context.filesDir, COVER_FILE)
            val temp = File(context.filesDir, "$COVER_FILE.tmp")
            FileOutputStream(temp).use { out -> scaled.compress(Bitmap.CompressFormat.PNG, 100, out) }
            if (scaled !== bitmap) scaled.recycle()
            bitmap.recycle()

            if (!temp.renameTo(target)) {
                temp.delete()
                return null
            }
            target.absolutePath
        } catch (e: Exception) {
            Log.w(TAG, "No se pudo preparar la carátula del widget", e)
            null
        }
    }

    private fun decodeCover(coverArtUrl: String): Bitmap? = when {
        coverArtUrl.startsWith("http") ->
            URL(coverArtUrl).openStream().use { BitmapFactory.decodeStream(it) }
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

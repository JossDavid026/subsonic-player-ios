package com.subsonic.player.widget

import android.app.Activity
import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.os.Bundle
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.TextView
import com.subsonic.player.R
import com.subsonic.player.MainActivity
import com.subsonic.player.lyrics.LyricsNetworkVerification
import java.io.File

/** Ejercita RemoteViews reales sin añadir bibliotecas de test al APK. */
class WidgetRenderInstrumentation : Instrumentation() {
    private var verifyLyricsNetwork = false

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        verifyLyricsNetwork = arguments?.getString("lyricsNetwork") == "true"
        start()
    }

    override fun onStart() {
        if (verifyLyricsNetwork) {
            val result = Bundle()
            try {
                // Android puede restringir la red de un proceso sin actividad visible.
                startActivitySync(Intent(targetContext, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                result.putString("lyricsNetwork", LyricsNetworkVerification.verify(targetContext))
                finish(Activity.RESULT_OK, result)
            } catch (error: Throwable) {
                result.putString("error", error.stackTraceToString())
                finish(Activity.RESULT_CANCELED, result)
            }
            return
        }
        val prefs = targetContext.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE)
        val original = prefs.all
        var checked = 0
        val failures = mutableListOf<String>()
        val styles = listOf("lyrics", "artwork_square", "vinyl_wide", "artwork_strip", "album_stack", "album_wide", "album_pill")
        val sizes = listOf(180 to 68, 224 to 80, 340 to 80, 180 to 160, 300 to 140, 300 to 180, 280 to 192, 224 to 244, 340 to 208, 420 to 220, 480 to 320)
        val previewSizes = mapOf("lyrics" to (480 to 320), "artwork_square" to (224 to 244), "vinyl_wide" to (340 to 208), "artwork_strip" to (340 to 80), "album_stack" to (224 to 244), "album_wide" to (420 to 220), "album_pill" to (224 to 80))
        val cover = File(targetContext.cacheDir, "widget-test-cover.png")
        val artwork = Bitmap.createBitmap(512, 512, Bitmap.Config.ARGB_8888)
        Canvas(artwork).apply {
            drawColor(0xFF183F50.toInt())
            val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF52BBA5.toInt() }
            drawCircle(340f, 140f, 220f, paint)
            paint.color = 0xFFC84C69.toInt()
            drawCircle(150f, 400f, 230f, paint)
        }
        cover.outputStream().use { artwork.compress(Bitmap.CompressFormat.PNG, 100, it) }
        artwork.recycle()
        try {
            for (fontScale in listOf(1f, 1.6f)) for (withCover in listOf(false, true)) for (style in styles) for ((width, height) in sizes) {
                val label = "$style ${width}x$height font=$fontScale cover=$withCover"
                val status = Bundle().apply {
                    putString("class", WidgetRenderInstrumentation::class.java.name)
                    putString("test", label)
                    putInt("numtests", styles.size * sizes.size * 4)
                    putInt("current", ++checked)
                }
                sendStatus(1, status)
                runOnMainSync {
                    try {
                        prefs.edit().clear().putString("title", "Una canción con un título muy largo")
                            .putString("artist", "Horizonte · Mar adentro")
                            .putString("lyricCurrent", "Tu música, verso a verso, también cuando la línea es larga")
                            .putString("lyricNext", "La siguiente línea aparece aquí")
                            .putString("lyricStatus", "Letra sincronizada")
                            .putString("style", style).putBoolean("isPlaying", withCover)
                            .putString("primaryColor", if (withCover) "#48CFAA" else "#A71937")
                            .putString("coverSourcePath", if (withCover) cover.absolutePath else null)
                            .putFloat("position", 58000f).putFloat("duration", 100000f)
                            .putString("repeatMode", "one").putBoolean("shuffleMode", true).commit()
                        val configuration = Configuration(targetContext.resources.configuration).apply { this.fontScale = fontScale }
                        val context = ContextThemeWrapper(targetContext.createConfigurationContext(configuration), R.style.AppTheme)
                        val remote = ExampleWidgetRenderer.render(context, style, width, height)
                        val view = remote.apply(context, null)
                        val density = context.resources.displayMetrics.density
                        val widthPx = (width * density).toInt()
                        val heightPx = (height * density).toInt()
                        view.measure(View.MeasureSpec.makeMeasureSpec(widthPx, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(heightPx, View.MeasureSpec.EXACTLY))
                        view.layout(0, 0, widthPx, heightPx)
                        view.viewTreeObserver.dispatchOnPreDraw()
                        checkButtons(view as ViewGroup, view, density, label)
                        val play = view.findViewById<ImageButton>(R.id.widget_btn_play)
                        check(play.contentDescription == context.getString(if (withCover) R.string.widget_pause else R.string.widget_play)) { "Estado accesible incorrecto" }
                        val backdrop = view.findViewById<ImageView>(R.id.widget_backdrop).drawable
                        if (style == "lyrics") {
                            check(view.findViewById<TextView>(R.id.widget_lyric_current).currentTextColor == Color.WHITE) { "El verso pierde contraste con el tema" }
                            if (fontScale == 1f && width >= 280 && height >= 180) {
                                val lyric = view.findViewById<TextView>(R.id.widget_lyric_current)
                                check((0 until lyric.layout.lineCount).none { lyric.layout.getEllipsisCount(it) > 0 }) { "$label: el verso se recortó pese a disponer de espacio" }
                                check(lyric.layout.height <= lyric.height + 1) { "$label: el verso desborda verticalmente" }
                            }
                        }
                        if (withCover && fontScale == 1f && (style == "lyrics" || previewSizes[style] == (width to height))) {
                            savePreview(view, "$style-${width}x$height")
                        }
                        // Una actualización parcial no debe referirse a ids ausentes.
                        prefs.edit().putString("repeatMode", "none").putBoolean("shuffleMode", false).putFloat("position", 0f).putFloat("duration", 0f).commit()
                        ExampleWidgetRenderer.render(context, style, width, height, true).reapply(context, view)
                        if (style == "lyrics") {
                            prefs.edit().putString("lyricCurrent", "Siguiente verso").putString("lyricNext", "").commit()
                            ExampleWidgetRenderer.render(context, style, width, height, true).reapply(context, view)
                            check(view.findViewById<TextView>(R.id.widget_lyric_current).text.toString() == "Siguiente verso") { "La letra no avanzó" }
                            check(view.findViewById<ImageView>(R.id.widget_backdrop).drawable === backdrop) { "Cambiar el verso reconstruyó la portada" }
                            view.findViewById<ImageButton>(R.id.widget_btn_shuffle)?.let {
                                check(it.contentDescription == "Activar reproducción aleatoria") { "El modo aleatorio no se actualizó" }
                            }
                        }
                        sendStatus(0, status)
                    } catch (error: Throwable) {
                        failures.add("$label: $error")
                        status.putString("stack", error.stackTraceToString())
                        sendStatus(-2, status)
                    }
                }
            }
        } finally {
            val restore = prefs.edit().clear()
            for ((key, value) in original) when (value) {
                is String -> restore.putString(key, value)
                is Boolean -> restore.putBoolean(key, value)
                is Float -> restore.putFloat(key, value)
                is Int -> restore.putInt(key, value)
                is Long -> restore.putLong(key, value)
            }
            restore.commit()
            cover.delete()
        }
        runOnMainSync {
            try {
                EqualizerVerification.verify(targetContext)
            } catch (error: Throwable) {
                failures.add("Ecualizador: $error")
            }
        }
        finish(Activity.RESULT_OK, Bundle().apply {
            putString("stream", "\nWidgets: $checked renders, ${failures.size} fallos.\n${failures.joinToString("\n")}\n")
        })
    }

    private fun checkButtons(root: ViewGroup, view: View, density: Float, label: String) {
        if (view.visibility != View.VISIBLE) return
        if (view is TextView && view.text.isNotEmpty()) {
            val layout = checkNotNull(view.layout) { "$label: texto sin layout" }
            check(view.width > 0 && view.height > 0 && layout.lineCount > 0) { "$label: texto sin espacio" }
            check(layout.getLineLeft(0) < view.width && layout.getLineRight(0) > 0) { "$label: texto centrado fuera de la vista" }
        }
        if (view is ImageButton) {
            val bounds = Rect(0, 0, view.width, view.height)
            root.offsetDescendantRectToMyCoords(view, bounds)
            check(view.width >= 48 * density - 1 && view.height >= 48 * density - 1) { "$label: botón menor a 48 dp" }
            check(bounds.left >= 0 && bounds.top >= 0 && bounds.right <= root.width && bounds.bottom <= root.height) { "$label: control recortado: $bounds / ${root.width}x${root.height}" }
            check(view.hasOnClickListeners()) { "$label: control sin acción" }
        }
        if (view is ViewGroup) for (index in 0 until view.childCount) checkButtons(root, view.getChildAt(index), density, label)
    }

    private fun savePreview(view: View, name: String) {
        val directory = File(targetContext.getExternalFilesDir(null), "widget-review").apply { mkdirs() }
        val title = view.findViewById<TextView>(R.id.widget_title)
        if (title != null) File(directory, "$name.txt").writeText("title=${title.text}\nsize=${title.width}x${title.height}\nscroll=${title.scrollX},${title.scrollY}\nlines=${title.lineCount}\ncolor=${title.currentTextColor}\n")
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(directory, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

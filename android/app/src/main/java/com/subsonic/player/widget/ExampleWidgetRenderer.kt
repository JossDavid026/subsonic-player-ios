package com.subsonic.player.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.SharedPreferences
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import com.subsonic.player.R
import java.io.File
import kotlin.math.roundToInt

/** Los seis diseños de ejemplos/ y sus variantes para tamaños pequeños. */
object ExampleWidgetRenderer {
    private val layouts = mapOf(
        "lyrics" to R.layout.widget_music_lyrics,
        "artwork_square" to R.layout.widget_music_artwork_square,
        "vinyl_wide" to R.layout.widget_music_vinyl_wide,
        "artwork_strip" to R.layout.widget_music_artwork_strip,
        "album_stack" to R.layout.widget_music_album_stack,
        "album_wide" to R.layout.widget_music_album_wide,
        "album_pill" to R.layout.widget_music_album_pill
    )

    fun supports(style: String?): Boolean = layouts.containsKey(style)

    fun fittedStyle(style: String, width: Int, height: Int): String = when {
        style == "album_pill" -> style
        style.startsWith("album_") && height < 156 -> "album_pill"
        style == "album_wide" && width < 300 -> "album_stack"
        style == "vinyl_wide" && height < 184 -> "artwork_strip"
        style == "vinyl_wide" && width < 300 -> if (height >= 176) "artwork_square" else "artwork_strip"
        style == "artwork_square" && height < 176 -> "artwork_strip"
        else -> style
    }

    fun forOptions(context: Context, style: String, options: Bundle, progressOnly: Boolean = false): RemoteViews {
        val minWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 300).coerceAtLeast(180)
        val maxWidth = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, minWidth).coerceAtLeast(minWidth)
        val minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 180).coerceAtLeast(68)
        val maxHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, minHeight).coerceAtLeast(minHeight)
        val portrait = render(context, style, minWidth, maxHeight, progressOnly)
        if (minWidth == maxWidth && minHeight == maxHeight) return portrait
        return RemoteViews(render(context, style, maxWidth, minHeight, progressOnly), portrait)
    }

    fun render(context: Context, selectedStyle: String, width: Int, height: Int, progressOnly: Boolean = false): RemoteViews {
        if (selectedStyle == "lyrics") return LyricsWidgetRenderer.render(context, width, height, progressOnly)
        val style = fittedStyle(selectedStyle, width, height)
        val views = RemoteViews(context.packageName, layouts.getValue(style))
        val prefs = context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE)
        val primary = prefs.getString("primaryColor", null)?.let { runCatching { Color.parseColor(it) }.getOrNull() }
            ?: 0xFF8DE0BC.toInt()
        // Acento claro sobre fondos oscuros, incluso con temas cuyo primario es oscuro.
        val accent = WidgetArtwork.blend(primary, Color.WHITE, 0.25f)
        applyProgress(views, style, prefs, accent)
        if (progressOnly) return views

        val title = prefs.getString("title", null) ?: "Subsonic Player"
        val artist = prefs.getString("artist", null) ?: "Elige una pista…"
        val playing = prefs.getBoolean("isPlaying", false)
        if (style != "album_pill") {
            views.setTextViewText(R.id.widget_title, title)
            views.setTextViewText(R.id.widget_artist, artist)
            views.setTextColor(R.id.widget_title, WidgetArtwork.blend(accent, Color.WHITE, 0.3f))
        }
        views.setContentDescription(R.id.widget_container, "$title · $artist")
        MusicWidgetProvider.bindOpenApp(context, views)
        setControl(context, views, R.id.widget_btn_play,
            if (playing) R.drawable.ic_widget_pause else R.drawable.ic_widget_play, accent,
            MusicWidgetProvider.ACTION_PLAY_PAUSE)
        views.setContentDescription(R.id.widget_btn_play, context.getString(if (playing) R.string.widget_pause else R.string.widget_play))
        if (style != "album_pill") {
            setControl(context, views, R.id.widget_btn_prev, R.drawable.ic_widget_prev, accent, MusicWidgetProvider.ACTION_PREV)
            setControl(context, views, R.id.widget_btn_next, R.drawable.ic_widget_next, accent, MusicWidgetProvider.ACTION_NEXT)
        }
        if (style == "artwork_square" || style == "vinyl_wide") {
            views.setOnClickPendingIntent(R.id.widget_btn_repeat, MusicWidgetProvider.controlIntent(context, MusicWidgetProvider.ACTION_REPEAT))
            views.setOnClickPendingIntent(R.id.widget_btn_shuffle, MusicWidgetProvider.controlIntent(context, MusicWidgetProvider.ACTION_SHUFFLE))
            views.setViewVisibility(R.id.widget_modes, if (style == "artwork_square" && height < 224) View.GONE else View.VISIBLE)
        }
        if (style == "artwork_strip") {
            // En dos celdas sólo caben los tres botones; TalkBack conserva la pista.
            views.setViewVisibility(R.id.widget_metadata, if (width < 280) View.GONE else View.VISIBLE)
        }
        if (style == "album_wide") {
            views.setInt(R.id.widget_music_badge, "setColorFilter", accent)
            for ((id, action) in listOf(R.id.widget_btn_volume_down to MusicWidgetProvider.ACTION_VOLUME_DOWN, R.id.widget_btn_volume_up to MusicWidgetProvider.ACTION_VOLUME_UP)) {
                views.setViewVisibility(id, if (width >= 396) View.VISIBLE else View.GONE)
                views.setInt(id, "setColorFilter", accent)
                views.setOnClickPendingIntent(id, MusicWidgetProvider.controlIntent(context, action))
            }
        }
        applyArtwork(context, views, style, prefs, width, height, primary)
        return views
    }

    private fun setControl(context: Context, views: RemoteViews, id: Int, icon: Int, accent: Int, action: String) {
        views.setImageViewBitmap(id, WidgetArtwork.control(context, icon, accent, WidgetArtwork.contrastingColor(accent)))
        views.setOnClickPendingIntent(id, MusicWidgetProvider.controlIntent(context, action))
    }

    private fun applyProgress(views: RemoteViews, style: String, prefs: SharedPreferences, accent: Int) {
        val duration = prefs.getFloat("duration", 0f)
        val fraction = if (duration > 0) prefs.getFloat("position", 0f) / duration else 0f
        if (style == "vinyl_wide" || style == "artwork_square" || style == "artwork_strip") {
            val ring = style == "vinyl_wide"
            views.setImageViewBitmap(if (ring) R.id.widget_progress_ring else R.id.widget_progress, WidgetArtwork.progress(fraction, accent, ring))
        }
        if (style == "artwork_square" || style == "vinyl_wide") {
            val repeat = prefs.getString("repeatMode", "none")
            val shuffle = prefs.getBoolean("shuffleMode", false)
            views.setImageViewResource(R.id.widget_btn_repeat, if (repeat == "one") R.drawable.ic_widget_repeat_one else R.drawable.ic_widget_repeat)
            views.setInt(R.id.widget_btn_repeat, "setColorFilter", if (repeat != "none") accent else 0xFFBBC9C4.toInt())
            views.setInt(R.id.widget_btn_shuffle, "setColorFilter", if (shuffle) accent else 0xFFBBC9C4.toInt())
            // Además del color, el fondo señala los modos activados.
            views.setInt(R.id.widget_btn_repeat, "setBackgroundResource", if (repeat != "none") R.drawable.widget_chip_on_art else android.R.color.transparent)
            views.setInt(R.id.widget_btn_shuffle, "setBackgroundResource", if (shuffle) R.drawable.widget_chip_on_art else android.R.color.transparent)
            views.setContentDescription(R.id.widget_btn_repeat, when (repeat) {
                "all" -> "Repetir la cola. Repetir esta canción."
                "one" -> "Repetir esta canción. Desactivar repetición."
                else -> "Repetición desactivada. Activar repetición de la cola."
            })
            views.setContentDescription(R.id.widget_btn_shuffle, if (shuffle) "Desactivar reproducción aleatoria" else "Activar reproducción aleatoria")
        }
    }

    private fun applyArtwork(context: Context, views: RemoteViews, style: String, prefs: SharedPreferences, width: Int, height: Int, primary: Int) {
        val density = context.resources.displayMetrics.density
        fun px(dp: Int) = (dp.coerceAtLeast(1) * density).roundToInt()
        val source = prefs.getString("coverSourcePath", null)?.takeIf { File(it).exists() }
            ?.let { runCatching { WidgetArtwork.decodeScaled(it) }.getOrNull() }
        try {
            val radius = px(if (style == "album_pill") height / 2 else 28).toFloat()
            val photoBackground = style.startsWith("artwork_") || style == "vinyl_wide"
            val backdrop = if (source != null && photoBackground) {
                WidgetArtwork.backdrop(source, px(width), px(height), radius,
                    if (style == "vinyl_wide") 8 else 1, 0x88000000.toInt(), 0x88000000.toInt())
            } else WidgetArtwork.surface(px(width), px(height), radius, WidgetArtwork.blend(primary, Color.BLACK, 0.86f))
            views.setImageViewBitmap(R.id.widget_backdrop, backdrop)
            // El bitmap ya aporta fondo y recorte, incluida la forma de cápsula.
            views.setInt(R.id.widget_container, "setBackgroundResource", android.R.color.transparent)
            if (source == null) return
            val cover = when (style) {
                "vinyl_wide" -> WidgetArtwork.circle(source, 192)
                "album_stack" -> WidgetArtwork.roundedRectangle(source, px(width - 24), px(height - 136), px(32).toFloat())
                "album_wide" -> WidgetArtwork.roundedRectangle(source, px(100), px(height - 24), px(40).toFloat())
                "album_pill" -> WidgetArtwork.roundedRectangle(source, px(width - 46), px(height - 12), px(height / 2).toFloat())
                else -> null
            }
            if (cover != null) views.setImageViewBitmap(R.id.widget_cover, cover)
        } finally {
            source?.recycle()
        }
    }
}

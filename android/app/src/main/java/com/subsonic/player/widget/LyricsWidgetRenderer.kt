package com.subsonic.player.widget

import android.content.Context
import android.content.SharedPreferences
import android.graphics.Color
import android.view.View
import android.widget.RemoteViews
import com.subsonic.player.R
import java.util.Locale
import kotlin.math.roundToInt

/** La letra ocupa el espacio restante; las acciones se adaptan al ancho disponible. */
object LyricsWidgetRenderer {
    private const val SECONDARY = 0xFFDDE8E3.toInt()

    fun render(context: Context, width: Int, height: Int, contentOnly: Boolean = false): RemoteViews {
        val prefs = context.getSharedPreferences(MusicWidgetProvider.PREFS, Context.MODE_PRIVATE)
        val fontScale = context.resources.configuration.fontScale
        val compact = height < 136 || (fontScale > 1.3f && height < 176)
        val views = RemoteViews(context.packageName, if (compact) R.layout.widget_music_lyrics_compact else R.layout.widget_music_lyrics)
        val primary = prefs.getString("primaryColor", null)?.let { runCatching { Color.parseColor(it) }.getOrNull() } ?: 0xFF8DE0BC.toInt()
        val accent = WidgetArtwork.blend(primary, Color.WHITE, 0.25f)
        applyLyrics(views, prefs, compact, width, height, fontScale)
        if (!compact) applyProgressAndModes(views, prefs, accent)
        // El cambio de verso/progreso conserva los bitmaps enviados al launcher.
        if (contentOnly) return views

        applyArtwork(context, views, prefs.getString("coverSourcePath", null), width, height, primary, compact)
        views.setTextViewText(R.id.widget_title, MusicWidgetProvider.displayTitle(context, prefs))
        if (!compact) views.setTextViewText(R.id.widget_artist, prefs.getString("artist", "Elige una pista…"))
        MusicWidgetProvider.bindOpenApp(context, views)
        val playing = prefs.getBoolean("isPlaying", false)
        views.setImageViewBitmap(R.id.widget_btn_play, WidgetArtwork.control(context,
            if (playing) R.drawable.ic_widget_pause else R.drawable.ic_widget_play,
            accent, WidgetArtwork.contrastingColor(accent)))
        views.setContentDescription(R.id.widget_btn_play, context.getString(if (playing) R.string.widget_pause else R.string.widget_play))
        val controls = mutableListOf(
            R.id.widget_btn_play to MusicWidgetProvider.ACTION_PLAY_PAUSE,
            R.id.widget_btn_next to MusicWidgetProvider.ACTION_NEXT
        )
        views.setInt(R.id.widget_btn_next, "setColorFilter", Color.WHITE)
        if (!compact) {
            controls.addAll(listOf(
                R.id.widget_btn_prev to MusicWidgetProvider.ACTION_PREV,
                R.id.widget_btn_repeat to MusicWidgetProvider.ACTION_REPEAT,
                R.id.widget_btn_shuffle to MusicWidgetProvider.ACTION_SHUFFLE,
                R.id.widget_btn_volume_down to MusicWidgetProvider.ACTION_VOLUME_DOWN,
                R.id.widget_btn_volume_up to MusicWidgetProvider.ACTION_VOLUME_UP
            ))
            for (id in intArrayOf(R.id.widget_btn_prev, R.id.widget_btn_volume_down, R.id.widget_btn_volume_up)) views.setInt(id, "setColorFilter", Color.WHITE)
        }
        for ((id, action) in controls) views.setOnClickPendingIntent(id, MusicWidgetProvider.controlIntent(context, action))
        return views
    }

    private fun applyLyrics(views: RemoteViews, prefs: SharedPreferences, compact: Boolean, width: Int, height: Int, fontScale: Float) {
        val current = prefs.getString("lyricCurrent", null) ?: "Reproduce una canción para ver su letra"
        val next = prefs.getString("lyricNext", "") ?: ""
        val status = prefs.getString("lyricStatus", "Letras")
        views.setTextViewText(R.id.widget_lyric_current, current)
        views.setContentDescription(R.id.widget_lyric_current, listOfNotNull(status, current, next.takeIf { it.isNotEmpty() }).joinToString(". "))
        if (compact) {
            visible(views, R.id.widget_title, height >= 96)
            visible(views, R.id.widget_btn_next, width >= 300)
            return
        }
        views.setTextViewText(R.id.widget_lyric_next, next)
        views.setTextViewText(R.id.widget_lyric_status, status)
        visible(views, R.id.widget_artist, height >= 160 * fontScale)
        visible(views, R.id.widget_lyric_next, height >= 248 * fontScale && next.isNotEmpty())
        visible(views, R.id.widget_lyric_status, height >= 300 * fontScale)
        visible(views, R.id.widget_timing, height >= 168 * fontScale)
        for (id in intArrayOf(R.id.widget_btn_repeat, R.id.widget_btn_shuffle)) visible(views, id, width >= 272)
        for (id in intArrayOf(R.id.widget_btn_volume_down, R.id.widget_btn_volume_up)) visible(views, id, width >= 384)
    }

    private fun applyProgressAndModes(views: RemoteViews, prefs: SharedPreferences, accent: Int) {
        val duration = prefs.getFloat("duration", 0f)
        val position = prefs.getFloat("position", 0f).coerceIn(0f, duration.coerceAtLeast(0f))
        views.setImageViewBitmap(R.id.widget_progress, WidgetArtwork.progress(if (duration > 0) position / duration else 0f, accent, false))
        views.setTextViewText(R.id.widget_elapsed, timeLabel(position))
        views.setTextViewText(R.id.widget_duration, timeLabel(duration))
        val repeat = prefs.getString("repeatMode", "none")
        val shuffle = prefs.getBoolean("shuffleMode", false)
        views.setImageViewResource(R.id.widget_btn_repeat, if (repeat == "one") R.drawable.ic_widget_repeat_one else R.drawable.ic_widget_repeat)
        for ((id, active) in listOf(R.id.widget_btn_repeat to (repeat != "none"), R.id.widget_btn_shuffle to shuffle)) {
            views.setInt(id, "setColorFilter", if (active) Color.WHITE else SECONDARY)
            views.setInt(id, "setBackgroundResource", if (active) R.drawable.widget_lyric_mode_active else R.drawable.widget_control_feedback)
        }
        views.setContentDescription(R.id.widget_btn_repeat, when (repeat) {
            "all" -> "Repetir la cola. Repetir esta canción."
            "one" -> "Repetir esta canción. Desactivar repetición."
            else -> "Repetición desactivada. Activar repetición de la cola."
        })
        views.setContentDescription(R.id.widget_btn_shuffle, if (shuffle) "Desactivar reproducción aleatoria" else "Activar reproducción aleatoria")
    }

    private fun applyArtwork(context: Context, views: RemoteViews, path: String?, width: Int, height: Int, primary: Int, compact: Boolean) {
        val density = context.resources.displayMetrics.density
        val widthPx = (width * density).roundToInt()
        val heightPx = (height * density).roundToInt()
        val cover = path?.let { runCatching { WidgetArtwork.decodeScaled(it) }.getOrNull() }
        try {
            val backdrop = if (cover != null) {
                // El velo uniforme protege incluso los títulos sobre portadas blancas.
                WidgetArtwork.backdrop(cover, widthPx, heightPx, 24 * density, 2, 0xA6000000.toInt(), 0x59000000.toInt())
            } else WidgetArtwork.surface(widthPx, heightPx, 24 * density, WidgetArtwork.blend(primary, Color.BLACK, 0.86f))
            views.setImageViewBitmap(R.id.widget_backdrop, backdrop)
            if (!compact) {
                visible(views, R.id.widget_cover, cover != null && height >= 160 * context.resources.configuration.fontScale)
                if (cover != null) views.setImageViewBitmap(R.id.widget_cover, WidgetArtwork.roundedSquare(cover, 96, 24f))
            }
        } finally { cover?.recycle() }
    }

    private fun visible(views: RemoteViews, id: Int, show: Boolean) = views.setViewVisibility(id, if (show) View.VISIBLE else View.GONE)

    private fun timeLabel(milliseconds: Float): String {
        val seconds = (milliseconds.coerceAtLeast(0f) / 1000).toInt()
        return String.format(Locale.ROOT, "%d:%02d", seconds / 60, seconds % 60)
    }
}

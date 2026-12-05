package com.subsonic.player.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.graphics.Bitmap
import android.graphics.Color
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.widget.RemoteViews
import com.subsonic.player.R
import java.io.File

class MusicWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        for (appWidgetId in appWidgetIds) {
            renderWidget(context, appWidgetManager, appWidgetId)
        }
        WidgetModule.notifyConsumers(context)
    }

    override fun onEnabled(context: Context) {
        WidgetModule.notifyConsumers(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        WidgetModule.notifyConsumers(context)
    }

    override fun onDisabled(context: Context) {
        WidgetModule.notifyConsumers(context)
    }

    /** Al redimensionar hay que rehacer el fondo: se genera al tamaño real del widget. */
    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle
    ) {
        renderWidget(context, appWidgetManager, appWidgetId)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        val action = intent.action
        if (action == ACTION_VOLUME_DOWN || action == ACTION_VOLUME_UP) {
            try {
                val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                audioManager.adjustStreamVolume(AudioManager.STREAM_MUSIC,
                    if (action == ACTION_VOLUME_UP) AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER, 0)
            } catch (e: Exception) {
                Log.e(TAG, "No se pudo ajustar el volumen", e)
            }
        } else if (action in setOf(ACTION_PLAY_PAUSE, ACTION_NEXT, ACTION_PREV, ACTION_REPEAT, ACTION_SHUFFLE)) {
            WidgetModule.dispatchControl(context, action!!)
        }
    }

    companion object {
        private const val TAG = "MusicWidget"

        const val ACTION_PLAY_PAUSE = "ACTION_WIDGET_PLAY_PAUSE"
        const val ACTION_NEXT = "ACTION_WIDGET_NEXT"
        const val ACTION_PREV = "ACTION_WIDGET_PREV"
        const val ACTION_REPEAT = "ACTION_WIDGET_REPEAT"
        const val ACTION_SHUFFLE = "ACTION_WIDGET_SHUFFLE"
        const val ACTION_VOLUME_DOWN = "ACTION_WIDGET_VOLUME_DOWN"
        const val ACTION_VOLUME_UP = "ACTION_WIDGET_VOLUME_UP"

        const val PREFS = "WidgetPrefs"
        private const val EMPTY_ARTIST = "Elige una pista…"

        /** Tamaño por defecto en dp cuando el launcher todavía no ha reportado el suyo. */
        private const val FALLBACK_WIDTH_DP = 300
        private const val FALLBACK_HEIGHT_DP = 110

        /** Refresca todas las instancias del widget. */
        fun refreshAll(context: Context) {
            val manager = AppWidgetManager.getInstance(context)
            val ids = manager.getAppWidgetIds(ComponentName(context, MusicWidgetProvider::class.java))
            for (id in ids) renderWidget(context, manager, id)
        }

        fun refreshProgress(context: Context) {
            val style = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("style", null)
            if (!ExampleWidgetRenderer.supports(style)) return
            val manager = AppWidgetManager.getInstance(context)
            for (id in manager.getAppWidgetIds(ComponentName(context, MusicWidgetProvider::class.java))) {
                manager.partiallyUpdateAppWidget(id, ExampleWidgetRenderer.forOptions(context, style!!, manager.getAppWidgetOptions(id), true))
            }
        }

        fun renderWidget(context: Context, appWidgetManager: AppWidgetManager, appWidgetId: Int) {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val title = displayTitle(context, prefs)
            val artist = prefs.getString("artist", null) ?: EMPTY_ARTIST
            val isPlaying = prefs.getBoolean("isPlaying", false)
            val coverPath = prefs.getString("coverSourcePath", null)
            val style = prefs.getString("style", null)

            if (ExampleWidgetRenderer.supports(style)) {
                appWidgetManager.updateAppWidget(appWidgetId,
                    ExampleWidgetRenderer.forOptions(context, style!!, appWidgetManager.getAppWidgetOptions(appWidgetId)))
                return
            }

            val layoutId = layoutFor(style, appWidgetId)
            val views = RemoteViews(context.packageName, layoutId)

            views.setTextViewText(R.id.widget_title, title)
            views.setTextViewText(R.id.widget_artist, artist)
            views.setImageViewResource(
                R.id.widget_btn_play,
                if (isPlaying) R.drawable.ic_widget_pause else R.drawable.ic_widget_play
            )
            views.setContentDescription(R.id.widget_btn_play, context.getString(if (isPlaying) R.string.widget_pause else R.string.widget_play))

            applyArtwork(context, appWidgetManager, appWidgetId, views, layoutId, coverPath)
            applyAccent(context, views, prefs.getString("primaryColor", null))

            views.setOnClickPendingIntent(R.id.widget_btn_play, controlIntent(context, ACTION_PLAY_PAUSE))
            views.setOnClickPendingIntent(R.id.widget_btn_next, controlIntent(context, ACTION_NEXT))
            views.setOnClickPendingIntent(R.id.widget_btn_prev, controlIntent(context, ACTION_PREV))

            bindOpenApp(context, views)

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }

        internal fun displayTitle(context: Context, prefs: SharedPreferences): String {
            val title = prefs.getString("title", null)
            // Existing widgets may still have the old idle label saved by the JS bridge.
            val oldIdleTitle = title == "Subsonic Player" && prefs.getString("artist", null) == EMPTY_ARTIST
            return if (title == null || oldIdleTitle) context.getString(R.string.app_name) else title
        }

        internal fun bindOpenApp(context: Context, views: RemoteViews) {
            context.packageManager.getLaunchIntentForPackage(context.packageName)?.let { launchIntent ->
                views.setOnClickPendingIntent(
                    R.id.widget_container,
                    PendingIntent.getActivity(
                        context, 0, launchIntent,
                        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                    )
                )
            }

        }

        /**
         * Pinta la carátula: fondo a sangre para todos los estilos y miniatura
         * (circular o cuadrada) donde el layout la tenga.
         *
         * Si no hay portada no se toca ningún color: los del XML los resuelve el
         * launcher con el tema del sistema, que es el que manda en la pantalla de
         * inicio. Sólo cuando hay imagen imponemos blanco, porque entonces el
         * fondo lo controlamos nosotros.
         */
        private fun applyArtwork(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
            views: RemoteViews,
            layoutId: Int,
            coverPath: String?
        ) {
            val source = coverPath
                ?.takeIf { File(it).exists() }
                ?.let { runCatching { WidgetArtwork.decodeScaled(it) }.getOrNull() }

            if (source == null) {
                views.setViewVisibility(R.id.widget_backdrop, android.view.View.GONE)
                return
            }

            val density = context.resources.displayMetrics.density
            val options = appWidgetManager.getAppWidgetOptions(appWidgetId)
            val widthDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0)
                .takeIf { it > 0 } ?: FALLBACK_WIDTH_DP
            val heightDp = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)
                .takeIf { it > 0 } ?: FALLBACK_HEIGHT_DP

            val cornerPx = cornerRadiusPx(context, layoutId)
            // El estilo B enseña la portada casi limpia; el resto la usa sólo como
            // textura de fondo y admite (agradece) mucho más desenfoque.
            val fullBleed = layoutId == R.layout.widget_music_style_b
            val backdrop = WidgetArtwork.backdrop(
                src = source,
                widthPx = (widthDp * density).toInt(),
                heightPx = (heightDp * density).toInt(),
                cornerPx = cornerPx,
                blurRadius = if (fullBleed) 3 else 8,
                dimColor = if (fullBleed) 0x40000000 else 0x73000000,
                gradientColor = if (fullBleed) 0xCC000000.toInt() else 0x66000000
            )
            views.setViewVisibility(R.id.widget_backdrop, android.view.View.VISIBLE)
            views.setImageViewBitmap(R.id.widget_backdrop, backdrop)

            val thumb: Bitmap? = when (layoutId) {
                R.layout.widget_music_style_a -> WidgetArtwork.circle(source, (78 * density).toInt())
                R.layout.widget_music_style_c ->
                    WidgetArtwork.roundedSquare(source, (64 * density).toInt(), 14 * density)
                R.layout.widget_music_style_d ->
                    WidgetArtwork.roundedSquare(source, (46 * density).toInt(), 12 * density)
                else -> null
            }
            if (thumb != null) views.setImageViewBitmap(R.id.widget_cover, thumb)

            // Sobre la imagen el texto va en blanco y los controles llevan chip
            // oscuro: es lo único que se lee igual de bien sobre cualquier portada.
            views.setTextColor(R.id.widget_title, Color.WHITE)
            views.setTextColor(R.id.widget_artist, 0xE0FFFFFF.toInt())
            for (id in intArrayOf(R.id.widget_btn_prev, R.id.widget_btn_next)) {
                views.setInt(id, "setBackgroundResource", R.drawable.widget_chip_on_art)
                views.setInt(id, "setColorFilter", Color.WHITE)
            }

            source.recycle()
        }

        /** Tiñe el botón principal con el acento del tema de la app. */
        private fun applyAccent(context: Context, views: RemoteViews, primaryColor: String?) {
            val accent = primaryColor
                ?.let { runCatching { Color.parseColor(it) }.getOrNull() }
                ?: return

            views.setInt(R.id.widget_btn_play, "setColorFilter", WidgetArtwork.contrastingColor(accent))
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Antes de API 31 RemoteViews no sabe tintar un fondo: se queda con
                // el color estático del drawable, que ya es un acento válido.
                views.setColorStateList(
                    R.id.widget_btn_play,
                    "setBackgroundTintList",
                    ColorStateList.valueOf(accent)
                )
            }
        }

        private fun cornerRadiusPx(context: Context, layoutId: Int): Float {
            val density = context.resources.displayMetrics.density
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                // Radio con el que el sistema recorta el widget: cualquier otro
                // deja un borde de imagen asomando fuera de la esquina.
                val systemRadius = runCatching {
                    context.resources.getDimensionPixelSize(android.R.dimen.system_app_widget_background_radius)
                }.getOrNull()
                if (systemRadius != null && systemRadius > 0) return systemRadius.toFloat()
            }
            return if (layoutId == R.layout.widget_music_style_d) 28 * density else 20 * density
        }

        private fun layoutFor(style: String?, appWidgetId: Int): Int = when (style) {
            "style_a" -> R.layout.widget_music_style_a
            "style_b" -> R.layout.widget_music_style_b
            "style_c" -> R.layout.widget_music_style_c
            "style_d" -> R.layout.widget_music_style_d
            else -> when (appWidgetId % 4) {
                0 -> R.layout.widget_music_style_a
                1 -> R.layout.widget_music_style_b
                2 -> R.layout.widget_music_style_c
                else -> R.layout.widget_music_style_d
            }
        }

        internal fun controlIntent(context: Context, action: String): PendingIntent {
            val intent = Intent(context, MusicWidgetProvider::class.java).setAction(action)
            return PendingIntent.getBroadcast(
                context,
                action.hashCode(),
                intent,
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
            )
        }
    }
}

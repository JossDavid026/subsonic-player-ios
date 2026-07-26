package com.subsonic.player.widget

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Recorte, desenfoque y máscaras de la carátula para el widget.
 *
 * Todo se dibuja aquí, en el proceso de la app, y viaja al launcher como bitmap
 * ya terminado: RemoteViews no sabe recortar en círculo ni desenfocar.
 *
 * El desenfoque se consigue reduciendo la imagen y volviéndola a ampliar con
 * filtrado bilineal. No es un gaussiano de verdad, pero para un fondo es
 * indistinguible y evita depender de RenderScript (obsoleto) o de RenderEffect
 * (API 31+, y además sólo aplicable a vistas, no a RemoteViews).
 */
object WidgetArtwork {

    /**
     * Techo de píxeles del fondo. Cada bitmap viaja por Binder y la transacción
     * completa no llega a 1 MB; 90 000 px en ARGB_8888 son ~360 KB, que deja
     * sitio de sobra para la miniatura y el resto de la vista.
     */
    private const val MAX_BACKDROP_PIXELS = 90_000

    /** Lado máximo al que se decodifica la carátula original. */
    const val SOURCE_MAX_SIZE = 512

    /** Decodifica submuestreando: la portada del servidor puede venir a 1200 px. */
    fun decodeScaled(path: String, maxSize: Int = SOURCE_MAX_SIZE): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(path, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

        var sample = 1
        while (min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSize) sample *= 2

        return BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = sample })
    }

    /** Miniatura circular (estilo vinilo). */
    fun circle(src: Bitmap, sizePx: Int): Bitmap {
        val size = max(1, sizePx)
        val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        canvas.drawOval(RectF(0f, 0f, size.toFloat(), size.toFloat()), paint)
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(src, squareCrop(src), Rect(0, 0, size, size), paint)
        return out
    }

    /** Miniatura cuadrada con esquinas redondeadas. */
    fun roundedSquare(src: Bitmap, sizePx: Int, cornerPx: Float): Bitmap {
        val size = max(1, sizePx)
        val out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        canvas.drawRoundRect(RectF(0f, 0f, size.toFloat(), size.toFloat()), cornerPx, cornerPx, paint)
        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(src, squareCrop(src), Rect(0, 0, size, size), paint)
        return out
    }

    /**
     * Fondo del widget: la carátula recortada al formato del widget, desenfocada,
     * oscurecida y con las esquinas del contenedor.
     *
     * @param blurDivisor cuánto se reduce antes de reampliar. Más alto, más borroso.
     * @param dimColor velo uniforme sobre toda la imagen.
     * @param gradientColor color al que llega el degradado inferior, el que
     *   sostiene la legibilidad del texto.
     */
    fun backdrop(
        src: Bitmap,
        widthPx: Int,
        heightPx: Int,
        cornerPx: Float,
        blurDivisor: Int,
        dimColor: Int,
        gradientColor: Int
    ): Bitmap {
        var w = max(1, widthPx)
        var h = max(1, heightPx)
        val pixels = w.toLong() * h
        if (pixels > MAX_BACKDROP_PIXELS) {
            val factor = sqrt(MAX_BACKDROP_PIXELS.toDouble() / pixels)
            w = max(1, (w * factor).toInt())
            h = max(1, (h * factor).toInt())
        }

        // Miniatura recortada al formato destino: reducir aquí y ampliar después
        // es lo que produce el desenfoque.
        val smallW = max(1, w / blurDivisor)
        val smallH = max(1, h / blurDivisor)
        val small = Bitmap.createBitmap(smallW, smallH, Bitmap.Config.ARGB_8888)
        Canvas(small).drawBitmap(
            src,
            aspectCrop(src, w.toFloat() / h),
            Rect(0, 0, smallW, smallH),
            Paint(Paint.FILTER_BITMAP_FLAG)
        )

        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        // Máscara redondeada primero; a partir de aquí todo se dibuja dentro de
        // ella (SRC_IN para la imagen, SRC_ATOP para los velos) y las esquinas
        // se quedan transparentes.
        canvas.drawRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), cornerPx, cornerPx, paint)

        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(small, null, Rect(0, 0, w, h), paint)
        small.recycle()

        if (Color.alpha(dimColor) > 0) {
            canvas.drawColor(dimColor, PorterDuff.Mode.SRC_ATOP)
        }
        if (Color.alpha(gradientColor) > 0) {
            val gradient = Paint().apply {
                xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP)
                shader = LinearGradient(
                    0f, h * 0.3f, 0f, h.toFloat(),
                    Color.TRANSPARENT, gradientColor, Shader.TileMode.CLAMP
                )
            }
            canvas.drawRect(0f, 0f, w.toFloat(), h.toFloat(), gradient)
        }

        return out
    }

    /** Blanco o negro, el que se lea mejor sobre [background]. */
    fun contrastingColor(background: Int): Int {
        val luminance = (0.299 * Color.red(background) +
                0.587 * Color.green(background) +
                0.114 * Color.blue(background)) / 255.0
        return if (luminance > 0.6) Color.BLACK else Color.WHITE
    }

    private fun squareCrop(src: Bitmap): Rect {
        val side = min(src.width, src.height)
        val dx = (src.width - side) / 2
        val dy = (src.height - side) / 2
        return Rect(dx, dy, dx + side, dy + side)
    }

    /** Recorte centrado de [src] con la proporción [targetAspect] (ancho/alto). */
    private fun aspectCrop(src: Bitmap, targetAspect: Float): Rect {
        val srcAspect = src.width.toFloat() / src.height
        return if (srcAspect > targetAspect) {
            val width = (src.height * targetAspect).toInt().coerceAtLeast(1)
            val dx = (src.width - width) / 2
            Rect(dx, 0, dx + width, src.height)
        } else {
            val height = (src.width / targetAspect).toInt().coerceAtLeast(1)
            val dy = (src.height - height) / 2
            Rect(0, dy, src.width, dy + height)
        }
    }
}

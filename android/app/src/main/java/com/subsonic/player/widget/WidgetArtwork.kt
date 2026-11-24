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
import android.content.Context
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Recorte, desenfoque y máscaras de la carátula para el widget.
 *
 * Todo se dibuja aquí, en el proceso de la app, y viaja al launcher como bitmap
 * ya terminado: RemoteViews no sabe recortar en círculo ni desenfocar.
 *
 * El desenfoque usa tres pasadas de filtro de caja separable, que aproximan un
 * gaussiano sin reducir la imagen a una cuadrícula de pocos píxeles. Funciona
 * también antes de API 31 y el launcher recibe un bitmap ya terminado.
 */
object WidgetArtwork {

    fun roundedRectangle(src: Bitmap, width: Int, height: Int, radius: Float): Bitmap =
        backdrop(src, width, height, radius, 0, Color.TRANSPARENT, Color.TRANSPARENT)

    fun surface(width: Int, height: Int, radius: Float, color: Int): Bitmap {
        val source = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
        return roundedRectangle(source, width, height, radius).also { source.recycle() }
    }

    /** El fondo y el icono viajan juntos: también se pueden teñir antes de API 31. */
    fun control(context: Context, icon: Int, background: Int, foreground: Int): Bitmap {
        val size = 96
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawCircle(size / 2f, size / 2f, size / 2f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = background })
        context.getDrawable(icon)?.mutate()?.apply {
            setTint(foreground)
            setBounds(24, 24, 72, 72)
            draw(canvas)
        }
        return bitmap
    }

    fun progress(fraction: Float, accent: Int, ring: Boolean): Bitmap {
        val width = if (ring) 192 else 400
        val height = if (ring) 192 else 8
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = (accent and 0x00FFFFFF) or 0x55000000
            strokeCap = Paint.Cap.ROUND
            strokeWidth = 8f
            style = if (ring) Paint.Style.STROKE else Paint.Style.FILL
        }
        val bounds = RectF(4f, 4f, width - 4f, height - 4f)
        if (ring) canvas.drawOval(bounds, paint) else canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), 4f, 4f, paint)
        paint.color = accent
        val value = fraction.coerceIn(0f, 1f)
        if (value > 0f) {
            if (ring) canvas.drawArc(bounds, -90f, value * 360f, false, paint)
            else canvas.drawRoundRect(0f, 0f, width * value, height.toFloat(), 4f, 4f, paint)
        }
        return bitmap
    }

    fun blend(first: Int, second: Int, ratio: Float): Int = Color.rgb(
        (Color.red(first) * (1 - ratio) + Color.red(second) * ratio).toInt(),
        (Color.green(first) * (1 - ratio) + Color.green(second) * ratio).toInt(),
        (Color.blue(first) * (1 - ratio) + Color.blue(second) * ratio).toInt()
    )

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
     * @param blurRadius radio del filtro, en píxeles del bitmap limitado para Binder.
     * @param dimColor velo uniforme sobre toda la imagen.
     * @param gradientColor color al que llega el degradado inferior, el que
     *   sostiene la legibilidad del texto.
     */
    fun backdrop(
        src: Bitmap,
        widthPx: Int,
        heightPx: Int,
        cornerPx: Float,
        blurRadius: Int,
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

        val cropped = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val cropCanvas = Canvas(cropped)
        // Una portada PNG transparente también necesita un fondo opaco legible.
        if (Color.alpha(dimColor) > 0 || Color.alpha(gradientColor) > 0) cropCanvas.drawColor(Color.BLACK)
        cropCanvas.drawBitmap(
            src,
            aspectCrop(src, w.toFloat() / h),
            Rect(0, 0, w, h),
            Paint(Paint.FILTER_BITMAP_FLAG)
        )
        if (blurRadius > 0) blur(cropped, blurRadius.coerceAtMost(24))

        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(out)
        val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)

        // Máscara redondeada primero; a partir de aquí todo se dibuja dentro de
        // ella (SRC_IN para la imagen, SRC_ATOP para los velos) y las esquinas
        // se quedan transparentes.
        val scaledCorner = cornerPx * w / max(1, widthPx)
        canvas.drawRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), scaledCorner, scaledCorner, paint)

        paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
        canvas.drawBitmap(cropped, null, Rect(0, 0, w, h), paint)
        cropped.recycle()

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

    /** Ventana deslizante: coste lineal en píxeles, independiente del radio. */
    private fun blur(bitmap: Bitmap, radius: Int) {
        val width = bitmap.width
        val height = bitmap.height
        val pixels = IntArray(width * height)
        val scratch = IntArray(pixels.size)
        bitmap.getPixels(pixels, 0, width, 0, 0, width, height)
        repeat(3) {
            blurPass(pixels, scratch, width, height, radius, true)
            blurPass(scratch, pixels, width, height, radius, false)
        }
        bitmap.setPixels(pixels, 0, width, 0, 0, width, height)
    }

    private fun blurPass(source: IntArray, target: IntArray, width: Int, height: Int, radius: Int, horizontal: Boolean) {
        val lines = if (horizontal) height else width
        val length = if (horizontal) width else height
        val step = if (horizontal) 1 else width
        val count = radius * 2 + 1
        for (line in 0 until lines) {
            val start = if (horizontal) line * width else line
            var alpha = 0
            var red = 0
            var green = 0
            var blue = 0
            for (offset in -radius..radius) {
                val pixel = source[start + offset.coerceIn(0, length - 1) * step]
                alpha += pixel ushr 24
                red += (pixel ushr 16) and 255
                green += (pixel ushr 8) and 255
                blue += pixel and 255
            }
            for (offset in 0 until length) {
                target[start + offset * step] = Color.argb(alpha / count, red / count, green / count, blue / count)
                val leaving = source[start + (offset - radius).coerceAtLeast(0) * step]
                val entering = source[start + (offset + radius + 1).coerceAtMost(length - 1) * step]
                alpha += (entering ushr 24) - (leaving ushr 24)
                red += ((entering ushr 16) and 255) - ((leaving ushr 16) and 255)
                green += ((entering ushr 8) and 255) - ((leaving ushr 8) and 255)
                blue += (entering and 255) - (leaving and 255)
            }
        }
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

package com.subsonic.player.stems

import android.os.Process
import androidx.annotation.Keep
import com.doublesymmetry.trackplayer.automix.RustAutoMix

@Keep
internal object StemNative {
    val available: Boolean get() = Process.is64Bit() && RustAutoMix.available

    @Keep
    fun interface Progress {
        fun progress(stage: Int, percent: Int, done: Int, total: Int): Boolean
    }

    @JvmStatic external fun begin(ticket: Long)
    @JvmStatic external fun stop(ticket: Long)
    @JvmStatic external fun end(ticket: Long)
    @JvmStatic external fun prepare(ticket: Long, source: String, cache: String, model: String, threads: Int,
        quality: String?, preferNnapi: Boolean, progress: Progress): String
    @JvmStatic external fun convertStorage(ticket: Long, directory: String, quality: String, progress: Progress)
    @JvmStatic external fun render(ticket: Long, cache: String, source: String, output: String, drums: Int, bass: Int, other: Int, voice: Int, muted: Int, progress: Progress)
    @JvmStatic external fun saveMix(cache: String, source: String, output: String, drums: Int, bass: Int, other: Int, voice: Int, muted: Int)
}

package com.doublesymmetry.trackplayer.automix

import android.os.SystemClock

/** Shared on the main thread with the optional offline stem worker. */
object StemPlaybackGate {
    @Volatile private var startingUntil = 0L
    var onStart: (() -> Unit)? = null

    fun starting() = SystemClock.elapsedRealtime() < startingUntil

    fun beforePlay() {
        startingUntil = SystemClock.elapsedRealtime() + 1500
        onStart?.invoke()
    }
}

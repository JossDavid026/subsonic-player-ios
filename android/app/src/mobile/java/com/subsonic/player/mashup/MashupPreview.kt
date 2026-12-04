package com.subsonic.player.mashup

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import com.doublesymmetry.trackplayer.automix.StemPlaybackGate
import com.subsonic.player.stems.PreparationService
import java.io.File

/** Runs on the main looper. The normal playback service retains its own queue and position. */
internal class MashupPreview(private val context: Context) {
    private val manager = context.getSystemService(AudioManager::class.java)
    private var player: WavPreview? = null
    private var focus: AudioFocusRequest? = null
    private var noisyRegistered = false
    private var file: File? = null
    private var position = 0L
    private var playbackError: String? = null
    var owner: String? = null
        private set
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
    private val listener = AudioManager.OnAudioFocusChangeListener { if (it < 0) pause() }
    private val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) { pause() }
    }

    fun state(session: String): String {
        if (session == owner) playbackError?.let { throw IllegalStateException(it) }
        return when {
            owner != session -> "stopped"
            player != null -> "playing"
            file != null -> "paused"
            else -> "stopped"
        }
    }

    fun play(session: String, clip: File, restart: Boolean) {
        require(clip.isFile) { "Ya no está disponible el audio de este mashup." }
        if (owner == session && file == clip && player != null && !restart) return
        val resume = if (owner == session && file == clip && !restart) position else 0L
        val replacingOwnOutput = player != null && owner == session
        stop()
        check((replacingOwnOutput || !manager.isMusicActive) && !StemPlaybackGate.starting()) { "Pausa el reproductor antes de escuchar el mashup." }
        val granted = if (Build.VERSION.SDK_INT >= 26) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attributes).setOnAudioFocusChangeListener(listener).build()
            focus = request
            manager.requestAudioFocus(request)
        } else {
            @Suppress("DEPRECATION")
            manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        }
        check(granted == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { "Android no concedió la salida de audio." }
        try {
            MashupResources.preview = true
            PreparationService.interruptOptional()
            owner = session
            file = clip
            position = resume
            val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
            if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(receiver, filter, Context.RECEIVER_NOT_EXPORTED)
            else @Suppress("DEPRECATION") context.registerReceiver(receiver, filter)
            noisyRegistered = true
            val next = WavPreview(clip, resume, attributes)
            player = next
            next.start { error ->
                if (player === next) {
                    stop()
                    if (error != null) { owner = session; playbackError = error.message }
                }
            }
        } catch (e: Exception) { stop(); throw e }
    }

    fun pause() {
        val previous = player
        player = null
        if (previous != null) position = previous.close()
        MashupResources.preview = false
        if (noisyRegistered) context.unregisterReceiver(receiver)
        noisyRegistered = false
        if (Build.VERSION.SDK_INT >= 26) focus?.let { manager.abandonAudioFocusRequest(it) }
        else if (previous != null) @Suppress("DEPRECATION") manager.abandonAudioFocus(listener)
        focus = null
    }

    fun stop() {
        pause()
        owner = null
        file = null
        position = 0L
        playbackError = null
    }
}

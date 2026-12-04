package com.subsonic.player.stems

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import com.doublesymmetry.trackplayer.automix.StemPlaybackGate
import java.io.File

internal object StemAudio {
    private var player: MediaPlayer? = null
    private var focus: AudioFocusRequest? = null
    private var audio: AudioManager? = null
    private var activeTask: String? = null
    @Volatile private var preview = false

    fun busy(manager: AudioManager) = preview || StemPlaybackGate.starting() || manager.isMusicActive ||
        (Build.VERSION.SDK_INT >= 26 && manager.activePlaybackConfigurations.isNotEmpty())

    fun installPlaybackGate() {
        StemPlaybackGate.onStart = {
            stop()
            PreparationService.interruptForPlayback()
            PreparationService.interruptOptional()
        }
    }

    fun playing(task: String) = activeTask == task

    fun play(context: Context, clip: File, task: String, complete: () -> Unit) {
        installPlaybackGate()
        stop()
        val manager = context.getSystemService(AudioManager::class.java)
        check(!busy(manager)) { "Pausa la reproducción para escuchar la comparación." }
        require(clip.isFile) { "La vista previa caducó. Prepárala de nuevo." }

        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        val listener = AudioManager.OnAudioFocusChangeListener { change -> if (change < 0) stop() }
        val focusResult = if (Build.VERSION.SDK_INT >= 26) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attributes).setOnAudioFocusChangeListener(listener).build()
            focus = request
            manager.requestAudioFocus(request)
        } else {
            @Suppress("DEPRECATION")
            manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        }
        check(focusResult == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            focus = null
            "Android no concedió la salida de audio."
        }
        audio = manager
        legacyFocus = listener
        preview = true
        activeTask = task
        PreparationService.interruptForPlayback()
        PreparationService.interruptOptional()

        try {
            val comparison = MediaPlayer()
            player = comparison
            comparison.setAudioAttributes(attributes)
            comparison.setDataSource(clip.path)
            comparison.setOnPreparedListener { if (player === it) it.start() }
            comparison.setOnCompletionListener {
                if (player === it) {
                    stop()
                    complete()
                }
            }
            comparison.setOnErrorListener { _, _, _ -> stop(); true }
            comparison.prepareAsync()
        } catch (error: Exception) {
            stop()
            throw error
        }
    }

    private var legacyFocus: AudioManager.OnAudioFocusChangeListener? = null

    fun stop() {
        val previous = player
        player = null
        previous?.release()
        val manager = audio
        val request = focus
        if (Build.VERSION.SDK_INT >= 26) {
            if (request != null) manager?.abandonAudioFocusRequest(request)
        } else {
            @Suppress("DEPRECATION")
            legacyFocus?.let { manager?.abandonAudioFocus(it) }
        }
        focus = null
        legacyFocus = null
        audio = null
        activeTask = null
        preview = false
    }
}

package com.subsonic.player.widget

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.media.audiofx.DynamicsProcessing
import com.facebook.react.bridge.JavaOnlyArray
import com.facebook.react.bridge.BridgeReactContext
import com.subsonic.player.equalizer.EqualizerModule

/** Comprueba el efecto real de Android y su reaplicación al cambiar de sesión. */
object EqualizerVerification {
    fun verify(context: Context) {
        fun audioTrack() = AudioTrack.Builder()
            .setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).build())
            .setAudioFormat(AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT).setSampleRate(48000).setChannelMask(AudioFormat.CHANNEL_OUT_STEREO).build())
            .setBufferSizeInBytes(19200).setTransferMode(AudioTrack.MODE_STREAM).build()
        val first = audioTrack()
        val second = audioTrack()
        val module = EqualizerModule(BridgeReactContext(context))
        try {
            val frequencies = listOf(25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0, 20000.0)
            val gains = frequencies.mapIndexed { index, _ -> if (index == 3) 6.0 else 0.0 }
            module.setBands(JavaOnlyArray.from(frequencies), JavaOnlyArray.from(gains))
            module.setEnabled(true)
            val engineField = module.javaClass.getDeclaredField("engine").apply { isAccessible = true }
            check(engineField.get(module) == null) { "No debe crear un efecto en la mezcla global" }
            for (sessionId in listOf(first.audioSessionId, second.audioSessionId)) {
                check(sessionId > 0)
                module.setAudioSessionId(sessionId)
                val engine = checkNotNull(engineField.get(module) as? DynamicsProcessing) { "No se pudo crear el efecto de Android" }
                check(engine.enabled) { "Efecto desactivado" }
                val eq = engine.getPreEqByChannelIndex(0)
                check(eq.bandCount == 16)
                check(kotlin.math.abs(eq.getBand(3).gain - 6f) < 0.01f) { "Ganancia incorrecta" }
                check(eq.getBand(4).gain == 0f) { "Una barra alteró la ganancia vecina" }
                module.setEnabled(false)
                check(!engine.enabled)
                module.setEnabled(true)
            }
        } finally {
            module.release()
            first.release()
            second.release()
        }
    }
}

package com.subsonic.player.tv

import android.content.Context
import android.media.AudioManager
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class TVRemoteVolumeModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    private val audio by lazy { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }

    override fun getName() = "TVRemoteVolume"

    @ReactMethod
    fun getVolume(promise: Promise) {
        try {
            if (audio.isVolumeFixed) {
                promise.resolve(null)
                return
            }
            promise.resolve(Arguments.createMap().apply {
                putInt("min", if (Build.VERSION.SDK_INT >= 28) audio.getStreamMinVolume(AudioManager.STREAM_MUSIC) else 0)
                putInt("max", audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC))
                putInt("level", audio.getStreamVolume(AudioManager.STREAM_MUSIC))
            })
        } catch (error: Exception) {
            promise.reject("TV_REMOTE_VOLUME", "No se pudo leer el volumen de la TV.", error)
        }
    }

    @ReactMethod
    fun setVolume(volume: Double, promise: Promise) {
        try {
            require(volume.isFinite() && volume in 0.0..1.0)
            val stream = AudioManager.STREAM_MUSIC
            val min = if (Build.VERSION.SDK_INT >= 28) audio.getStreamMinVolume(stream) else 0
            val max = audio.getStreamMaxVolume(stream)
            if (audio.isVolumeFixed || min >= max) {
                promise.resolve(false)
                return
            }
            audio.setStreamVolume(stream, Math.round(min + volume * (max - min)).toInt(), 0)
            promise.resolve(true)
        } catch (error: Exception) {
            promise.reject("TV_REMOTE_VOLUME", "No se pudo cambiar el volumen de la TV.", error)
        }
    }
}

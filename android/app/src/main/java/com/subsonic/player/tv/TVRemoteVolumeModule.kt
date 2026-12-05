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
    fun adjustVolume(direction: Int, promise: Promise) {
        try {
            check(!audio.isVolumeFixed)
            require(direction == -1 || direction == 1)
            val adjustment = if (direction > 0) AudioManager.ADJUST_RAISE else AudioManager.ADJUST_LOWER
            audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, adjustment, 0)
            promise.resolve(null)
        } catch (error: Exception) {
            promise.reject("TV_REMOTE_VOLUME", "No se pudo cambiar el volumen de la TV.", error)
        }
    }
}

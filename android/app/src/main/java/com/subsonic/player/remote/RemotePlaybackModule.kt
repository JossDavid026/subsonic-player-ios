package com.subsonic.player.remote

import android.content.Intent
import android.os.Build
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class RemotePlaybackModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "RemotePlaybackModule"

    @ReactMethod
    fun isRunning(promise: Promise) {
        promise.resolve(RemotePlaybackService.isRunning)
    }

    @ReactMethod
    fun start(mode: String, promise: Promise) {
        try {
            val intent = Intent(reactApplicationContext, RemotePlaybackService::class.java).apply {
                action = RemotePlaybackService.ACTION_START
                putExtra(RemotePlaybackService.EXTRA_MODE, mode)
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                reactApplicationContext.startForegroundService(intent)
            } else {
                reactApplicationContext.startService(intent)
            }
            promise.resolve(true)
        } catch (error: Exception) {
            promise.reject("remote_service_start_failed", error)
        }
    }

    @ReactMethod
    fun stop(promise: Promise) {
        try {
            val stopped = reactApplicationContext.stopService(
                Intent(reactApplicationContext, RemotePlaybackService::class.java),
            )
            promise.resolve(stopped)
        } catch (error: Exception) {
            promise.reject("remote_service_stop_failed", error)
        }
    }
}

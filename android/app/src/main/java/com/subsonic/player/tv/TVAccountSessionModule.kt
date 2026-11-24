package com.subsonic.player.tv

import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

class TVAccountSessionModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "TVAccountSession"

    @ReactMethod
    fun reload(promise: Promise) {
        val activity = reactApplicationContext.currentActivity
        val application = activity?.application as? ReactApplication
        if (activity == null || application == null) {
            promise.reject("TV_SESSION_INACTIVE", "Abre Subsonic para cambiar de cuenta.")
            return
        }

        activity.runOnUiThread {
            try {
                // The TV build uses the legacy bridge. Replacing its context clears every
                // account-bound store and leaves native playback stopped.
                application.reactNativeHost.reactInstanceManager.recreateReactContextInBackground()
                promise.resolve(null)
            } catch (error: Exception) {
                promise.reject("TV_SESSION_RELOAD", "No se pudo abrir la cuenta.", error)
            }
        }
    }
}

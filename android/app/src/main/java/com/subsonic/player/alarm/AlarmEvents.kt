package com.subsonic.player.alarm

import android.content.Context
import android.content.Intent
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference

object AlarmEvents {
    const val EVENT = "AlarmSessionChanged"
    const val ACTION = "com.subsonic.player.alarm.STATE_CHANGED"
    private var reactContext = WeakReference<ReactApplicationContext>(null)

    fun attach(context: ReactApplicationContext) { reactContext = WeakReference(context) }

    fun publish(context: Context, sessionId: String, reason: String) {
        // Activity cleanup does not depend on JS receiving the event.
        context.sendBroadcast(Intent(ACTION).setPackage(context.packageName))
        try {
            val react = reactContext.get() ?: return
            if (!react.hasActiveReactInstance()) return
            val data = Arguments.createMap().apply {
                putString("sessionId", sessionId)
                putString("reason", reason)
            }
            react.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(EVENT, data)
        } catch (e: Exception) {
            Log.w("AlarmEvents", "JS unavailable; native session retained", e)
        }
    }
}

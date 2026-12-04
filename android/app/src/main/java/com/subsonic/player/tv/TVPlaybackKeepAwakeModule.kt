package com.subsonic.player.tv

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.subsonic.player.MainActivity

class TVPlaybackKeepAwakeModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
    override fun getName() = "TVPlaybackKeepAwake"

    @ReactMethod
    fun setPlaying(playing: Boolean) {
        UiThreadUtil.runOnUiThread {
            (reactApplicationContext.currentActivity as? MainActivity)?.setTvPlaybackActive(playing)
        }
    }

    override fun invalidate() {
        setPlaying(false)
        super.invalidate()
    }
}

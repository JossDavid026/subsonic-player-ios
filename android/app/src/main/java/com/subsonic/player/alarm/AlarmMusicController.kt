package com.subsonic.player.alarm

import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.KeyEvent

/** Uses the same public media-key route as SleepTimerAlarmReceiver; no TrackPlayer internals. */
object AlarmMusicController {
    private val pending = mutableSetOf<String>()
    private val acknowledged = LinkedHashSet<String>()
    private val handler = Handler(Looper.getMainLooper())

    fun awaitStop(context: Context, sessionId: String) {
        if (acknowledged.remove(sessionId)) return
        pending.add(sessionId)
        handler.postDelayed({
            if (!pending.remove(sessionId)) return@postDelayed
            // An old stop must never pause the music of a newer alarm session.
            if (AlarmRepository(context).active()?.optBoolean("music", false) == true) return@postDelayed
            try {
                val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
                audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_MEDIA_PAUSE))
                audio.dispatchMediaKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_MEDIA_PAUSE))
            } catch (e: Exception) {
                Log.e("AlarmMusicController", "Media pause fallback failed", e)
            }
        }, 1000)
    }

    fun acknowledge(sessionId: String) {
        pending.remove(sessionId)
        acknowledged.add(sessionId)
        if (acknowledged.size > 64) acknowledged.remove(acknowledged.first())
    }
}

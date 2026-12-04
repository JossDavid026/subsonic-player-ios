package com.subsonic.player.alarm

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager
import android.os.Build
import android.os.IBinder
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.widget.Toast
import org.json.JSONObject
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.app.NotificationCompat
import com.subsonic.player.MainActivity
import com.subsonic.player.R

/** Native fallback that makes an alarm audible before React Native/network startup completes. */
class AlarmRingingService : Service() {
    companion object {
        const val CHANNEL_ID = "subsonic_alarm_ringing_v1"
        const val NOTIFICATION_ID = 2001
        const val ACTION_START = "com.subsonic.player.alarm.START"
        const val ACTION_STOP = "com.subsonic.player.alarm.STOP"
        const val ACTION_SNOOZE = "com.subsonic.player.alarm.SNOOZE"

        private var instance: AlarmRingingService? = null

        fun start(context: Context) {
            val intent = Intent(context, AlarmRingingService::class.java).setAction(ACTION_START)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.startForegroundService(intent)
            else context.startService(intent)
        }

        fun current(): AlarmRingingService? = instance

        // All bridge callers dispatch on the main looper, as do service actions.
        fun finish(context: Context, sessionId: String): Boolean {
            val ended = AlarmScheduler(context).finish(sessionId) ?: return false
            if (ended.optBoolean("musicAttempted")) AlarmMusicController.awaitStop(context, sessionId)
            AlarmEvents.publish(context, sessionId, "ended")
            instance?.refreshSession()
            return true
        }
    }

    private var player: MediaPlayer? = null
    private var vibrator: Vibrator? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private var focusRequest: AudioFocusRequest? = null
    private var hasFocus = false
    private var sessionId: String? = null
    private var musicLeaseUntil = 0L
    private var retryAt = 0L
    private var preparingAt = 0L
    private var renewWakeAt = 0L
    private val handler = Handler(Looper.getMainLooper())
    private val repository by lazy { AlarmRepository(this) }
    private val audio by lazy { getSystemService(Context.AUDIO_SERVICE) as AudioManager }
    private val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
    // A competing focus request must not silence the last audible fallback.
    private val focusListener = AudioManager.OnAudioFocusChangeListener { }
    private val watchdog = object : Runnable {
        override fun run() {
            val active = repository.active()
            if (active == null) { refreshSession(); return }
            val maxMinutes = active.getJSONObject("alarm").optInt("maxRingMinutes", 0)
            if (maxMinutes > 0 && System.currentTimeMillis() - active.getLong("startedAt") >= maxMinutes * 60_000L) {
                finish(this@AlarmRingingService, active.getString("sessionId"))
                return
            }
            if (SystemClock.elapsedRealtime() >= renewWakeAt || wakeLock?.isHeld != true) {
                wakeLock?.acquire(10 * 60_000L)
                renewWakeAt = SystemClock.elapsedRealtime() + 5 * 60_000L
            }
            if (active.optBoolean("music") && (SystemClock.elapsedRealtime() >= musicLeaseUntil || audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0)) {
                resumeTone(active.getString("sessionId"))
            } else if (!active.optBoolean("music") && preparingAt > 0 && SystemClock.elapsedRealtime() - preparingAt >= 3000) {
                releaseTone()
                startTone(true)
            } else if (!active.optBoolean("music") && !active.optBoolean("muted") && player == null && SystemClock.elapsedRealtime() >= retryAt) {
                startTone(true)
            }
            handler.postDelayed(this, 1000)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        createChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val requested = intent?.getStringExtra("SESSION_ID")
        when (intent?.action) {
            ACTION_STOP -> if (requested != null) finish(this, requested)
            ACTION_SNOOZE -> if (requested != null) {
                try {
                    val active = repository.active()
                    val minutes = active?.getJSONObject("alarm")?.optInt("snoozeMinutes", 5) ?: 5
                    snoozeSession(requested, minutes)
                } catch (e: Exception) {
                    Log.e("AlarmRingingService", "Snooze rejected; keeping alarm audible", e)
                    Toast.makeText(this, "No se pudo posponer. La alarma sigue activa.", Toast.LENGTH_LONG).show()
                }
            }
            else -> {
                // startForegroundService() exige entrar en primer plano aunque la sesión
                // ya haya terminado entre el disparo y este arranque; si no, Android
                // cierra la app unos segundos después.
                if (intent?.action == ACTION_START && sessionId == null && repository.active() == null) {
                    startForeground(NOTIFICATION_ID, NotificationCompat.Builder(this, CHANNEL_ID)
                        .setSmallIcon(R.mipmap.ic_launcher)
                        .setContentTitle("Alarma musical")
                        .setPriority(NotificationCompat.PRIORITY_LOW)
                        .build())
                }
                refreshSession()
            }
        }
        if (repository.active() == null) { stopSelf(); return START_NOT_STICKY }
        if (sessionId == null) refreshSession()
        return START_STICKY
    }

    fun snoozeSession(id: String, minutes: Int): Long {
        // Schedule and commit FIRST. A failure leaves the current sound and controls intact.
        val at = AlarmScheduler(this).snooze(id, minutes)
        finish(this, id)
        return at
    }

    private fun refreshSession() {
        val active = repository.active()
        if (active == null) {
            releaseResources()
            sessionId = null
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return
        }
        val id = active.getString("sessionId")
        if (sessionId != id) {
            releaseResources()
            sessionId = id
            musicLeaseUntil = 0
            repository.updateActive(id) { it.put("music", false) }
            val power = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Subsonic:AlarmSession").apply {
                setReferenceCounted(false)
                acquire(10 * 60_000L)
            }
            renewWakeAt = SystemClock.elapsedRealtime() + 5 * 60_000L
            updateNotification(repository.active()!!)
            if (!active.optBoolean("muted")) {
                startTone(false)
                if (active.getJSONObject("alarm").optBoolean("vibrationEnabled", true)) runCatching { startVibration() }
            }
            handler.post(watchdog)
            AlarmEvents.publish(this, id, "started")
        } else updateNotification(active)
    }

    private fun updateNotification(active: JSONObject) {
        val id = active.getString("sessionId")
        val alarm = active.getJSONObject("alarm")
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java).apply {
            data = AlarmScheduler.identity(id, "ringing")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            putExtra("ALARM_TRIGGERED", true)
        }, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        fun action(action: String): PendingIntent = PendingIntent.getService(this, 0,
            Intent(this, AlarmRingingService::class.java).setAction(action).apply {
                data = AlarmScheduler.identity(id, action.substringAfterLast('.'))
                putExtra("SESSION_ID", id)
            }, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(alarm.optString("name").ifBlank { "Alarma musical" })
            .setContentText(if (active.optBoolean("muted")) "Alarma silenciada" else if (active.optBoolean("music")) "Sonando con música" else "Sonando con tono de respaldo")
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true).setOnlyAlertOnce(true)
            .setFullScreenIntent(open, true).setContentIntent(open)
        if (alarm.optBoolean("snoozeEnabled", true)) {
            builder.addAction(0, "Posponer ${alarm.optInt("snoozeMinutes", 5)} min", action(ACTION_SNOOZE))
        }
        builder.addAction(0, "Detener", action(ACTION_STOP))
        startForeground(NOTIFICATION_ID, builder.build())
    }

    private fun requestFocus() {
        if (hasFocus) return
        val result = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(attributes).setOnAudioFocusChangeListener(focusListener).build()
            focusRequest = request
            audio.requestAudioFocus(request)
        } else {
            @Suppress("DEPRECATION")
            audio.requestAudioFocus(focusListener, AudioManager.STREAM_ALARM, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        }
        hasFocus = result == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
    }

    private fun releaseFocus() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) focusRequest?.let { audio.abandonAudioFocusRequest(it) }
        else {
            @Suppress("DEPRECATION")
            audio.abandonAudioFocus(focusListener)
        }
        focusRequest = null
        hasFocus = false
    }

    private fun releaseTone() {
        val old = player
        player = null
        preparingAt = 0
        if (old != null) {
            runCatching { old.setOnErrorListener(null); old.setOnPreparedListener(null) }
            runCatching { old.stop() }
            runCatching { old.release() }
        }
    }

    private fun startTone(packaged: Boolean) {
        if (player != null || repository.active()?.optBoolean("muted") != false) return
        runCatching { requestFocus() }.onFailure { Log.w("AlarmRingingService", "Audio focus unavailable", it) }
        try {
            val next = MediaPlayer()
            player = next
            preparingAt = SystemClock.elapsedRealtime()
            next.setAudioAttributes(attributes)
            next.setWakeMode(applicationContext, PowerManager.PARTIAL_WAKE_LOCK)
            next.setOnErrorListener { failed, _, _ ->
                if (player === failed) {
                    releaseTone()
                    if (!packaged) startTone(true) else retryAt = SystemClock.elapsedRealtime() + 2000
                }
                true
            }
            next.setOnPreparedListener { prepared ->
                // Preparing can finish after mute/stop/handoff; never revive that player.
                if (player === prepared) {
                    preparingAt = 0
                    try { prepared.start() }
                    catch (e: Exception) {
                        Log.e("AlarmRingingService", "Prepared tone failed", e)
                        releaseTone()
                        if (!packaged) startTone(true) else retryAt = SystemClock.elapsedRealtime() + 2000
                    }
                }
            }
            if (packaged) {
                requireNotNull(resources.openRawResourceFd(R.raw.alarm_fallback)).use { fd ->
                    next.setDataSource(fd.fileDescriptor, fd.startOffset, fd.length)
                }
            } else {
                val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: throw IllegalStateException("No default alarm tone")
                next.setDataSource(applicationContext, uri)
            }
            next.isLooping = true
            next.prepareAsync()
        } catch (e: Exception) {
            Log.e("AlarmRingingService", "Tone failed (packaged=$packaged)", e)
            releaseTone()
            if (!packaged) startTone(true) else retryAt = SystemClock.elapsedRealtime() + 2000
        }
    }

    fun prepareMusic(id: String): Boolean {
        if (!repository.updateActive(id) { it.put("musicAttempted", true) }) return false
        // Release focus before TrackPlayer requests it; keep the tone until progress is proven.
        releaseFocus()
        return true
    }

    fun confirmMusic(id: String): Boolean {
        val active = repository.active() ?: return false
        if (active.getString("sessionId") != id || active.optBoolean("muted") || audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) return false
        musicLeaseUntil = SystemClock.elapsedRealtime() + 8000
        if (!active.optBoolean("music")) {
            repository.updateActive(id) { it.put("music", true) }
            releaseTone()
            releaseFocus()
            updateNotification(repository.active()!!)
            AlarmEvents.publish(this, id, "audio")
        }
        return true
    }

    fun resumeTone(id: String): Boolean {
        val active = repository.active() ?: return false
        if (active.getString("sessionId") != id) return false
        if (active.optBoolean("music")) repository.updateActive(id) { it.put("music", false) }
        musicLeaseUntil = 0
        startTone(false)
        if (active.optBoolean("music")) {
            updateNotification(repository.active()!!)
            AlarmEvents.publish(this, id, "audio")
        }
        return true
    }

    fun setMuted(id: String, muted: Boolean): Boolean {
        if (!repository.updateActive(id) { it.put("muted", muted) }) return false
        if (muted) {
            releaseTone()
            releaseFocus()
            vibrator?.cancel()
        } else {
            resumeTone(id)
            if (repository.active()?.getJSONObject("alarm")?.optBoolean("vibrationEnabled", true) == true) runCatching { startVibration() }
        }
        updateNotification(repository.active()!!)
        return true
    }

    private fun startVibration() {
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            (getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as VibratorManager).defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as Vibrator
        }
        val pattern = longArrayOf(0, 700, 350, 700)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            vibrator?.vibrate(VibrationEffect.createWaveform(pattern, 0))
        } else {
            @Suppress("DEPRECATION")
            vibrator?.vibrate(pattern, 0)
        }
    }

    private fun releaseResources() {
        handler.removeCallbacksAndMessages(null)
        releaseTone()
        runCatching { releaseFocus() }
        runCatching { vibrator?.cancel() }
        vibrator = null
        runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
        wakeLock = null
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val channel = NotificationChannel(
            CHANNEL_ID, "Alarmas en curso", NotificationManager.IMPORTANCE_HIGH
        ).apply {
            description = "Alarmas musicales activas y controles de posposición"
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
            setBypassDnd(true)
            setSound(null, null) // Audio is owned by this service to allow a clean handoff.
            enableVibration(false)
        }
        (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
            .createNotificationChannel(channel)
    }

    override fun onDestroy() {
        releaseResources()
        instance = null
        // START_STICKY can restore the committed session; no stale KEEP_SCREEN_ON while absent.
        sendBroadcast(Intent(AlarmEvents.ACTION).setPackage(packageName).putExtra("CLEAR_OVERLAY", true))
        stopForeground(STOP_FOREGROUND_REMOVE)
        super.onDestroy()
    }
}

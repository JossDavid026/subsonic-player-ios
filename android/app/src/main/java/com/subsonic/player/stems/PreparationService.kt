package com.subsonic.player.stems

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobScheduler
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import com.doublesymmetry.trackplayer.automix.AutoMixLibrary
import com.doublesymmetry.trackplayer.automix.RustAutoMix
import com.subsonic.player.BuildConfig
import com.subsonic.player.MainActivity
import com.subsonic.player.R
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ceil

internal enum class PreparationKind { STEMS, AUTOMIX, OPTIONAL }

/** A feature-specific operation dispatched on the same worker as the audio queues. */
internal class OptionalPreparation(
    val id: String,
    val title: String,
    val canStart: (powered: Boolean, playing: Boolean) -> Boolean,
    val current: () -> Boolean,
    val run: (stopped: () -> Boolean, progress: (Int) -> Unit) -> Unit,
)

internal data class PreparationProgress(
    val task: String,
    val title: String,
    val stage: String,
    val percent: Int,
    val seconds: Int?,
)

internal class PreparationService : Service() {
    private lateinit var stems: StemLibrary
    private lateinit var autoMix: AutoMixQueue
    private lateinit var playlists: PlaylistStemQueue
    private lateinit var audio: AudioManager
    private lateinit var power: PowerManager
    private lateinit var notices: NotificationManager
    private val main = Handler(Looper.getMainLooper())
    private var closing = false
    private var foregroundType = 0
    @Volatile private var work: Work? = null
    private val powerEvents = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            main.removeCallbacks(refresh)
            main.post(refresh)
        }
    }

    override fun onCreate() {
        super.onCreate()
        stems = StemLibrary(this)
        autoMix = AutoMixQueue(this)
        playlists = PlaylistStemQueue(this)
        audio = getSystemService(AudioManager::class.java)
        power = getSystemService(PowerManager::class.java)
        notices = getSystemService(NotificationManager::class.java)
        if (Build.VERSION.SDK_INT >= 26) notices.createNotificationChannel(
            NotificationChannel(CHANNEL, "Preparación de audio", NotificationManager.IMPORTANCE_LOW),
        )
        StemAudio.installPlaybackGate()
        ContextCompat.registerReceiver(this, powerEvents, IntentFilter().apply {
            addAction(Intent.ACTION_POWER_CONNECTED)
            addAction(Intent.ACTION_POWER_DISCONNECTED)
        }, ContextCompat.RECEIVER_EXPORTED)
        instance = this
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        closing = false
        publish(null, null, 0)
        main.removeCallbacks(refresh)
        main.post(refresh)
        return START_STICKY
    }

    override fun onTimeout(startId: Int, fgsType: Int) = close()

    override fun onDestroy() {
        closing = true
        main.removeCallbacks(refresh)
        unregisterReceiver(powerEvents)
        work?.stop()
        if (instance === this) {
            stopTransfer()
            instance = null
        }
        super.onDestroy()
    }

    private fun close() {
        closing = true
        work?.stop()
        stopTransfer()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private val refresh = object : Runnable {
        override fun run() {
            if (closing) return
            try {
                reconcile()
            } catch (error: Exception) {
                Log.e(TAG, "No se pudo continuar la preparación", error)
                close()
            }
        }
    }

    private fun reconcile() {
        val stemItems = if (StemNative.available) stems.pending() else emptyList()
        val batches = if (StemNative.available) playlists.read().filter { it.pending } else emptyList()
        val analysis = autoMix.read()
        val analysisItems = if (!analysis.paused && RustAutoMix.available && autoMixEnabled(this)) analysis.items else emptyList()
        val powered = plugged(this)
        val playing = StemAudio.busy(audio)
        val stemPlaybackBlocked = playing && !stemsWhilePlaying(this)
        val stemFast = fast(this, PreparationKind.STEMS)
        val optional = optionalQueue?.invoke().orEmpty()
        val priorityStem = stemItems.filter { !it.second.isRender && it.second.priority > 0 }.maxByOrNull { it.second.priority }
        val priorityPlaylist = playlists.prioritized(batches)
        val playlistWins = priorityPlaylist != null && priorityPlaylist.track.priority >= (priorityStem?.second?.priority ?: 0)
        val priorityTask = if (playlistWins) priorityPlaylist?.track?.task else priorityStem?.second?.task
        val prioritiesReady = !stemPlaybackBlocked && (powered || stemFast)
        fun hasPriority(task: String) = !prioritiesReady || priorityTask == null || priorityTask == task
        fun stemAllowed(item: StemEntry) = if (item.isRender) !playing && hasPriority(item.task)
            else prioritiesReady && hasPriority(item.task)
        val playlistItem = if (prioritiesReady) {
            if (priorityTask == null) nextPlaylistTrack(batches)
            else priorityPlaylist?.takeIf { playlistWins && (it.track.uri != null || playlistNetworkReady()) }
        } else null
        val transfer = transfer
        if (transfer != null) {
            work?.stop()
            val item = transfer.work.playlist
            if (item == null || (playlists.isCurrent(item) && prioritiesReady && hasPriority(item.track.task) && playlistNetworkReady())) {
                publish(PreparationKind.STEMS, transfer.work.progress, stemItems.size + 1, playlist = item)
                main.postDelayed(refresh, 500)
                return
            }
            stopTransfer()
        }
        val current = work
        if (current != null) {
            val fast = fast(this, current.kind)
            val permitted = when (current.kind) {
                PreparationKind.STEMS -> current.playlist?.let { prioritiesReady && hasPriority(current.task) && playlists.isCurrent(it) }
                    ?: stemItems.any { it.second.task == current.task && stemAllowed(it.second) }
                PreparationKind.AUTOMIX -> (powered || fast) && hasPriority(current.task) && analysisItems.any { it.ticket == current.task }
                PreparationKind.OPTIONAL -> optional.any { it.id == current.task && it.canStart(powered, playing) } &&
                    hasPriority(current.task) && stemItems.none { (_, item) -> stemAllowed(item) } && playlistItem == null &&
                    (analysisItems.isEmpty() || (!powered && !fast(this, PreparationKind.AUTOMIX)))
            }
            if (!permitted || current.fast != fast) current.stop()
            if (!current.stopped) publish(current.kind, current.progress,
                when (current.kind) {
                    PreparationKind.STEMS -> stemItems.size
                    PreparationKind.AUTOMIX -> analysisItems.size
                    PreparationKind.OPTIONAL -> optional.size
                }, playlist = current.playlist)
        } else {
            val stem = stemItems.firstOrNull { (_, item) -> stemAllowed(item) }
            val analysisItem = analysisItems.firstOrNull { hasPriority(it.ticket) }
            val extra = optional.firstOrNull { hasPriority(it.id) && it.canStart(powered, playing) }
            when {
                stem != null -> {
                    val (file, item) = stem
                    start(PreparationKind.STEMS, item.task, item.title, item.phase == "render", item.downloaded,
                        compress = item.quality != null) { separate(it, file, item) }
                }
                playlistItem != null -> if (playlistItem.track.uri == null) startPlaylistTransfer(playlistItem)
                    else start(PreparationKind.STEMS, playlistItem.track.task, playlistItem.track.title,
                        downloaded = playlistItem.track.downloaded, playlist = playlistItem, compress = playlistItem.track.quality != null) { separatePlaylist(it, playlistItem) }
                analysisItem != null && (powered || fast(this, PreparationKind.AUTOMIX)) ->
                    start(PreparationKind.AUTOMIX, analysisItem.ticket, analysisItem.title) { analyze(it, analysisItem) }
                extra != null -> start(PreparationKind.OPTIONAL, extra.id, extra.title) { run ->
                    extra.run({ run.stopped || !extra.current() }, { run.report(6, it) })
                }
                stemItems.isNotEmpty() -> publish(PreparationKind.STEMS, null, stemItems.size,
                    if (stemPlaybackBlocked || (playing && stemItems.all { it.second.isRender })) "En espera de que se pause la reproducción"
                    else if (!powered && !stemFast) "En espera de carga" else "En cola")
                batches.isNotEmpty() -> {
                    val first = batches.first()
                    val item = priorityPlaylist ?: PlaylistStemWork(first, first.tracks.indexOfFirst { !it.done })
                    val waiting = when {
                        stemPlaybackBlocked -> "En espera de que se pause la reproducción"
                        !powered && !stemFast -> "En espera de carga"
                        else -> playlistNetworkWaiting() ?: "En espera de conexión"
                    }
                    publish(PreparationKind.STEMS, null, 0, waiting, playlist = item)
                }
                analysisItems.isNotEmpty() -> publish(PreparationKind.AUTOMIX, null, analysisItems.size, "En espera de carga")
                optional.isNotEmpty() -> publish(PreparationKind.OPTIONAL, null, optional.size,
                    if (playing) "En espera de que se pause la reproducción" else "Esperando recursos para transcribir")
                else -> {
                    close()
                    return
                }
            }
        }
        main.postDelayed(refresh, 500)
    }

    private fun start(kind: PreparationKind, task: String, title: String, render: Boolean = false,
        downloaded: Boolean = false, playlist: PlaylistStemWork? = null, compress: Boolean = false, process: (Work) -> Unit,
    ) {
        val run = Work(kind, task, title, fast(this, kind), render, downloaded, playlist, compress)
        work = run
        worker.execute {
            if (!run.stopped) {
                Process.setThreadPriority(if (run.fast) Process.THREAD_PRIORITY_DEFAULT else Process.THREAD_PRIORITY_BACKGROUND)
                val wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Subsonic:AudioPreparation")
                wakeLock.acquire(6 * 60 * 60 * 1000L)
                val started = SystemClock.elapsedRealtime()
                try {
                    process(run)
                } catch (error: Exception) {
                    Log.e(TAG, "No se pudo guardar la preparación", error)
                    main.post { close() }
                } finally {
                    if (wakeLock.isHeld) wakeLock.release()
                    Log.d(TAG, "work kind=" + run.kind + " threads=" + run.threads +
                        " fast=" + run.fast + " stopped=" + run.stopped +
                        (run.playlist?.let { " playlistTrack=${it.index + 1} task=${run.task}" } ?: "") +
                        " elapsedMs=" + (SystemClock.elapsedRealtime() - started))
                }
            }
            main.post {
                if (closing) return@post
                work = null
                main.removeCallbacks(refresh)
                main.post(refresh)
            }
        }
    }

    private fun separate(run: Work, file: File, item: StemEntry) {
        val output = stems.candidate(item)
        var started = false
        var attempt: StemAttempt? = null
        try {
            System.loadLibrary("onnxruntime")
            StemNative.begin(run.ticket)
            started = true
            if (run.stopped) return
            var savedDone = item.done
            val progress = StemNative.Progress { stage, percent, done, total ->
                if (run.stopped) false else {
                    if (stage == 2 && done > savedDone) {
                        if (!stems.update(file, item) {
                                it.copy(done = done, total = total, preparation = attempt?.checkpoint() ?: it.preparation)
                            }) run.stop()
                        savedDone = done
                    }
                    run.report(stage, percent)
                    !run.stopped
                }
            }
            if (run.render) {
                output.deleteRecursively()
                val (drums, bass, other, voice) = item.gains
                StemNative.render(run.ticket, stems.stemDirectory(item).path, file.path, output.path, drums, bass, other, voice, item.muted, progress)
                if (run.stopped || !stems.update(file, item) { it.copy(phase = "compare", compared = false) }) {
                    output.deleteRecursively()
                }
            } else if (item.quality != null && stems.hasStems(item)) {
                StemNative.convertStorage(run.ticket, stems.stemDirectory(item).path, item.quality, progress)
                if (!run.stopped) stems.update(file, item) { it.copy(phase = "ready", error = "") }
            } else {
                val timing = StemAttempt(item.preparation)
                attempt = timing
                val (hash, preparation) = prepareStems(run, file, stems.cacheFor(item.cacheRun), item.quality, timing, progress)
                if (!run.stopped) stems.update(file, item) { it.copy(phase = "ready", hash = hash, error = "", preparation = preparation) }
            }
        } catch (error: Exception) {
            if (run.render) output.deleteRecursively()
            if (!run.stopped) {
                Log.e(TAG, "Falló el trabajo de stems", error)
                stems.update(file, item) { it.copy(phase = "failed", error = error.message ?: "Falló la separación.") }
            }
        } catch (error: LinkageError) {
            Log.e(TAG, "No se pudo cargar el motor de stems", error)
            stems.update(file, item) { it.copy(phase = "failed", error = "No se pudo cargar el motor de stems.") }
        } finally {
            if (started) StemNative.end(run.ticket)
            if (run.stopped) attempt?.let { timing ->
                stems.update(file, item) { if (it.phase == "separate") it.copy(preparation = timing.checkpoint()) else it }
            }
        }
    }

    private fun prepareStems(run: Work, file: File, destination: File, quality: String?, timing: StemAttempt, progress: StemNative.Progress): Pair<String, StemPreparation> {
        fun prepare() = StemNative.prepare(run.ticket, file.path, destination.path, stems.model().path,
            run.threads, quality, prefersNnapi(this), progress)
        val result = try {
            prepare()
        } catch (missing: FileNotFoundException) {
            if (!file.isFile || run.stopped) throw missing
            // Android may reclaim cache files during preparation. The original and any surviving blocks can be reused.
            Log.w(TAG, "Volviendo a abrir la caché de stems tras una pérdida de archivo", missing)
            prepare()
        }
        val (hash, engine, reason) = result.split('|', limit = 3)
        return hash to timing.checkpoint().copy(engine = engine, reason = reason)
    }

    private fun nextPlaylistTrack(batches: List<PlaylistStemBatch>): PlaylistStemWork? {
        for (batch in batches) {
            val index = batch.tracks.indexOfFirst { !it.done && (it.uri != null || playlistNetworkReady()) }
            if (index >= 0) return PlaylistStemWork(batch, index)
        }
        return null
    }

    private fun startPlaylistTransfer(item: PlaylistStemWork) {
        val downloader = playlistDownloader ?: return
        val task = Work(PreparationKind.STEMS, tickets.incrementAndGet().toString(), item.track.title,
            false, false, playlist = item)
        task.report(4, -1)
        transfer = Transfer(task, downloader.cancel)
        val song = org.json.JSONObject(item.track.song.toString()).apply {
            if (item.track.quality != null) put("originalForStems", true)
        }
        if (!downloader.request(task.task, song.toString())) stopTransfer()
        else publish(PreparationKind.STEMS, task.progress, 0, playlist = item)
    }

    private fun separatePlaylist(run: Work, item: PlaylistStemWork) {
        val track = item.track
        var downloaded: File? = null
        try {
            val uri = Uri.parse(requireNotNull(track.uri))
            if (track.local) RustAutoMix.withLocalPath(this, uri) { path ->
                processPlaylistFile(run, item, File(path), if (uri.scheme == "content") uri.toString() else path)
            } else {
                val file = stems.localFile(uri.toString())
                downloaded = file
                if (!file.isFile) resetPlaylistSource(item)
                else processPlaylistFile(run, item, file, file.path)
            }
        } catch (error: Exception) {
            if (!run.stopped) {
                Log.w(TAG, "Falló la preparación de ${track.title}", error)
                if (downloaded?.isFile == false) resetPlaylistSource(item)
                else updatePlaylist(this, item) { it.copy(state = "failed", reason = error.message ?: "Falló la separación.") }
            }
        } catch (error: LinkageError) {
            if (!run.stopped) updatePlaylist(this, item) { it.copy(state = "failed", reason = "No se pudo cargar el motor de stems.") }
        }
    }

    private fun resetPlaylistSource(item: PlaylistStemWork) {
        playlists.update(item) { it.copy(uri = null, reason = null, downloaded = false, blocks = 0, totalBlocks = 0, preparation = null) }
    }

    private fun processPlaylistFile(run: Work, item: PlaylistStemWork, file: File, key: String) {
        val track = item.track
        val identity = requireNotNull(StemLibrary.identity(file)) { "El archivo de audio ya no está disponible." }
        val existing = stems.entry(file, key)
        if (existing != null && stems.hasStems(existing) && (!track.force || existing.task == track.task) &&
            (track.quality == null || track.quality == stems.storageQuality(existing))) {
            if (!run.stopped) updatePlaylist(this, item) {
                it.copy(state = "ready", skipped = existing.task != track.task, reason = null, preparation = existing.preparation)
            }
            return
        }
        System.loadLibrary("onnxruntime")
        StemNative.begin(run.ticket)
        var attempt: StemAttempt? = null
        try {
            if (run.stopped) return
            var chunks = 0
            var savedBlocks = track.blocks
            val destination = stems.cacheFor(if (track.force) track.task else existing?.cacheRun.orEmpty())
            val progress = StemNative.Progress { stage, percent, done, total ->
                if (stage == 2 && !run.stopped) {
                    chunks = total
                    if (done > savedBlocks) {
                        playlists.update(item) {
                            it.copy(blocks = done, totalBlocks = total, preparation = attempt?.checkpoint() ?: it.preparation)
                        }
                        savedBlocks = done
                    }
                }
                run.report(stage, percent)
                !run.stopped
            }
            val (hash, preparation) = if (!track.force && track.quality != null && existing != null && stems.hasStems(existing)) {
                StemNative.convertStorage(run.ticket, stems.stemDirectory(existing).path, track.quality, progress)
                chunks = existing.total
                existing.hash to existing.preparation
            } else {
                val timing = StemAttempt(track.preparation)
                attempt = timing
                prepareStems(run, file, destination, track.quality, timing, progress)
            }
            if (!run.stopped) updatePlaylist(this, item) {
                if (stems.publishPlaylist(file, key, identity, track, hash, chunks, preparation)) {
                    it.copy(state = "ready", reason = null, preparation = preparation)
                }
                else it
            }
        } finally {
            StemNative.end(run.ticket)
            if (run.stopped) attempt?.let { timing ->
                playlists.update(item, allowPaused = true) { it.copy(preparation = timing.checkpoint()) }
            }
        }
    }

    private fun analyze(run: Work, item: AnalysisItem) {
        try {
            val result = RustAutoMix.withLocalPath(this, Uri.parse(item.uri)) { path ->
                RustAutoMix.analyzePrepared(path, item.id, RustAutoMix.database(this),
                    AutoMixLibrary.modelDirectory(this).path, File(cacheDir, "automix-beats").path, run.threads,
                ) { stage, percent ->
                    run.report(stage, percent)
                    !run.stopped
                }
            }
            if (!run.stopped) autoMix.finish(item, result != 2 && result != 4)
        } catch (error: Exception) {
            if (!run.stopped) {
                Log.e(TAG, "Falló el análisis de AutoMix", error)
                autoMix.finish(item, true)
            }
        }
    }

    private fun publish(kind: PreparationKind?, progress: PreparationProgress?, remaining: Int, waiting: String = "Preparando cola",
        playlist: PlaylistStemWork? = null,
    ) {
        val notification = notification(kind, progress, remaining, waiting, playlist)
        val type = if (Build.VERSION.SDK_INT >= 35 && transfer == null)
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        if (foregroundType != type) {
            try {
                if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification, type)
                else startForeground(NOTIFICATION, notification)
                foregroundType = type
            } catch (error: RuntimeException) {
                Log.w(TAG, "Android pausó la preparación", error)
                close()
            }
        } else notices.notify(NOTIFICATION, notification)
    }

    private fun notification(kind: PreparationKind?, progress: PreparationProgress?, remaining: Int, waiting: String,
        playlist: PlaylistStemWork?,
    ): Notification {
        val title = playlist?.let { "Stems · " + it.batch.name } ?: when (kind) {
            PreparationKind.STEMS -> "Stems · " + (progress?.title ?: "Preparación")
            PreparationKind.AUTOMIX -> "AutoMix · " + (progress?.title ?: "Preparar biblioteca")
            PreparationKind.OPTIONAL -> "Whisper · " + (progress?.title ?: "Análisis de voz")
            null -> "Preparación de audio"
        }
        val totalPercent = playlist?.let { item ->
            (playlists.read().find { it.id == item.batch.id } ?: item.batch).percent(item.index, progress?.percent)
        }
        val text = listOfNotNull(playlist?.let { "Canción ${it.index + 1} de ${it.batch.tracks.size} · $totalPercent % total" },
            playlist?.track?.title, progress?.stage ?: waiting, progress?.percent?.takeIf { it >= 0 }?.let { "$it %" },
            progress?.seconds?.let { "≈ " + formatTime(it) } ?: progress?.let { "Estimando…" },
            remaining.takeIf { it > 0 && playlist == null }?.let { if (it == 1) "1 restante" else "$it restantes" }).joinToString(" · ")
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
        val percent = totalPercent ?: progress?.percent ?: -1
        if (Build.VERSION.SDK_INT >= 31) builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        return builder.setSmallIcon(R.drawable.ic_widget_music).setContentTitle(title).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text)).setContentIntent(open)
            .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true).setOngoing(true)
            .setProgress(100, percent.coerceAtLeast(0), percent < 0).build()
    }

    private class StemAttempt(previous: StemPreparation?) {
        private val startedAt = SystemClock.elapsedRealtime()
        private val previousMs = previous?.takeIf { it.engine == null }?.elapsedMs ?: 0L

        fun checkpoint() = StemPreparation(previousMs + SystemClock.elapsedRealtime() - startedAt)
    }

    private class Work(val kind: PreparationKind, val task: String, val title: String, val fast: Boolean,
        val render: Boolean, private val downloaded: Boolean = false, val playlist: PlaylistStemWork? = null,
        private val compress: Boolean = false,
    ) {
        val ticket = tickets.incrementAndGet()
        val threads = Runtime.getRuntime().availableProcessors().let { processors ->
            if (kind == PreparationKind.STEMS || fast) processors else minOf(2, processors)
        }
        @Volatile var stopped = false
            private set
        @Volatile var progress: PreparationProgress? = null
            private set
        private var stageStarted = 0L
        private var stageStartPercent = 0
        private var rawPercent = -1

        fun stop() {
            stopped = true
            if (kind == PreparationKind.STEMS && StemNative.available) StemNative.stop(ticket)
        }

        @Synchronized
        fun report(stage: Int, percent: Int, transfer: Boolean = false) {
            if (stopped) return
            val name = when (stage) {
                0 -> "Verificando"
                1 -> "Analizando"
                2 -> "Separando stems"
                3 -> "Preparando comparación A/B"
                5 -> "Guardando calidad de stems"
                6 -> "Transcribiendo voz"
                else -> "Descargando"
            }
            val newStage = progress?.stage != name
            if (!newStage && rawPercent == percent) return
            val now = SystemClock.elapsedRealtime()
            if (newStage || rawPercent < 0) {
                stageStarted = now
                stageStartPercent = percent.coerceAtLeast(0)
            }
            rawPercent = percent
            val delta = percent - stageStartPercent
            val eta = if (delta > 0 && now - stageStarted >= 800) {
                ceil((now - stageStarted) * (100 - percent) / (1000.0 * delta)).toInt()
            } else null
            val songPercent = when {
                percent < 0 -> -1
                transfer -> if (stage == 4) percent * 25 / 100 else 25 + percent * 5 / 100
                render -> percent
                kind == PreparationKind.OPTIONAL -> percent
                else -> {
                    val base = if (downloaded) 30 else 0
                    val local = when (stage) {
                        0 -> percent * 3 / 100
                        1 -> if (kind == PreparationKind.STEMS) 3 + percent * 7 / 100 else 3 + percent * 96 / 100
                        5 -> 90 + percent * 9 / 100
                        else -> 10 + percent * (if (compress) 80 else 89) / 100
                    }
                    base + local * (100 - base) / 100
                }
            }
            progress = PreparationProgress(task, title, name, songPercent, eta)
        }
    }

    private data class Transfer(val work: Work, val cancel: (String) -> Unit,
        val startedAt: Long = SystemClock.elapsedRealtime(),
    )

    private data class PlaylistDownloader(val waiting: String?, val request: (String, String) -> Boolean, val cancel: (String) -> Unit)

    companion object {
        private const val TAG = "SubsonicPreparation"
        private const val CHANNEL = "subsonic.preparation"
        private const val NOTIFICATION = 0x53544D03
        private val worker = Executors.newSingleThreadExecutor()
        private val tickets = AtomicLong()
        @Volatile private var instance: PreparationService? = null
        @Volatile private var transfer: Transfer? = null
        private var playlistDownloader: PlaylistDownloader? = null
        @Volatile var activityVisible = false
        @Volatile var optionalQueue: (() -> List<OptionalPreparation>)? = null

        fun beginTransfer(context: Context, title: String, cancel: (String) -> Unit): String {
            check(activityVisible || instance?.closing == false) { "Abre Subsonic para continuar la descarga de stems." }
            check(transfer == null) { "Ya hay una descarga de stems en curso." }
            val id = tickets.incrementAndGet().toString()
            val task = Work(PreparationKind.STEMS, id, title, false, false)
            task.report(4, -1)
            transfer = Transfer(task, cancel)
            resume(context)
            return id
        }

        fun reportTransfer(id: String, stage: Int, percent: Int): Boolean {
            val current = transfer?.work?.takeIf { it.task == id } ?: return false
            current.report(stage, percent, transfer = true)
            return true
        }

        fun validTransfer(id: String) = transfer?.work?.task == id

        fun configurePlaylist(context: Context, scope: String, waiting: String?, request: (String, String) -> Boolean, cancel: (String) -> Unit) {
            PlaylistStemQueue(context).activate(scope)
            playlistDownloader = PlaylistDownloader(waiting, request, cancel)
            playlistChanged(context)
        }

        fun finishPlaylistTransfer(context: Context, id: String, uri: String?, error: String?) {
            val download = transfer?.takeIf { it.work.task == id } ?: return
            val item = download.work.playlist ?: return
            transfer = null
            Log.d(TAG, "playlistDownload=${item.index + 1} ok=${uri != null} elapsedMs=${SystemClock.elapsedRealtime() - download.startedAt}")
            updatePlaylist(context, item) {
                when {
                    uri != null -> it.copy(uri = uri, downloaded = true, reason = null)
                    error != null -> it.copy(state = "failed", reason = error)
                    else -> it
                }
            }
            resume(context)
        }

        private fun updatePlaylist(context: Context, item: PlaylistStemWork, change: (PlaylistStemTrack) -> PlaylistStemTrack) {
            val batch = PlaylistStemQueue(context).update(item, change = change) ?: return
            val failures = batch.tracks.filter { it.state == "failed" }
            val ready = batch.tracks.size - failures.size
            val summary = (if (ready == 1) "1 lista" else "$ready listas") + " · " +
                (if (failures.size == 1) "1 falló" else "${failures.size} fallaron")
            val detail = (listOf(summary) + failures.take(3).map { "${it.title} · ${it.reason}" }).joinToString("\n")
            val open = PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, CHANNEL) else Notification.Builder(context)
            context.getSystemService(NotificationManager::class.java).notify("playlist-stems:${batch.id}", NOTIFICATION,
                builder.setSmallIcon(R.drawable.ic_widget_music).setContentTitle("Stems · ${batch.name}")
                    .setContentText(summary).setStyle(Notification.BigTextStyle().bigText(detail)).setContentIntent(open)
                    .setVisibility(Notification.VISIBILITY_PRIVATE).setAutoCancel(true).build())
        }

        fun playlistNetworkReady() = playlistDownloader?.let { it.waiting == null } == true
        fun playlistNetworkWaiting() = playlistDownloader?.waiting

        fun playlistWork(): Pair<PlaylistStemWork, PreparationProgress?>? {
            val current = transfer?.work?.takeIf { it.playlist != null } ?: instance?.work ?: return null
            return current.playlist?.takeIf { !current.stopped }?.let { it to current.progress }
        }

        fun playlistChanged(context: Context) {
            val queue = PlaylistStemQueue(context)
            instance?.work?.let { current ->
                if (current.playlist?.let { !queue.isCurrent(it) } == true) current.stop()
            }
            if (transfer?.work?.playlist?.let { !queue.isCurrent(it) } == true) stopTransfer()
            resume(context)
        }

        fun endTransfer(id: String) {
            if (transfer?.work?.task == id) transfer = null
        }

        private fun stopTransfer() {
            val current = transfer ?: return
            transfer = null
            current.cancel(current.work.task)
        }


        fun resume(context: Context) {
            val service = instance
            if (service != null) {
                service.main.post {
                    if (service.closing) startIfVisible(context)
                    else {
                        service.main.removeCallbacks(service.refresh)
                        service.main.post(service.refresh)
                    }
                }
            } else startIfVisible(context)
        }

        private fun startIfVisible(context: Context) {
            if (!activityVisible) return
            val jobs = context.getSystemService(JobScheduler::class.java)
            listOf(0x53544D01, 0x53544D02).forEach { if (jobs.getPendingJob(it) != null) jobs.cancel(it) }
            val hasStems = StemNative.available && StemLibrary(context).pending().isNotEmpty()
            val hasPlaylists = StemNative.available && PlaylistStemQueue(context).read().any(PlaylistStemBatch::pending)
            val hasAnalysis = RustAutoMix.available && autoMixEnabled(context) &&
                AutoMixQueue(context).read().let { !it.paused && it.items.isNotEmpty() }
            if (!hasStems && !hasPlaylists && !hasAnalysis && transfer == null && optionalQueue?.invoke().isNullOrEmpty()) return
            try {
                ContextCompat.startForegroundService(context, Intent(context, PreparationService::class.java))
            } catch (error: IllegalStateException) {
                Log.d(TAG, "La cola se reanudará al abrir el reproductor", error)
            }
        }

        private fun settings(context: Context) = context.getSharedPreferences("audio-preparation", Context.MODE_PRIVATE)
        fun fast(context: Context, kind: PreparationKind) = settings(context).getBoolean(kind.name, false)
        fun setFast(context: Context, kind: PreparationKind, fast: Boolean) {
            check(settings(context).edit().putBoolean(kind.name, fast).commit())
            resume(context)
        }

        fun stemsWhilePlaying(context: Context) = !BuildConfig.TV_RELEASE && settings(context).getBoolean("stems-while-playing", false)

        fun setStemsWhilePlaying(context: Context, enabled: Boolean) {
            check(settings(context).edit().putBoolean("stems-while-playing", enabled).commit())
            resume(context)
        }

        fun prefersNnapi(context: Context) = !BuildConfig.TV_RELEASE && settings(context).getBoolean("stems-nnapi", true)

        fun setStemAcceleration(context: Context, enabled: Boolean) {
            if (BuildConfig.TV_RELEASE) return
            check(settings(context).edit().putBoolean("stems-nnapi", enabled).commit())
        }

        fun plugged(context: Context) = (context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            ?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0) != 0

        fun autoMixEnabled(context: Context) =
            context.getSharedPreferences("automix", Context.MODE_PRIVATE).getBoolean("enabled", false)

        fun progress(kind: PreparationKind) =
            (if (kind == PreparationKind.STEMS) transfer?.work?.progress else null)
                ?: instance?.work?.takeIf { it.kind == kind && !it.stopped }?.progress
        fun transferring() = transfer != null
        fun active(task: String) = instance?.work?.let { it.task == task && !it.stopped } == true
        fun interrupt(task: String) { instance?.work?.takeIf { it.task == task }?.stop() }
        fun interruptForPlayback() {
            val service = instance ?: return
            service.work?.takeIf { it.kind == PreparationKind.STEMS && (it.render || !stemsWhilePlaying(service)) }?.stop()
        }
        fun interruptOptional() { instance?.work?.takeIf { it.kind == PreparationKind.OPTIONAL }?.stop() }
        fun formatTime(seconds: Int) = if (seconds < 60) "$seconds s" else "${seconds / 60} min ${seconds % 60} s"
    }
}

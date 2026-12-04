package com.subsonic.player.automix

import com.google.android.exoplayer2.audio.ForwardingAudioSink
import com.google.android.exoplayer2.audio.DefaultAudioSink
import com.google.android.exoplayer2.audio.AudioSink
import com.google.android.exoplayer2.audio.AudioProcessor
import com.google.android.exoplayer2.C
import com.google.android.exoplayer2.ExoPlayer
import android.app.Activity
import android.app.Instrumentation
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.media.session.MediaSessionManager
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Bundle
import android.os.IBinder
import android.os.SystemClock
import com.doublesymmetry.trackplayer.automix.AutoMixLibrary
import com.doublesymmetry.trackplayer.automix.LiveStemPlayback
import com.doublesymmetry.trackplayer.automix.RustAutoMix
import com.doublesymmetry.trackplayer.model.Track
import com.doublesymmetry.trackplayer.service.MusicService
import com.facebook.react.bridge.Callback
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.PromiseImpl
import com.subsonic.player.stems.StemEntry
import com.subsonic.player.stems.StemLibrary
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** Exercises the production MusicService and JNI on an Android audio device. */
class AutoMixInstrumentation : Instrumentation() {
    private var verifyOfflineStems = false
    private var verifyStemEngineSelection = false
    private var verifyLiveStemAutoMix = false
    private var verifyForcedDj = false
    private var verifySoundEnhancement = false
    private var comparisonPcmRate: Int? = null
    private var comparisonPcmOnly = false

    override fun onCreate(arguments: Bundle?) {
        super.onCreate(arguments)
        verifyOfflineStems = arguments?.getString("verifyStems") == "true"
        verifyStemEngineSelection = arguments?.getString("verifyStemEngines") == "true"
        verifyLiveStemAutoMix = arguments?.getString("verifyLiveStemAutoMix") == "true"
        verifyForcedDj = arguments?.getString("verifyForcedDj") == "true"
        verifySoundEnhancement = arguments?.getString("verifySoundEnhancement") == "true"
        comparisonPcmRate = arguments?.getString("comparisonPcmRate")?.toInt()
        comparisonPcmOnly = arguments?.getString("comparisonPcmOnly") == "true"
        start()
    }

    override fun onStart() {
        val report = Bundle()
        try {
            when {
                comparisonPcmOnly -> {
                    val context = targetContext
                    check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
                    captureComparison(File(context.cacheDir, "comparison"), checkNotNull(comparisonPcmRate), report)
                }
                verifyStemEngineSelection -> {
                    val fixture = File.createTempFile("stem-engine-tone-", ".wav", targetContext.cacheDir)
                    try {
                        verifyStemEngines(this, report, tone(fixture, Random.nextDouble(440.0, 445.0), 18))
                    } finally {
                        fixture.delete()
                    }
                }
                verifyOfflineStems -> verifyStems(this, report)
                else -> verify(report)
            }
            finish(Activity.RESULT_OK, report)
        } catch (error: Throwable) {
            report.putString("error", error.stackTraceToString())
            finish(Activity.RESULT_CANCELED, report)
        }
    }


    /** Releasing a hold between play() and the first position poll must not lose play. */
    private fun verifyDeferredPlay(context: Context) {
        var playing = false
        val sink = object : ForwardingAudioSink(
            DefaultAudioSink.Builder(context).build()
        ) {
            override fun play() { playing = true }
            override fun pause() { playing = false }
            override fun getCurrentPositionUs(sourceEnded: Boolean) = 0L
        }
        val type = Class.forName("com.doublesymmetry.trackplayer.automix.TransportAudioSink")
        val constructor = type.getDeclaredConstructor(AudioSink::class.java)
            .apply { isAccessible = true }
        val transport = constructor.newInstance(sink) as AudioSink
        val hold = type.getDeclaredMethod("hold", Long::class.javaPrimitiveType).apply { isAccessible = true }
        try {
            transport.play()
            transport.pause()
            hold.invoke(transport, 1000L)
            transport.play()
            check(!playing)
            hold.invoke(transport, 0L)
            transport.getCurrentPositionUs(false)
            check(playing) { "Se perdió el play al terminar la espera de AutoMix" }

            hold.invoke(transport, 1000L)
            transport.play()
            transport.pause()
            hold.invoke(transport, 0L)
            transport.getCurrentPositionUs(false)
            check(!playing) { "Una pausa explícita debe mantenerse" }
        } finally {
            transport.release()
        }
    }

    private fun verifyEnhancementDrain(context: Context) = onMain {
        val player = ExoPlayer.Builder(context).build()
        val settingsType = Class.forName("com.doublesymmetry.trackplayer.automix.SoundEnhancement")
        val settings = settingsType.getDeclaredConstructor(Context::class.java).newInstance(context)
        settingsType.getMethod("attach", ExoPlayer::class.java).invoke(settings, player)
        val processorType = Class.forName("com.doublesymmetry.trackplayer.automix.EnhancementAudioProcessor")
        val processor = processorType.getDeclaredConstructor(settingsType).apply { isAccessible = true }
            .newInstance(settings) as AudioProcessor
        try {
            for (rate in listOf(44_100, 48_000)) {
                val channels = 2
                processor.configure(AudioProcessor.AudioFormat(rate, channels, C.ENCODING_PCM_16BIT))
                processor.flush()
                val pcm = ByteBuffer.allocateDirect(4_096).order(ByteOrder.nativeOrder())
                while (pcm.hasRemaining()) pcm.putShort(800)
                pcm.flip()
                processor.queueInput(pcm)
                val regular = processor.output
                check(regular.remaining() == 4_096)
                processor.queueEndOfStream()
                processor.queueEndOfStream()
                check(regular.remaining() == 4_096) { "El drenado sobrescribió la salida PCM pendiente" }
                check(!processor.isEnded)
                regular.position(regular.limit())
                val tail = processor.output
                check(tail !== regular && tail.remaining() == 2_048 && tail.order() == ByteOrder.nativeOrder())
                tail.position(tail.limit())
                processor.queueEndOfStream()
                check(!processor.output.hasRemaining() && processor.isEnded) { "El DSP volvió a emitir su cola" }
            }
        } finally {
            processor.reset()
            player.release()
        }
    }

    private fun verify(report: Bundle) {
        lateinit var service: MusicService
        val binding = CountDownLatch(1)
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, binder: IBinder) {
                service = (binder as MusicService.MusicBinder).service
                binding.countDown()
            }
            override fun onServiceDisconnected(name: ComponentName) = Unit
        }
        val context = targetContext
        uiAutomation.adoptShellPermissionIdentity("android.permission.MEDIA_CONTENT_CONTROL")
        val mediaSessions = context.getSystemService(MediaSessionManager::class.java)
        fun mediaSession() = mediaSessions.getActiveSessions(null)
            .firstOrNull { it.packageName == context.packageName }?.sessionToken
        val folder = File(context.cacheDir, "automix-test").apply { mkdirs() }
        val original = context.getSharedPreferences("automix", Context.MODE_PRIVATE)
        val enabled = original.getBoolean("enabled", false)
        val fade = original.getInt("fade", 6)
        val personality = original.getInt("personality", 2)

        verifyDeferredPlay(context)
        verifyEnhancementDrain(context)
        val first = tone(File(folder, "a.wav"), 440.0, 9)
        val second = tone(File(folder, "b.wav"), 880.0, 9)
        val missing = File(folder, "missing.wav")
        val intent = Intent(context, MusicService::class.java)
        check(context.bindService(intent, connection, Context.BIND_AUTO_CREATE))
        check(binding.await(8, TimeUnit.SECONDS))
        try {
            fun load(vararg files: File) {
                onMain {
                    service.configureAutoMix(false, 2, 2)
                    service.clear()
                    service.add(files.mapIndexed { index, file ->
                        Track(context, Bundle().apply {
                            putString("id", "automix-$index")
                            putString("url", Uri.fromFile(file).toString())
                            putString("title", "Tono ${index + 1}")
                        }, service.ratingType)
                    })
                    service.play()
                }
            }
            onMain {
                // This harness binds the service without an app activity or a foreground launch.
                // API 35 blocks focus requests from an instrumentation process in that state.
                service.setupPlayer(Bundle().apply { putBoolean("autoHandleInterruptions", false) })
            }
            if (verifyLiveStemAutoMix) {
                verifyStemsDuringTransitions(service, folder, second, report) { a, b -> load(a, b) }
                return
            }
            if (verifySoundEnhancement) {
                val stereo = File(context.cacheDir, "enhancement-stereo.flac")
                check(stereo.isFile) { "Falta el fixture FLAC estéreo" }
                val preferences = context.getSharedPreferences("sound-enhancement", Context.MODE_PRIVATE)
                val oldEnabled = preferences.getBoolean("enabled", false)
                val oldSpatial = preferences.getInt("spatial", 0)
                val oldHrtf = preferences.getInt("hrtf", 0)
                try {
                    check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
                    load(stereo, second)
                    verifySound(service, report, ::mediaSession)
                    comparisonPcmRate?.let { rate -> captureComparison(File(context.cacheDir, "comparison"), rate, report) }
                } finally {
                    onMain { service.configureSoundEnhancement(oldEnabled, oldSpatial, oldHrtf, false) }
                }
                return
            }
            load(first, second)
            waitFor("ExoPlayer inicia") { service.getPositionInSeconds() > 0.4 && service.getAudioSessionId() > 0 }
            val session = mediaSession()
            check(session != null) { "MusicService no publicó una sesión multimedia activa" }
            var audioSession = 0
            var before = 0.0
            onMain {
                check(service.autoMixConfiguration().getBoolean("available"))
                audioSession = service.getAudioSessionId()
                before = service.getPositionInSeconds()
                service.configureAutoMix(true, 2, 2)
            }
            waitFor("Rust toma la salida") { service.autoMixConfiguration().getBoolean("usingRust") }
            check(mediaSession() == session)
            var after = 0.0
            onMain {
                after = service.getPositionInSeconds()
                check(after >= before && after - before < 2.0)
                check(service.getCurrentTrackIndex() == 0 && service.tracks.size == 2)
                check(service.getAudioSessionId() == audioSession)
                check(service.autoMixConfiguration().getInt("outputSessionId") == audioSession)
                service.pause()
            }
            var pausedAt = 0.0
            onMain { pausedAt = service.getPositionInSeconds() }
            SystemClock.sleep(230)
            onMain {
                check(abs(service.getPositionInSeconds() - pausedAt) <= 0.12)
                service.play()
            }
            waitFor("reanuda desde la posición pausada") { service.getPositionInSeconds() > pausedAt + 0.12 }
            onMain {
                val beforeDisable = service.getPositionInSeconds()
                service.configureAutoMix(false, 2, 2)
                check(!service.autoMixConfiguration().getBoolean("usingRust"))
                check(abs(service.getPositionInSeconds() - beforeDisable) < 0.2)
                check(service.getAudioSessionId() == audioSession)
                service.seekTo(3.25f)
                service.configureAutoMix(true, 2, 2)
            }
            waitFor("Rust vuelve después de seek") {
                service.getPositionInSeconds() >= 3.25 && service.autoMixConfiguration().getBoolean("usingRust")
            }
            waitFor("promoción con Smart Crossfade", timeoutMs = 8500) {
                service.getCurrentTrackIndex() == 1 && service.autoMixConfiguration().getDouble("lastStrategy") == 1.0 &&
                    !service.autoMixConfiguration().getBoolean("usingRust")
            }
            onMain {
                check(service.tracks.size == 2)
                check(service.getAudioSessionId() == audioSession)
                val incoming = service.getPositionInSeconds()
                check(incoming in 1.75..3.4) { "posición entrante: $incoming" }
                report.putDouble("incomingSeconds", incoming)
                report.putInt("audioSession", audioSession)
                report.putDouble("enabledAtSeconds", before)
                report.putDouble("rustAtSeconds", after)
                service.skipToPrevious()
            }
            check(mediaSession() == session)
            waitFor("retrocede por la cola original") { service.getCurrentTrackIndex() == 0 }

            load(first, missing)
            waitFor("reinicia A con B ausente") { service.getPositionInSeconds() in 0.25..2.0 }
            onMain { service.configureAutoMix(true, 2, 2) }
            waitFor("A sigue al fallar la precarga de B") {
                service.getCurrentTrackIndex() == 0 && service.getPositionInSeconds() > 2.3
            }
            onMain { check(!service.autoMixConfiguration().getBoolean("usingRust")) }
            onMain { service.pause() }
            verifyReplacement(folder, first, second)
            val rhythm = File(context.cacheDir, "automix-rhythm.wav")
            if (verifyForcedDj) check(rhythm.isFile) { "Falta el fixture de 120 BPM" }
            if (rhythm.isFile) {
                val uri = Uri.fromFile(rhythm).toString()
                val result = awaitNative { AutoMixLibrary.analyze(context, uri, "instrumentation", false, it) }
                check(result == 2) { "Estado del análisis local: $result" }
                load(rhythm, rhythm)
                onMain {
                    service.seekTo(44f)
                    service.configureAutoMix(true, 2, 2)
                }
                waitFor("promoción con Beatmatched", timeoutMs = 21_000) {
                    service.getCurrentTrackIndex() == 1 &&
                        service.autoMixConfiguration().getDouble("lastStrategy") == 2.0
                }
                report.putBoolean("beatmatched", true)
            }
            if (verifyForcedDj) {
                check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
                val incompatible = File(context.cacheDir, "automix-rhythm-incompatible.wav")
                check(incompatible.isFile) { "Falta el fixture de 90 BPM" }
                val uri = Uri.fromFile(incompatible).toString()
                val result = awaitNative { AutoMixLibrary.analyze(context, uri, "instrumentation-incompatible", false, it) }
                check(result == 2) { "Estado del análisis local de B: $result" }

                load(rhythm, incompatible)
                onMain {
                    service.seekTo(54f)
                    service.configureAutoMix(true, 2, 2)
                }
                waitFor("Adaptive rechaza el par por BPM", timeoutMs = 10_000) {
                    val state = service.autoMixConfiguration()
                    service.getCurrentTrackIndex() == 1 && state.getDouble("lastStrategy") == 1.0 &&
                        state.getString("lastReason") == "bpm_drift_excessive"
                }

                load(rhythm, incompatible)
                onMain {
                    service.seekTo(51f)
                    service.configureAutoMix(true, 0, 3)
                    check(original.getInt("personality", 2) == 3)
                }
                waitFor("DJ forzado toma la salida PCM") { service.autoMixConfiguration().getBoolean("usingRust") }
                check(mediaSession() == session)
                waitFor("DJ forzado promueve B y devuelve el audio", timeoutMs = 13_000) {
                    val state = service.autoMixConfiguration()
                    service.getCurrentTrackIndex() == 1 && state.getDouble("lastStrategy") == 2.0 &&
                        !state.getBoolean("usingRust")
                }
                onMain {
                    val state = service.autoMixConfiguration()
                    val ratio = state.getDouble("lastStretchRatio")
                    check(abs(ratio - 4.0 / 3.0) < 0.04) { "Velocidad aplicada: $ratio" }
                    check(state.getString("lastReason") == null && service.tracks.size == 2)
                    val incoming = service.getPositionInSeconds()
                    check(incoming > 1.0)
                    report.putDouble("forcedDjIncomingSeconds", incoming)
                    report.putDouble("forcedDjStretchRatio", ratio)
                }
                check(mediaSession() == session)
                check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
                report.putDouble("forcedDjMinimumPcmRms", verifyForcedPcm(context, rhythm, incompatible))
                report.putBoolean("forcedDjOffline", true)
            }
            report.putString("checks", "playback, handoff, queue, session, pause, resume, seek, crossfade promotion, rollback, failed preload, atomic replacement")
        } finally {
            onMain {
                service.configureAutoMix(false, 2, 2)
                service.pause()
                service.clear()
                service.configureAutoMix(enabled, fade, personality)
            }
            context.unbindService(connection)
            folder.deleteRecursively()
            uiAutomation.dropShellPermissionIdentity()
        }
    }

    private fun verifyStemsDuringTransitions(
        service: MusicService, folder: File, plain: File, report: Bundle, load: (File, File) -> Unit,
    ) {
        val context = targetContext
        check(context.getSystemService(ConnectivityManager::class.java).activeNetwork == null)
        check(android.os.Process.is64Bit())
        val rhythm = File(context.cacheDir, "automix-rhythm.wav")
        check(rhythm.isFile) { "Falta el fixture de 120 BPM" }
        val uri = Uri.fromFile(rhythm).toString()
        check(awaitNative { AutoMixLibrary.analyze(context, uri, "instrumentation", false, it) } == 2)
        val library = StemLibrary(context)
        val prefs = context.getSharedPreferences("stems-scnet-v1", Context.MODE_PRIVATE)
        val a = rhythm.copyTo(File(folder, "stem-a.wav"), overwrite = true).canonicalFile
        val b = rhythm.copyTo(File(folder, "stem-b.wav"), overwrite = true).canonicalFile
        val fixture = File(library.cache, "test-${java.util.UUID.randomUUID()}").apply { mkdirs() }
        val previousProvider = LiveStemPlayback.preparedDraft
        var approved: File? = null
        try {
            val chunks = writeStemCache(rhythm, fixture)
            fun entry(file: File) = StemEntry(checkNotNull(StemLibrary.identity(file)), fixture.name, file.name,
                "ready", hash = fixture.name, done = chunks, total = chunks)
            val aEntry = entry(a)
            val bEntry = entry(b)
            check(prefs.edit().putString(a.path, aEntry.encode()).putString(b.path, bEntry.encode()).commit())
            check(library.playbackDraft(b.path, usingApproved = false)?.unity == true)
            val saved = library.liveDraft(b, bEntry, listOf(0, -3, 0, 0), 2)
            val staged = library.renderSave(saved)
            try {
                library.publishSave(b, bEntry, saved, staged)
            } finally {
                staged.delete()
            }
            val savedFile = File(checkNotNull(Uri.parse(checkNotNull(library.resolve(b))).path))
            approved = savedFile
            LiveStemPlayback.preparedDraft = library::playbackDraft
            val outgoing = library.liveDraft(a, aEntry, listOf(0, 0, 0, -2), 8)

            load(a, savedFile)
            onMain {
                service.seekTo(44f)
                check(LiveStemPlayback.set(outgoing))
                service.configureAutoMix(true, 2, 2)
            }
            waitFor("AutoMix toma la salida con stems activos") { service.autoMixConfiguration().getBoolean("usingRust") }
            onMain { check(LiveStemPlayback.set(outgoing.copy(gains = listOf(0, 0, 0, -4)))) }
            waitFor("DJ promueve la remezcla guardada", timeoutMs = 21_000) {
                service.getCurrentTrackIndex() == 1 &&
                    service.autoMixConfiguration().getDouble("lastStrategy") == 2.0 &&
                    !service.autoMixConfiguration().getBoolean("usingRust")
            }
            onMain {
                val promoted = checkNotNull(LiveStemPlayback.draft)
                check(promoted.original == b.path && promoted.gains == saved.gains && promoted.muted == saved.muted)
                check(LiveStemPlayback.set(promoted.copy(muted = 0)))
                check(LiveStemPlayback.draft?.muted == 0)
            }
            report.putBoolean("liveStemsBeatmatchedHandoff", true)

            load(a, plain)
            onMain {
                service.seekTo(54f)
                check(LiveStemPlayback.set(outgoing))
                service.configureAutoMix(true, 2, 0)
            }
            waitFor("Smart Crossfade promueve una pista sin stems", timeoutMs = 12_000) {
                service.getCurrentTrackIndex() == 1 &&
                    service.autoMixConfiguration().getDouble("lastStrategy") == 1.0 &&
                    !service.autoMixConfiguration().getBoolean("usingRust")
            }
            var position = 0.0
            onMain {
                check(LiveStemPlayback.draft == null)
                position = service.getPositionInSeconds()
            }
            waitFor("TrackPlayer sigue reproduciendo después del cruce") { service.getPositionInSeconds() > position + 0.3 }
            report.putBoolean("liveStemsCrossfadeWithoutIncomingStems", true)
        } finally {
            onMain {
                service.pause()
                service.clear()
                LiveStemPlayback.preparedDraft = previousProvider
            }
            prefs.edit().remove(a.path).remove(b.path).commit()
            approved?.delete()
            fixture.deleteRecursively()
        }
    }

    private fun writeStemCache(wav: File, folder: File): Int {
        val pcm = ByteBuffer.wrap(wav.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        check(pcm.getInt(24) == 22_050 && pcm.getShort(22).toInt() == 1 && pcm.getShort(34).toInt() == 16)
        pcm.position(44)
        val frames = pcm.remaining()
        File(folder, "audio.json").writeText("""{"frames":$frames,"mean":0.0,"deviation":1.0}""")
        val buffer = ByteBuffer.allocate(4096).order(ByteOrder.LITTLE_ENDIAN)
        File(folder, "source.f32").outputStream().buffered().use { output ->
            while (pcm.hasRemaining()) {
                val sample = pcm.short / 32768f
                repeat(4) { buffer.putFloat(sample) }
                if (!buffer.hasRemaining()) {
                    output.write(buffer.array())
                    buffer.clear()
                }
            }
            output.write(buffer.array(), 0, buffer.position())
        }
        val chunk = 44_100 * 11
        val step = chunk * 9 / 10
        val chunks = 1 + ((frames - chunk).coerceAtLeast(0) + step - 1) / step
        repeat(chunks) {
            RandomAccessFile(File(folder, "chunk-$it.f32"), "rw").use { file -> file.setLength(chunk * 32L) }
        }
        return chunks
    }

    private fun verifySound(service: MusicService, report: Bundle, session: () -> Any?) {
        waitFor("FLAC local inicia") { service.getPositionInSeconds() > 0.35 && service.getAudioSessionId() > 0 }
        val originalSession = checkNotNull(session())
        var audioSession = 0
        var hasHrtf = false
        onMain {
            val state = service.soundEnhancementConfiguration()
            check(state.getBoolean("available"))
            hasHrtf = state.getBoolean("hrtfAvailable")
            service.configureSoundEnhancement(true, 1, 0, false)
            audioSession = service.getAudioSessionId()
        }
        waitFor("procesamiento PCM en ExoPlayer") {
            service.soundEnhancementConfiguration().getInt("exoBlocks") > 5
        }
        waitFor("sonoridad original disponible") {
            service.soundEnhancementConfiguration().getBoolean("matchReady")
        }
        verifyLiveComparison(service, audioSession)
        report.putBoolean("enhancementLiveComparison", true)
        if (hasHrtf) {
            onMain {
                service.configureSoundEnhancement(true, 2, 0, true)
                check(service.soundEnhancementConfiguration().getInt("comparison") == 0)
                service.compareSoundEnhancement(2)
                service.configureSoundEnhancement(true, 2, 1, false)
                check(service.soundEnhancementConfiguration().getInt("comparison") == 2)
                service.compareSoundEnhancement(1)
            }
            for (profile in 0..2) {
                var previousBlocks = 0
                onMain {
                    previousBlocks = service.soundEnhancementConfiguration().getInt("exoBlocks")
                    service.configureSoundEnhancement(true, 2, profile, false)
                    val state = service.soundEnhancementConfiguration()
                    check(state.getInt("spatial") == 2 && state.getInt("hrtf") == profile)
                    check(!state.getBoolean("original"))
                }
                waitFor("ExoPlayer procesa el perfil HRTF $profile") {
                    val state = service.soundEnhancementConfiguration()
                    check(!state.getBoolean("failed"))
                    state.getInt("exoBlocks") > previousBlocks + 5
                }
            }
            report.putString("enhancementHrtfProfiles", "KEMAR,KU100,CIPIC")
            waitFor("sonoridad original disponible en Inmersivo") {
                service.soundEnhancementConfiguration().getBoolean("matchReady")
            }
            verifyLiveComparison(service, audioSession)
            report.putBoolean("enhancementLiveImmersiveComparison", true)
        }
        onMain { service.configureAutoMix(true, 2, 2) }
        waitFor("Dual Deck aplica la mejora") {
            val state = service.soundEnhancementConfiguration()
            service.autoMixConfiguration().getBoolean("usingRust") && state.getInt("deckBlocks") > 5
        }
        onMain { service.compareSoundEnhancement(2) }
        waitFor("Dual Deck mide la sonoridad para C") {
            val state = service.soundEnhancementConfiguration()
            state.getInt("comparison") == 2 && state.getBoolean("matchReady")
        }
        check(session() == originalSession)
        var before = 0.0
        onMain {
            check(!service.soundEnhancementConfiguration().getBoolean("failed"))
            service.configureSoundEnhancement(false, 0, 0, false)
            service.configureAutoMix(false, 2, 2)
            before = service.getPositionInSeconds()
        }
        waitFor("reproducción original tras apagar") { service.getPositionInSeconds() > before + 0.18 }
        check(session() == originalSession)
        onMain {
            val state = service.soundEnhancementConfiguration()
            check(service.getAudioSessionId() == audioSession)
            report.putInt("enhancementExoBlocks", state.getInt("exoBlocks"))
            report.putInt("enhancementDualDeckBlocks", state.getInt("deckBlocks"))
            report.putBoolean("enhancementHrtf", hasHrtf)
        }

        val pcm = ByteBuffer.allocateDirect(4096).order(ByteOrder.LITTLE_ENDIAN)
        repeat(1024) { frame ->
            pcm.putShort(frame * 4, (10_000 * sin(frame * 2 * PI / 48)).toInt().toShort())
            pcm.putShort(frame * 4 + 2, 0)
        }
        val output = ByteBuffer.allocateDirect(4096).order(ByteOrder.LITTLE_ENDIAN)
        val native = RustAutoMix.enhancementCreate(48_000)
        check(native != 0L)
        try {
            check(!RustAutoMix.enhancementProcess(native, pcm, output, 4, 0, 4096, 2, 3))
            check((0 until 4096).all { output[it] == 0.toByte() })
            repeat(6) { check(RustAutoMix.enhancementProcess(native, pcm, output, 0, 0, 4096, 2, 3)) }
            check((0 until 1024).any { abs(output.getShort(it * 4 + 2).toInt()) > 100 })
            check((0 until 1024).all { pcm.getShort(it * 4 + 2) == 0.toShort() })
            report.putBoolean("enhancementNativeFailOpen", true)
        } finally {
            RustAutoMix.enhancementDestroy(native)
        }
        if (hasHrtf) {
            val results = (0..2).map { profile ->
                val handle = RustAutoMix.enhancementCreate(48_000)
                val flags = 4 or (profile shl 3)
                check(handle != 0L)
                try {
                    repeat(6) { check(RustAutoMix.enhancementProcess(handle, pcm, output, 0, 0, 4096, 2, flags)) }
                    val wet = List(1024) { output.getShort(it * 4 + 2) }
                    check(wet.any { abs(it.toInt()) > 100 })
                    repeat(12) {
                        check(RustAutoMix.enhancementProcess(handle, pcm, output, 0, 0, 4096, 2, flags or 32))
                    }
                    check((0 until 1024).all { output.getShort(it * 4 + 2) == 0.toShort() })
                    wet
                } finally {
                    RustAutoMix.enhancementDestroy(handle)
                }
            }
            check(results.distinct().size == 3)
            report.putBoolean("enhancementDistinctHrtfPcm", true)
        }
        verifyLiveBypassPcm(pcm, output, hasHrtf)
        report.putBoolean("enhancementExactOriginal", true)
        report.putBoolean("enhancementOffline", true)
    }

    private fun verifyLiveComparison(service: MusicService, audioSession: Int) {
        for (position in listOf(0, 2, 1, 2, 0)) {
            var before = 0.0
            onMain {
                before = service.getPositionInSeconds()
                service.compareSoundEnhancement(position)
                check(service.soundEnhancementConfiguration().getInt("comparison") == position)
            }
            waitFor("A/B/C reproduce sin reiniciar la pista") { service.getPositionInSeconds() > before + 0.12 }
            onMain {
                check(service.getPositionInSeconds() - before < 0.8)
                check(service.getCurrentTrackIndex() == 0 && service.tracks.size == 2)
                check(service.getAudioSessionId() == audioSession)
                check(!service.soundEnhancementConfiguration().getBoolean("failed"))
                if (position == 2) check(service.soundEnhancementConfiguration().getBoolean("matchReady"))
            }
        }
    }

    private fun verifyLiveBypassPcm(input: ByteBuffer, output: ByteBuffer, hasHrtf: Boolean) {
        val native = RustAutoMix.enhancementCreate(48_000)
        check(native != 0L)
        try {
            val original = 1 or (1 shl 5)
            val soft = original or (1 shl 1)
            val flags = mutableListOf(soft, 0, soft)
            if (hasHrtf) flags += (0..2).map { profile -> original or (2 shl 1) or (profile shl 3) }
            flags += 0
            for ((index, configuration) in flags.withIndex()) {
                check(RustAutoMix.enhancementProcess(native, input, output, 0, 0, 4096, 2, configuration))
                for (offset in 0 until 4096) {
                    val expected = if (index == 0 && offset < 2048) 0.toByte() else input[(offset + 2048) % 4096]
                    check(output[offset] == expected) { "PCM original modificado con flags $configuration en byte $offset" }
                }
            }
        } finally {
            RustAutoMix.enhancementDestroy(native)
        }
    }

    // Feed the same decoded stereo PCM to each position for independent LUFS and true-peak measurement.
    private fun captureComparison(folder: File, rate: Int, report: Bundle) {
        val inputFile = File(folder, "input.pcm")
        val input = ByteBuffer.allocateDirect(4096)
        val output = ByteBuffer.allocateDirect(4096)
        val inputBytes = ByteArray(4096)
        val outputBytes = ByteArray(4096)
        val enhance = 1
        val configurations = mutableListOf("off" to enhance, "soft" to (enhance or (1 shl 1)))
        if (RustAutoMix.enhancementHrtfAvailable()) {
            configurations += listOf("kemar", "ku100", "cipic").mapIndexed { profile, name ->
                name to (enhance or (2 shl 1) or (profile shl 3))
            }
        }
        val positions = listOf("A" to 1, "B" to 0, "C" to 2)
        for ((mode, configuration) in configurations) for ((position, comparison) in positions) {
            val flags = configuration or (comparison shl 5)
            val handle = RustAutoMix.enhancementCreate(rate)
            check(handle != 0L)
            try {
                inputFile.inputStream().buffered().use { source ->
                    File(folder, "$mode-$position.pcm").outputStream().buffered().use { destination ->
                        while (true) {
                            val bytes = source.readNBytes(inputBytes, 0, inputBytes.size)
                            if (bytes == 0) break
                            input.clear()
                            input.put(inputBytes, 0, bytes)
                            check(RustAutoMix.enhancementProcess(handle, input, output, 0, 0, bytes, 2, flags))
                            output.position(0)
                            output.get(outputBytes, 0, bytes)
                            destination.write(outputBytes, 0, bytes)
                        }
                    }
                }
                if (position == "C") {
                    val status = RustAutoMix.enhancementMatchStatus(handle)
                    check(status and 1 != 0)
                    report.putBoolean("enhancementMatchLimited-$mode", status and 2 != 0)
                }
            } finally {
                RustAutoMix.enhancementDestroy(handle)
            }
        }
    }

    private fun verifyForcedPcm(context: Context, first: File, second: File): Double {
        val handle = RustAutoMix.create(
            first.absolutePath, second.absolutePath, RustAutoMix.database(context), 51_000, 0, 3,
        )
        check(handle != 0L)
        val pcm = ByteBuffer.allocateDirect(4096).order(ByteOrder.LITTLE_ENDIAN)
        val rmsByBlock = mutableListOf<Double>()
        var peak = 0
        try {
            repeat(480) {
                pcm.clear()
                val bytes = RustAutoMix.render(handle, pcm)
                check(bytes == pcm.capacity()) { "Se agotó el PCM antes del cruce" }
                pcm.limit(bytes)
                var sumSquares = 0.0
                while (pcm.hasRemaining()) {
                    val sample = pcm.short.toInt()
                    peak = maxOf(peak, abs(sample))
                    val normalized = sample / 32768.0
                    sumSquares += normalized * normalized
                }
                rmsByBlock += sqrt(sumSquares / (bytes / 2))
                RustAutoMix.takeTransition(handle)?.let { event ->
                    val blockFrames = pcm.capacity() / 4L
                    val firstFullBlock = ((event[0] + blockFrames - 1) / blockFrames).toInt()
                    val afterLastFullBlock = (event[1] / blockFrames).toInt()
                    check(event[3] == 2L && event[4] == 0L)
                    check(afterLastFullBlock > firstFullBlock)
                    val minimum = rmsByBlock.subList(firstFullBlock, afterLastFullBlock).min()
                    check(minimum > 0.001 && peak < 32767) { "PCM del cruce: RMS=$minimum, pico=$peak" }
                    return minimum
                }
            }
            error("El renderer JNI no entregó la transición DJ")
        } finally {
            RustAutoMix.destroy(handle)
        }
    }

    private fun verifyReplacement(folder: File, first: File, second: File) {
        val target = first.copyTo(File(folder, "installed.wav"))
        val targetUri = Uri.fromFile(target).toString()
        val temporary = File(folder, "staged.part")
        val temporaryUri = Uri.fromFile(temporary).toString()
        val expected = awaitNative { AutoMixLibrary.identity(targetUri, it) } as String
        val before = target.readBytes()
        temporary.writeText("invalid audio")
        check(runCatching {
            awaitNative { AutoMixLibrary.publish(temporaryUri, targetUri, expected, temporary.length().toDouble(), it) }
        }.isFailure)
        check(target.readBytes().contentEquals(before))
        second.copyTo(temporary, overwrite = true)
        target.inputStream().use { currentReader ->
            awaitNative { AutoMixLibrary.publish(temporaryUri, targetUri, expected, temporary.length().toDouble(), it) }
            check(currentReader.readBytes().contentEquals(before))
        }
        check(target.readBytes().contentEquals(second.readBytes()))
    }

    private fun awaitNative(call: (Promise) -> Unit): Any? {
        val ready = CountDownLatch(1)
        var value: Any? = null
        var error: String? = null
        call(PromiseImpl(
            Callback { args -> value = args.firstOrNull(); ready.countDown() },
            Callback { args -> error = args.firstOrNull().toString(); ready.countDown() },
        ))
        check(ready.await(30, TimeUnit.SECONDS)) { "La operación nativa no terminó" }
        check(error == null) { error.orEmpty() }
        return value
    }

    private fun onMain(action: () -> Unit) {
        var failure: Throwable? = null
        runOnMainSync { failure = runCatching(action).exceptionOrNull() }
        failure?.let { throw it }
    }

    private fun waitFor(label: String, timeoutMs: Long = 4000, ready: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + timeoutMs
        while (SystemClock.elapsedRealtime() < deadline) {
            var result = false
            onMain { result = ready() }
            if (result) return
            SystemClock.sleep(24)
        }
        error(label)
    }

    private fun tone(file: File, frequency: Double, seconds: Int): File {
        val rate = 48_000
        val frames = rate * seconds
        val bytes = frames * 2
        val header = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
            .put("RIFF".toByteArray()).putInt(36 + bytes).put("WAVEfmt ".toByteArray())
            .putInt(16).putShort(1).putShort(1).putInt(rate).putInt(rate * 2)
            .putShort(2).putShort(16).put("data".toByteArray()).putInt(bytes).array()
        file.outputStream().buffered().use { output ->
            output.write(header)
            for (frame in 0 until frames) {
                val sample = (13_000 * sin(frame * 2 * PI * frequency / rate)).toInt()
                output.write(sample and 255)
                output.write((sample shr 8) and 255)
            }
        }
        return file
    }
}

// Integrates the app-owned controller with RNTP's existing Android MusicService.
const fs = require('node:fs');
const path = require('node:path');

const library = path.resolve(__dirname, '../../node_modules/react-native-track-player/android');
const source = path.join(library, 'src/main/java/com/doublesymmetry/trackplayer');
const version = require(path.join(library, '../package.json')).version;
if (version !== '4.1.2') throw new Error(`Revisar el puente AutoMix con TrackPlayer ${version}`);

function patch(file, replacements, marker = '// Subsonic AutoMix') {
    const previous = fs.readFileSync(file, 'utf8');
    if (previous.includes(marker)) return;
    let next = previous;
    for (const [anchor, replacement] of replacements) {
        if (next.split(anchor).length !== 2) throw new Error(`Revisar puente AutoMix: ${file}\n${anchor}`);
        next = next.replace(anchor, () => replacement);
    }
    const temporary = `${file}.${process.pid}.patched`;
    fs.writeFileSync(temporary, next, { mode: fs.statSync(file).mode });
    fs.renameSync(temporary, file);
}

const controller = 'com.doublesymmetry.trackplayer.automix.AutoMixController';
patch(path.join(source, 'service/MusicService.kt'), [
    ['    private lateinit var player: QueuedAudioPlayer', `    // Subsonic AutoMix
    private var autoMix: ${controller}? = null
    private lateinit var player: QueuedAudioPlayer`],
    ['        observeEvents()\n        setupForegrounding()', `        autoMix = runCatching {
            val getter = com.doublesymmetry.kotlinaudio.players.BaseAudioPlayer::class.java
                .getDeclaredMethod("getExoPlayer").apply { isAccessible = true }
            ${controller}(this, getter.invoke(player) as com.google.android.exoplayer2.ExoPlayer) { player.volume = it }
        }.onFailure { Timber.w(it, "AutoMix: ExoPlayer no disponible") }.getOrNull()
        observeEvents()
        setupForegrounding()`],
    ['    fun getRate(): Float = player.playbackSpeed', `    fun getRate(): Float = player.playbackSpeed

    fun configureAutoMix(enabled: Boolean, seconds: Int, personality: Int) {
        autoMix?.configure(enabled, seconds, personality)
    }

    fun autoMixConfiguration(): Bundle = autoMix?.configuration() ?: Bundle().apply {
        putBoolean("available", false)
    }`],
    ['fun getPositionInSeconds(): Double = player.position.toSeconds()', 'fun getPositionInSeconds(): Double = autoMix?.positionMs()?.let { it / 1000.0 } ?: player.position.toSeconds()'],
    ['                putDouble(POSITION_KEY, player.position.toSeconds())', '                putDouble(POSITION_KEY, getPositionInSeconds())'],
    ['fun getVolume(): Float = player.volume', 'fun getVolume(): Float = autoMix?.getVolume() ?: player.volume'],
    ['        player.volume = value', '        val controller = autoMix\n        if (controller == null) player.volume = value else controller.setVolume(value)'],
    ['        player.pause()\n    }\n\n    @MainThread\n    fun stop()', '        autoMix?.pauseOutput()\n        player.pause()\n    }\n\n    @MainThread\n    fun stop()'],
    ['            player.playWhenReady = value', '            if (!value) autoMix?.pauseOutput()\n            player.playWhenReady = value'],
    ['        super.onDestroy()\n        if (::player.isInitialized)', '        autoMix?.close()\n        super.onDestroy()\n        if (::player.isInitialized)'],
    ...[
        'move(fromIndex: Int, toIndex: Int)', 'remove(indexes: List<Int>)', 'stop()', 'clear()',
        'removeUpcomingTracks()', 'removePreviousTracks()', 'skip(index: Int)', 'skipToNext()',
        'skipToPrevious()', 'seekTo(seconds: Float)', 'seekBy(offset: Float)', 'load(track: Track)',
        'setRate(value: Float)', 'setRepeatMode(value: RepeatMode)', 'add(tracks: List<Track>, atIndex: Int)',
    ].map(signature => {
        const anchor = `    fun ${signature} {\n`;
        return [anchor, anchor + '        autoMix?.beforeTransportChange()\n'];
    }),
]);

patch(path.join(source, 'service/MusicService.kt'), [
    ['    private lateinit var player: QueuedAudioPlayer', `    // Subsonic system media controls
    private var systemSessionToken: android.media.session.MediaSession.Token? = null
    private lateinit var player: QueuedAudioPlayer`],
    ['        val notificationConfig = NotificationConfig(buttonsList, accentColor, smallIcon, pendingIntent)', `
        if (androidOptions?.getBoolean("systemMediaControls") == true) {
            // KotlinAudio owns the session and its callbacks. Publish the same session to the system panel.
            systemSessionToken = runCatching {
                val field = com.doublesymmetry.kotlinaudio.players.BaseAudioPlayer::class.java
                    .getDeclaredField("mediaSession").apply { isAccessible = true }
                val session = field.get(player) as android.support.v4.media.session.MediaSessionCompat
                session.setSessionActivity(pendingIntent)
                session.sessionToken.token as? android.media.session.MediaSession.Token
            }.onFailure { Timber.w(it, "Subsonic: system media session unavailable") }.getOrNull()
        }
        val notificationConfig = NotificationConfig(buttonsList, accentColor, smallIcon, pendingIntent)`],
    ['                        notification = it.notification;', `                        notification = it.notification.apply {
                            systemSessionToken?.let { token ->
                                extras.putParcelable(Notification.EXTRA_MEDIA_SESSION, token)
                                category = Notification.CATEGORY_TRANSPORT
                            }
                        }`],
], '// Subsonic system media controls');

const moduleSource = path.join(source, 'module/MusicModule.kt');
const libraryClass = 'com.doublesymmetry.trackplayer.automix.AutoMixLibrary';
patch(moduleSource, [
    ['    @ReactMethod\n    fun getRate(', `    // Subsonic AutoMix
    @ReactMethod
    fun configureAutoMix(enabled: Boolean, seconds: Int, personality: Int, callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        musicService.configureAutoMix(enabled, seconds, personality)
        callback.resolve(Arguments.fromBundle(musicService.autoMixConfiguration()))
    }

    @ReactMethod
    fun getAutoMixConfiguration(callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        callback.resolve(Arguments.fromBundle(musicService.autoMixConfiguration()))
    }

    @ReactMethod
    fun getAutoMixAnalysis(uris: com.facebook.react.bridge.ReadableArray, callback: Promise) {
        ${libraryClass}.statuses(context, uris, callback)
    }

    @ReactMethod
    fun analyzeAutoMix(uri: String, id: String, whenEnabled: Boolean, callback: Promise) {
        ${libraryClass}.analyze(context, uri, id, whenEnabled, callback)
    }

    @ReactMethod
    fun getAutoMixFileIdentity(uri: String, callback: Promise) {
        ${libraryClass}.identity(uri, callback)
    }

    @ReactMethod
    fun publishAutoMixDownload(temporary: String, destination: String, expected: String, bytes: Double, callback: Promise) {
        ${libraryClass}.publish(temporary, destination, expected, bytes, callback)
    }

    @ReactMethod
    fun getRate(`],
]);

patch(path.join(library, 'build.gradle'), [
    ["    namespace 'com.doublesymmetry.trackplayer'", `    namespace 'com.doublesymmetry.trackplayer'
    // Subsonic AutoMix
    sourceSets.main.java.srcDir rootProject.file('../rust/android/trackplayer')`],
]);

const soundMarker = '// Subsonic sound enhancement';
patch(path.join(source, 'service/MusicService.kt'), [
    ['    fun autoMixConfiguration(): Bundle', `    ${soundMarker}
    fun configureSoundEnhancement(enabled: Boolean, spatial: Int, hrtf: Int, original: Boolean) {
        autoMix?.configureSound(enabled, spatial, hrtf, original)
    }

    fun soundEnhancementConfiguration(): Bundle = autoMix?.soundConfiguration() ?: Bundle().apply {
        putBoolean("available", false)
    }

    fun autoMixConfiguration(): Bundle`],
], soundMarker);

patch(moduleSource, [
    ['    @ReactMethod\n    fun getAutoMixConfiguration(', `    ${soundMarker}
    @ReactMethod
    fun getSoundEnhancement(callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        callback.resolve(Arguments.fromBundle(musicService.soundEnhancementConfiguration()))
    }

    @ReactMethod
    fun configureSoundEnhancement(enabled: Boolean, spatial: Int, hrtf: Int, original: Boolean,
                                  callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        musicService.configureSoundEnhancement(enabled, spatial, hrtf, original)
        callback.resolve(Arguments.fromBundle(musicService.soundEnhancementConfiguration()))
    }

    @ReactMethod
    fun getAutoMixConfiguration(`],
], soundMarker);

const comparisonMarker = '// Subsonic sound comparison';
patch(path.join(source, 'service/MusicService.kt'), [
    ['    fun soundEnhancementConfiguration(): Bundle', `    ${comparisonMarker}
    fun compareSoundEnhancement(position: Int) {
        autoMix?.compareSound(position)
    }

    fun soundEnhancementConfiguration(): Bundle`],
], comparisonMarker);

patch(moduleSource, [
    ['    @ReactMethod\n    fun getSoundEnhancement(', `    ${comparisonMarker}
    @ReactMethod
    fun compareSoundEnhancement(position: Int, callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        musicService.compareSoundEnhancement(position)
        callback.resolve(Arguments.fromBundle(musicService.soundEnhancementConfiguration()))
    }

    @ReactMethod
    fun getSoundEnhancement(`],
], comparisonMarker);

const stemsMarker = '// Subsonic offline stems';
const stemsGate = 'com.doublesymmetry.trackplayer.automix.StemPlaybackGate';
patch(path.join(source, 'service/MusicService.kt'), [
    ['    fun play() {\n        player.play()', `    ${stemsMarker}
    fun play() {
        ${stemsGate}.beforePlay()
        player.play()`],
    ['            player.playWhenReady = value', `            if (value) ${stemsGate}.beforePlay()
            player.playWhenReady = value`],
], stemsMarker);

const pitchMarker = '// Subsonic playback pitch';
patch(path.join(source, 'service/MusicService.kt'), [
    ['    fun soundEnhancementConfiguration(): Bundle', `    ${pitchMarker}
    fun playbackPitchStatus(key: String): Bundle = autoMix?.pitchStatus(key) ?: Bundle().apply {
        putBoolean("available", false)
        putInt("semitones", 0)
    }

    fun setPlaybackPitch(key: String, semitones: Int): Bundle =
        checkNotNull(autoMix).setPitch(key, semitones)

    fun soundEnhancementConfiguration(): Bundle`],
], pitchMarker);

patch(moduleSource, [
    ['    @ReactMethod\n    fun getSoundEnhancement(', `    ${pitchMarker}
    @ReactMethod
    fun getPlaybackPitch(key: String, callback: Promise) {
        scope.launch {
            if (verifyServiceBoundOrReject(callback)) return@launch
            callback.resolve(Arguments.fromBundle(musicService.playbackPitchStatus(key)))
        }
    }

    @ReactMethod
    fun setPlaybackPitch(key: String, semitones: Int, callback: Promise) {
        scope.launch {
            if (verifyServiceBoundOrReject(callback)) return@launch
            runCatching { musicService.setPlaybackPitch(key, semitones) }
                .onSuccess { callback.resolve(Arguments.fromBundle(it)) }
                .onFailure { callback.reject("playback_pitch", it) }
        }
    }

    @ReactMethod
    fun getSoundEnhancement(`],
], pitchMarker);

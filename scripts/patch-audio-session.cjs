// RNTP 4.1 / KotlinAudio 2.1 no exponen la sesión al puente. No se modifica la reproducción.
const fs = require('node:fs');
const base = 'node_modules/react-native-track-player/android/src/main/java/com/doublesymmetry/trackplayer/';
function insert(file, anchor, addition) {
    const source = fs.readFileSync(base + file, 'utf8');
    if (source.includes('fun getAudioSessionId(')) return;
    if (!source.includes(anchor)) throw new Error(`Revisar parche de sesión de audio: ${file} cambió`);
    fs.writeFileSync(base + file, source.replace(anchor, addition + anchor));
}
insert('service/MusicService.kt', '    @MainThread\n    fun getRate()', `    @MainThread
    fun getAudioSessionId(): Int {
        if (!::player.isInitialized) return 0
        return try {
            // Getter protegido en la dependencia compilada KotlinAudio v2.1.0.
            val getter = com.doublesymmetry.kotlinaudio.players.BaseAudioPlayer::class.java
                .getDeclaredMethod("getExoPlayer").apply { isAccessible = true }
            (getter.invoke(player) as com.google.android.exoplayer2.ExoPlayer).audioSessionId
        } catch (error: Exception) {
            android.util.Log.w("TrackPlayer", "No se pudo obtener la sesión de audio", error)
            0
        }
    }

`);
insert('module/MusicModule.kt', '    @ReactMethod\n    fun getRate(', `    @ReactMethod
    fun getAudioSessionId(callback: Promise) = scope.launch {
        if (verifyServiceBoundOrReject(callback)) return@launch
        callback.resolve(musicService.getAudioSessionId())
    }

`);

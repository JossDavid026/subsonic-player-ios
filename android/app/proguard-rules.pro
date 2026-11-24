# Add project specific ProGuard rules here.
# By default, the flags in this file are appended to flags specified
# in /usr/local/Cellar/android-sdk/24.3.3/tools/proguard/proguard-android.txt
# You can edit the include path and order by changing the proguardFiles
# directive in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# react-native-reanimated
-keep class com.swmansion.reanimated.** { *; }
-keep class com.facebook.react.turbomodule.** { *; }

# Add any project specific keep options here:
-keepclassmembers class com.doublesymmetry.kotlinaudio.players.BaseAudioPlayer {
    protected com.google.android.exoplayer2.ExoPlayer getExoPlayer();
}

# Kotlin entry points named by the AutoMix JNI ABI.
-keep class com.doublesymmetry.trackplayer.automix.RustAutoMix { *; }

# Playback sink access for KotlinAudio 2.1.0 / ExoPlayer 2.19.0.
-keepclassmembers class com.google.android.exoplayer2.audio.MediaCodecAudioRenderer {
    private com.google.android.exoplayer2.audio.AudioSink audioSink;
}
-keepclassmembers class com.google.android.exoplayer2.audio.DefaultAudioSink {
    private com.google.android.exoplayer2.audio.AudioProcessorChain audioProcessorChain;
}

# Match timestamped PCM to its media period on ExoPlayer's playback thread.
-keepclassmembers class com.google.android.exoplayer2.ExoPlayerImpl {
    private com.google.android.exoplayer2.ExoPlayerImplInternal internalPlayer;
}
-keepclassmembers class com.google.android.exoplayer2.ExoPlayerImplInternal {
    private com.google.android.exoplayer2.MediaPeriodQueue queue;
    private com.google.android.exoplayer2.PlaybackInfo playbackInfo;
}
-keepclassmembers class com.google.android.exoplayer2.PlaybackInfo {
    public com.google.android.exoplayer2.Timeline timeline;
}
-keepclassmembers class com.google.android.exoplayer2.MediaPeriodQueue {
    public com.google.android.exoplayer2.MediaPeriodHolder getPlayingPeriod();
}
-keepclassmembers class com.google.android.exoplayer2.MediaPeriodHolder {
    public com.google.android.exoplayer2.MediaPeriodInfo info;
    public long getRendererOffset();
    public com.google.android.exoplayer2.MediaPeriodHolder getNext();
}
-keepclassmembers class com.google.android.exoplayer2.MediaPeriodInfo {
    public com.google.android.exoplayer2.source.MediaSource$MediaPeriodId id;
}

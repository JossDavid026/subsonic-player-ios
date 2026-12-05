//! JNI bridge. A player handle is confined to a single Kotlin executor.

#[cfg(all(target_os = "android", feature = "offline"))]
mod jni_bridge;

#[cfg(target_os = "android")]
mod enhancement_jni;

#[cfg(target_os = "android")]
mod pitch_jni;

#[cfg(all(target_os = "android", feature = "mashup"))]
mod mashup_jni;

#[cfg(all(target_os = "android", target_pointer_width = "64", feature = "offline"))]
mod stems_jni;

#[cfg(all(
    target_os = "android",
    target_pointer_width = "64",
    feature = "whisper"
))]
mod whisper;

#[cfg(all(target_os = "android", feature = "mashup"))]
mod voice_evidence;

#[cfg(all(target_os = "android", feature = "mashup"))]
mod whisper_jni;

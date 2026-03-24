package com.subsonic.player.metadata

import android.media.MediaMetadataRetriever
import android.net.Uri
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableArray

class MusicMetadataModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
    override fun getName() = "MusicMetadataModule"

    /**
     * Extract metadata from a single audio file URI (content:// or file://).
     * Returns a map with: title, artist, album, albumArtist, duration, track, year, genre.
     */
    @ReactMethod
    fun getMetadata(uriString: String, promise: Promise) {
        try {
            val retriever = MediaMetadataRetriever()
            val context = reactApplicationContext
            val uri = Uri.parse(uriString)

            retriever.setDataSource(context, uri)

            val map = Arguments.createMap()
            map.putString("title", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE))
            map.putString("artist", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST))
            map.putString("album", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM))
            map.putString("albumArtist", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST))
            map.putString("year", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_YEAR))
            map.putString("genre", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_GENRE))
            map.putString("track", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER))

            val durationStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
            val durationMs = durationStr?.toLongOrNull() ?: 0L
            map.putDouble("durationMs", durationMs.toDouble())

            retriever.release()

            promise.resolve(map)
        } catch (e: Exception) {
            // Return a map with nulls instead of rejecting — so the scanner can continue
            val map = Arguments.createMap()
            map.putNull("title")
            map.putNull("artist")
            map.putNull("album")
            map.putNull("albumArtist")
            map.putNull("year")
            map.putNull("genre")
            map.putNull("track")
            map.putDouble("durationMs", 0.0)
            promise.resolve(map)
        }
    }

    /**
     * Batch extract metadata for multiple URIs at once.
     * Returns an array of metadata maps in the same order.
     * This is more efficient as it avoids repeated bridge round-trips.
     */
    @ReactMethod
    fun getMetadataBatch(uriArray: ReadableArray, promise: Promise) {
        try {
            val context = reactApplicationContext
            val results: WritableArray = Arguments.createArray()

            for (i in 0 until uriArray.size()) {
                val uriString = uriArray.getString(i)
                val map = Arguments.createMap()

                try {
                    val retriever = MediaMetadataRetriever()
                    val uri = Uri.parse(uriString)
                    retriever.setDataSource(context, uri)

                    map.putString("uri", uriString)
                    map.putString("title", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE))
                    map.putString("artist", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST))
                    map.putString("album", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM))
                    map.putString("albumArtist", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST))
                    map.putString("year", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_YEAR))
                    map.putString("genre", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_GENRE))
                    map.putString("track", retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER))

                    val durationStr = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                    val durationMs = durationStr?.toLongOrNull() ?: 0L
                    map.putDouble("durationMs", durationMs.toDouble())

                    retriever.release()
                } catch (e: Exception) {
                    // File could not be read — add fallback entry
                    map.putString("uri", uriString)
                    map.putNull("title")
                    map.putNull("artist")
                    map.putNull("album")
                    map.putNull("albumArtist")
                    map.putNull("year")
                    map.putNull("genre")
                    map.putNull("track")
                    map.putDouble("durationMs", 0.0)
                }

                results.pushMap(map)
            }

            promise.resolve(results)
        } catch (e: Exception) {
            promise.reject("METADATA_BATCH_ERROR", e.message, e)
        }
    }
}

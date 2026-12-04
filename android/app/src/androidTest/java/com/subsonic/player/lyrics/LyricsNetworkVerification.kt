package com.subsonic.player.lyrics

import android.content.Context
import android.os.SystemClock
import com.facebook.react.modules.network.OkHttpClientProvider
import com.subsonic.player.BuildConfig
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** Diagnóstico en vivo optativo; no se ejecuta en la suite normal de widgets. */
object LyricsNetworkVerification {
    private const val URL = "https://lrclib.net/api/get?track_name=11+Besos&artist_name=Morat&album_name=Balas+Perdidas&duration=119"

    fun verify(context: Context): String {
        var observedUserAgent = ""
        val client = OkHttpClientProvider.createClient(context).newBuilder()
            .callTimeout(6, TimeUnit.SECONDS)
            .addNetworkInterceptor { chain ->
                observedUserAgent = chain.request().header("User-Agent") ?: ""
                chain.proceed(chain.request())
            }.build()
        fun lookup(userAgent: String?): JSONObject {
            val request = Request.Builder().url(URL).header("Accept", "application/json")
            if (userAgent != null) request.header("User-Agent", userAgent)
            val started = SystemClock.elapsedRealtime()
            return client.newCall(request.build()).execute().use { response ->
                val record = if (response.isSuccessful) JSONObject(response.body?.string() ?: "{}") else JSONObject()
                JSONObject().apply {
                    put("status", response.code)
                    put("userAgent", observedUserAgent)
                    put("milliseconds", SystemClock.elapsedRealtime() - started)
                    put("retryAfter", response.header("Retry-After"))
                    put("title", record.optString("trackName"))
                    put("artist", record.optString("artistName"))
                    put("syncedLines", record.optString("syncedLyrics").lines().count { it.matches(Regex("^\\[\\d+:\\d+.*")) })
                }
            }
        }
        try {
            val generic = lookup(null)
            val identity = "SubsonicPlayer/${BuildConfig.VERSION_NAME} (+https://github.com/DavidGC026/subsonic-player)"
            val identified = lookup(identity)
            val report = JSONObject().put("generic", generic).put("identified", identified).toString()
            check(identified.getString("userAgent") == identity) { "Android no envió la identidad de la app: $report" }
            check(identified.getInt("status") == 200 && identified.getInt("syncedLines") > 0) { "LRCLIB no entregó letra sincronizada: $report" }
            return report
        } finally {
            client.connectionPool.evictAll()
            client.dispatcher.executorService.shutdown()
        }
    }
}

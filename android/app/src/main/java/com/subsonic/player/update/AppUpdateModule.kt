package com.subsonic.player.update

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.common.LifecycleState
import com.subsonic.player.BuildConfig
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

internal class AppUpdateModule(private val context: ReactApplicationContext) :
    ReactContextBaseJavaModule(context), LifecycleEventListener {

    private data class VerifiedApk(val sha256: String, val versionCode: Long, val file: File)
    private val activeDownload = AtomicReference<ApkDownload>()
    @Volatile private var verifiedApk: VerifiedApk? = null

    override fun getName() = "AppUpdateModule"

    override fun initialize() {
        super.initialize()
        context.addLifecycleEventListener(this)
    }

    override fun invalidate() {
        pauseDownload()
        context.removeLifecycleEventListener(this)
        super.invalidate()
    }

    override fun onHostResume() = Unit
    override fun onHostPause() = pauseDownload()
    override fun onHostDestroy() = pauseDownload()

    @ReactMethod
    fun getInstalledRelease(promise: Promise) {
        if (BuildConfig.DEBUG) {
            promise.resolve(null)
            return
        }
        try {
            val release = Arguments.createMap().apply {
                putString("applicationId", context.packageName)
                putDouble("versionCode", installedVersionCode().toDouble())
                putString("track", if (BuildConfig.TV_RELEASE) "tv" else "mobile")
                putInt("sdkVersion", Build.VERSION.SDK_INT)
                putArray("supportedAbis", Arguments.createArray().apply {
                    Build.SUPPORTED_ABIS.forEach { pushString(it) }
                })
            }
            promise.resolve(release)
        } catch (error: Exception) {
            promise.reject("E_UPDATE_PACKAGE", error)
        }
    }

    @ReactMethod
    fun downloadApk(url: String, sha256: String, size: Double, versionCode: Double, promise: Promise) {
        val downloadURL = url.toHttpUrlOrNull()
        if (BuildConfig.DEBUG || downloadURL == null || !ApkDownload.isSecure(downloadURL) ||
            !checksum.matches(sha256) || size !in 1.0..Int.MAX_VALUE.toDouble() || size != size.toLong().toDouble() ||
            versionCode !in 1.0..MAX_SAFE_INTEGER || versionCode != versionCode.toLong().toDouble()
        ) {
            promise.reject("E_UPDATE_METADATA", "Los datos del APK no son válidos.")
            return
        }
        if (!isForeground()) {
            promise.reject("E_UPDATE_PAUSED", "Abre Disaylix para descargar el APK.")
            return
        }
        val download = ApkDownload(downloadURL, sha256, size.toLong(), File(context.cacheDir, "app-updates"))
        if (!activeDownload.compareAndSet(null, download)) {
            promise.reject("E_UPDATE_BUSY", "Ya hay una descarga en curso.")
            return
        }
        verifiedApk = null
        // Catch a pause that arrived before the transfer was registered.
        if (!isForeground()) download.pause()
        worker.execute {
            val result = runCatching {
                val expectedCode = versionCode.toLong()
                if (expectedCode <= installedVersionCode()) throw IOException("La actualización ya está instalada.")
                val apk = download.download { verifyPackage(it, expectedCode) }
                download.checkActive()
                verifiedApk = VerifiedApk(sha256, expectedCode, apk)
            }
            activeDownload.compareAndSet(download, null)
            result.fold(
                onSuccess = { promise.resolve(null) },
                onFailure = { error ->
                    promise.reject(if (download.paused) "E_UPDATE_PAUSED" else "E_UPDATE_DOWNLOAD", error)
                },
            )
        }
    }

    @ReactMethod
    fun pauseDownload() {
        activeDownload.get()?.pause()
    }

    @ReactMethod
    fun openInstaller(sha256: String, promise: Promise) = onForeground(promise) { activity ->
        val apk = verifiedApk
        if (apk == null || apk.sha256 != sha256 || !apk.file.isFile || apk.versionCode <= installedVersionCode()) {
            throw IOException("Vuelve a verificar el APK antes de instalar.")
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            return@onForeground "permissionRequired"
        }
        launchSystemInstaller(activity, apk.file)
        "opened"
    }

    @ReactMethod
    fun openInstallSettings(promise: Promise) = onForeground(promise) { activity ->
        activity.startActivity(Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.fromParts("package", context.packageName, null),
        ))
        null
    }

    @Suppress("DEPRECATION")
    private fun launchSystemInstaller(activity: Activity, file: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.updates", file)
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        val installer = context.packageManager.queryIntentActivities(
            intent, PackageManager.MATCH_DEFAULT_ONLY or PackageManager.MATCH_SYSTEM_ONLY,
        ).firstOrNull { it.activityInfo?.exported == true }?.activityInfo
            ?: throw IOException("No se encontró el instalador de Android.")
        activity.startActivity(intent.setClassName(installer.packageName, installer.name))
    }

    private fun onForeground(promise: Promise, action: (Activity) -> String?) {
        val activity = context.currentActivity
        if (activity == null) {
            promise.reject("E_UPDATE_INACTIVE", "Abre Disaylix para continuar.")
            return
        }
        activity.runOnUiThread {
            try {
                if (!isForeground() || activity != context.currentActivity || activity.isFinishing || activity.isDestroyed) {
                    throw IOException("Abre Disaylix para continuar.")
                }
                promise.resolve(action(activity))
            } catch (error: Exception) {
                promise.reject("E_UPDATE_INSTALL", error)
            }
        }
    }

    private fun isForeground(): Boolean =
        context.lifecycleState == LifecycleState.RESUMED && context.currentActivity != null

    @Suppress("DEPRECATION")
    private fun installedVersionCode(): Long =
        PackageInfoCompat.getLongVersionCode(context.packageManager.getPackageInfo(context.packageName, 0))

    @Suppress("DEPRECATION")
    private fun verifyPackage(file: File, expectedCode: Long) {
        val info: PackageInfo = context.packageManager.getPackageArchiveInfo(file.path, PackageManager.GET_PERMISSIONS)
            ?: throw IOException("Android no pudo reconocer el APK.")
        val hasMobilePermission = info.requestedPermissions?.contains(Manifest.permission.FOREGROUND_SERVICE_DATA_SYNC) == true
        if (info.packageName != context.packageName || PackageInfoCompat.getLongVersionCode(info) != expectedCode ||
            hasMobilePermission == BuildConfig.TV_RELEASE
        ) {
            throw IOException("El APK no coincide con el paquete, variante o versión esperados.")
        }
    }

    companion object {
        private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0
        private val checksum = Regex("[a-f0-9]{64}")
        private val worker = Executors.newSingleThreadExecutor()
    }
}

class AppUpdateFileProvider : FileProvider()

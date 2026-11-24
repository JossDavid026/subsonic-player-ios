package com.subsonic.player

import android.app.Application
import android.content.res.Configuration
import android.content.pm.PackageManager
import android.app.UiModeManager
import android.content.Context

import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeApplicationEntryPoint.loadReactNative
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.facebook.react.ReactHost
import com.facebook.react.common.ReleaseLevel
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint
import com.facebook.react.defaults.DefaultReactNativeHost

import expo.modules.ApplicationLifecycleDispatcher
import expo.modules.ReactNativeHostWrapper

import com.subsonic.player.sleeptimer.SleepTimerPackage
import com.subsonic.player.alarm.AlarmPackage
import com.subsonic.player.widget.WidgetPackage
import com.subsonic.player.tv.TvPackage
import com.subsonic.player.metadata.MusicMetadataPackage
import com.subsonic.player.equalizer.EqualizerPackage
import com.subsonic.player.audiofx.AudioEffectsPackage
import com.subsonic.player.download.DownloadNotificationPackage
import com.subsonic.player.remote.RemotePlaybackPackage
import com.subsonic.player.stems.StemPackage

class MainApplication : Application(), ReactApplication {

  private fun isTvDevice(): Boolean {
    val pm = packageManager
    if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true
    val uiModeManager = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    return uiModeManager?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
  }

  override val reactNativeHost: ReactNativeHost = ReactNativeHostWrapper(
      this,
      object : DefaultReactNativeHost(this) {
        override fun getPackages(): List<ReactPackage> =
            PackageList(this).packages.apply {
              // Packages that cannot be autolinked yet can be added manually here, for example:
              // add(MyReactNativePackage())
              add(SleepTimerPackage())
              add(AlarmPackage())
              add(WidgetPackage())
              if (isTvDevice()) {
                add(TvPackage())
              }
              add(MusicMetadataPackage())
              add(EqualizerPackage())
              add(AudioEffectsPackage())
              add(DownloadNotificationPackage())
              add(RemotePlaybackPackage())
              add(StemPackage())
              if (!isTvDevice()) {
                // The mobile source set is absent from a TV release.
                try {
                  val mashup = Class.forName("com.subsonic.player.mashup.MashupPackage")
                  add(mashup.getDeclaredConstructor().newInstance() as ReactPackage)
                } catch (_: ClassNotFoundException) { }
              }
            }

          override fun getJSMainModuleName(): String = ".expo/.virtual-metro-entry"

          override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG

          override val isNewArchEnabled: Boolean = BuildConfig.IS_NEW_ARCHITECTURE_ENABLED
      }
  )

  override val reactHost: ReactHost
    get() = ReactNativeHostWrapper.createReactHost(applicationContext, reactNativeHost)

  override fun onCreate() {
    super.onCreate()
    DefaultNewArchitectureEntryPoint.releaseLevel = try {
      ReleaseLevel.valueOf(BuildConfig.REACT_NATIVE_RELEASE_LEVEL.uppercase())
    } catch (e: IllegalArgumentException) {
      ReleaseLevel.STABLE
    }
    loadReactNative(this)
    ApplicationLifecycleDispatcher.onApplicationCreate(this)
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    ApplicationLifecycleDispatcher.onConfigurationChanged(this, newConfig)
  }
}

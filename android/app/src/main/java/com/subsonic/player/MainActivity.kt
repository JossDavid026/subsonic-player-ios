package com.subsonic.player

import android.os.Build
import android.os.Bundle
import android.content.Intent
import android.view.WindowManager
import android.content.pm.PackageManager
import android.app.UiModeManager
import android.content.Context
import android.content.BroadcastReceiver
import android.content.IntentFilter
import android.content.res.Configuration
import androidx.core.content.ContextCompat
import com.subsonic.player.alarm.AlarmEvents
import com.subsonic.player.alarm.AlarmRepository
import com.subsonic.player.stems.PreparationService

import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

import expo.modules.ReactActivityDelegateWrapper

class MainActivity : ReactActivity() {
  private var alarmOverlayEnabled = false
  private var tvPlaybackActive = false

  private val alarmStateReceiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
          if (intent.getBooleanExtra("CLEAR_OVERLAY", false)) disableLockScreenOverlay()
          else syncAlarmOverlay()
      }
  }

  private fun syncAlarmOverlay() {
      if (AlarmRepository(this).active() != null) enableLockScreenOverlay()
      else disableLockScreenOverlay()
  }
  private fun isTvDevice(): Boolean {
    val pm = packageManager
    if (pm.hasSystemFeature(PackageManager.FEATURE_LEANBACK)) return true
    val uiModeManager = getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
    return uiModeManager?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    // Set the theme to AppTheme BEFORE onCreate to support
    // coloring the background, status bar, and navigation bar.
    // This is required for expo-splash-screen.
    setTheme(R.style.AppTheme);

    // If launched by our alarm, show over lockscreen without dismissing it
    if (AlarmRepository(this).active() != null) {
        enableLockScreenOverlay()
    } else {
        // Not an alarm — ensure lock screen flags are cleared (cleanup from previous alarm)
        disableLockScreenOverlay()
    }

    super.onCreate(null)
    ContextCompat.registerReceiver(this, alarmStateReceiver, IntentFilter(AlarmEvents.ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    syncAlarmOverlay()
    AlarmRepository(this).active()?.let { AlarmEvents.publish(this, it.getString("sessionId"), "opened") }
  }

  override fun onStart() {
      super.onStart()
      PreparationService.activityVisible = true
  }

  override fun onStop() {
      PreparationService.activityVisible = false
      super.onStop()
  }

  override fun onResume() {
      super.onResume()
      PreparationService.resume(this)
      syncAlarmOverlay()
  }

  override fun onDestroy() {
      unregisterReceiver(alarmStateReceiver)
      tvPlaybackActive = false
      disableLockScreenOverlay()
      super.onDestroy()
  }

  fun setTvPlaybackActive(playing: Boolean) {
      if (isDestroyed || tvPlaybackActive == playing) return
      tvPlaybackActive = playing
      updateKeepScreenOn()
  }

  private fun updateKeepScreenOn() {
      if (alarmOverlayEnabled || tvPlaybackActive) {
          window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      } else {
          window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      }
  }

  /**
   * Show the activity over the lock screen and turn on the screen.
   * Does NOT dismiss the keyguard — the user sees our alarm UI on top
   * of the lock screen and can interact with it (dismiss/snooze).
   */
  fun enableLockScreenOverlay() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
          setShowWhenLocked(true)
          setTurnScreenOn(true)
      } else {
          @Suppress("DEPRECATION")
          window.addFlags(
              WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
              WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
          )
      }
      alarmOverlayEnabled = true
      updateKeepScreenOn()
  }

  /**
   * Clear the lock screen overlay flags so the app goes back to normal behavior.
   * Called from AlarmModule when the user dismisses the alarm.
   */
  fun disableLockScreenOverlay() {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
          setShowWhenLocked(false)
          setTurnScreenOn(false)
      } else {
          @Suppress("DEPRECATION")
          window.clearFlags(
              WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or
              WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON
          )
      }
      alarmOverlayEnabled = false
      updateKeepScreenOn()
  }

  /**
   * Returns the name of the main component registered from JavaScript. This is used to schedule
   * rendering of the component.
   */
  override fun getMainComponentName(): String = "main"

  /**
   * Returns the instance of the [ReactActivityDelegate]. We use [DefaultReactActivityDelegate]
   * which allows you to enable New Architecture with a single boolean flags [fabricEnabled]
   */
  override fun createReactActivityDelegate(): ReactActivityDelegate {
    return ReactActivityDelegateWrapper(
          this,
          BuildConfig.IS_NEW_ARCHITECTURE_ENABLED,
          object : DefaultReactActivityDelegate(
              this,
              mainComponentName,
              fabricEnabled
          ){})
  }

  /**
    * Align the back button behavior with Android S
    * where moving root activities to background instead of finishing activities.
    * @see <a href="https://developer.android.com/reference/android/app/Activity#onBackPressed()">onBackPressed</a>
    */
  override fun invokeDefaultOnBackPressed() {
      if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.R) {
          if (!moveTaskToBack(false)) {
              // For non-root activities, use the default implementation to finish them.
              super.invokeDefaultOnBackPressed()
          }
          return
      }

      // Use the default back button implementation on Android S
      // because it's doing more than [Activity.moveTaskToBack] in fact.
      super.invokeDefaultOnBackPressed()
  }
  /**
   * Android TV focus support.
   *
   * Ensures that when the window gains focus (e.g., after app launch or
   * returning from another activity), the root DecorView is set up to
   * properly dispatch focus to descendant React Native views.
   *
   * On some Android TV devices, the underlying view hierarchy does not
   * automatically request focus for React Native's views, leaving the
   * D-pad navigation seemingly non-functional (no onFocus/onBlur callbacks
   * fire in JS). This override explicitly requests focus on the root
   * container to kick-start the native focus chain.
   */
  override fun onWindowFocusChanged(hasFocus: Boolean) {
      super.onWindowFocusChanged(hasFocus)
      if (hasFocus && isTvDevice()) {
          // Request focus on the root view so D-pad focus traversal
          // starts correctly in the React Native view hierarchy
          window.decorView.findViewById<android.view.View>(android.R.id.content)?.let { rootView ->
              if (!rootView.hasFocus()) {
                  rootView.requestFocus()
              }
          }
      }
  }
}

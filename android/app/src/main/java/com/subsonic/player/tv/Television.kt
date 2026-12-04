package com.subsonic.player.tv

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import com.subsonic.player.BuildConfig

internal fun Context.isTelevision(): Boolean = BuildConfig.TV_RELEASE ||
    packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
    getSystemService(UiModeManager::class.java)?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION

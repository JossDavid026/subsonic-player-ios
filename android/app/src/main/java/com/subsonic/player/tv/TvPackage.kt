package com.subsonic.player.tv

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class TvPackage : ReactPackage {
    // El emparejamiento ya no usa un servidor HTTP en la red local: lo resuelve
    // el flujo device code contra la API, así que este paquete sólo aporta UI.
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return emptyList()
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return listOf(TVFocusableViewManager())
    }
}

package com.subsonic.player.tv

import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.MapBuilder
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.RCTEventEmitter
import com.facebook.react.views.view.ReactViewGroup

/**
 * Native Android ViewGroupManager for TV-focusable elements.
 *
 * Standard React Native does NOT fire onFocus/onBlur on Pressable or View
 * when Android TV D-pad focus changes — those events only work in the
 * react-native-tvos fork. This native component solves that by:
 *
 * 1. Creating a focusable ReactViewGroup
 * 2. Registering an OnFocusChangeListener at the native level
 * 3. Dispatching focus change events to JS as direct events
 * 4. Handling D-pad center / Enter key as "select" (press) events
 *
 * The FOCUS_BLOCK_DESCENDANTS flag ensures the container itself receives
 * focus, not any of its children (which are React Native rendered content).
 */
class TVFocusableViewManager : ViewGroupManager<ReactViewGroup>() {

    override fun getName(): String = "TVFocusableView"

    override fun createViewInstance(context: ThemedReactContext): ReactViewGroup {
        val view = ReactViewGroup(context)
        view.isFocusable = true
        view.isFocusableInTouchMode = true
        view.isClickable = true
        // Block children from stealing focus — the whole card/button is the unit
        view.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS

        // ── Focus change → JS event ──
        view.onFocusChangeListener = View.OnFocusChangeListener { v, hasFocus ->
            val event = Arguments.createMap()
            event.putBoolean("isFocused", hasFocus)
            (context as ReactContext)
                .getJSModule(RCTEventEmitter::class.java)
                .receiveEvent(v.id, "topFocusChange", event)
        }

        view.setOnClickListener { selected ->
            if (selected.isFocusable) {
                context.getJSModule(RCTEventEmitter::class.java)
                    .receiveEvent(selected.id, "topTvSelect", Arguments.createMap())
            }
        }
        view.setOnKeyListener { selected, keyCode, event ->
            val isSelect = keyCode == KeyEvent.KEYCODE_DPAD_CENTER ||
                keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
            if (!isSelect || !selected.isFocusable) return@setOnKeyListener false
            if (event.action == KeyEvent.ACTION_UP && !event.isCanceled) selected.performClick()
            true
        }

        return view
    }

    // ── Props ──

    @ReactProp(name = "hasTVPreferredFocus")
    fun setHasTVPreferredFocus(view: ReactViewGroup, value: Boolean) {
        if (value) {
            view.post { if (view.isAttachedToWindow && view.isShown && view.isFocusable) view.requestFocus() }
        }
    }

    @ReactProp(name = "tvFocusable")
    fun setTvFocusable(view: ReactViewGroup, focusable: Boolean) {
        view.isFocusable = focusable
        view.isFocusableInTouchMode = focusable
        view.isClickable = focusable
    }

    @ReactProp(name = "nextFocusUp", defaultInt = View.NO_ID)
    fun setNextFocusUp(view: ReactViewGroup, id: Int) {
        view.nextFocusUpId = id
    }

    @ReactProp(name = "nextFocusDown", defaultInt = View.NO_ID)
    fun setNextFocusDown(view: ReactViewGroup, id: Int) {
        view.nextFocusDownId = id
    }

    @ReactProp(name = "nextFocusLeft", defaultInt = View.NO_ID)
    fun setNextFocusLeft(view: ReactViewGroup, id: Int) {
        view.nextFocusLeftId = id
    }

    @ReactProp(name = "nextFocusRight", defaultInt = View.NO_ID)
    fun setNextFocusRight(view: ReactViewGroup, id: Int) {
        view.nextFocusRightId = id
    }

    // ── Events dispatched to JS ──

    override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any>? {
        val builder = MapBuilder.builder<String, Any>()
            .put("topFocusChange", MapBuilder.of("registrationName", "onFocusChange"))
            .put("topTvSelect", MapBuilder.of("registrationName", "onTvSelect"))
        return builder.build().toMutableMap()
    }

    // Allow React Native to add child views (button content, icons, text, etc.)
    override fun needsCustomLayoutForChildren(): Boolean = false
}

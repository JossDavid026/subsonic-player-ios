/**
 * TVFocusable.tsx
 *
 * Focusable wrapper for Android TV using a NATIVE component.
 *
 * Standard React Native does NOT fire onFocus/onBlur on Pressable or View
 * when the D-pad moves focus around on Android TV. That only works in the
 * react-native-tvos fork. To solve this we use a custom native ViewGroup
 * ("TVFocusableView") registered from Kotlin that:
 *
 *   1. Sets isFocusable + isFocusableInTouchMode at the native level
 *   2. Listens via OnFocusChangeListener for D-pad focus changes
 *   3. Dispatches "onFocusChange" and "onTvSelect" events to JS
 *
 * Visual feedback on focus:
 *   - Thick bright border (primaryColor)
 *   - Animated 115% scale
 *   - Dark background overlay
 *   - Elevation / glow
 */

import React, { useState, useCallback, useRef, useEffect, memo } from 'react';
import {
    View,
    Animated,
    ViewStyle,
    requireNativeComponent,
    NativeSyntheticEvent,
    Platform,
} from 'react-native';

// ── Native component bridged from Kotlin (TVFocusableViewManager) ──
const NativeTVFocusableView = requireNativeComponent<any>('TVFocusableView');

interface TVFocusableProps {
    children: React.ReactNode;
    onPress?: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
    style?: ViewStyle | ViewStyle[] | any;
    primaryColor?: string;
    /** Scale factor when focused. Default 1.15 (115%). */
    focusScale?: number;
    borderRadius?: number;
    borderWidth?: number;
    hasTVPreferredFocus?: boolean;
    focusable?: boolean;
    nextFocusRight?: number;
    nextFocusLeft?: number;
    nextFocusUp?: number;
    nextFocusDown?: number;
    btnRef?: React.Ref<any>;
    /** Blend primaryColor into the background on focus. */
    solidHighlight?: boolean;
}

export const TVFocusable = memo(({
    children,
    onPress,
    onFocus,
    onBlur,
    style,
    primaryColor = '#B22222',
    focusScale = 1.15,
    borderRadius = 12,
    borderWidth = 4,
    hasTVPreferredFocus,
    focusable = true,
    nextFocusRight,
    nextFocusLeft,
    nextFocusUp,
    nextFocusDown,
    btnRef,
    solidHighlight = false,
}: TVFocusableProps) => {
    const [isFocused, setIsFocused] = useState(false);
    const scaleAnim = useRef(new Animated.Value(1)).current;

    useEffect(() => {
        Animated.spring(scaleAnim, {
            toValue: isFocused ? focusScale : 1,
            friction: 8,
            tension: 150,
            useNativeDriver: true,
        }).start();
    }, [isFocused, focusScale]);

    // ── Event from native OnFocusChangeListener ──
    const handleFocusChange = useCallback(
        (event: NativeSyntheticEvent<{ isFocused: boolean }>) => {
            const focused = event.nativeEvent.isFocused;
            setIsFocused(focused);
            if (focused) {
                onFocus?.();
            } else {
                onBlur?.();
            }
        },
        [onFocus, onBlur],
    );

    // ── Event from native D-pad center / Enter key ──
    const handleTvSelect = useCallback(() => {
        onPress?.();
    }, [onPress]);

    return (
        <Animated.View
            style={[
                {
                    transform: [{ scale: scaleAnim }],
                },
                isFocused && {
                    elevation: 24,
                    shadowColor: primaryColor,
                    shadowOffset: { width: 0, height: 0 },
                    shadowOpacity: 1,
                    shadowRadius: 16,
                    zIndex: 10,
                },
            ]}
        >
            <NativeTVFocusableView
                ref={btnRef}
                tvFocusable={focusable}
                hasTVPreferredFocus={hasTVPreferredFocus}
                nextFocusRight={nextFocusRight}
                nextFocusLeft={nextFocusLeft}
                nextFocusUp={nextFocusUp}
                nextFocusDown={nextFocusDown}
                onFocusChange={handleFocusChange}
                onTvSelect={handleTvSelect}
                style={[
                    style,
                    {
                        borderWidth,
                        borderRadius,
                        borderColor: isFocused ? primaryColor : 'transparent',
                    },
                    // Always darken / highlight on focus
                    isFocused && {
                        backgroundColor: solidHighlight
                            ? primaryColor + '55'
                            : 'rgba(0,0,0,0.25)',
                    },
                ]}
            >
                {/* Focus overlay */}
                {isFocused && (
                    <View
                        pointerEvents="none"
                        style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            right: 0,
                            bottom: 0,
                            borderRadius: borderRadius - borderWidth,
                            backgroundColor: solidHighlight
                                ? primaryColor + '40'
                                : 'rgba(255,255,255,0.08)',
                            zIndex: 1,
                        }}
                    />
                )}
                {children}
            </NativeTVFocusableView>
        </Animated.View>
    );
});

export default TVFocusable;

import React, { createContext, memo, useContext, useState } from 'react';
import { requireNativeComponent, StyleSheet, View, type NativeSyntheticEvent, type ViewProps } from 'react-native';

interface FocusDirections {
    nextFocusUp?: number;
    nextFocusDown?: number;
    nextFocusLeft?: number;
    nextFocusRight?: number;
}

interface NativeFocusProps extends ViewProps, FocusDirections {
    tvFocusable?: boolean;
    hasTVPreferredFocus?: boolean;
    onFocusChange?: (event: NativeSyntheticEvent<{ isFocused: boolean }>) => void;
    onTvSelect?: () => void;
}

const NativeTVFocusableView = requireNativeComponent<NativeFocusProps>('TVFocusableView');

export const TVFocusContext = createContext<{
    preferred?: string;
    remember: (key: string) => void;
}>({ remember: () => {} });

interface TVFocusableProps extends Pick<ViewProps, 'style'>, FocusDirections {
    children: React.ReactNode;
    onPress?: () => void;
    onFocus?: () => void;
    onBlur?: () => void;
    label?: string;
    selected?: boolean;
    focusKey?: string;
    primaryColor?: string;
    focusScale?: number;
    borderRadius?: number;
    borderWidth?: number;
    hasTVPreferredFocus?: boolean;
    focusable?: boolean;
    btnRef?: React.Ref<React.ElementRef<typeof NativeTVFocusableView>>;
    solidHighlight?: boolean;
}

export const TVFocusable = memo(function TVFocusable({
    children, onPress, onFocus, onBlur, style, label, selected, focusKey,
    primaryColor = '#FFD08A', focusScale = 1, borderRadius = 12, borderWidth = 3,
    hasTVPreferredFocus, focusable = true, btnRef, solidHighlight, ...directions
}: TVFocusableProps) {
    const [focused, setFocused] = useState(false);
    const focus = useContext(TVFocusContext);
    const preferred = hasTVPreferredFocus ?? (focusKey !== undefined && focusKey === focus.preferred);

    return (
        <View style={[{ borderRadius, overflow: 'hidden' },
            focused && { zIndex: 2, transform: [{ scale: focusScale }] }]}>
            <NativeTVFocusableView
                {...directions}
                ref={btnRef}
                tvFocusable={focusable}
                hasTVPreferredFocus={focusable && preferred}
                accessibilityRole={onPress ? 'button' : undefined}
                accessibilityLabel={label}
                accessibilityState={{ disabled: !focusable, selected }}
                onFocusChange={({ nativeEvent }) => {
                    setFocused(nativeEvent.isFocused);
                    if (nativeEvent.isFocused) {
                        if (focusKey !== undefined) focus.remember(focusKey);
                        onFocus?.();
                    } else {
                        onBlur?.();
                    }
                }}
                onTvSelect={onPress}
                style={[
                    style,
                    { borderWidth },
                    focused && solidHighlight && { backgroundColor: '#3B302A' },
                ]}
            >
                {children}
            </NativeTVFocusableView>
            {focused && <View pointerEvents="none" style={[StyleSheet.absoluteFillObject, {
                borderRadius, borderWidth, borderColor: primaryColor,
            }]} />}
        </View>
    );
});

export default TVFocusable;

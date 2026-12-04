import { getIdentityAssets } from '../utils/identityAssets';
import React, { useCallback, useRef, useState } from 'react';
import {
    View,
    StyleSheet,
    PanResponder,
    LayoutChangeEvent,
    ViewStyle,
    type StyleProp,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { Image } from 'expo-image';
import { useThemeStore } from '../store';

interface CustomSliderProps {
    style?: StyleProp<ViewStyle>;
    minimumValue?: number;
    maximumValue?: number;
    value?: number;
    onValueChange?: (value: number) => void;
    onSlidingStart?: (value: number) => void;
    onSlidingComplete?: (value: number) => void;
    minimumTrackTintColor?: string;
    maximumTrackTintColor?: string;
    thumbTintColor?: string;
}

export const CustomSlider: React.FC<CustomSliderProps> = ({
    style,
    minimumValue = 0,
    maximumValue = 1,
    value = 0,
    onValueChange,
    onSlidingStart,
    onSlidingComplete,
    minimumTrackTintColor = '#B22222',
    maximumTrackTintColor = '#404040',
    thumbTintColor = '#ffffff',
}) => {
    const widthRef = useRef(0);
    const { currentTheme } = useThemeStore();
    const useNyanCat = currentTheme.flags?.useNyanCatSlider ?? false;
    const identityAssets = getIdentityAssets(currentTheme.flags?.assetPack);

    // Track dragging state internally to prevent store updates from overwriting drag position
    const [isDragging, setIsDragging] = useState(false);
    const [dragValue, setDragValue] = useState(0);

    // Use refs for all values that the PanResponder needs so it always has fresh data
    const valueRef = useRef(value);
    valueRef.current = value;

    const minRef = useRef(minimumValue);
    minRef.current = minimumValue;

    const maxRef = useRef(maximumValue);
    maxRef.current = maximumValue;

    const onValueChangeRef = useRef(onValueChange);
    onValueChangeRef.current = onValueChange;

    const onSlidingStartRef = useRef(onSlidingStart);
    onSlidingStartRef.current = onSlidingStart;

    const onSlidingCompleteRef = useRef(onSlidingComplete);
    onSlidingCompleteRef.current = onSlidingComplete;

    // Store the value at the moment the drag started (grant) so relative dragging
    // is always computed from a stable anchor, not from a continuously-updating prop.
    const dragStartValueRef = useRef(0);

    const clamp = (val: number, min: number, max: number) =>
        Math.min(Math.max(val, min), max);

    const panResponder = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: () => true,
            onPanResponderGrant: (evt) => {
                const currentValue = valueRef.current;
                const min = minRef.current;
                const max = maxRef.current;
                const range = max - min;
                const w = widthRef.current;

                // Calculate where the thumb currently is, versus where the user tapped
                const offsetX = evt.nativeEvent.locationX;
                const currentOffset = range > 0 ? w * ((currentValue - min) / range) : 0;

                let startValue = currentValue;

                // If tapped far from the thumb, jump to that position
                if (Math.abs(offsetX - currentOffset) > 20 && w > 0) {
                    const ratio = clamp(offsetX / w, 0, 1);
                    startValue = min + ratio * range;
                }

                dragStartValueRef.current = startValue;
                setDragValue(startValue);
                setIsDragging(true);

                onSlidingStartRef.current?.(startValue);
                onValueChangeRef.current?.(startValue);
            },
            onPanResponderMove: (_evt, gestureState) => {
                const min = minRef.current;
                const max = maxRef.current;
                const range = max - min;
                const w = widthRef.current;

                if (w === 0 || range === 0) return;

                const valueDelta = (gestureState.dx / w) * range;
                const newValue = clamp(dragStartValueRef.current + valueDelta, min, max);

                setDragValue(newValue);
                onValueChangeRef.current?.(newValue);
            },
            onPanResponderRelease: (_evt, gestureState) => {
                const min = minRef.current;
                const max = maxRef.current;
                const range = max - min;
                const w = widthRef.current;

                const valueDelta = w > 0 && range > 0 ? (gestureState.dx / w) * range : 0;
                const newValue = clamp(dragStartValueRef.current + valueDelta, min, max);

                setIsDragging(false);
                onSlidingCompleteRef.current?.(newValue);
            },
            onPanResponderTerminate: () => {
                // If the gesture is interrupted (e.g. by the OS), restore non-dragging state
                setIsDragging(false);
            },
        })
    ).current;

    const handleLayout = useCallback((event: LayoutChangeEvent) => {
        widthRef.current = event.nativeEvent.layout.width;
    }, []);

    // When dragging, use the internal drag value instead of the prop value
    // This prevents the store's position updates from fighting with the user's drag
    const displayValue = isDragging ? dragValue : value;

    const range = maximumValue - minimumValue;
    const progress = range > 0 ? clamp((displayValue - minimumValue) / range, 0, 1) : 0;

    return (
        <View
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="Posición de reproducción"
            accessibilityValue={{ min: minimumValue, max: maximumValue, now: displayValue,
                text: `${Math.floor(displayValue / 1000)} de ${Math.floor(maximumValue / 1000)} segundos` }}
            accessibilityActions={[{ name: 'increment', label: 'Avanzar 10 segundos' }, { name: 'decrement', label: 'Retroceder 10 segundos' }]}
            onAccessibilityAction={({ nativeEvent }) => {
                const delta = nativeEvent.actionName === 'increment' ? 10000 : nativeEvent.actionName === 'decrement' ? -10000 : 0;
                if (!delta) return;
                const nextValue = clamp(valueRef.current + delta, minimumValue, maximumValue);
                onValueChangeRef.current?.(nextValue);
                onSlidingCompleteRef.current?.(nextValue);
            }}
            style={[styles.container, style]}
            onLayout={handleLayout}
            {...panResponder.panHandlers}
        >
            <View style={styles.trackContainer} pointerEvents="none">
                <View
                    style={[
                        styles.track,
                        { backgroundColor: maximumTrackTintColor },
                    ]}
                >
                    {useNyanCat ? (
                        <LinearGradient
                            colors={['#ff0000', '#ff7f00', '#ffff00', '#00ff00', '#0000ff', '#4b0082', '#9400d3']}
                            start={{ x: 0, y: 0.5 }}
                            end={{ x: 1, y: 0.5 }}
                            style={[
                                styles.filledTrack,
                                { width: `${progress * 100}%` },
                            ]}
                        />
                    ) : (
                        <View
                            style={[
                                styles.filledTrack,
                                {
                                    backgroundColor: minimumTrackTintColor,
                                    width: `${progress * 100}%`,
                                },
                            ]}
                        />
                    )}
                </View>
                {useNyanCat ? (
                    <View
                        style={[
                            styles.nyanThumbContainer,
                            { left: `${progress * 100}%` },
                        ]}
                    >
                        <Image
                            source={require('../../assets/nyan-cat.gif')}
                            style={styles.nyanThumb}
                            contentFit="contain"
                        />
                    </View>
                ) : identityAssets ? (
                    <Image accessible={false} source={identityAssets.thumb} style={[styles.identityThumb, { left: `${progress * 100}%` }]} contentFit="contain" />
                ) : (
                    <View
                        style={[
                            styles.thumb,
                            {
                                backgroundColor: thumbTintColor,
                                left: `${progress * 100}%`,
                            },
                        ]}
                    />
                )}
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        height: 40,
        justifyContent: 'center',
    },
    trackContainer: {
        height: 40,
        justifyContent: 'center',
        position: 'relative',
    },
    track: {
        height: 4,
        borderRadius: 2,
        overflow: 'hidden',
    },
    filledTrack: {
        height: '100%',
        borderRadius: 2,
    },
    identityThumb: {
        position: 'absolute',
        width: 24,
        height: 24,
        marginLeft: -12,
        top: 8,
    },
    thumb: {
        position: 'absolute',
        width: 16,
        height: 16,
        borderRadius: 8,
        marginLeft: -8,
        top: 12,
        elevation: 3,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.3,
        shadowRadius: 2,
    },
    nyanThumbContainer: {
        position: 'absolute',
        width: 48,
        height: 32,
        marginLeft: -24,
        top: 4,
        justifyContent: 'center',
        alignItems: 'center',
        zIndex: 10,
    },
    nyanThumb: {
        width: '100%',
        height: '100%',
    },
});

export default CustomSlider;

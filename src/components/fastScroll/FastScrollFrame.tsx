import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Platform, StyleSheet, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { SafeAreaListener } from 'react-native-safe-area-context';
import { useThemeStore } from '../../store/themeStore';
import { EDGE_INSET, fraction, HANDLE_HEIGHT, handleTravel, isLongList } from './geometry';

interface ScrollEvents {
  onOffset: (offset: number) => void;
  onContentSizeChange: (width: number, height: number) => void;
}
interface Props {
  children: (events: ScrollEvents) => React.ReactNode;
  scrollTo: (offset: number) => void;
  disabled?: boolean;
}

export function FastScrollFrame({ children, scrollTo, disabled = false }: Props) {
  const colors = useThemeStore(state => state.currentTheme.colors);
  const geometry = useRef({ viewport: 0, content: 0, offset: 0, obscured: 0 });
  const scroll = useRef(scrollTo);
  scroll.current = scrollTo;
  const drag = useRef<{ initial: number; progress: number } | null>(null);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const position = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const [long, setLong] = useState(false);
  const [visible, setVisible] = useState(false);
  const [edge, setEdge] = useState({ top: EDGE_INSET, right: 0 });
  const enabled = long && !disabled && !Platform.isTV;

  const reveal = useCallback(() => {
    clearTimeout(timer.current);
    opacity.setValue(1);
    setVisible(true);
    if (drag.current || focused.current) return;
    timer.current = setTimeout(() => {
      Animated.timing(opacity, { toValue: 0, duration: 180, useNativeDriver: true }).start(({ finished }) => {
        if (finished) setVisible(false);
      });
    }, 1400);
  }, [opacity]);

  useEffect(() => {
    if (enabled) reveal();
    else setVisible(false);
    return () => {
      drag.current = null;
      focused.current = false;
      clearTimeout(timer.current);
      opacity.stopAnimation();
    };
  }, [enabled, opacity, reveal]);

  const updatePosition = useCallback(() => {
    const { offset, content, viewport, obscured } = geometry.current;
    position.setValue(fraction(offset, content - viewport) * handleTravel(viewport, obscured));
  }, [position]);
  const measure = () => {
    const { content, viewport } = geometry.current;
    setLong(isLongList(content, viewport));
    updatePosition();
  };
  const seek = useCallback((progress: number) => {
    const { content, viewport } = geometry.current;
    const offset = fraction(progress, 1) * Math.max(0, content - viewport);
    geometry.current.offset = offset;
    updatePosition();
    scroll.current(offset);
  }, [updatePosition]);

  const moveHandle = useCallback((distance: number) => {
    const start = drag.current;
    const travel = handleTravel(geometry.current.viewport, geometry.current.obscured);
    if (!start || travel <= 0) return;
    start.progress = fraction(start.initial + distance / travel, 1);
    seek(start.progress);
  }, [seek]);

  const pan = useMemo(() => Gesture.Pan().runOnJS(true).minDistance(0)
    .enabled(enabled && visible).shouldCancelWhenOutside(false)
    .onStart(() => {
      const { offset, content, viewport } = geometry.current;
      const progress = fraction(offset, content - viewport);
      drag.current = { initial: progress, progress };
      scroll.current(offset);
      reveal();
    })
    .onUpdate(event => moveHandle(event.translationY))
    .onEnd((event, success) => { if (success) moveHandle(event.translationY); })
    .onFinalize(() => { drag.current = null; reveal(); }),
  [enabled, visible, moveHandle, reveal]);

  return <SafeAreaListener style={styles.frame} onChange={({ insets }) => {
    geometry.current.obscured = insets.top + insets.bottom;
    setEdge({ top: EDGE_INSET + insets.top, right: insets.right });
    updatePosition();
  }} onLayout={event => {
    geometry.current.viewport = event.nativeEvent.layout.height;
    measure();
  }}>
    {children({
      onContentSizeChange: (_, height) => {
        geometry.current.content = height;
        measure();
        if (drag.current) seek(drag.current.progress);
      },
      onOffset: offset => {
        if (drag.current || Math.abs(offset - geometry.current.offset) < 0.5) return;
        geometry.current.offset = offset;
        updatePosition();
        if (enabled) reveal();
      },
    })}
    {enabled && <GestureDetector gesture={pan}><Animated.View
      testID="fast-scroll-handle"
      style={[styles.handle, edge, { opacity, transform: [{ translateY: position }] }]}
      pointerEvents={visible ? 'auto' : 'none'}
      accessible accessibilityRole="adjustable" accessibilityLabel="Desplazamiento rápido"
      accessibilityActions={[{ name: 'increment', label: 'Bajar una página' }, { name: 'decrement', label: 'Subir una página' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        const { content, viewport, offset } = geometry.current;
        seek(fraction(offset + (nativeEvent.actionName === 'increment' ? viewport : -viewport), content - viewport));
        reveal();
      }}
      onFocus={() => { focused.current = true; reveal(); }}
      onBlur={() => { focused.current = false; reveal(); }}>
      <View pointerEvents="none" style={[styles.thumb, { backgroundColor: colors.textSecondary, borderColor: colors.surface }]} />
    </Animated.View></GestureDetector>}
  </SafeAreaListener>;
}

const styles = StyleSheet.create({
  frame: { flex: 1, minHeight: 0 },
  handle: { position: 'absolute', width: 24, height: HANDLE_HEIGHT, justifyContent: 'center', alignItems: 'flex-end', paddingRight: 3 },
  thumb: { width: 5, height: 38, borderRadius: 3, borderWidth: StyleSheet.hairlineWidth },
});

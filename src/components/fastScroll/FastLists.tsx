import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { FlatList, type FlatListProps, type LayoutChangeEvent, ScrollView, type ScrollViewProps, StyleSheet, useWindowDimensions, View } from 'react-native';
import type { CellRendererProps } from '@react-native/virtualized-lists';
import type { FlatList as GestureList } from 'react-native-gesture-handler';
import DraggableFlatList, { type DraggableFlatListProps, type RenderItemParams } from 'react-native-draggable-flatlist';
import { FastScrollFrame } from './FastScrollFrame';
import { RowGeometry } from './geometry';

type MeasureRow = (index: number, height: number) => void;
const Measurement = createContext<MeasureRow>(() => {});

function MeasuredCell({ index, children, style, onFocusCapture, onLayout }: CellRendererProps<unknown>) {
  const measure = useContext(Measurement);
  return <View {...{ style, onFocusCapture }} onLayout={event => {
    onLayout?.(event);
    measure(index, event.nativeEvent.layout.height);
  }}>{children}</View>;
}

function useRowLayout<T>({ numColumns, ListHeaderComponent: Header, contentContainerStyle }: Pick<FlatListProps<T>, 'numColumns' | 'ListHeaderComponent' | 'contentContainerStyle'>) {
  const { width, fontScale } = useWindowDimensions();
  const padding = StyleSheet.flatten(contentContainerStyle);
  const top = padding?.paddingTop ?? padding?.paddingVertical ?? padding?.padding ?? 0;
  const model = useMemo(() => new RowGeometry(), [numColumns, width, fontScale]);
  const [, refresh] = useReducer(value => value + 1, 0);
  const frame = useRef<number | null>(null);
  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => { frame.current = null; refresh(); });
  }, []);
  useEffect(() => () => { if (frame.current !== null) cancelAnimationFrame(frame.current); }, []);
  const measure = useCallback<MeasureRow>((index, height) => {
    if (model.measure(index, height)) schedule();
  }, [model, schedule]);
  const onHeaderLayout = (event: LayoutChangeEvent) => {
    const height = event.nativeEvent.layout.height;
    if (model.header !== height) { model.header = height; schedule(); }
  };
  const header = Header ? <View onLayout={onHeaderLayout}>{React.isValidElement(Header) ? Header : React.createElement(Header as React.ComponentType)}</View> : null;
  const getItemLayout = useCallback((items: unknown, index: number) => {
    const layout = model.getItemLayout(items, index);
    return { ...layout, offset: layout.offset + (typeof top === 'number' ? top : 0) };
  }, [model, top]);
  return { measure, header, getItemLayout };
}

export function FastFlatList<T>(props: FlatListProps<T>) {
  const ref = useRef<FlatList<T>>(null);
  const layout = useRowLayout(props);
  return <Measurement.Provider value={layout.measure}>
    <FastScrollFrame scrollTo={offset => ref.current?.scrollToOffset({ offset, animated: false })}>
      {events => <FlatList {...props} ref={ref} CellRendererComponent={MeasuredCell}
        ListHeaderComponent={layout.header} getItemLayout={layout.getItemLayout}
        showsVerticalScrollIndicator={false} scrollEventThrottle={16}
        onContentSizeChange={events.onContentSizeChange}
        onScroll={event => events.onOffset(event.nativeEvent.contentOffset.y)} />}
    </FastScrollFrame>
  </Measurement.Provider>;
}

export function FastDraggableList<T>(props: DraggableFlatListProps<T> & { disableFastScroll?: boolean }) {
  const { disableFastScroll, renderItem, onDragBegin, onDragEnd, ...list } = props;
  const ref = useRef<GestureList<T>>(null);
  const [sorting, setSorting] = useState(false);
  const layout = useRowLayout(list);
  const renderRow = useCallback((info: RenderItemParams<T>) =>
    <View onLayout={event => {
      const index = info.getIndex();
      if (index !== undefined) layout.measure(index, event.nativeEvent.layout.height);
    }}>{renderItem(info)}</View>, [renderItem, layout.measure]);
  return <FastScrollFrame disabled={sorting || disableFastScroll} scrollTo={offset => ref.current?.scrollToOffset({ offset, animated: false })}>
    {events => <DraggableFlatList {...list} ref={ref} renderItem={renderRow}
      ListHeaderComponent={layout.header} getItemLayout={layout.getItemLayout}
      containerStyle={[styles.fill, list.containerStyle]} showsVerticalScrollIndicator={false}
      onContentSizeChange={events.onContentSizeChange} onScrollOffsetChange={events.onOffset}
      onDragBegin={index => { setSorting(true); onDragBegin?.(index); }}
      onDragEnd={result => { setSorting(false); onDragEnd?.(result); }} />}
  </FastScrollFrame>;
}

export function FastScrollView(props: ScrollViewProps) {
  const ref = useRef<ScrollView>(null);
  return <FastScrollFrame scrollTo={offset => ref.current?.scrollTo({ y: offset, animated: false })}>
    {events => <ScrollView {...props} ref={ref} showsVerticalScrollIndicator={false} scrollEventThrottle={16}
      onContentSizeChange={events.onContentSizeChange}
      onScroll={event => events.onOffset(event.nativeEvent.contentOffset.y)} />}
  </FastScrollFrame>;
}

const styles = StyleSheet.create({ fill: { flex: 1 } });

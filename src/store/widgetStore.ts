import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import { isWidgetStyle, type WidgetStyle } from '../widgets/designs';

const { WidgetModule } = NativeModules;

export type { WidgetStyle } from '../widgets/designs';

interface WidgetState {
    widgetStyle: WidgetStyle;
    setWidgetStyle: (style: WidgetStyle) => void;
}

export const useWidgetStore = create<WidgetState>()(
    persist(
        (set) => ({
            widgetStyle: 'style_a',
            setWidgetStyle: (style) => {
                if (!isWidgetStyle(style)) return;
                set({ widgetStyle: style });
                // Repinta ya: si no, el estilo elegido no se ve hasta el
                // siguiente cambio de pista o de estado de reproducción.
                if (Platform.OS === 'android') {
                    WidgetModule?.setStyle?.(style);
                }
            },
        }),
        {
            name: 'subsonic-widget-style',
            storage: createJSONStorage(() => AsyncStorage),
            merge: (persisted, current) => {
                const saved = persisted as Partial<WidgetState> | undefined;
                return { ...current, widgetStyle: isWidgetStyle(saved?.widgetStyle) ? saved.widgetStyle : current.widgetStyle };
            },
        }
    )
);

export default useWidgetStore;

import React, { useState, useCallback, memo, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, Switch, findNodeHandle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useLibraryStore, useThemeStore, useConfigStore, usePlayerStore } from '../../store';
import { TVFocusable, TVSidebar } from '../../components';

const FocusableThemeItem = memo(({ theme, onPress, isSelected, colors }: any) => (
    <TVFocusable
        onPress={onPress}
        primaryColor={colors.primary}
        borderRadius={12}
        borderWidth={4}
        solidHighlight
        style={[styles.themeItem, { backgroundColor: colors.surface }]}
    >
        <View style={styles.themeInfo}>
            <View style={[styles.colorPreview, { backgroundColor: theme.colors.primary }]} />
            <Text style={[styles.themeItemName, { color: colors.text }]}>{theme.name}</Text>
        </View>
        {isSelected && <Ionicons name="checkmark-circle" size={28} color={colors.primary} />}
    </TVFocusable>
));

export const TVSettingsScreen = ({ navigation }: any) => {
    const { currentTheme, installedThemes, setTheme } = useThemeStore();
    const { player } = usePlayerStore();
    const colors = currentTheme.colors;

    const homeButtonRef = useRef<any>(null);
    const firstThemeRef = useRef<any>(null);
    const [homeNodeHandle, setHomeNodeHandle] = useState<number | undefined>(undefined);
    const [firstThemeNodeHandle, setFirstThemeNodeHandle] = useState<number | undefined>(undefined);

    React.useEffect(() => {
        const timer = setTimeout(() => {
            if (homeButtonRef.current) setHomeNodeHandle(findNodeHandle(homeButtonRef.current) ?? undefined);
            if (firstThemeRef.current) setFirstThemeNodeHandle(findNodeHandle(firstThemeRef.current) ?? undefined);
        }, 400);
        return () => clearTimeout(timer);
    }, []);

    return (
        <View style={styles.container}>
            <TVSidebar homeButtonRef={homeButtonRef} firstContentNodeHandle={firstThemeNodeHandle} />

            <View style={styles.mainContent}>
                <Text style={[styles.title, { color: colors.text }]}>Temas de la aplicación</Text>
                <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                    Selecciona un tema para cambiar la apariencia de la interfaz.
                </Text>

                <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
                    <View style={styles.themeList}>
                        {installedThemes.map((theme, idx) => (
                            <TVFocusable
                                key={theme.id}
                                btnRef={idx === 0 ? firstThemeRef : undefined}
                                onPress={() => setTheme(theme.id)}
                                primaryColor={colors.primary}
                                focusScale={1.05}
                                borderRadius={12}
                                borderWidth={3}
                                solidHighlight
                                nextFocusLeft={homeNodeHandle}
                                style={[styles.themeItem, { backgroundColor: colors.surface }]}
                            >
                                <View style={styles.themeInfo}>
                                    <View style={[styles.colorPreview, { backgroundColor: theme.colors.primary }]} />
                                    <Text style={[styles.themeItemName, { color: colors.text }]}>{theme.name}</Text>
                                </View>
                                {currentTheme.id === theme.id && (
                                    <Ionicons name="checkmark-circle" size={28} color={colors.primary} />
                                )}
                            </TVFocusable>
                        ))}
                    </View>
                    <View style={{ height: 100 }} />
                </ScrollView>
            </View>
        </View>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        flexDirection: 'row',
        padding: 27,
        overflow: 'hidden',
    },
    mainContent: {
        flex: 1,
        padding: 30,
        paddingLeft: 40,
    },
    card: {
        backgroundColor: '#00000055',
        borderRadius: 16,
        padding: 20,
        marginBottom: 24,
    },
    cardTitle: {
        fontSize: 20,
        fontWeight: '700',
        marginBottom: 12,
    },
    rowBetween: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
    },
    rowTitle: {
        fontSize: 16,
        fontWeight: '600',
    },
    rowSubtitle: {
        fontSize: 14,
        marginTop: 4,
    },
    title: {
        fontSize: 32,
        fontWeight: 'bold',
        marginBottom: 10,
    },
    subtitle: {
        fontSize: 14,
        marginBottom: 20,
    },
    themeList: {
        marginTop: 10,
        gap: 10,
    },
    themeItem: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 12,
        borderWidth: 2,
        borderColor: 'transparent',
    },
    themeInfo: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    colorPreview: {
        width: 20,
        height: 20,
        borderRadius: 10,
        marginRight: 12,
    },
    themeItemName: {
        fontSize: 16,
        fontWeight: '600',
    },
});

export default TVSettingsScreen;

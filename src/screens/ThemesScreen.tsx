import React, { useState } from 'react';
import {
    View,
    Text,
    StyleSheet,
    TouchableOpacity,
    FlatList,
    TextInput,
    Alert,
    KeyboardAvoidingView,
    Platform,
    ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useThemeStore, Theme, defaultTheme, useWidgetStore, WidgetStyle } from '../store';
import { ScreenHeader } from '../components/ScreenHeader';
import { ThemePreview } from '../components/ThemePreview';
import { getThemeChrome } from '../theme/chrome';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

interface ThemesScreenProps {
    navigation?: any;
}

export const ThemesScreen: React.FC<ThemesScreenProps> = ({ navigation }) => {
    const { currentTheme, installedThemes, setTheme, installTheme, deleteTheme } = useThemeStore();
    const { widgetStyle, setWidgetStyle } = useWidgetStore();
    const [themeUrl, setThemeUrl] = useState('');
    const [isDownloading, setIsDownloading] = useState(false);
    const chrome = getThemeChrome(currentTheme);
    const insets = useSafeAreaInsets();
    const [urlFocused, setUrlFocused] = useState(false);

    const renderWidgetOption = (
        label: string,
        value: WidgetStyle,
        selected: WidgetStyle,
        onSelect: (style: WidgetStyle) => void,
        colors: Theme['colors'],
    ) => {
        const isActive = value === selected;
        return (
            <TouchableOpacity
                style={[
                    styles.widgetCard,
                    {
                        backgroundColor: colors.surface,
                        borderColor: isActive ? colors.primary : chrome.border,
                    },
                ]}
                onPress={() => onSelect(value)}
                activeOpacity={0.9}
                accessibilityRole="radio"
                accessibilityLabel={`Widget, estilo ${label}`}
                accessibilityState={{ checked: isActive }}
                aria-checked={isActive}
            >
                <View style={[styles.widgetPreview, { backgroundColor: colors.background }]}>
                    <View style={[styles.widgetPreviewBar, { backgroundColor: colors.primary }]} />
                    <View style={[styles.widgetPreviewText, { backgroundColor: colors.text }]} />
                    <View style={[styles.widgetPreviewText, { backgroundColor: colors.textSecondary, width: '60%' }]} />
                </View>
                <View style={styles.widgetLabelRow}>
                    <Text style={[styles.widgetLabel, { color: colors.text }]}>Estilo {label}</Text>
                    {isActive && <Ionicons name="checkmark-circle" size={20} color={colors.primary} />}
                </View>
            </TouchableOpacity>
        );
    };

    const handleDownloadTheme = async () => {
        if (!themeUrl.trim()) return;

        setIsDownloading(true);
        try {
            const response = await fetch(themeUrl.trim());
            const themeData = await response.json();

            // Basic validation
            if (!themeData.id || !themeData.name || !themeData.colors) {
                throw new Error('El formato del tema no es válido.');
            }

            installTheme(themeData as Theme);
            setThemeUrl('');
            Alert.alert('Éxito', 'Tema descargado e instalado correctamente.');
        } catch (error) {
            console.error('Error downloading theme:', error);
            Alert.alert('Error', 'No se pudo descargar el tema. Verifica la URL y el formato.');
        } finally {
            setIsDownloading(false);
        }
    };

    const handleDeleteTheme = (themeId: string) => {
        Alert.alert(
            'Eliminar Tema',
            '¿Estás seguro de que quieres eliminar este tema?',
            [
                { text: 'Cancelar', style: 'cancel' },
                {
                    text: 'Eliminar',
                    style: 'destructive',
                    onPress: () => deleteTheme(themeId)
                },
            ]
        );
    };

    const renderThemeItem = ({ item }: { item: Theme }) => {
        const isSelected = item.id === currentTheme.id;
        const isDefault = item.id === defaultTheme.id;

        return (
            <View
                style={[
                    styles.themeItem,
                    { backgroundColor: currentTheme.colors.surface, borderColor: isSelected ? currentTheme.colors.primary : chrome.border },
                ]}
            >
                <TouchableOpacity
                    style={styles.themeInfo}
                    onPress={() => setTheme(item.id)}
                    activeOpacity={0.7}
                    accessibilityRole="radio"
                    accessibilityLabel={item.name}
                    accessibilityState={{ checked: isSelected }}
                    aria-checked={isSelected}
                >
                    <ThemePreview theme={item} />
                    <View style={styles.themeCopy}>
                        <Text style={[styles.themeName, { color: currentTheme.colors.text }]}>{item.name}</Text>
                        <Text style={[styles.themeDescription, { color: currentTheme.colors.textSecondary }]}>
                            {isSelected ? 'En uso' : item.flags?.animatedBackground ? 'Fondo animado' : item.flags?.useBackgroundImage ? 'Fondo ilustrado' : 'Color sólido'}
                        </Text>
                    </View>
                    {isSelected && (
                        <View style={[styles.selectionMark, { backgroundColor: currentTheme.colors.primary }]}>
                            <Ionicons name="checkmark" size={16} color={chrome.onPrimary} />
                        </View>
                    )}
                </TouchableOpacity>

                <View style={styles.themeActions}>
                    {!isDefault && !isSelected && (
                        <TouchableOpacity onPress={() => handleDeleteTheme(item.id)} style={styles.deleteButton} accessibilityRole="button" accessibilityLabel={`Eliminar tema ${item.name}`}>
                            <Ionicons name="trash-outline" size={20} color={currentTheme.colors.textSecondary} />
                        </TouchableOpacity>
                    )}
                </View>
            </View>
        );
    };

    return (
        <KeyboardAvoidingView
            style={[styles.container, { backgroundColor: currentTheme.colors.background, paddingLeft: insets.left, paddingRight: insets.right }]}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
            <ScreenHeader title="Temas" subtitle="Elige cómo se ve tu música." onBack={() => navigation?.goBack()} />

            <FlatList
                data={installedThemes}
                keyExtractor={(item, index) => `${item.id}-${index}`}
                renderItem={renderThemeItem}
                contentContainerStyle={[styles.listContent, { paddingBottom: Math.max(insets.bottom, 24) }]}
                showsVerticalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                ListHeaderComponent={
                    <>
                        <View style={styles.sectionHeading}>
                            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Tus diseños</Text>
                            <Text style={[styles.themeCount, { color: currentTheme.colors.textSecondary }]}>{installedThemes.length} disponibles</Text>
                        </View>
                    </>
                }
                ListFooterComponent={
                    <>
                        <View style={[styles.widgetSection, { borderTopColor: chrome.border }]}>
                            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Widget</Text>
                            <Text style={[styles.widgetSubtitle, { color: currentTheme.colors.textSecondary }]}>
                                Elige el diseño que usará tu widget. Se aplica a todas las instancias.
                            </Text>
                            <View style={styles.widgetCardRow}>
                                {renderWidgetOption('A', 'style_a', widgetStyle, setWidgetStyle, currentTheme.colors)}
                                {renderWidgetOption('B', 'style_b', widgetStyle, setWidgetStyle, currentTheme.colors)}
                            </View>
                            <View style={styles.widgetCardRow}>
                                {renderWidgetOption('C', 'style_c', widgetStyle, setWidgetStyle, currentTheme.colors)}
                                {renderWidgetOption('D', 'style_d', widgetStyle, setWidgetStyle, currentTheme.colors)}
                            </View>
                        </View>
                        <View style={[styles.downloadContainer, { borderTopColor: chrome.border }]}>
                            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>
                                Añadir un tema
                            </Text>
                            <Text style={[styles.downloadDescription, { color: currentTheme.colors.textSecondary }]}>
                                Ingresa la URL de un archivo JSON que contenga la configuración de un tema.
                            </Text>
                            <Text style={[styles.inputLabel, { color: currentTheme.colors.text }]}>Enlace del tema</Text>
                            <View style={[styles.inputRow, { backgroundColor: currentTheme.colors.surface, borderColor: urlFocused ? currentTheme.colors.primary : chrome.border }]}>
                                <Ionicons name="link" size={20} color={currentTheme.colors.textSecondary} />
                                <TextInput
                                    style={[styles.input, { color: currentTheme.colors.text }]}
                                    placeholder="https://ejemplo.com/tema.json"
                                    placeholderTextColor={currentTheme.colors.textSecondary}
                                    value={themeUrl}
                                    onChangeText={setThemeUrl}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    keyboardType="url"
                                    accessibilityLabel="Enlace del tema"
                                    onFocus={() => setUrlFocused(true)}
                                    onBlur={() => setUrlFocused(false)}
                                />
                            </View>
                            <TouchableOpacity
                                style={[
                                    styles.downloadButton,
                                    { backgroundColor: currentTheme.colors.primary },
                                    (!themeUrl.trim() || isDownloading) && { opacity: 0.5 }
                                ]}
                                onPress={handleDownloadTheme}
                                disabled={!themeUrl.trim() || isDownloading}
                                accessibilityRole="button"
                                accessibilityState={{ disabled: !themeUrl.trim() || isDownloading, busy: isDownloading }}
                            >
                                {isDownloading && <ActivityIndicator size="small" color={chrome.onPrimary} />}
                                <Text style={[styles.downloadButtonText, { color: chrome.onPrimary }]}>
                                    {isDownloading ? 'Descargando…' : 'Descargar e instalar'}
                                </Text>
                            </TouchableOpacity>
                        </View>
                    </>
                }
            />
        </KeyboardAvoidingView>
    );
};

const styles = StyleSheet.create({
    container: { flex: 1 },
    listContent: { paddingHorizontal: 20 },
    sectionHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8, marginBottom: 16 },
    sectionTitle: { fontSize: 20, fontWeight: '700', letterSpacing: -0.3 },
    themeCount: { fontSize: 13 },
    themeItem: { flexDirection: 'row', alignItems: 'center', borderRadius: 22, marginBottom: 12, borderWidth: 2, paddingRight: 8 },
    themeInfo: { flexDirection: 'row', alignItems: 'center', flex: 1, gap: 14, padding: 12 },
    themeCopy: { flex: 1, minWidth: 0 },
    themeName: { fontSize: 15, fontWeight: '700', lineHeight: 21 },
    themeDescription: { fontSize: 12, lineHeight: 18, marginTop: 4 },
    themeActions: { flexDirection: 'row', alignItems: 'center' },
    selectionMark: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
    deleteButton: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
    widgetSection: { marginTop: 24, paddingTop: 24, gap: 12, borderTopWidth: 1 },
    widgetSubtitle: { fontSize: 14, lineHeight: 21, marginBottom: 4 },
    widgetCardRow: { flexDirection: 'row', gap: 12 },
    widgetCard: { flex: 1, borderRadius: 18, padding: 12, borderWidth: 2 },
    widgetPreview: { borderRadius: 10, padding: 10, gap: 6 },
    widgetPreviewBar: { height: 16, borderRadius: 8, width: '50%' },
    widgetPreviewText: { height: 8, borderRadius: 4, width: '80%' },
    widgetLabelRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 },
    widgetLabel: { fontSize: 14, fontWeight: '600' },
    downloadContainer: { marginTop: 32, borderTopWidth: 1, paddingTop: 24, gap: 12 },
    downloadDescription: { fontSize: 14, lineHeight: 21 },
    inputLabel: { fontSize: 13, fontWeight: '600', marginTop: 4 },
    inputRow: { flexDirection: 'row', alignItems: 'center', borderRadius: 16, borderWidth: 1, paddingHorizontal: 14, minHeight: 54, gap: 8 },
    input: { flex: 1, minWidth: 0, fontSize: 15, paddingVertical: 12 },
    downloadButton: { minHeight: 52, paddingVertical: 14, borderRadius: 26, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10 },
    downloadButtonText: { fontSize: 15, fontWeight: '700' },
});

export default ThemesScreen;

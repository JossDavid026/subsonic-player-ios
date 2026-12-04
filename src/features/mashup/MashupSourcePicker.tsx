import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InlineNotice } from '../../components/InlineNotice';
import type { Song } from '../../types';
import type { MashupSession } from './session';
import { MashupButton, MashupSection, mashupStyles, mashupTime, useMashupTheme } from './MashupControls';

type Playlist = Awaited<ReturnType<MashupSession['playlists']>>[number];
export type SurpriseOptions = Parameters<MashupSession['surprise']>[0];

export function MashupSourcePicker({
    session, selected, baseId, playlist, onPlaylist, onToggle, onDone,
}: {
    session: MashupSession;
    selected: readonly Song[];
    baseId: string;
    playlist: Playlist | null;
    onPlaylist: (playlist: Playlist | null) => void;
    onToggle: (song: Song) => void;
    onDone: () => void;
}) {
    const { colors, chrome } = useMashupTheme();
    const [source, setSource] = useState<'library' | 'playlists'>('library');
    const [query, setQuery] = useState('');
    const [request, setRequest] = useState(0);
    const [playlists, setPlaylists] = useState<Playlist[]>([]);
    const [songs, setSongs] = useState<Song[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const showPlaylists = source === 'playlists' && !playlist;
    const selectedIds = useMemo(() => new Set(selected.map(song => song.id)), [selected]);

    useEffect(() => {
        let active = true;
        setLoading(true);
        setError('');
        setSongs([]);
        const load = async () => {
            if (showPlaylists) {
                const result = await session.playlists();
                if (active) setPlaylists(result);
            } else {
                const result = await session.songs(playlist?.id, query.trim() || undefined);
                if (active) setSongs([...new Map(result.map(song => [song.id, song])).values()]);
            }
        };
        const timeout = setTimeout(() => {
            void load().catch(failure => {
                if (active) setError(failure instanceof Error ? failure.message : 'No se pudo consultar la biblioteca.');
            }).finally(() => {
                if (active) setLoading(false);
            });
        }, query.trim() && !showPlaylists ? 250 : 0);
        return () => {
            active = false;
            clearTimeout(timeout);
        };
    }, [session, showPlaylists, playlist, query, request]);

    const changeSource = (next: typeof source) => {
        if (source === next && !playlist) return;
        setSource(next);
        onPlaylist(null);
        setQuery('');
    };
    const empty = error
        ? <MashupButton label="Volver a consultar" onPress={() => setRequest(value => value + 1)} />
        : <Text style={{ color: colors.textSecondary }}>
            {showPlaylists ? 'No hay playlists disponibles.' : query.trim() ? 'No se encontraron canciones.' : 'No hay canciones en esta fuente.'}
        </Text>;

    return (
        <View style={styles.fill}>
            <View style={styles.pickerTop}>
                <View style={mashupStyles.buttons}>
                    <MashupButton label="Biblioteca" icon="library-outline" selected={source === 'library'} onPress={() => changeSource('library')} />
                    <MashupButton label="Playlists" icon="list-outline" selected={source === 'playlists'} onPress={() => changeSource('playlists')} />
                </View>
                {playlist && (
                    <MashupButton label={playlist.name} accessibilityLabel={`Volver desde ${playlist.name} a Playlists`}
                        icon="chevron-back" onPress={() => { onPlaylist(null); setQuery(''); }} style={styles.alignStart} />
                )}
                {!showPlaylists && (
                    <TextInput
                        accessibilityLabel="Buscar canciones"
                        placeholder="Buscar por canción, artista o álbum"
                        placeholderTextColor={colors.textSecondary}
                        value={query}
                        onChangeText={setQuery}
                        returnKeyType="search"
                        autoCapitalize="none"
                        style={[mashupStyles.input, { color: colors.text, borderColor: chrome.border }]}
                    />
                )}
                {error !== '' && <InlineNotice tone="error">{error}</InlineNotice>}
            </View>
            {loading ? (
                <View style={styles.loading} accessibilityLiveRegion="polite">
                    <ActivityIndicator color={colors.primary} />
                    <Text style={{ color: colors.textSecondary }}>Consultando {showPlaylists ? 'playlists' : 'canciones'}…</Text>
                </View>
            ) : showPlaylists ? (
                <FlatList
                    data={playlists}
                    keyExtractor={item => item.id}
                    contentContainerStyle={styles.list}
                    keyboardShouldPersistTaps="handled"
                    ListEmptyComponent={empty}
                    renderItem={({ item }) => (
                        <LibraryRow title={item.name} icon="chevron-forward" onPress={() => onPlaylist(item)} />
                    )}
                />
            ) : (
                <FlatList
                    data={songs}
                    keyExtractor={song => song.id}
                    contentContainerStyle={styles.list}
                    keyboardShouldPersistTaps="handled"
                    ListEmptyComponent={empty}
                    renderItem={({ item }) => {
                        const checked = selectedIds.has(item.id);
                        return <LibraryRow title={item.title}
                            subtitle={[item.artist, item.duration > 0 ? mashupTime(item.duration) : null, baseId === item.id ? 'Base' : null].filter(Boolean).join(' · ')}
                            icon={checked ? 'checkmark-circle' : 'add-circle-outline'} checked={checked}
                            disabled={baseId === item.id} onPress={() => onToggle(item)} />;
                    }}
                />
            )}
            <View style={[styles.pickerBottom, { borderTopColor: chrome.border }]}>
                <Text accessibilityLiveRegion="polite" style={{ color: colors.textSecondary }}>
                    {selected.length} {selected.length === 1 ? 'seleccionada' : 'seleccionadas'}
                </Text>
                <MashupButton label="Listo" variant="primary" onPress={onDone} />
            </View>
        </View>
    );
}

function LibraryRow({ title, subtitle, icon, checked, disabled, onPress }: {
    title: string;
    subtitle?: string;
    icon: keyof typeof Ionicons.glyphMap;
    checked?: boolean;
    disabled?: boolean;
    onPress: () => void;
}) {
    const { colors, chrome } = useMashupTheme();
    return (
        <Pressable
            accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
            accessibilityState={{ checked, disabled }}
            disabled={disabled}
            onPress={onPress}
            style={({ pressed }) => [
                styles.listRow, { backgroundColor: checked ? chrome.primarySoft : pressed ? chrome.pressedSurface : chrome.mutedSurface },
            ]}
        >
            <View style={styles.fill}>
                <Text style={[styles.songTitle, { color: colors.text }]}>{title}</Text>
                {subtitle ? <Text style={{ color: colors.textSecondary }}>{subtitle}</Text> : null}
            </View>
            <Ionicons name={icon} size={22} color={checked ? colors.primary : colors.textSecondary} accessible={false} />
        </Pressable>
    );
}

export function MashupSurprisePicker({ session, options, onOptions, onDiscover, busy }: {
    session: MashupSession;
    options: SurpriseOptions;
    onOptions: (options: SurpriseOptions) => void;
    onDiscover: () => void;
    busy: boolean;
}) {
    const { colors, chrome } = useMashupTheme();
    const [playlists, setPlaylists] = useState<Playlist[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [showOptions, setShowOptions] = useState(false);
    const [count, setCount] = useState(options.count ? String(options.count) : '');
    const [maxLayers, setMaxLayers] = useState(options.maxLayers ? String(options.maxLayers) : '');
    const custom = options.playlistIds !== undefined && !options.wholeLibrary;
    const selectedIds = options.playlistIds ?? [];
    const isValidNumber = (value: string) => value === '' || (/^\d+$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) >= 2);
    const validNumbers = isValidNumber(count) && isValidNumber(maxLayers);

    useEffect(() => {
        let active = true;
        if (!custom) return;
        setLoading(true);
        setError('');
        void Promise.resolve().then(() => session.playlists()).then(result => { if (active) setPlaylists(result); })
            .catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'No se pudieron consultar las playlists.'); })
            .finally(() => { if (active) setLoading(false); });
        return () => { active = false; };
    }, [session, custom]);

    const updateCount = (value: string, key: 'count' | 'maxLayers', setValue: (text: string) => void) => {
        setValue(value);
        if (isValidNumber(value)) onOptions({ ...options, [key]: value === '' ? undefined : Number(value) });
    };

    const settings = (
        <View style={styles.surpriseSettings}>
            <MashupSection title="Fuentes de canciones">
                <View style={mashupStyles.buttons}>
                    <MashupButton label="Todas mis playlists" selected={!custom && !options.wholeLibrary} disabled={busy}
                        onPress={() => onOptions({ ...options, playlistIds: undefined, wholeLibrary: false })} />
                    <MashupButton label="Elegir playlists" selected={custom} disabled={busy}
                        onPress={() => onOptions({ ...options, playlistIds: selectedIds, wholeLibrary: false })} />
                    <MashupButton label="Toda mi biblioteca" selected={Boolean(options.wholeLibrary)} disabled={busy}
                        onPress={() => onOptions({ ...options, playlistIds: undefined, wholeLibrary: true })} />
                </View>
            </MashupSection>
            <MashupButton label={showOptions ? 'Ocultar ajustes' : 'Ajustes de búsqueda'} icon={showOptions ? 'chevron-up' : 'options-outline'}
                onPress={() => setShowOptions(value => !value)} style={styles.alignStart} />
            {showOptions && (
                <View style={styles.surpriseSettings}>
                    <Text style={{ color: colors.text }}>Canciones aproximadas</Text>
                    <TextInput value={count} editable={!busy} onChangeText={value => updateCount(value, 'count', setCount)}
                        keyboardType="number-pad" accessibilityLabel="Canciones aproximadas" placeholder="Automático"
                        placeholderTextColor={colors.textSecondary}
                        style={[mashupStyles.input, { color: colors.text, borderColor: chrome.border }]} />
                    <Text style={{ color: colors.text }}>Máximo de capas simultáneas</Text>
                    <TextInput value={maxLayers} editable={!busy} onChangeText={value => updateCount(value, 'maxLayers', setMaxLayers)}
                        keyboardType="number-pad" accessibilityLabel="Máximo de capas simultáneas" placeholder="Automático"
                        placeholderTextColor={colors.textSecondary}
                        style={[mashupStyles.input, { color: colors.text, borderColor: chrome.border }]} />
                    <View style={mashupStyles.row}>
                        <Text style={[styles.fill, { color: colors.text }]}>Priorizar variedad</Text>
                        <Switch accessibilityLabel="Priorizar variedad" value={options.variety !== false} disabled={busy}
                            onValueChange={variety => onOptions({ ...options, variety })} trackColor={{ true: colors.primary }} />
                    </View>
                    <View style={mashupStyles.row}>
                        <Text style={[styles.fill, { color: colors.text }]}>Evitar canciones recientes</Text>
                        <Switch accessibilityLabel="Evitar canciones recientes" value={options.avoidRecent !== false} disabled={busy}
                            onValueChange={avoidRecent => onOptions({ ...options, avoidRecent })} trackColor={{ true: colors.primary }} />
                    </View>
                    <View style={mashupStyles.row}>
                        <Text style={[styles.fill, { color: colors.text }]}>Evitar combinaciones anteriores</Text>
                        <Switch accessibilityLabel="Evitar combinaciones anteriores" value={options.avoidCombinations !== false} disabled={busy}
                            onValueChange={avoidCombinations => onOptions({ ...options, avoidCombinations })} trackColor={{ true: colors.primary }} />
                    </View>
                    {!validNumbers && <InlineNotice tone="warning">Escribe un número entero a partir de dos.</InlineNotice>}
                </View>
            )}
            {custom && error !== '' && <InlineNotice tone="error">{error}</InlineNotice>}
            {custom && loading && <ActivityIndicator color={colors.primary} />}
            {custom && !loading && !error && playlists.length === 0 && (
                <Text style={{ color: colors.textSecondary }}>No hay playlists disponibles.</Text>
            )}
        </View>
    );

    return (
        <View style={styles.fill}>
            <FlatList
                data={custom && !loading ? playlists : []}
                contentContainerStyle={styles.list}
                keyExtractor={playlist => playlist.id}
                keyboardShouldPersistTaps="handled"
                ListHeaderComponent={settings}
                renderItem={({ item }) => {
                    const checked = selectedIds.includes(item.id);
                    return <LibraryRow title={item.name} checked={checked} disabled={busy} icon={checked ? 'checkbox-outline' : 'square-outline'}
                        onPress={() => onOptions({
                            ...options, playlistIds: checked ? selectedIds.filter(id => id !== item.id) : [...selectedIds, item.id],
                        })} />;
                }}
            />
            <View style={[styles.pickerBottom, { borderTopColor: chrome.border }]}>
                {custom && <Text style={{ color: colors.textSecondary }}>{selectedIds.length} playlists</Text>}
                <MashupButton label="Sorpréndeme" variant="primary" icon="sparkles-outline"
                    disabled={busy || !validNumbers || (custom && (loading || Boolean(error) || selectedIds.length === 0))} onPress={onDiscover} />
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1, minWidth: 0 },
    alignStart: { alignSelf: 'flex-start' },
    pickerTop: { paddingTop: 16, paddingHorizontal: 16, gap: 8 },
    pickerBottom: {
        borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 16, paddingVertical: 8,
        flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: 12,
    },
    list: { padding: 16, gap: 8 },
    listRow: { padding: 12, minHeight: 54, borderRadius: 10, flexDirection: 'row', alignItems: 'center', gap: 12 },
    songTitle: { fontSize: 16, fontWeight: '600' },
    loading: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: 10, padding: 16 },
    surpriseSettings: { gap: 8, marginBottom: 8 },
});

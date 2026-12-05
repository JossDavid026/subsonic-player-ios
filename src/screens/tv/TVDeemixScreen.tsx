import React, { useCallback, useState } from 'react';
import { Alert, Keyboard, StyleSheet, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { isJobActive, type DeemixResult, type DeemixSearchType } from '../../api/deemix';
import { describeDeemixError, useDeemixStore } from '../../store/deemixStore';
import type { TVNavigation } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, TVTiles, tv, tvStyles } from './TVUI';

const types: { id: DeemixSearchType; label: string }[] = [
    { id: 'track', label: 'Canciones' }, { id: 'album', label: 'Álbumes' }, { id: 'artist', label: 'Artistas' },
];
const jobLabels = {
    queued: 'En cola', downloading: 'Descargando', moving: 'Guardando', scanning: 'Actualizando biblioteca',
    completed: 'Completada', failed: 'Falló', canceled: 'Cancelada',
};
const importLabels = {
    checking: 'Revisando', resolving: 'Buscando canciones', downloading: 'Descargando', scanning: 'Escaneando',
    verifying: 'Verificando', publishing: 'Creando playlist', done: 'Completada', failed: 'Falló',
};

export function TVDeemixScreen({ navigation }: { navigation: Pick<TVNavigation, 'goBack'> }) {
    const store = useDeemixStore();
    const [query, setQuery] = useState('');
    const [focused, setFocused] = useState<'query' | 'arl'>();
    const [arl, setArl] = useState('');
    const [editingArl, setEditingArl] = useState(false);
    const [notice, setNotice] = useState('');
    const [saving, setSaving] = useState(false);

    useFocusEffect(useCallback(() => {
        const deemix = useDeemixStore.getState();
        let open = true;
        void deemix.loadPrefs().then(() => deemix.checkStatus()).then(() => {
            if (open && useDeemixStore.getState().status?.allowed) deemix.startPolling();
        });
        return () => { open = false; deemix.stopPolling(); };
    }, []));

    const search = async () => {
        if (!query.trim()) return;
        Keyboard.dismiss();
        setNotice('');
        await store.search(query.trim());
    };
    const enqueue = (item: Pick<DeemixResult, 'link' | 'title' | 'artist'> & { cover?: string | null }) => {
        if (!store.status?.hasArl || store.status?.deemixOnline === false || store.pendingLinks.includes(item.link)) return;
        Alert.alert('Descargar al servidor', item.title, [
            { text: 'Cancelar', style: 'cancel' },
            { text: 'Descargar', onPress: () => {
                void store.enqueueLink(item).then(result => setNotice(result.ok ? 'Descarga agregada a la cola.' : describeDeemixError(result.error)));
            } },
        ], { cancelable: true });
    };
    const saveArl = async () => {
        if (saving || !arl.trim()) return;
        Keyboard.dismiss();
        setSaving(true);
        const result = await store.saveArl(arl.trim());
        setSaving(false);
        setNotice(result.ok ? 'Cuenta de Deezer actualizada.' : describeDeemixError(result.error));
        if (result.ok) { setArl(''); setEditingArl(false); }
    };
    const status = store.status;
    const pending = store.jobs.filter(isJobActive);
    const recent = store.jobs.filter(job => !isJobActive(job)).slice(0, 4);

    return <TVPage preferred="back">
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Deemix" detail="Agrega música a tu servidor y revisa la cola de importaciones." /></View>
        {!status?.allowed ? <TVFeedback title={store.isCheckingStatus ? 'Comprobando acceso…' : 'Deemix no está disponible'}
            detail={store.isCheckingStatus ? undefined : describeDeemixError(store.statusError || status?.reason || undefined)}
            busy={store.isCheckingStatus} /> : <>
            <View style={styles.panel}>
                <Text style={tvStyles.sectionTitle}>Cuenta de Deezer</Text>
                <Text style={tvStyles.body}>{status.deezerUser || (status.arlSource === 'shared' ? 'Cuenta compartida'
                    : status.hasArl ? 'Cuenta personal' : 'Configura tu cuenta para descargar.')}</Text>
                <View style={tvStyles.row}>
                    <TVAction label={editingArl ? 'Cancelar edición' : status.hasArl ? 'Cambiar ARL' : 'Configurar ARL'}
                        icon="key-outline" focusKey="deemix/arl" onPress={() => { setEditingArl(!editingArl); setArl(''); }} />
                    {status.arlSource === 'user' && <TVAction label="Quitar ARL personal" focusKey="deemix/remove-arl" onPress={() => {
                        Alert.alert('Quitar ARL personal', 'Se retirará esta cuenta de Deezer.', [
                            { text: 'Cancelar', style: 'cancel' },
                            { text: 'Quitar', style: 'destructive', onPress: () => {
                                void store.removeArl().then(result => setNotice(result.ok ? 'ARL personal retirado.' : describeDeemixError(result.error)));
                            } },
                        ], { cancelable: true });
                    }} />}
                </View>
                {editingArl && <View style={tvStyles.row}>
                    <TextInput accessibilityLabel="ARL de Deezer" value={arl} onChangeText={setArl} secureTextEntry
                        autoCapitalize="none" autoCorrect={false} style={[tvStyles.input, styles.input, focused === 'arl' && styles.focus]}
                        placeholder="ARL de Deezer" placeholderTextColor={tv.muted} onFocus={() => setFocused('arl')}
                        onBlur={() => setFocused(undefined)} onSubmitEditing={() => void saveArl()} />
                    <TVAction label={saving ? 'Guardando…' : 'Guardar ARL'} filled focusKey="deemix/save-arl" onPress={() => void saveArl()} />
                </View>}
                {status.deemixOnline === false && <Text style={tvStyles.error}>El servicio de descarga está desconectado.</Text>}
                {!!notice && <Text style={tvStyles.body} accessibilityLiveRegion="polite">{notice}</Text>}
            </View>
            {status.bitrates?.length ? <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Calidad</Text>
                <View style={tvStyles.row}>{status.bitrates.map(quality => <TVAction key={quality.value} label={quality.label}
                    focusKey={`deemix/quality/${quality.value}`} selected={quality.value === store.bitrate}
                    onPress={() => store.setBitrate(quality.value)} />)}</View>
            </View> : null}
            {status.libraries?.length ? <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Biblioteca de destino</Text>
                <View style={tvStyles.row}>{status.libraries.map(library => <TVAction key={library.id} label={library.name}
                    focusKey={`deemix/library/${library.id}`} selected={library.id === store.libraryId}
                    onPress={() => store.setLibraryId(library.id)} />)}</View>
            </View> : null}
            <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Catálogo</Text>
                <View style={tvStyles.row}>
                    {types.map(type => <TVAction key={type.id} label={type.label} selected={store.searchType === type.id}
                        focusKey={`deemix/type/${type.id}`} onPress={() => { store.setSearchType(type.id); store.resetBrowse(); }} />)}
                </View>
                <View style={tvStyles.row}>
                    <TextInput accessibilityLabel="Buscar en Deezer" value={query} onChangeText={setQuery} autoCapitalize="none"
                        style={[tvStyles.input, styles.input, focused === 'query' && styles.focus]} placeholder="Busca en Deezer"
                        placeholderTextColor={tv.muted} returnKeyType="search" onFocus={() => setFocused('query')}
                        onBlur={() => setFocused(undefined)} onSubmitEditing={() => void search()} />
                    <TVAction label="Buscar" icon="search-outline" filled focusKey="deemix/search" onPress={() => void search()} />
                </View>
                {(store.isSearching || store.isBrowsing) && <TVFeedback title="Consultando el catálogo…" busy />}
                {!!(store.searchError || store.browseError) && <Text style={tvStyles.error}>{describeDeemixError(store.searchError || store.browseError || undefined)}</Text>}
                {store.browseLevel !== 'search' && <TVAction label="Volver a resultados" icon="arrow-back"
                    focusKey="deemix/catalog-back" onPress={store.browseBack} />}
                {store.browseLevel === 'search' && <>
                    <TVTiles namespace="deezer/results" rail items={store.results.map(item => ({ id: item.id, title: item.title,
                        subtitle: item.artist, uri: item.cover ?? undefined, onPress: () => {
                            if (store.searchType === 'album') void store.openAlbum(item.id);
                            else enqueue(item);
                        } }))} />
                    <TVTiles namespace="deezer/artists" rail items={store.artistResults.map(item => ({ id: item.id, title: item.name,
                        uri: item.picture ?? undefined, icon: 'person', onPress: () => void store.openArtist(item.id) }))} />
                </>}
                {store.browseLevel === 'artist' && <TVTiles title={store.currentArtist?.name} namespace="deezer/discography" rail
                    items={store.artistAlbums.map(item => ({ id: item.id, title: item.title, subtitle: item.inLibrary ? 'En tu biblioteca' : item.year ?? undefined,
                        uri: item.cover ?? undefined, onPress: () => void store.openAlbum(item.id) }))} />}
                {store.browseLevel === 'album' && store.currentAlbum && <View style={tvStyles.section}>
                    <TVHeading title={store.currentAlbum.album.title} detail={store.currentAlbum.album.artist} />
                    <TVAction label="Descargar álbum" icon="cloud-download-outline" focusKey="deemix/album-download"
                        onPress={() => { if (store.currentAlbum) enqueue(store.currentAlbum.album); }} />
                    {store.currentAlbum.tracks.map(track => <TVAction key={track.id} label={track.title}
                        icon={track.inLibrary ? 'checkmark-circle-outline' : 'cloud-download-outline'}
                        focusKey={`deemix/track/${track.id}`} onPress={() => enqueue(track)} />)}
                </View>}
            </View>
            <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Descargas al servidor</Text>
                {!pending.length && !recent.length && <Text style={tvStyles.body}>La cola está vacía.</Text>}
                {[...pending, ...recent].map(job => <View key={job.id} style={styles.panel}>
                    <Text style={tvStyles.body}>{job.title} · {jobLabels[job.status]}{isJobActive(job) ? ` · ${job.progress}%` : ''}</Text>
                    {isJobActive(job) && <TVAction label="Cancelar descarga" focusKey={`deemix/job/${job.id}`}
                        onPress={() => void store.cancelJob(job.id)} />}
                </View>)}
            </View>
            {store.imports.length > 0 && <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Importaciones de playlists</Text>
                {store.imports.slice(0, 12).map(item => <View key={item.id} style={styles.panel}>
                    <Text style={tvStyles.body}>{item.name} · {importLabels[item.status]}</Text>
                    {item.status === 'failed' && <TVAction label="Reintentar" icon="refresh-outline" focusKey={`deemix/import/${item.id}`}
                        onPress={() => void store.retryImport(item.id)} />}
                </View>)}
            </View>}
        </>}
    </TVPage>;
}

const styles = StyleSheet.create({
    panel: { backgroundColor: tv.panel, borderRadius: 12, padding: 14, gap: 8 },
    input: { flex: 1, minWidth: 180 },
    focus: { borderColor: tv.accent },
});

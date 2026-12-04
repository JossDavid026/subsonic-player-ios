import React, { useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { AlbumArt } from '../../components/AlbumArt';
import type { TVNavigation } from '../../navigation/tvRoutes';
import type { Song } from '../../types';
import { TVAction, TVBack, TVFeedback, TVPage, TVSongs, tv, tvStyles } from './TVUI';
import { playTVTrack, shuffleTVTracks } from './tvMedia';

export function TVCollection({ navigation, title, detail, cover, uri, icon, loading, failed, retry, songs, children, extras }: {
    navigation: TVNavigation; title: string; detail?: string; cover?: string; uri?: string; icon?: string;
    loading: boolean; failed?: boolean; retry: () => void; songs?: Song[];
    children?: React.ReactNode; extras?: React.ReactNode;
}) {
    const [limit, setLimit] = useState(42);
    const { width } = useWindowDimensions();
    const play = (track: Song, queue: Song[]) => void playTVTrack(track, queue, navigation);

    return <TVPage preferred={songs?.length ? 'collection/play' : 'back'}>
        <View style={styles.back}><TVBack onPress={navigation.goBack} /></View>
        <View style={styles.header}>
            <AlbumArt coverArtId={cover} localUri={uri} size={width < 900 ? 116 : 145} borderRadius={12}
                iconSize={42} placeholderIcon={icon} />
            <View style={styles.headerCopy}>
                <Text style={styles.title} accessibilityRole="header" numberOfLines={2}>{title}</Text>
                {detail && <Text style={tvStyles.body} numberOfLines={2}>{detail}</Text>}
                {songs && songs.length > 0 && <View style={tvStyles.row}>
                    <TVAction label="Reproducir" icon="play" focusKey="collection/play" filled onPress={() => play(songs[0], songs)} />
                    <TVAction label="Aleatorio" icon="shuffle" focusKey="collection/shuffle" onPress={() => {
                        const queue = shuffleTVTracks(songs);
                        play(queue[0], queue);
                    }} />
                </View>}
            </View>
        </View>
        {extras && <View style={tvStyles.section}>{extras}</View>}
        {loading && <TVFeedback title="Cargando…" busy />}
        {failed && <>
            <TVFeedback title="No se pudo cargar esta página" detail="Comprueba tu conexión e inténtalo otra vez." />
            <View style={tvStyles.section}><TVAction label="Reintentar" icon="refresh" onPress={retry} focusKey="retry" /></View>
        </>}
        {songs && <View style={tvStyles.section}>
            <Text style={tvStyles.sectionTitle}>Canciones</Text>
            {songs.length ? <TVSongs songs={songs.slice(0, limit)} onPlay={song => play(song, songs)}
                onOptions={song => navigation.push('TVTrackOptions', { song })} />
                : <TVFeedback title="Aquí todavía no hay canciones" />}
            {songs.length > limit && <TVAction label={`Mostrar más · ${limit} de ${songs.length}`}
                icon="chevron-down" focusKey="songs/more" onPress={() => setLimit(value => value + 42)} />}
        </View>}
        {children}
    </TVPage>;
}

const styles = StyleSheet.create({
    back: { alignItems: 'flex-start', marginBottom: 12 },
    header: { padding: 16, flexDirection: 'row', alignItems: 'center', gap: 19,
        borderRadius: 15, backgroundColor: tv.panel, borderWidth: 1, borderColor: tv.line },
    headerCopy: { flex: 1, gap: 8 },
    title: { color: tv.text, fontFamily: tv.display, fontSize: 35, lineHeight: 39 },
});

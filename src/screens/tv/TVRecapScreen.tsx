import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { featuredRecapYear, summarizeYear } from '../../features/listening/model';
import { useRecapDate } from '../../features/listening/useRecapDate';
import { useListeningStatsStore } from '../../store/listeningStatsStore';
import { refreshTVListening, syncListening } from '../../services/ListeningRecorder';
import type { TVScreenProps } from '../../navigation/tvRoutes';
import { TVAction, TVBack, TVFeedback, TVHeading, TVPage, TVSongs, tv, tvStyles } from './TVUI';
import { playTVTrack } from './tvMedia';
import { RECAP_YEAR } from '../../features/recap/availability';
import { useRecapAvailability } from '../../features/recap/RecapAvailability';
import { RecapLaunch } from '../../features/recap/RecapLaunch';

const number = (value: number) => Math.floor(value).toLocaleString('es-MX');

export function TVRecapScreen({ navigation }: TVScreenProps<'TVRecap'>) {
    const now = useRecapDate();
    const [year, setYear] = useState(featuredRecapYear(now));
    const { available, canOpen } = useRecapAvailability();
    if (year === RECAP_YEAR && (!available || !canOpen())) return <RecapLaunch onClose={navigation.goBack} />;
    return <TVRecapContent navigation={navigation} now={now} year={year} setYear={setYear} />;
}

function TVRecapContent({ navigation, now, year, setYear }: {
    navigation: TVScreenProps<'TVRecap'>['navigation']; now: Date; year: number; setYear: (year: number) => void;
}) {
    const journal = useListeningStatsStore();
    const { getYear, years, cloudYears, buckets, ready, tvSession, syncing, syncError, storageError, lastSyncedAt } = journal;
    const stats = useMemo(() => summarizeYear(getYear(year)), [getYear, year, years, cloudYears, buckets]);
    const availableYears = [...new Set([now.getFullYear(), year, ...journal.availableYears, ...Object.keys(years).map(Number)])]
        .sort((a, b) => b - a).slice(0, 12);
    const tracks = stats.topSongs.slice(0, 8).map(item => item.song);

    useEffect(() => { if (tvSession?.token && ready) syncListening(true, year); }, [tvSession, ready, year]);
    const error = syncError || storageError;

    return <TVPage preferred="back">
        <View style={tvStyles.row}><TVBack onPress={navigation.goBack} /></View>
        <View style={tvStyles.section}><TVHeading title="Tu año en música" /></View>
        <View style={tvStyles.row}>
            {availableYears.map(item => <TVAction key={item} label={String(item)} selected={item === year}
                focusKey={`recap/${item}`} onPress={() => setYear(item)} />)}
            <TVAction label={syncing ? 'Sincronizando…' : 'Sincronizar'} icon="refresh-outline"
                focusKey="recap/refresh" onPress={() => { void refreshTVListening(year); }} />
        </View>
        {error ? <Text style={tvStyles.error} accessibilityLiveRegion="polite">{error}</Text>
            : !syncing && lastSyncedAt && <Text style={tvStyles.body} accessibilityLiveRegion="polite">Escuchas sincronizadas.</Text>}
        {!ready ? !storageError && <TVFeedback title="Cargando tus escuchas…" busy /> : <>
            <LinearGradient colors={['#442C38', '#252029']} style={styles.hero}>
                <Text style={styles.metric}>{number(stats.totalMinutes)} min</Text>
                <Text style={tvStyles.body}>{number(stats.uniqueSongs)} canciones · {number(stats.uniqueArtists)} artistas · {number(stats.activeDays)} días con música</Text>
            </LinearGradient>
            {tracks.length > 0 ? <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Tus canciones más escuchadas</Text>
                <TVSongs songs={tracks} onPlay={track => void playTVTrack(track, tracks, navigation)} />
            </View> : <TVFeedback title="Aún no hay escuchas registradas" detail="Escucha música para empezar tu resumen." />}
            {stats.topArtists.length > 0 && <View style={tvStyles.section}>
                <Text style={tvStyles.sectionTitle}>Artistas más escuchados</Text>
                {stats.topArtists.map(item => <Text key={item.name} style={tvStyles.body}>{item.name} · {number(item.seconds / 60)} min</Text>)}
            </View>}
        </>}
    </TVPage>;
}

const styles = StyleSheet.create({
    hero: { marginTop: 15, borderColor: tv.line, borderWidth: 1, borderRadius: 15, padding: 20, gap: 6 },
    metric: { color: tv.accent, fontFamily: tv.display, fontSize: 48 },
});

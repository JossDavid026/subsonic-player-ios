import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, Share, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useThemeStore } from '../store/themeStore';
import { useAuthStore } from '../store/authStore';
import { useListeningStatsStore } from '../store/listeningStatsStore';
import { getThemeChrome } from '../theme/chrome';
import { featuredRecapYear, recapAvailable, summarizeYear } from '../features/listening/model';
import { useRecapDate } from '../features/listening/useRecapDate';
import { AlbumArt } from '../components/AlbumArt';
import { ScreenHeader, HeaderIconButton } from '../components/ScreenHeader';
import { InlineNotice } from '../components/InlineNotice';
import { RECAP_YEAR } from '../features/recap/availability';
import { useRecapAvailability } from '../features/recap/RecapAvailability';
import { RecapLaunch } from '../features/recap/RecapLaunch';

const months = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const number = (value: number) => Math.floor(value).toLocaleString('es-MX');

export function AnnualRecapScreen({ navigation, route }: { navigation?: any; route?: { params?: { year?: number } } }) {
  const now = useRecapDate();
  const [year, setYear] = useState(route?.params?.year || featuredRecapYear(now));
  const { available, canOpen } = useRecapAvailability();
  const goBack = () => navigation?.goBack();
  if (year === RECAP_YEAR && (!available || !canOpen())) return <RecapLaunch onClose={goBack} />;
  return <AnnualRecapContent now={now} year={year} setYear={setYear} goBack={goBack} />;
}

function AnnualRecapContent({ now, year, setYear, goBack }: {
  now: Date; year: number; setYear: (year: number) => void; goBack: () => void;
}) {
  const [shareError, setShareError] = useState<string | null>(null);
  const journal = useListeningStatsStore();
  const { token, user } = useAuthStore();
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  const insets = useSafeAreaInsets();
  const stats = useMemo(() => summarizeYear(journal.getYear(year)), [year, journal.years, journal.cloudYears, journal.buckets]);
  const available = recapAvailable(year, now);
  const complete = year < now.getFullYear();
  const years = [...new Set([now.getFullYear(), year, ...journal.availableYears, ...Object.keys(journal.years).map(Number)])].sort((a, b) => b - a);
  const refresh = () => token && user?.email ? journal.sync(token, user.email, year) : Promise.resolve();
  useEffect(() => { void refresh(); }, [year, token, user?.email, journal.ready]);
  const maxMonth = Math.max(1, ...stats.months);
  const favorite = stats.topSongs[0];

  const share = async () => {
    setShareError(null);
    const favorites = stats.topSongs.slice(0, 3).map((item, index) => `${index + 1}. ${item.song.title} — ${item.song.artist}`).join('\n');
    try {
      await Share.share({ message: `${complete ? 'Mi' : 'Así va mi'} ${year} en Subsonic Player\n${number(stats.totalMinutes)} minutos de música · ${number(stats.uniqueSongs)} canciones · ${number(stats.uniqueArtists)} artistas\n${favorites ? `\nMis favoritas:\n${favorites}\n` : ''}\n${complete ? 'Resumen de las escuchas registradas en mi cuenta.' : 'Escuchas registradas hasta hoy.'}` });
    } catch { setShareError('No se pudo abrir el menú para compartir. Inténtalo otra vez.'); }
  };

  const label = (text: string) => <Text accessibilityRole="header" style={[styles.sectionTitle, { color: theme.colors.text }]}>{text}</Text>;

  return <ScrollView style={{ flex: 1, backgroundColor: chrome.sheetSurface }}
    contentContainerStyle={{ paddingBottom: insets.bottom + 28, paddingLeft: insets.left, paddingRight: insets.right }}
    refreshControl={<RefreshControl refreshing={journal.syncing} onRefresh={refresh} tintColor={theme.colors.primary} />}>
    <ScreenHeader title="Tu año en música" eyebrow={available ? 'Tu resumen anual' : 'El resumen está en marcha'} onBack={goBack}
      actions={<HeaderIconButton icon="refresh" label="Sincronizar escuchas" onPress={() => { void refresh(); }} />} />
    <View style={styles.content}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.yearList}>
        {years.map(value => <Pressable key={value} accessibilityRole="button" accessibilityLabel={`Resumen de ${value}`} accessibilityState={{ selected: value === year }} onPress={() => setYear(value)}
          style={({ pressed }) => [styles.yearChip, { backgroundColor: value === year ? theme.colors.primary : pressed ? chrome.pressedSurface : theme.colors.surface }]}>
          <Text style={{ color: value === year ? chrome.onPrimary : theme.colors.text, fontWeight: '700', fontSize: 15 }}>{value}</Text>
        </Pressable>)}
      </ScrollView>
      {journal.storageError && <InlineNotice tone="error">{journal.storageError}</InlineNotice>}
      {journal.syncError && <InlineNotice tone="warning">{journal.syncError} Tus escuchas pendientes siguen guardadas en este dispositivo.</InlineNotice>}
      {!journal.ready ? <ActivityIndicator size="large" color={theme.colors.primary} style={{ padding: 48 }} /> : <>
        <View style={[styles.hero, { backgroundColor: theme.colors.primary }]}>
          <View style={styles.heroHeading}><Text style={[styles.yearNumber, { color: chrome.onPrimary }]}>{year}</Text><Ionicons name="musical-notes" size={36} color={chrome.onPrimary} /></View>
          <Text style={[styles.heroTitle, { color: chrome.onPrimary }]}>{stats.totalSeconds > 0 ? complete ? 'Un año que suena a ti.' : 'Así está sonando tu año.' : 'Todo empieza con una canción.'}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.65} style={[styles.minutes, { color: chrome.onPrimary }]}>{number(stats.totalMinutes)}</Text>
          <Text style={[styles.minutesLabel, { color: chrome.onPrimary }]}>minutos escuchados{complete ? '' : ' hasta hoy'}</Text>
          {favorite && <View style={[styles.favorite, { borderTopColor: chrome.onPrimary }]}><AlbumArt coverArtId={favorite.song.coverArt} size={56} borderRadius={12} iconSize={24} /><View style={{ flex: 1 }}><Text style={{ color: chrome.onPrimary, fontSize: 12, fontWeight: '700' }}>TU CANCIÓN MÁS ESCUCHADA</Text><Text numberOfLines={2} style={{ color: chrome.onPrimary, fontSize: 18, fontWeight: '800', marginTop: 4 }}>{favorite.song.title}</Text><Text numberOfLines={1} style={{ color: chrome.onPrimary, fontSize: 13 }}>{favorite.song.artist}</Text></View></View>}
        </View>
        <Text style={[styles.caption, { color: theme.colors.textSecondary }]}>
          {stats.firstAt ? `Desde el ${new Date(stats.firstAt).toLocaleDateString('es-MX', { day: 'numeric', month: 'long' })}. ` : 'Escucha música para empezar a construir tu resumen. '}
          {user ? 'Tus dispositivos suman a una misma cuenta.' : 'Las escuchas se guardan en este dispositivo.'}
        </Text>
        {!available && <Text style={[styles.caption, { color: theme.colors.textSecondary }]}>El 1 de diciembre aparecerá tu resumen anual en Inicio. Mientras tanto, aquí puedes ver el avance.</Text>}
        {stats.totalSeconds > 0 ? <>
          <View style={styles.totals}>
            {[['canciones', stats.uniqueSongs], ['artistas', stats.uniqueArtists], ['días con música', stats.activeDays]].map(([name, count]) => <View key={name} style={[styles.total, { borderColor: chrome.border }]}><Text style={[styles.totalNumber, { color: theme.colors.text }]}>{number(Number(count))}</Text><Text style={{ color: theme.colors.textSecondary, fontSize: 13 }}>{name}</Text></View>)}
          </View>
          {label('El ritmo de tus meses')}
          <View style={[styles.chart, { backgroundColor: theme.colors.surface }]}>
            <View style={styles.monthBars}>{stats.months.map((seconds, index) => <View key={months[index]} accessible accessibilityLabel={`${months[index]}: ${number(seconds / 60)} minutos`} style={styles.month}>
              <View style={styles.barSlot}><View style={{ width: '100%', height: Math.max(2, seconds / maxMonth * 96), borderRadius: 4, backgroundColor: seconds > 0 ? theme.colors.primary : chrome.border }} /></View>
              <Text style={{ color: theme.colors.textSecondary, fontSize: 11 }}>{months[index].slice(0, 1)}</Text>
            </View>)}</View>
            <Text style={[styles.caption, { color: theme.colors.textSecondary, marginBottom: 0 }]}>{months[stats.months.indexOf(Math.max(...stats.months))]} lleva el mayor ritmo: {number(Math.max(...stats.months) / 60)} minutos.</Text>
          </View>
          {stats.topSongs.length > 0 && <>
            {label('Las que volvieron a sonar')}
            {stats.topSongs.slice(0, 5).map((track, index) => <View key={track.key} style={[styles.rankRow, { borderBottomColor: chrome.border }]}>
              <Text style={[styles.rank, { color: theme.colors.textSecondary }]}>{index + 1}</Text><AlbumArt coverArtId={track.song.coverArt} size={48} borderRadius={10} iconSize={22} />
              <View style={{ flex: 1, gap: 3 }}><Text numberOfLines={2} style={{ color: theme.colors.text, fontSize: 16, fontWeight: '700' }}>{track.song.title}</Text><Text numberOfLines={1} style={{ color: theme.colors.textSecondary, fontSize: 13 }}>{track.song.artist}</Text><Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>{number(track.plays)} {track.plays === 1 ? 'reproducción' : 'reproducciones'}</Text></View>
            </View>)}
          </>}
          {stats.topArtists.length > 0 && <>{label('Tus artistas más escuchados')}{stats.topArtists.map((artist, index) => <View key={artist.name} style={[styles.artist, { backgroundColor: theme.colors.surface }]}><Text style={[styles.rank, { color: theme.colors.textSecondary }]}>{index + 1}</Text><View style={{ flex: 1 }}><Text style={{ color: theme.colors.text, fontSize: 16, fontWeight: '700' }}>{artist.name}</Text><Text style={{ color: theme.colors.textSecondary, fontSize: 13, marginTop: 4 }}>{number(artist.seconds / 60)} minutos</Text></View></View>)}</>}
          {stats.topGenres.length > 0 && <>{label('Los géneros que te acompañaron')}<View style={styles.genreList}>{stats.topGenres.map(([genre]) => <View key={genre} style={[styles.genre, { backgroundColor: chrome.mutedSurface }]}><Text style={{ color: theme.colors.text, fontSize: 14 }}>{genre}</Text></View>)}</View></>}
          <Pressable accessibilityRole="button" onPress={share} style={({ pressed }) => [styles.share, { backgroundColor: theme.colors.primary, opacity: pressed ? 0.8 : 1 }]}><Ionicons name="share-outline" size={22} color={chrome.onPrimary} /><Text style={{ color: chrome.onPrimary, fontSize: 16, fontWeight: '800' }}>Compartir mi {year}</Text></Pressable>
          {shareError && <InlineNotice tone="error">{shareError}</InlineNotice>}
        </> : <View style={[styles.empty, { borderColor: chrome.border }]}><Ionicons name="headset-outline" size={32} color={theme.colors.text} /><Text style={{ color: theme.colors.text, fontSize: 18, fontWeight: '700', textAlign: 'center' }}>Tu próxima canción ya cuenta</Text><Text style={{ color: theme.colors.textSecondary, fontSize: 14, lineHeight: 21, textAlign: 'center' }}>Guardamos el tiempo que realmente escuchas. Las canciones que saltes enseguida no entrarán en tus favoritas.</Text></View>}
        <Text style={[styles.caption, { color: theme.colors.textSecondary, marginTop: 24 }]}>Una reproducción cuenta al escuchar 30 segundos o la mitad de una canción corta. El historial anterior a esta función no se convierte en minutos estimados.</Text>
      </>}
    </View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  content: { paddingHorizontal: 20, width: '100%', maxWidth: 680, alignSelf: 'center' },
  yearList: { gap: 8, paddingBottom: 20 },
  yearChip: { minWidth: 72, minHeight: 48, padding: 12, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  hero: { borderRadius: 28, padding: 24, marginBottom: 14 },
  heroHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  yearNumber: { fontSize: 58, fontWeight: '900', letterSpacing: -3, fontVariant: ['tabular-nums'], flexShrink: 1 },
  heroTitle: { fontSize: 23, lineHeight: 29, fontWeight: '800', marginTop: 12, marginBottom: 24, maxWidth: 300 },
  minutes: { fontSize: 52, fontWeight: '900', letterSpacing: -2, fontVariant: ['tabular-nums'] },
  minutesLabel: { fontSize: 16, fontWeight: '600', marginTop: 2 },
  favorite: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 24, paddingTop: 20, borderTopWidth: 1 },
  caption: { fontSize: 13, lineHeight: 20, marginBottom: 12 },
  totals: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  total: { flexGrow: 1, flexBasis: 88, borderWidth: 1, borderRadius: 18, padding: 14 },
  totalNumber: { fontSize: 27, fontWeight: '800', marginBottom: 4 },
  sectionTitle: { fontSize: 21, fontWeight: '800', letterSpacing: -0.4, marginTop: 32, marginBottom: 16 },
  chart: { padding: 16, borderRadius: 20 },
  monthBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, marginBottom: 12 },
  month: { flex: 1, alignItems: 'center', gap: 8 },
  barSlot: { width: '100%', height: 96, justifyContent: 'flex-end' },
  rankRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14, borderBottomWidth: 1 },
  rank: { width: 18, fontSize: 17, fontWeight: '700', textAlign: 'center' },
  artist: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 18, marginBottom: 8 },
  genreList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  genre: { borderRadius: 12, paddingVertical: 10, paddingHorizontal: 14 },
  share: { minHeight: 56, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 16, borderRadius: 18, marginTop: 28 },
  empty: { marginTop: 16, borderWidth: 1, borderRadius: 24, padding: 24, alignItems: 'center', gap: 16 },
});

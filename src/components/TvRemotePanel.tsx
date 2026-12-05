import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { tvRemoteApi, TvRemoteError, type RemoteTelevision, type TvRemoteAction } from '../api/tvRemote';
import { isTelevision } from '../services/television';
import { useAuthStore } from '../store/authStore';
import { useNetworkStore } from '../store/networkStore';
import { useThemeStore } from '../store/themeStore';
import { getThemeChrome } from '../theme/chrome';
import { InlineNotice, type NoticeTone } from './InlineNotice';

function RemoteButton({ icon, label, disabled, primary, onPress }: {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  disabled: boolean;
  primary?: boolean;
  onPress: () => void;
}) {
  const theme = useThemeStore(state => state.currentTheme);
  const chrome = getThemeChrome(theme);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
      disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, {
        backgroundColor: primary ? theme.colors.primary : pressed ? chrome.pressedSurface : chrome.mutedSurface,
        opacity: disabled ? 0.45 : pressed && primary ? 0.8 : 1,
      }]}>
      <Ionicons name={icon} size={24} color={primary ? chrome.onPrimary : theme.colors.text} />
    </Pressable>
  );
}

export function TvRemotePanel() {
  const token = useAuthStore(state => state.token);
  if (!token || isTelevision || (Platform.OS !== 'android' && Platform.OS !== 'ios')) return null;
  return <RemoteControls key={token} token={token} />;
}

function RemoteControls({ token }: { token: string }) {
  const theme = useThemeStore(state => state.currentTheme);
  const { colors } = theme;
  const chrome = getThemeChrome(theme);
  const offline = useNetworkStore(state => state.isOffline);
  const [televisions, setTelevisions] = useState<RemoteTelevision[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [refresh, setRefresh] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: NoticeTone; text: string } | null>(null);
  const sending = useRef<AbortController | null>(null);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => setForeground(state === 'active'));
    return () => { subscription.remove(); sending.current?.abort(); };
  }, []);

  useEffect(() => {
    if (!foreground || offline) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await tvRemoteApi.list(token, controller.signal);
        if (!controller.signal.aborted) {
          setTelevisions(result.televisions);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
      if (!controller.signal.aborted) timer = setTimeout(() => void read(), 2_500);
    }
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [foreground, offline, refresh, token]);

  const television = televisions?.find(tv => tv.id === selectedId) ??
    televisions?.find(tv => tv.state !== null) ?? televisions?.[0];
  const playback = television?.state;
  const volume = playback?.volume;
  const disabled = waiting || !playback || !foreground || offline || error;

  async function send(action: TvRemoteAction) {
    if (!television || disabled || sending.current || useAuthStore.getState().token !== token) return;
    const request = new AbortController();
    sending.current = request;
    setSelectedId(television.id);
    setWaiting(true);
    setFeedback(null);
    const offlineMessage = 'La TV está sin conexión. Abre Disaylix en la televisión y vuelve a intentarlo.';
    try {
      const result = await tvRemoteApi.send(token, television.id, action, request.signal);
      if (request.signal.aborted) return;
      if (result.status === 'offline') setFeedback({ tone: 'warning', text: offlineMessage });
      if (result.status === 'unconfirmed') setFeedback({ tone: 'warning', text: 'La TV no confirmó la orden. Revisa su estado antes de repetirla.' });
      if (result.status === 'failed') setFeedback({ tone: 'error', text: result.error || 'La TV no pudo ejecutar la orden.' });
    } catch (failure) {
      if (request.signal.aborted) return;
      const code = failure instanceof TvRemoteError ? failure.code : '';
      const message = code === 'tv_offline' ? offlineMessage : code === 'tv_busy' ? 'La TV está atendiendo otra orden.'
        : code === 'tv_not_found' ? 'La TV ya no está vinculada a esta cuenta.' : 'No se pudo confirmar la orden. Revisa la conexión.';
      setFeedback({ tone: 'warning', text: message });
    } finally {
      sending.current = null;
      if (!request.signal.aborted) {
        setRefresh(value => value + 1);
        setWaiting(false);
      }
    }
  }

  const song = playback?.currentSong;
  const canSkip = Boolean(playback?.queue.length);
  const volumePercent = volume ? Math.round(100 * (volume.level - volume.min) / (volume.max - volume.min)) : 0;
  return (
    <View style={[styles.panel, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
      <View style={styles.heading}>
        <Ionicons name="tv-outline" size={24} color={colors.primary} />
        <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>Control de TV</Text>
        {(waiting || (!televisions && !offline && !error)) && <ActivityIndicator accessibilityLabel={waiting ? 'Esperando confirmación de la TV' : 'Buscando televisiones'} color={colors.primary} />}
      </View>
      {(offline || error) && <InlineNotice tone="warning">{offline ? 'Conecta el celular a Internet para usar el control.' : 'No se pudo conectar con el control de TV.'}</InlineNotice>}
      {!offline && !error && televisions?.length === 0 && <Text style={{ color: colors.textSecondary }}>Vincula una TV con esta cuenta desde Dispositivos.</Text>}
      {!!televisions && televisions.length > 1 && (
        <View style={styles.choices}>
          {televisions.map(tv => (
            <Pressable key={tv.id} accessibilityRole="button" disabled={waiting}
              accessibilityLabel={`${tv.name}, ${tv.state ? 'disponible' : 'sin conexión'}`}
              accessibilityState={{ selected: television?.id === tv.id, disabled: waiting }}
              onPress={() => { setSelectedId(tv.id); setShowQueue(false); setFeedback(null); }}
              style={[styles.choice, { borderColor: tv.id === television?.id ? colors.primary : chrome.border, backgroundColor: chrome.mutedSurface }]}>
              <Text style={{ color: colors.text }}>{tv.name}</Text>
              <Text style={{ color: colors.textSecondary }}>{tv.state ? 'Disponible' : 'Sin conexión'}</Text>
            </Pressable>
          ))}
        </View>
      )}
      {television && (
        <>
          {televisions?.length === 1 && <Text style={[styles.deviceName, { color: colors.textSecondary }]}>{television.name}</Text>}
          {!offline && !error && !playback && <Text style={[styles.detail, { color: colors.textSecondary }]}>Sin conexión. Abre Disaylix en la televisión.</Text>}
          {playback && !offline && !error && (
            <>
              <View style={[styles.track, { backgroundColor: chrome.mutedSurface }]}>
                <Text style={[styles.title, { color: colors.text }]} numberOfLines={2}>{song?.title || 'Sin canción activa'}</Text>
                <Text style={[styles.detail, { color: colors.textSecondary }]} numberOfLines={2}>
                  {song ? [playback.isPlaying ? 'Reproduciendo' : 'En pausa', song.artist].filter(Boolean).join(' · ') : 'Elige una canción en la TV.'}
                </Text>
              </View>
              <View style={styles.transport}>
                <RemoteButton label="Canción anterior en la TV" icon="play-skip-back" disabled={disabled || !canSkip} onPress={() => void send({ type: 'previous' })} />
                <RemoteButton label={playback.isPlaying ? 'Pausar en la TV' : 'Reproducir en la TV'} icon={playback.isPlaying ? 'pause' : 'play'} primary
                  disabled={disabled || (!song && !canSkip)} onPress={() => void send({ type: playback.isPlaying ? 'pause' : 'play' })} />
                <RemoteButton label="Canción siguiente en la TV" icon="play-skip-forward" disabled={disabled || !canSkip} onPress={() => void send({ type: 'next' })} />
              </View>
              {volume && <View style={styles.volume}>
                <RemoteButton label="Bajar volumen" icon="volume-low-outline" disabled={disabled || volume.level <= volume.min} onPress={() => void send({ type: 'volume', direction: -1 })} />
                <View style={styles.volumeLabel}>
                  <Text style={[styles.detail, { color: colors.textSecondary, textAlign: 'center' }]}>{volume.source === 'system' ? 'Volumen de la TV' : 'Volumen de Disaylix'}</Text>
                  <Text style={[styles.deviceName, { color: colors.text }]}>{volumePercent}%</Text>
                </View>
                <RemoteButton label="Subir volumen" icon="volume-high-outline" disabled={disabled || volume.level >= volume.max} onPress={() => void send({ type: 'volume', direction: 1 })} />
              </View>}
              {!!playback.queueToken && canSkip && (
                <>
                  <Pressable accessibilityRole="button" accessibilityState={{ expanded: showQueue }} onPress={() => setShowQueue(value => !value)}
                    style={[styles.queueToggle, { borderTopColor: chrome.border }]}>
                    <Text style={[styles.deviceName, { color: colors.text }]}>Cola de la TV</Text>
                    <Ionicons name={showQueue ? 'chevron-up' : 'chevron-down'} size={18} color={colors.text} />
                  </Pressable>
                  {showQueue && playback.queue.map(item => (
                    <Pressable key={item.index} accessibilityRole="button" disabled={disabled}
                      accessibilityState={{ disabled, selected: item.index === playback.currentIndex }}
                      onPress={() => void send({ type: 'select', index: item.index, queueToken: playback.queueToken! })}
                      style={({ pressed }) => [styles.queueItem, { backgroundColor: pressed || item.index === playback.currentIndex ? chrome.mutedSurface : 'transparent' }]}>
                      <Text style={{ color: colors.text }} numberOfLines={2}>{item.title}</Text>
                      {!!item.artist && <Text style={[styles.detail, { color: colors.textSecondary }]} numberOfLines={1}>{item.artist}</Text>}
                    </Pressable>
                  ))}
                </>
              )}
            </>
          )}
        </>
      )}
      {feedback && <InlineNotice tone={feedback.tone}>{feedback.text}</InlineNotice>}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { borderWidth: 1, borderRadius: 20, padding: 16, gap: 12, marginBottom: 12 },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { flexShrink: 1, fontSize: 17, fontWeight: '700' },
  deviceName: { fontSize: 15, fontWeight: '600' },
  detail: { fontSize: 14, lineHeight: 20 },
  choices: { gap: 8 },
  choice: { minHeight: 48, borderRadius: 12, padding: 10, borderWidth: 1, gap: 2 },
  track: { borderRadius: 12, padding: 12, gap: 4 },
  transport: { flexDirection: 'row', justifyContent: 'center', gap: 14 },
  button: { minWidth: 48, minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  volume: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  volumeLabel: { minWidth: 0, flexShrink: 1, alignItems: 'center', gap: 2 },
  queueToggle: { borderTopWidth: StyleSheet.hairlineWidth, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  queueItem: { minHeight: 48, borderRadius: 10, padding: 8, justifyContent: 'center' },
});

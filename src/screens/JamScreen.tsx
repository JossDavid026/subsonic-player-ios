import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, TextInput, ScrollView, Share } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import QRCode from 'react-native-qrcode-svg';
import { authApi, type JamMember, type JamSession } from '../api/auth';
import { useAuthStore, useConfigStore, useThemeStore, usePlayerStore, useDialogStore } from '../store';

interface JamScreenProps {
  navigation?: any;
  route?: { params?: { code?: string } };
}

const JAM_WS_BASE = 'wss://playlists.dvguzman.com/ws/jam';
const STATUS_GREEN = '#1DB954';
const STATUS_AMBER = '#f5b041';

export const JamScreen: React.FC<JamScreenProps> = ({ navigation, route }) => {
  const { currentTheme } = useThemeStore();
  const { token, user } = useAuthStore();
  const { appMode, getCloudFingerprint } = useConfigStore();
  const showMessage = useDialogStore((s) => s.showMessage);
  const player = usePlayerStore((s) => s.player);
  const playSong = usePlayerStore((s) => s.playSong);
  const [session, setSession] = useState<JamSession | null>(null);
  const [members, setMembers] = useState<JamMember[]>([]);
  const [joinCode, setJoinCode] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [queueRevision, setQueueRevision] = useState<number>(1);
  const [queueUpdatedBy, setQueueUpdatedBy] = useState<string | null>(null);
  const [hasRemoteQueueUpdate, setHasRemoteQueueUpdate] = useState(false);
  const [liveSyncEnabled, setLiveSyncEnabled] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [isWsReconnecting, setIsWsReconnecting] = useState(false);
  const playerRef = useRef(player);
  const suppressPushUntilRef = useRef(0);
  const lastPushedRef = useRef<{ key: string; at: number } | null>(null);
  const lastImmediateStateRef = useRef('');
  const lastRemoteSeekAtRef = useRef(0);
  const lastRemoteToggleAtRef = useRef(0);
  const autoJoinDoneRef = useRef(false);
  const jamWsRef = useRef<WebSocket | null>(null);
  const queueRevisionRef = useRef(queueRevision);
  const wsReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wsReconnectAttemptRef = useRef(0);
  const wsShouldReconnectRef = useRef(true);
  const deepLinkCode = String(route?.params?.code || '').trim().toUpperCase();

  const cloudFingerprint = useMemo(() => getCloudFingerprint(), [appMode, getCloudFingerprint]);
  const canUseJam = Boolean(token && user && appMode === 'cloud' && cloudFingerprint);
  const isHost = Boolean(session && user?.email && session.hostEmail?.toLowerCase() === user.email.toLowerCase());
  const inviteDeepLink = session ? `subsonic-player://jam?code=${encodeURIComponent(session.code)}` : '';

  useEffect(() => {
    playerRef.current = player;
  }, [player]);

  useEffect(() => {
    queueRevisionRef.current = queueRevision;
  }, [queueRevision]);

  const wsStatus = useMemo(() => {
    if (wsConnected) {
      return {
        label: 'Conectado',
        detail: 'La sesión está sincronizando en tiempo real.',
        color: STATUS_GREEN,
      };
    }
    if (isWsReconnecting) {
      return {
        label: 'Reconectando',
        detail: 'Intentando recuperar la conexión en segundo plano.',
        color: STATUS_AMBER,
      };
    }
    return {
      label: 'Modo compatibilidad',
      detail: 'La sesión sigue funcionando por sondeo silencioso.',
      color: currentTheme.colors.textSecondary,
    };
  }, [currentTheme.colors.textSecondary, isWsReconnecting, wsConnected]);

  const syncStatus = useMemo(() => {
    if (!session) return null;
    if (liveSyncEnabled && isHost) {
      return 'Controlas reproducción, pausa y cola para el resto de participantes.';
    }
    if (liveSyncEnabled && !isHost) {
      return 'Sincronizando: este dispositivo sigue al host automáticamente.';
    }
    return 'Modo manual: puedes traer la cola compartida cuando quieras.';
  }, [isHost, liveSyncEnabled, session]);

  const participantsSummary = useMemo(() => {
    const host = members.find((member) => member.role === 'host') || null;
    const listeners = members.filter((member) => member.role !== 'host');
    return { host, listeners };
  }, [members]);

  const getMemberPresence = (member: JamMember) => {
    const lastSeen = member.lastSeenAt ? Date.parse(member.lastSeenAt) : 0;
    if (!lastSeen) {
      return { label: 'Sincronizando', color: STATUS_AMBER };
    }
    const ageMs = Date.now() - lastSeen;
    if (ageMs < 20_000) {
      return { label: 'Activo', color: STATUS_GREEN };
    }
    if (ageMs < 90_000) {
      return { label: 'Reconectando', color: STATUS_AMBER };
    }
    return { label: 'En espera', color: currentTheme.colors.textSecondary };
  };

  const applyRemoteQueueUpdate = async (queue: any, now: number) => {
    const remoteSongs = Array.isArray(queue?.songs) ? queue.songs : [];
    if (remoteSongs.length === 0) return;
    const remoteCurrentSongId = queue?.currentSongId || remoteSongs[0]?.id;
    const remotePos = Number(queue?.positionMs || 0);
    const remotePlaying = Boolean(queue?.isPlaying);
    const remoteUpdatedAtMs = Date.parse(String(queue?.updatedAt || '')) || now;
    const expectedRemotePos = remotePlaying
      ? remotePos + Math.max(0, now - remoteUpdatedAtMs)
      : remotePos;
    const local = playerRef.current;
    const localIds = (local.queue || []).map((s: any) => s.id).join('|');
    const remoteIds = remoteSongs.map((s: any) => s.id).join('|');
    const needQueueReload = localIds !== remoteIds;
    const needSongChange = local.currentSong?.id !== remoteCurrentSongId;
    if (needQueueReload || needSongChange) {
      const target = remoteSongs.find((s: any) => s.id === remoteCurrentSongId) || remoteSongs[0];
      await playSong(target, remoteSongs);
    }
    const refreshed = usePlayerStore.getState().player;
    const nowAfterApply = Date.now();
    const driftMs = Math.abs(Number(refreshed.position || 0) - expectedRemotePos);
    if (driftMs > 5000 && nowAfterApply - lastRemoteSeekAtRef.current > 10000) {
      await usePlayerStore.getState().seekTo(expectedRemotePos);
      lastRemoteSeekAtRef.current = nowAfterApply;
    }
    if (
      remotePlaying !== refreshed.isPlaying &&
      nowAfterApply - lastRemoteToggleAtRef.current > 3000
    ) {
      await usePlayerStore.getState().togglePlay();
      lastRemoteToggleAtRef.current = nowAfterApply;
    }
    suppressPushUntilRef.current = Date.now() + 2200;
    setHasRemoteQueueUpdate(false);
  };

  useEffect(() => {
    if (!deepLinkCode) return;
    setJoinCode(deepLinkCode);
    autoJoinDoneRef.current = false;
  }, [deepLinkCode]);

  useEffect(() => {
    if (!session || !token) return;
    const id = setInterval(async () => {
      try {
        const now = Date.now();
        const next = await authApi.getJamSession(token, session.code);
        setSession(next.session);
        setMembers(next.members || []);
        const q = await authApi.getJamQueue(token, session.code);
        const nextRevision = Number(q?.queue?.revision || 1);
        if (nextRevision > queueRevision) {
          setQueueRevision(nextRevision);
          const updatedBy = q?.queue?.updatedByEmail || null;
          setQueueUpdatedBy(updatedBy);
          if (updatedBy && updatedBy !== user?.email) {
            if (!liveSyncEnabled) setHasRemoteQueueUpdate(true);
            if (liveSyncEnabled) {
              await applyRemoteQueueUpdate(q?.queue, now);
            }
          }
        }

        if (liveSyncEnabled && isHost && now >= suppressPushUntilRef.current) {
          const local = playerRef.current;
          if (local.queue && local.queue.length > 0) {
            const payload = {
              songs: local.queue,
              currentSongId: local.currentSong?.id || local.queue[0]?.id || null,
              positionMs: Math.max(0, Math.floor(Number(local.position || 0))),
              isPlaying: Boolean(local.isPlaying),
            };
            const ids = payload.songs.map((s: any) => s.id).join('|');
            const key = `${ids}|${payload.currentSongId || ''}|${payload.isPlaying ? 1 : 0}|${Math.floor(payload.positionMs / 6000)}`;
            const prev = lastPushedRef.current;
            if (!prev || prev.key !== key || now - prev.at > 8000) {
              const saved = await authApi.setJamQueue(token, session.code, payload);
              setQueueRevision(Number(saved.queue?.revision || queueRevisionRef.current));
              setQueueUpdatedBy(saved.queue?.updatedByEmail || user?.email || null);
              lastPushedRef.current = { key, at: now };
            }
          }
        }
      } catch {
        // Ignore periodic refresh errors to avoid UI spam.
      }
    }, 2000);
    return () => clearInterval(id);
  }, [session, token, user?.email, liveSyncEnabled, playSong, isHost]);

  useEffect(() => {
    if (!session?.code || !token) return;
    wsShouldReconnectRef.current = true;
    const wsUrl = `${JAM_WS_BASE}?code=${encodeURIComponent(session.code)}&token=${encodeURIComponent(token)}`;
    const connect = () => {
      const ws = new WebSocket(wsUrl);
      jamWsRef.current = ws;
      ws.onopen = () => {
        wsReconnectAttemptRef.current = 0;
        setWsConnected(true);
        setIsWsReconnecting(false);
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (!wsShouldReconnectRef.current) return;
        const attempt = Math.min(wsReconnectAttemptRef.current + 1, 6);
        wsReconnectAttemptRef.current = attempt;
        setIsWsReconnecting(true);
        const delay = Math.min(1000 * (2 ** (attempt - 1)), 10000);
        if (wsReconnectTimerRef.current) clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = setTimeout(connect, delay);
      };
      ws.onerror = () => {
        setWsConnected(false);
        setIsWsReconnecting(true);
      };
      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(String(evt.data || '{}'));
          if (data?.type !== 'jam_queue_updated' || !data?.queue) return;
          const updatedBy = data.queue?.updatedByEmail || null;
          setQueueUpdatedBy(updatedBy);
          setQueueRevision(Number(data.queue?.revision || queueRevisionRef.current));
          if (updatedBy && updatedBy !== user?.email) {
            if (!liveSyncEnabled) {
              setHasRemoteQueueUpdate(true);
              return;
            }
            applyRemoteQueueUpdate(data.queue, Date.now()).catch(() => {});
          }
        } catch {
          // ignore malformed ws frames
        }
      };
    };
    connect();
    return () => {
      wsShouldReconnectRef.current = false;
      if (wsReconnectTimerRef.current) {
        clearTimeout(wsReconnectTimerRef.current);
        wsReconnectTimerRef.current = null;
      }
      const currentWs = jamWsRef.current;
      jamWsRef.current = null;
      try {
        currentWs?.close?.();
      } catch {}
      setWsConnected(false);
      setIsWsReconnecting(false);
    };
  }, [session?.code, token, liveSyncEnabled, user?.email]);

  useEffect(() => {
    if (!session || !token || !liveSyncEnabled || !isHost) return;
    const songs = player.queue || [];
    if (songs.length === 0) return;
    const stateKey = `${session.code}|${player.currentSong?.id || songs[0]?.id || ''}|${player.isPlaying ? 1 : 0}`;
    if (lastImmediateStateRef.current === stateKey) return;
    lastImmediateStateRef.current = stateKey;

    const now = Date.now();
    const payload = {
      songs,
      currentSongId: player.currentSong?.id || songs[0]?.id || null,
      positionMs: Math.max(0, Math.floor(Number(player.position || 0))),
      isPlaying: Boolean(player.isPlaying),
    };

    authApi.setJamQueue(token, session.code, payload)
      .then((saved) => {
        setQueueRevision(Number(saved.queue?.revision || queueRevisionRef.current));
        setQueueUpdatedBy(saved.queue?.updatedByEmail || user?.email || null);
        lastPushedRef.current = { key: stateKey, at: now };
      })
      .catch(() => {
        // Ignore transient network errors; periodic sync will retry.
      });
  }, [session?.code, token, liveSyncEnabled, isHost, player.isPlaying, player.currentSong?.id]);

  const assertReady = (): boolean => {
    if (!token) {
      showMessage('Sesión requerida', 'Inicia sesión para usar Jam.');
      return false;
    }
    if (appMode !== 'cloud') {
      showMessage('Disponible en Nube', 'Jam está disponible en modo Nube/Navidrome.');
      return false;
    }
    if (!cloudFingerprint) {
      showMessage('Navidrome no configurado', 'Configura tu servidor en modo Nube para usar Jam.');
      return false;
    }
    return true;
  };

  const handleCreate = async () => {
    if (!assertReady() || !token || !cloudFingerprint) return;
    setIsLoading(true);
    try {
      const created = await authApi.createJamSession(token, {
        mode: 'cloud',
        cloudFingerprint,
        displayName: user?.name || user?.email || 'Invitado',
      });
      setSession(created.session);
      const details = await authApi.getJamSession(token, created.session.code);
      setMembers(details.members || []);
      const queue = await authApi.getJamQueue(token, created.session.code);
      setQueueRevision(Number(queue.queue?.revision || 1));
      setQueueUpdatedBy(queue.queue?.updatedByEmail || null);
      setHasRemoteQueueUpdate(false);
      showMessage('Jam creada', `Tu sesión está lista. Comparte el código ${created.session.code} o el QR para que se unan.`);
    } catch {
      showMessage('No se pudo crear Jam', 'Intenta de nuevo en unos segundos.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoin = async () => {
    if (!assertReady() || !token || !cloudFingerprint) return;
    const code = joinCode.trim().toUpperCase();
    if (!code) {
      showMessage('Código requerido', 'Ingresa un código para unirte.');
      return;
    }
    setIsLoading(true);
    try {
      const joined = await authApi.joinJamSession(token, code, {
        cloudFingerprint,
        displayName: user?.name || user?.email || 'Invitado',
      });
      setSession(joined.session);
      setMembers(joined.members || []);
      const queue = await authApi.getJamQueue(token, joined.session.code);
      setQueueRevision(Number(queue.queue?.revision || 1));
      setQueueUpdatedBy(queue.queue?.updatedByEmail || null);
      setHasRemoteQueueUpdate(false);
      showMessage('Ya entraste', `Ahora formas parte del Jam ${joined.session.code}.`);
    } catch (e) {
      const raw = String((e as any)?.message || '');
      if (raw.includes('cloud_mismatch')) {
        showMessage('Nube distinta', 'Solo puedes unirte si ambos usan la misma nube Navidrome.');
      } else if (raw.includes('jam_session_not_found')) {
        showMessage('Código inválido', 'No se encontró una sesión activa con ese código.');
      } else {
        showMessage('No se pudo unir', 'Revisa el código e intenta nuevamente.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!deepLinkCode || autoJoinDoneRef.current) return;
    if (!canUseJam) return;
    autoJoinDoneRef.current = true;
    handleJoin().catch(() => {
      autoJoinDoneRef.current = false;
    });
  }, [deepLinkCode, canUseJam]);

  const handlePushQueue = async () => {
    if (!session || !token) return;
    if (!isHost) {
      showMessage('Solo host', 'Solo el host puede actualizar la cola del Jam en sincronización en vivo.');
      return;
    }
    const songs = player.queue || [];
    if (songs.length === 0) {
      showMessage('Cola vacía', 'No tienes canciones en cola para compartir.');
      return;
    }
    setIsLoading(true);
    try {
      const saved = await authApi.setJamQueue(token, session.code, {
        songs,
        currentSongId: player.currentSong?.id || songs[0]?.id || null,
        positionMs: Math.max(0, Math.floor(Number(player.position || 0))),
        isPlaying: Boolean(player.isPlaying),
      });
      setQueueRevision(Number(saved.queue?.revision || queueRevision));
      setQueueUpdatedBy(saved.queue?.updatedByEmail || user?.email || null);
      setHasRemoteQueueUpdate(false);
      showMessage('Cola compartida', `Se enviaron ${songs.length} canciones al Jam.`);
    } catch {
      showMessage('No se pudo compartir la cola', 'Hubo un problema al sincronizar la cola.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleInviteNearby = async () => {
    if (!session) return;
    const message =
      `Unete a mi Jam en Subsonic Player.\n` +
      `Codigo: ${session.code}\n` +
      `Abre directo con este enlace:\n${inviteDeepLink}\n` +
      `Si no abre, entra a Jam > Unirme e ingresa el codigo.`;
    try {
      await Share.share({ message, title: `Invitacion Jam ${session.code}`, url: inviteDeepLink });
    } catch {
      showMessage('No se pudo compartir', 'Intenta copiar manualmente el código de Jam.');
    }
  };

  const handlePullQueue = async () => {
    if (!session || !token) return;
    setIsLoading(true);
    try {
      const q = await authApi.getJamQueue(token, session.code);
      const songs = Array.isArray(q?.queue?.songs) ? q.queue.songs : [];
      if (songs.length === 0) {
        showMessage('Jam sin cola', 'Aún no hay una cola compartida en esta sesión.');
        return;
      }
      const currentId = q?.queue?.currentSongId || songs[0]?.id;
      const target = songs.find((s: any) => s.id === currentId) || songs[0];
      await playSong(target, songs);
      const pos = Number(q?.queue?.positionMs || 0);
      if (pos > 0) await usePlayerStore.getState().seekTo(pos);
      const shouldPlay = Boolean(q?.queue?.isPlaying);
      const refreshed = usePlayerStore.getState().player;
      if (shouldPlay !== refreshed.isPlaying) {
        await usePlayerStore.getState().togglePlay();
      }
      setQueueRevision(Number(q?.queue?.revision || queueRevision));
      setQueueUpdatedBy(q?.queue?.updatedByEmail || null);
      setHasRemoteQueueUpdate(false);
      showMessage('Cola sincronizada', `Se cargaron ${songs.length} canciones del Jam.`);
    } catch {
      showMessage('No se pudo cargar la cola', 'No fue posible traer la cola compartida ahora.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <ScrollView style={[styles.container, { backgroundColor: currentTheme.colors.background }]} contentContainerStyle={styles.content}>
      <Text style={[styles.title, { color: currentTheme.colors.text }]}>Jam (beta)</Text>
      <Text style={[styles.subtitle, { color: currentTheme.colors.textSecondary }]}>
        Escucha con otros usuarios en la misma nube Navidrome, con sincronización más clara y estable.
      </Text>

      {!canUseJam && (
        <View style={[styles.card, { backgroundColor: currentTheme.colors.surface }]}>
          <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary }]}>
            Para usar Jam necesitas iniciar sesión, estar en modo Nube y tener Navidrome configurado.
          </Text>
          <TouchableOpacity style={[styles.button, { backgroundColor: currentTheme.colors.primary }]} onPress={() => navigation?.navigate('ServerConfig')}>
            <Text style={[styles.buttonText, { color: currentTheme.colors.black }]}>Ir a Configuración</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={[styles.card, { backgroundColor: currentTheme.colors.surface }]}>
        <View style={styles.cardHeaderRow}>
          <View style={styles.cardHeaderCopy}>
            <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Entrar o crear</Text>
            <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary }]}>
              Comparte un código o entra directamente con un QR.
            </Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: currentTheme.colors.background }]}>
            <Text style={[styles.statusBadgeText, { color: currentTheme.colors.textSecondary }]}>Jam beta</Text>
          </View>
        </View>

        <TouchableOpacity style={[styles.button, { backgroundColor: currentTheme.colors.primary }]} onPress={handleCreate} disabled={isLoading || !canUseJam}>
          <Ionicons name="add-circle-outline" size={18} color={currentTheme.colors.black} />
          <Text style={[styles.buttonText, { color: currentTheme.colors.black }]}>Crear Jam</Text>
        </TouchableOpacity>

        <View style={styles.row}>
          <TextInput
            value={joinCode}
            onChangeText={setJoinCode}
            autoCapitalize="characters"
            placeholder="Código (ej. 4Y5VAB)"
            placeholderTextColor={currentTheme.colors.textSecondary}
            style={[
              styles.input,
              {
                backgroundColor: currentTheme.colors.background,
                color: currentTheme.colors.text,
                borderColor: currentTheme.colors.surface,
              },
            ]}
          />
          <TouchableOpacity style={[styles.joinButton, { backgroundColor: currentTheme.colors.surface }]} onPress={handleJoin} disabled={isLoading || !canUseJam}>
            <Text style={{ color: currentTheme.colors.text, fontWeight: '700' }}>Unirme</Text>
          </TouchableOpacity>
        </View>
      </View>

      {session && (
        <View style={[styles.card, { backgroundColor: currentTheme.colors.surface }]}>
          <View style={styles.sessionHero}>
            <View style={styles.sessionHeroCopy}>
              <Text style={[styles.sessionEyebrow, { color: currentTheme.colors.textSecondary }]}>Sesión activa</Text>
              <Text style={[styles.sectionTitle, { color: currentTheme.colors.text }]}>Jam {session.code}</Text>
              <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary }]}>
                {isHost ? 'Eres el host de esta sesión.' : `Host: ${session.hostEmail}`}
              </Text>
            </View>
            <View style={[styles.connectionPill, { backgroundColor: currentTheme.colors.background }]}>
              <View style={[styles.connectionDot, { backgroundColor: wsStatus.color }]} />
              <Text style={[styles.connectionPillText, { color: currentTheme.colors.text }]}>{wsStatus.label}</Text>
            </View>
          </View>

          <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary }]}>{wsStatus.detail}</Text>

          {syncStatus ? (
            <View style={[styles.infoBanner, { backgroundColor: currentTheme.colors.background }]}>
              <Ionicons name={liveSyncEnabled ? 'radio-outline' : 'sync-outline'} size={16} color={currentTheme.colors.primary} />
              <Text style={[styles.infoBannerText, { color: currentTheme.colors.text }]}>{syncStatus}</Text>
            </View>
          ) : null}

          <View style={styles.qrWrap}>
            <View style={styles.qrCard}>
              <QRCode value={inviteDeepLink} size={144} />
            </View>
            <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary, textAlign: 'center' }]}>
              Escanea este QR para abrir la app y entrar directo al Jam.
            </Text>
          </View>

          <View style={styles.row}>
            <TouchableOpacity
              style={[styles.button, { flex: 1, backgroundColor: currentTheme.colors.primary }]}
              onPress={handlePushQueue}
              disabled={isLoading || !isHost}
            >
              <Text style={[styles.buttonText, { color: currentTheme.colors.black }]}>
                {isHost ? 'Enviar mi cola' : 'Solo host'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.button, { flex: 1, backgroundColor: currentTheme.colors.surface, borderWidth: 1, borderColor: currentTheme.colors.textSecondary }]}
              onPress={handlePullQueue}
              disabled={isLoading}
            >
              <Text style={[styles.buttonText, { color: currentTheme.colors.text }]}>Cargar cola Jam</Text>
            </TouchableOpacity>
          </View>

          <TouchableOpacity
            style={[styles.button, { backgroundColor: currentTheme.colors.surface, borderWidth: 1, borderColor: currentTheme.colors.textSecondary }]}
            onPress={handleInviteNearby}
          >
            <Ionicons name="qr-code-outline" size={18} color={currentTheme.colors.text} />
            <Text style={[styles.buttonText, { color: currentTheme.colors.text }]}>Compartir invitación</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.button, { backgroundColor: liveSyncEnabled ? STATUS_GREEN : currentTheme.colors.surface, borderWidth: 1, borderColor: currentTheme.colors.textSecondary }]}
            onPress={() => setLiveSyncEnabled((v) => !v)}
          >
            <Text style={[styles.buttonText, { color: liveSyncEnabled ? '#fff' : currentTheme.colors.text }]}>
              {liveSyncEnabled ? 'Sync en vivo: ACTIVO' : 'Activar sync en vivo'}
            </Text>
          </TouchableOpacity>

          {hasRemoteQueueUpdate && (
            <View style={[styles.infoBanner, { backgroundColor: currentTheme.colors.background }]}>
              <Ionicons name="sparkles-outline" size={16} color={currentTheme.colors.primary} />
              <Text style={[styles.infoBannerText, { color: currentTheme.colors.text }]}>
                {queueUpdatedBy || 'Otro miembro'} actualizó la sesión.
                {liveSyncEnabled ? ' Se aplicará automáticamente.' : ' Pulsa "Cargar cola Jam" para traer el cambio.'}
              </Text>
            </View>
          )}

          {!hasRemoteQueueUpdate && queueUpdatedBy && (
            <Text style={[styles.cardText, { color: currentTheme.colors.textSecondary }]}>
              Última actualización de cola: {queueUpdatedBy}
            </Text>
          )}

          <Text style={[styles.sectionTitle, { color: currentTheme.colors.text, marginTop: 8 }]}>Participantes</Text>

          {participantsSummary.host ? (
            <View style={[styles.memberCard, { backgroundColor: currentTheme.colors.background }]}>
              <View style={styles.memberLeading}>
                <View style={[styles.memberIconWrap, { backgroundColor: currentTheme.colors.surface }]}>
                  <Ionicons name="star" size={16} color={currentTheme.colors.primary} />
                </View>
                <View style={styles.memberCopy}>
                  <Text style={[styles.memberName, { color: currentTheme.colors.text }]} numberOfLines={1}>
                    {participantsSummary.host.displayName}
                  </Text>
                  <Text style={[styles.memberRole, { color: currentTheme.colors.textSecondary }]}>Host</Text>
                </View>
              </View>
              <View style={[styles.memberStatusPill, { backgroundColor: '#1DB95422' }]}>
                <Text style={[styles.memberStatusText, { color: STATUS_GREEN }]}>Controla la sesión</Text>
              </View>
            </View>
          ) : null}

          {participantsSummary.listeners.map((m) => {
            const presence = getMemberPresence(m);
            return (
              <View key={`${m.userId}-${m.joinedAt || ''}`} style={[styles.memberCard, { backgroundColor: currentTheme.colors.background }]}>
                <View style={styles.memberLeading}>
                  <View style={[styles.memberIconWrap, { backgroundColor: currentTheme.colors.surface }]}>
                    <Ionicons name="person" size={16} color={currentTheme.colors.textSecondary} />
                  </View>
                  <View style={styles.memberCopy}>
                    <Text style={[styles.memberName, { color: currentTheme.colors.text }]} numberOfLines={1}>
                      {m.displayName}
                    </Text>
                    <Text style={[styles.memberRole, { color: currentTheme.colors.textSecondary }]}>Oyente</Text>
                  </View>
                </View>
                <View style={[styles.memberStatusPill, { backgroundColor: `${presence.color}22` }]}>
                  <Text style={[styles.memberStatusText, { color: presence.color }]}>{presence.label}</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 20, gap: 14 },
  title: { fontSize: 28, fontWeight: '700', marginTop: 8 },
  subtitle: { fontSize: 14, lineHeight: 20 },
  card: { borderRadius: 20, padding: 16, gap: 12 },
  cardText: { fontSize: 13, lineHeight: 18 },
  cardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  cardHeaderCopy: { flex: 1 },
  statusBadge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  statusBadgeText: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  button: { borderRadius: 12, paddingVertical: 12, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8 },
  buttonText: { fontWeight: '700' },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 11, borderWidth: 1 },
  joinButton: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, borderWidth: 1, borderColor: '#555' },
  sectionTitle: { fontWeight: '700', fontSize: 16 },
  sessionHero: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  sessionHeroCopy: { flex: 1 },
  sessionEyebrow: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 4 },
  connectionPill: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  connectionDot: { width: 8, height: 8, borderRadius: 4 },
  connectionPillText: { fontSize: 12, fontWeight: '700' },
  infoBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 12 },
  infoBannerText: { fontSize: 13, flex: 1, lineHeight: 18 },
  qrWrap: { alignItems: 'center', gap: 10, paddingVertical: 6 },
  qrCard: { borderRadius: 20, padding: 16, backgroundColor: '#ffffff' },
  memberCard: { borderRadius: 16, padding: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  memberLeading: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 },
  memberIconWrap: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  memberCopy: { flex: 1 },
  memberName: { fontSize: 14, fontWeight: '700' },
  memberRole: { fontSize: 12, marginTop: 2 },
  memberStatusPill: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  memberStatusText: { fontSize: 11, fontWeight: '700' },
});

export default JamScreen;

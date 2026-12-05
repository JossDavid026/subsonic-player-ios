import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  Platform,
  RefreshControl,
  useWindowDimensions,
} from 'react-native';
import { Camera, CameraView } from 'expo-camera';
import { Ionicons } from '@expo/vector-icons';
import { PlaybackDevices, iconForDevice } from '../components/PlaybackDevices';
import { TvRemotePanel } from '../components/TvRemotePanel';
import { ScreenHeader } from '../components/ScreenHeader';
import { useThemeStore } from '../store';
import { useAuthStore } from '../store/authStore';
import { useDeviceStore, type RemoteAvailabilityMode } from '../store/deviceStore';
import { authApi, isSessionRejected, type DeviceSession } from '../api/auth';
import { deviceRequest, probePlaybackDevice } from '../api/devices';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { TvPairingService, TV_PAIRING_CODE_LENGTH } from '../services/TvPairingService';
import { getThemeChrome } from '../theme/chrome';
import { useConfigStore } from '../store/configStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InlineNotice, type NoticeTone } from '../components/InlineNotice';

const AVAILABILITY_OPTIONS: Array<{
  value: RemoteAvailabilityMode;
  label: string;
  detail: string;
  icon: keyof typeof Ionicons.glyphMap;
}> = [
  { value: 'foreground', label: 'Solo al abrir', detail: 'Sin actividad permanente', icon: 'phone-portrait-outline' },
  { value: 'playback', label: 'Al reproducir', detail: 'Disponible mientras suena música', icon: 'musical-note-outline' },
  { value: 'always', label: 'Siempre', detail: 'Mantiene una notificación visible', icon: 'radio-outline' },
];

function relativeActivity(value: number | null, now: number): string {
  if (!value) return 'Todavía sin actividad';
  const seconds = Math.max(0, Math.round((now - value) / 1000));
  if (seconds < 5) return 'Ahora mismo';
  if (seconds < 60) return `Hace ${seconds} s`;
  return `Hace ${Math.round(seconds / 60)} min`;
}

export const DevicesScreen = ({ navigation }: any) => {
  const focused = useIsFocused();
  const [hasPermission, setHasPermission] = useState<boolean | null>(null);
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [manualCode, setManualCode] = useState('');
  const [sessions, setSessions] = useState<DeviceSession[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [showTvPairing, setShowTvPairing] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const [testingConnection, setTestingConnection] = useState(false);
  const [agentToken, setAgentToken] = useState<string | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [probeResult, setProbeResult] = useState<{ tone: NoticeTone; message: string } | null>(null);
  const [now, setNow] = useState(Date.now);
  const requestRevision = useRef(0);
  const probing = useRef(false);
  const { width, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const wide = width >= 850 && fontScale <= 1.25;
  const appMode = useConfigStore(state => state.appMode);
  const isConfigured = useConfigStore(state => state.isConfigured);

  const token = useAuthStore((state) => state.token);
  const { currentTheme } = useThemeStore();
  const colors = currentTheme.colors;
  const chrome = getThemeChrome(currentTheme);
  const {
    connected,
    deviceId,
    availabilityMode,
    backgroundServiceActive,
    lastHeartbeatAt,
    lastCommand,
    setAvailabilityMode,
    devices,
    error: connectionError,
  } = useDeviceStore();
  const currentDevice = devices.find(device => device.deviceId === deviceId);
  const cloudReady = Boolean(token) && appMode === 'cloud' && isConfigured;
  const recentlyConnected = cloudReady && connected && lastHeartbeatAt !== null && now - lastHeartbeatAt < 60_000;
  const connectionLabel = !token ? 'Sin sesión' : !cloudReady ? 'Modo local' : recentlyConnected ? 'Disponible' : 'Sin conexión';
  const options = Platform.OS === 'android' ? AVAILABILITY_OPTIONS : AVAILABILITY_OPTIONS.slice(0, 1);

  const refreshSessions = useCallback(async () => {
    const revision = ++requestRevision.current;
    setLoadingSessions(true);
    setSessionsError(null);
    if (!token) {
      setSessions([]);
      setLoadingSessions(false);
      return;
    }
    try {
      const { sessions: list } = await authApi.listSessions(token);
      if (revision === requestRevision.current) setSessions(list);
    } catch (error) {
      if (isSessionRejected(error)) {
        await useAuthStore.getState().invalidateSession(token);
      } else if (revision === requestRevision.current) {
        setSessionsError('No se pudieron consultar los accesos. Desliza para reintentar.');
      }
    } finally {
      if (revision === requestRevision.current) setLoadingSessions(false);
    }
  }, [token]);

  useEffect(() => {
    setAgentToken(null);
    setSessions([]);
    setProbeResult(null);
    setScanning(false);
    setManualCode('');
    void refreshSessions();
    return () => { requestRevision.current += 1; };
  }, [refreshSessions]);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const change = (state: string) => {
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (state === 'active') {
        setNow(Date.now());
        timer = setInterval(() => setNow(Date.now()), 5000);
      }
    };
    change(AppState.currentState);
    const listener = AppState.addEventListener('change', change);
    return () => { if (timer !== null) clearInterval(timer); listener.remove(); };
  }, []);

  useFocusEffect(useCallback(() => {
    if (!cloudReady || !token) return;
    let current = true;
    void deviceRequest(token, '/v1/devices').then(({ devices: list }) => {
      if (current && useAuthStore.getState().token === token) useDeviceStore.setState({ devices: list });
    }).catch(() => {});
    return () => { current = false; };
  }, [cloudReady, token]));

  useEffect(() => {
    if (!scanning) return;
    Camera.requestCameraPermissionsAsync()
      .then(({ status }) => setHasPermission(status === 'granted'))
      .catch(() => setHasPermission(false));
  }, [scanning]);

  const approve = async (code: string) => {
    if (!token) {
      Alert.alert('Inicia sesión', 'Para vincular una televisión necesitas una sesión de tu cuenta.');
      return;
    }
    setBusy(true);
    try {
      const { deviceName } = await authApi.approveTvPairing(token, code);
      setManualCode('');
      setScanning(false);
      await refreshSessions();
      Alert.alert('Televisión vinculada', `${deviceName || 'La televisión'} ya puede acceder a tu biblioteca.`);
    } catch (error: any) {
      if (isSessionRejected(error)) {
        await useAuthStore.getState().invalidateSession(token);
        return;
      }
      const message = String(error?.message || '');
      Alert.alert(
        'No se pudo vincular',
        message.includes('404')
          ? 'Ese código no existe o ya caducó. Genera uno nuevo en la televisión.'
          : message.includes('429') ? 'Demasiados intentos. Espera unos minutos.' : 'No se pudo completar la vinculación.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleBarCodeScanned = ({ data }: any) => {
    if (busy) return;
    const { value: code, error } = TvPairingService.parseOffer(data);
    if (!code) {
      Alert.alert('Código QR inválido', error || 'Este código no pertenece a Disaylix TV.');
      return;
    }
    void approve(code);
  };

  const connectJarvis = async () => {
    if (!token) return;
    setBusy(true);
    try {
      const { token: issued } = await authApi.createAgentSession(token, 'Jarvis');
      if (useAuthStore.getState().token !== token) return;
      setAgentToken(issued);
      await refreshSessions();
    } catch (error: any) {
      const message = String(error?.message || '');
      Alert.alert(
        'No se pudo crear el token',
        message.includes('403')
          ? 'Esta sesión no puede emitir tokens. Entra con tu correo y contraseña en este dispositivo.'
          : 'No se pudo contactar con el servidor de la cuenta.',
      );
    } finally {
      setBusy(false);
    }
  };

  const revoke = (session: DeviceSession) => {
    if (!token) return;
    Alert.alert(
      'Revocar acceso',
      `${session.deviceName || 'Este dispositivo'} dejará de poder acceder a tu cuenta y a tu servidor.`,
      [
        { text: 'Cancelar', style: 'cancel' },
        {
          text: 'Revocar',
          style: 'destructive',
          onPress: async () => {
            try {
              await authApi.revokeSession(token, session.id);
              await refreshSessions();
            } catch {
              Alert.alert('Error', 'No se pudo revocar el acceso.');
            }
          },
        },
      ],
    );
  };

  const testConnection = async () => {
    if (!token || !deviceId || !cloudReady || probing.current) return;
    probing.current = true;
    setTestingConnection(true);
    setProbeResult(null);
    try {
      const result = await probePlaybackDevice(token, deviceId);
      if (useAuthStore.getState().token !== token) return;
      if (result.status === 'completed') {
        setProbeResult({ tone: 'success', message: 'Conexión comprobada. Este reproductor recibió y confirmó la prueba.' });
      } else if (result.status === 'failed' || result.status === 'expired') {
        setProbeResult({ tone: 'error', message: result.result?.error || 'El reproductor no pudo confirmar la prueba.' });
      } else {
        setProbeResult({ tone: 'warning', message: 'Prueba enviada. Aún no hay confirmación; mantén la app abierta y vuelve a comprobar la conexión.' });
      }
    } catch (error) {
      setProbeResult({ tone: 'error', message: String((error as Error).message) });
    } finally {
      setTestingConnection(false);
      probing.current = false;
    }
  };

  const renderScanner = () => {
    if (hasPermission === false) {
      return (
        <View style={[styles.scannerFallback, { backgroundColor: colors.background }]}>
          <Text style={[styles.centeredText, { color: colors.text }]}>Habilita la cámara en los ajustes de Android o escribe el código a mano.</Text>
        </View>
      );
    }
    if (hasPermission === null) {
      return <View style={[styles.scannerFallback, { backgroundColor: colors.background }]}><ActivityIndicator color={colors.primary} /></View>;
    }
    return (
      <View style={styles.cameraContainer}>
        <CameraView
          onBarcodeScanned={busy ? undefined : handleBarCodeScanned}
          barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          style={StyleSheet.absoluteFillObject}
        />
        <View style={styles.overlay}>
          <View style={[styles.scanBox, { borderColor: colors.primary }]} />
          <Text style={styles.scanText}>Apunta al código QR de la televisión</Text>
        </View>
      </View>
    );
  };

  const normalizedManualCode = TvPairingService.normalizeCode(manualCode);
  const canApprove = Boolean(token) && !busy && normalizedManualCode.length === TV_PAIRING_CODE_LENGTH;
  const hasJarvis = sessions.some(session => session.deviceKind === 'agent' && session.deviceName?.trim().toLowerCase() === 'jarvis');
  const jarvisLabel = loadingSessions ? 'Consultando…' : sessionsError ? 'Sin verificar' : hasJarvis ? 'Token creado' : 'Sin configurar';

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(24, insets.bottom), paddingLeft: insets.left, paddingRight: insets.right }]}
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={loadingSessions} onRefresh={() => void refreshSessions()} tintColor={colors.textSecondary} />}
      >
        <ScreenHeader
          eyebrow="Ajustes"
          title="Conexiones"
          subtitle="Tu música, en el equipo que elijas."
          onBack={() => navigation.goBack()}
        />

        {!token && (
          <TouchableOpacity accessibilityRole="button" accessibilityLabel="Iniciar sesión" onPress={() => navigation.navigate('Auth')} style={[styles.notice, { backgroundColor: chrome.primarySoft, borderColor: chrome.border }]}>
            <Ionicons name="person-circle-outline" size={22} color={colors.primary} />
            <Text style={[styles.noticeText, { color: colors.text }]}>Inicia sesión para controlar reproductores, conectar Jarvis o vincular una televisión.</Text>
            <Ionicons name="chevron-forward" size={18} color={colors.primary} />
          </TouchableOpacity>
        )}

        {token && !cloudReady && <View style={styles.sectionBlock}><InlineNotice>Activa el modo nube en Ajustes para recibir órdenes de Jarvis.</InlineNotice></View>}
        <View style={[styles.connectionColumns, wide && styles.connectionColumnsWide]}>
        <View style={[styles.connectionColumn, wide && styles.wideColumn]}>
        <View style={[styles.connectionCard, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
          <View style={styles.cardHeading}>
            <View style={[styles.cardIcon, { backgroundColor: chrome.primarySoft }]}>
              <Ionicons name={iconForDevice(currentDevice?.type ?? (Platform.OS === 'web' ? 'computer' : 'phone'))} size={24} color={colors.text} />
            </View>
            <View style={styles.cardHeadingCopy}>
              <Text style={[styles.cardEyebrow, { color: colors.textSecondary }]}>ESTE REPRODUCTOR</Text>
              <Text style={[styles.cardTitle, { color: colors.text }]}>{currentDevice?.name || 'Este dispositivo'}</Text>
            </View>
          </View>
          <View style={[styles.statusStrip, { borderColor: chrome.border }]}>
            <View style={[styles.connectionDot, { backgroundColor: recentlyConnected ? chrome.success : colors.textSecondary }]} />
            <Text style={[styles.statusLabel, { color: colors.text }]}>{connectionLabel}</Text>
            <Text style={[styles.statusActivity, { color: colors.textSecondary }]}>{relativeActivity(lastHeartbeatAt, now)}</Text>
          </View>
          <Text style={[styles.fieldLabel, { color: colors.text }]}>Disponibilidad para Jarvis</Text>
          <Text style={[styles.sectionHint, { color: colors.textSecondary, marginTop: 6 }]}>Elige cuándo puede recibir música este equipo.</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Disponibilidad para Jarvis" style={styles.modeList}>
            {options.map((option) => {
              const selected = availabilityMode === option.value;
              return (
                <TouchableOpacity
                  key={option.value}
                  accessibilityRole="radio"
                  accessibilityLabel={`${option.label}. ${option.detail}`}
                  aria-checked={selected}
                  accessibilityState={{ checked: selected, disabled: !cloudReady }}
                  disabled={!cloudReady}
                  onPress={() => setAvailabilityMode(option.value)}
                  style={[styles.modeOption, { borderColor: selected ? colors.textSecondary : chrome.border, backgroundColor: selected ? chrome.mutedSurface : 'transparent', opacity: cloudReady ? 1 : 0.5 }]}
                >
                  <Ionicons name={option.icon} size={21} color={selected ? colors.text : colors.textSecondary} />
                  <View style={styles.modeCopy}>
                    <Text style={[styles.modeLabel, { color: colors.text }]}>{option.label}</Text>
                    <Text style={[styles.modeDetail, { color: colors.textSecondary }]}>{option.detail}</Text>
                  </View>
                  <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={21} color={selected ? colors.text : colors.textSecondary} />
                </TouchableOpacity>
              );
            })}
          </View>
          {Platform.OS !== 'android' && <InlineNotice>En este sistema, mantén la aplicación abierta para recibir órdenes.</InlineNotice>}
          {Platform.OS === 'android' && availabilityMode === 'always' && (
            <View style={[styles.inlineInfo, { backgroundColor: chrome.mutedSurface }]}>
              <Ionicons name="notifications-outline" size={18} color={colors.textSecondary} />
              <Text style={[styles.inlineInfoText, { color: colors.textSecondary }]}>Usa una notificación de Android y puede consumir más batería. Si fuerzas el cierre, abre la app otra vez.</Text>
            </View>
          )}
          <TouchableOpacity
            accessibilityRole="button"
            onPress={() => void testConnection()}
            accessibilityState={{ busy: testingConnection, disabled: !cloudReady || !deviceId || testingConnection }}
            disabled={!cloudReady || !deviceId || testingConnection}
            style={[styles.primaryButton, { backgroundColor: colors.primary, opacity: cloudReady && deviceId && !testingConnection ? 1 : 0.4 }]}
          >
            {testingConnection ? <ActivityIndicator color={chrome.onPrimary} /> : <Ionicons name="pulse-outline" size={20} color={chrome.onPrimary} />}
            <Text style={[styles.primaryButtonText, { color: chrome.onPrimary }]}>{testingConnection ? 'Comprobando…' : 'Probar conexión'}</Text>
          </TouchableOpacity>
          {probeResult && <InlineNotice tone={probeResult.tone}>{probeResult.message}</InlineNotice>}
          {connectionError && <InlineNotice tone="error">{connectionError}</InlineNotice>}
          <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showDiagnostics }} onPress={() => setShowDiagnostics(value => !value)} style={styles.detailsButton}>
            <Text style={[styles.detailsLabel, { color: colors.textSecondary }]}>Detalles de conexión</Text>
            <Ionicons name={showDiagnostics ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textSecondary} />
          </TouchableOpacity>
          {showDiagnostics && <View style={[styles.details, { borderColor: chrome.border }]}>
            <Text style={[styles.diagnosticText, { color: colors.textSecondary }]}>Última actividad: {relativeActivity(lastHeartbeatAt, now)}</Text>
            <Text style={[styles.diagnosticText, { color: colors.textSecondary }]}>Servicio en segundo plano: {backgroundServiceActive ? 'activo' : 'inactivo'}</Text>
            {lastCommand && <Text style={[styles.diagnosticText, { color: colors.textSecondary }]}>Última orden: {lastCommand.ok ? 'confirmada' : 'falló'} · {relativeActivity(lastCommand.at, now)}</Text>}
          </View>}
        </View>
        </View>

        <View style={[styles.connectionColumn, wide && styles.wideColumn]}>
        <View style={[styles.connectionCard, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
          <View style={styles.cardHeading}>
            <View style={[styles.cardIcon, { backgroundColor: chrome.primarySoft }]}><Ionicons name="hardware-chip-outline" size={24} color={colors.primary} /></View>
            <View style={styles.cardHeadingCopy}>
              <Text style={[styles.cardEyebrow, { color: colors.textSecondary }]}>ASISTENTE</Text>
              <Text style={[styles.cardTitle, { color: colors.text }]}>Jarvis</Text>
            </View>
          </View>
          <Text style={[styles.jarvisStatus, { color: colors.textSecondary }]}>{jarvisLabel}</Text>
          <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>Pídele música de tu biblioteca. Crea su acceso aquí y configúralo en Jarvis.</Text>
          {sessionsError && <InlineNotice tone="warning">{sessionsError}</InlineNotice>}
          {agentToken ? (
            <View style={[styles.tokenPanel, { backgroundColor: colors.background, borderColor: colors.primary }]}>
              <Text style={[styles.tokenTitle, { color: colors.text }]}>Guarda este token ahora</Text>
              <Text style={[styles.tokenHelp, { color: colors.textSecondary }]}>Solo se muestra una vez. Pégalo en el .env de Jarvis como MUSICA_PROPIA_TOKEN.</Text>
              <Text selectable style={[styles.tokenText, { color: colors.text, backgroundColor: chrome.mutedSurface }]}>{agentToken}</Text>
              <TouchableOpacity accessibilityRole="button" onPress={() => setAgentToken(null)} style={[styles.secondaryButton, { borderColor: chrome.border, alignSelf: 'flex-start' }]}>
                <Text style={[styles.secondaryButtonText, { color: colors.text }]}>Ya lo guardé</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <TouchableOpacity accessibilityRole="button" onPress={() => void connectJarvis()} disabled={!token || busy} style={[styles.primaryButton, { backgroundColor: chrome.mutedSurface, opacity: token && !busy ? 1 : 0.4 }]}>
              {busy ? <ActivityIndicator color={colors.text} /> : <Ionicons name="key-outline" size={20} color={colors.text} />}
              <Text style={[styles.primaryButtonText, { color: colors.text }]}>{hasJarvis ? 'Crear otro token' : 'Crear acceso para Jarvis'}</Text>
            </TouchableOpacity>
          )}
          {hasJarvis && !agentToken && <Text style={[styles.inlineFootnote, { color: colors.textSecondary }]}>El token creado no confirma que Jarvis esté conectado. Los accesos anteriores siguen activos hasta que los revoques.</Text>}
        </View>
        </View>
        </View>

        <View style={styles.sectionBlock}>
          <Text style={[styles.sectionEyebrow, { color: colors.textSecondary }]}>SALIDAS</Text>
          <Text style={[styles.sectionTitle, { color: colors.text }]}>Dónde escuchar</Text>
          <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>Envía la canción a otro equipo o tráela de vuelta a este.</Text>
          {focused && <TvRemotePanel />}
          <PlaybackDevices />
        </View>

        <View style={[styles.advancedCard, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showTvPairing }} style={styles.advancedHeader} onPress={() => setShowTvPairing((value) => !value)}>
            <View style={[styles.cardIcon, { backgroundColor: chrome.primarySoft }]}><Ionicons name="tv-outline" size={23} color={colors.primary} /></View>
            <View style={styles.cardHeadingCopy}>
              <Text style={[styles.cardTitle, { color: colors.text }]}>Vincular una TV</Text>
              <Text style={[styles.advancedSubtitle, { color: colors.textSecondary }]}>Opción avanzada · QR o código</Text>
            </View>
            <Ionicons name={showTvPairing ? 'chevron-up' : 'chevron-down'} size={22} color={colors.textSecondary} />
          </TouchableOpacity>
          {showTvPairing && (
            <View style={styles.advancedBody}>
              <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>Abre Disaylix en la televisión y aprueba el código. Tu contraseña nunca sale de este dispositivo.</Text>
              {scanning ? renderScanner() : (
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: !token }} onPress={() => setScanning(true)} disabled={!token} style={[styles.primaryButton, { backgroundColor: colors.primary, opacity: token ? 1 : 0.4 }]}>
                  <Ionicons name="qr-code-outline" size={20} color={chrome.onPrimary} />
                  <Text style={[styles.primaryButtonText, { color: chrome.onPrimary }]}>Escanear QR</Text>
                </TouchableOpacity>
              )}
              <Text style={[styles.fieldLabel, { color: colors.text }]}>Código de la TV</Text>
              <View style={styles.manualRow}>
                <TextInput
                  accessibilityLabel="Código de vinculación de la televisión"
                  value={manualCode}
                  onChangeText={setManualCode}
                  placeholder="Código manual"
                  placeholderTextColor={colors.textSecondary}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={TV_PAIRING_CODE_LENGTH + 2}
                  editable={Boolean(token) && !busy}
                  style={[styles.codeInput, { backgroundColor: colors.background, color: colors.text, borderColor: chrome.border }]}
                />
                <TouchableOpacity accessibilityRole="button" accessibilityState={{ disabled: !canApprove }} onPress={() => void approve(normalizedManualCode)} disabled={!canApprove} style={[styles.secondaryButton, { borderColor: colors.primary, opacity: canApprove ? 1 : 0.4 }]}>
                  {busy ? <ActivityIndicator color={colors.primary} /> : <Text style={[styles.secondaryButtonText, { color: colors.primary }]}>Aprobar</Text>}
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>

        <View style={[styles.advancedCard, { backgroundColor: colors.surface, borderColor: chrome.border }]}>
          <TouchableOpacity accessibilityRole="button" accessibilityState={{ expanded: showSessions }} style={styles.advancedHeader} onPress={() => setShowSessions((value) => !value)}>
            <View style={[styles.cardIcon, { backgroundColor: chrome.mutedSurface }]}><Ionicons name="shield-checkmark-outline" size={23} color={colors.textSecondary} /></View>
            <View style={styles.cardHeadingCopy}>
              <Text style={[styles.cardTitle, { color: colors.text }]}>Sesiones con acceso</Text>
              <Text style={[styles.advancedSubtitle, { color: colors.textSecondary }]}>{loadingSessions ? 'Cargando…' : sessionsError ? 'No se pudo verificar' : `${sessions.length} activas`}</Text>
            </View>
            <Ionicons name={showSessions ? 'chevron-up' : 'chevron-down'} size={22} color={colors.textSecondary} />
          </TouchableOpacity>
          {showSessions && (
            <View style={styles.advancedBody}>
              {loadingSessions ? <ActivityIndicator color={colors.primary} /> : sessionsError ? <InlineNotice tone="warning">{sessionsError}</InlineNotice> : sessions.length === 0 ? (
                <Text style={[styles.sectionHint, { color: colors.textSecondary }]}>No hay sesiones activas.</Text>
              ) : sessions.map((session) => (
                <View key={session.id} style={[styles.sessionRow, { backgroundColor: colors.background, borderColor: chrome.border }]}>
                  <Ionicons name={session.deviceKind === 'tv' ? 'tv-outline' : session.deviceKind === 'agent' ? 'hardware-chip-outline' : 'phone-portrait-outline'} size={22} color={colors.primary} />
                  <View style={styles.sessionInfo}>
                    <Text style={[styles.sessionName, { color: colors.text }]}>{session.deviceName || 'Dispositivo'}{session.current ? ' · este' : ''}</Text>
                    <Text style={[styles.sessionMeta, { color: colors.textSecondary }]}>{session.lastSeenAt ? `Actividad: ${new Date(session.lastSeenAt).toLocaleString()}` : `Vinculado: ${new Date(session.createdAt).toLocaleDateString()}`}</Text>
                  </View>
                  {!session.current && (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Revocar acceso de ${session.deviceName || 'dispositivo'}`} onPress={() => revoke(session)} style={styles.revokeButton}>
                      <Text style={[styles.revokeText, { color: chrome.danger }]}>Revocar</Text>
                    </TouchableOpacity>
                  )}
                </View>
              ))}
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { width: '100%', maxWidth: 1100, alignSelf: 'center' },
  connectionColumns: { paddingHorizontal: 20, gap: 16, marginBottom: 24 },
  connectionColumnsWide: { flexDirection: 'row', alignItems: 'flex-start' },
  connectionColumn: { minWidth: 0 },
  wideColumn: { flex: 1 },
  notice: { marginHorizontal: 20, marginBottom: 16, borderWidth: 1, borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 },
  noticeText: { flex: 1, fontSize: 13, lineHeight: 19 },
  connectionCard: { borderWidth: 1, borderRadius: 24, padding: 20 },
  cardHeading: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 },
  cardIcon: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  cardHeadingCopy: { flex: 1, minWidth: 0 },
  cardEyebrow: { fontSize: 12, fontWeight: '700', letterSpacing: 0.8, marginBottom: 4 },
  cardTitle: { fontSize: 18, fontWeight: '800' },
  connectionDot: { width: 8, height: 8, borderRadius: 4 },
  sectionBlock: { marginHorizontal: 20, marginTop: 14, marginBottom: 24 },
  sectionEyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 1.2, marginBottom: 5 },
  sectionTitle: { fontSize: 22, fontWeight: '800', marginBottom: 6 },
  sectionHint: { fontSize: 14, lineHeight: 20, marginBottom: 16 },
  modeList: { gap: 9 },
  modeOption: { minHeight: 64, borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  modeCopy: { flex: 1, minWidth: 0 },
  modeLabel: { fontSize: 14, fontWeight: '800' },
  modeDetail: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  inlineInfo: { marginTop: 12, borderRadius: 14, padding: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  inlineInfoText: { flex: 1, fontSize: 12, lineHeight: 18 },
  diagnosticText: { fontSize: 13, lineHeight: 20 },
  statusStrip: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, borderBottomWidth: 1, paddingBottom: 16 },
  statusLabel: { fontSize: 14, fontWeight: '600' },
  statusActivity: { fontSize: 12, marginLeft: 'auto' },
  detailsButton: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 },
  detailsLabel: { fontSize: 13, flexShrink: 1 },
  details: { borderTopWidth: 1, paddingTop: 12, gap: 8 },
  jarvisStatus: { fontSize: 13, marginBottom: 12 },
  primaryButton: { minHeight: 48, borderRadius: 15, paddingHorizontal: 16, paddingVertical: 12, marginTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  primaryButtonText: { fontSize: 15, lineHeight: 22, fontWeight: '700', flexShrink: 1 },
  secondaryButton: { minHeight: 48, borderWidth: 1, borderRadius: 14, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center' },
  secondaryButtonText: { fontSize: 14, fontWeight: '800' },
  inlineFootnote: { fontSize: 12, lineHeight: 18, marginTop: 10 },
  tokenPanel: { borderWidth: 1, borderRadius: 17, padding: 14, gap: 10 },
  tokenTitle: { fontSize: 15, fontWeight: '800' },
  tokenHelp: { fontSize: 12, lineHeight: 18 },
  tokenText: { fontFamily: 'monospace', fontSize: 12, lineHeight: 18, padding: 12, borderRadius: 12 },
  advancedCard: { marginHorizontal: 20, marginBottom: 12, borderWidth: 1, borderRadius: 20, overflow: 'hidden' },
  advancedHeader: { minHeight: 76, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 },
  advancedSubtitle: { fontSize: 12, marginTop: 4 },
  advancedBody: { paddingHorizontal: 14, paddingBottom: 16 },
  fieldLabel: { fontSize: 13, fontWeight: '700', marginTop: 16 },
  manualRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 12 },
  codeInput: { flex: 1, minHeight: 48, borderWidth: 1, paddingHorizontal: 14, borderRadius: 14, fontSize: 15, letterSpacing: 1.5 },
  cameraContainer: { height: 280, borderRadius: 16, overflow: 'hidden' },
  scannerFallback: { minHeight: 120, borderRadius: 16, alignItems: 'center', justifyContent: 'center', padding: 16 },
  centeredText: { textAlign: 'center', lineHeight: 20 },
  overlay: { ...StyleSheet.absoluteFillObject, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.4)' },
  scanBox: { width: 160, height: 160, borderWidth: 2 },
  scanText: { color: '#fff', fontSize: 14, marginTop: 20, textAlign: 'center', paddingHorizontal: 30 },
  sessionRow: { borderWidth: 1, flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13, borderRadius: 15, marginBottom: 9 },
  sessionInfo: { flex: 1, minWidth: 0 },
  sessionName: { fontSize: 14, fontWeight: '700' },
  sessionMeta: { fontSize: 11, marginTop: 4 },
  revokeButton: { minHeight: 48, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' },
  revokeText: { fontSize: 13, fontWeight: '800' },
});

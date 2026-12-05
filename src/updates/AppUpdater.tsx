import React, { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  ActivityIndicator, AppState, Linking, Modal, NativeModules, Platform, Pressable,
  ScrollView, StyleSheet, Text, View,
} from 'react-native';
import { TVFocusable } from '../components/TVFocusable';
import { isTelevision } from '../services/television';
import { fetchManifest } from './fetchManifest';
import {
  dismissalValue, isDismissed, selectAndroidUpdate, selectIOSUpdate, sideStoreSourceURL,
  type AndroidUpdate, type InstalledAndroid, type IOSUpdate,
} from './manifest';

interface AndroidUpdater {
  getInstalledRelease(): Promise<InstalledAndroid | null>;
  downloadApk(url: string, sha256: string, size: number, versionCode: number): Promise<void>;
  pauseDownload(): void;
  openInstaller(sha256: string): Promise<'opened' | 'permissionRequired'>;
  openInstallSettings(): Promise<void>;
}

const android: AndroidUpdater | undefined = NativeModules.AppUpdateModule;
const retryIntervalMs = 15 * 60 * 1000;
const checkIntervalMs = 6 * 60 * 60 * 1000;
type Notice = { update: AndroidUpdate | IOSUpdate; storageKey: string };
type Phase = 'available' | 'downloading' | 'paused' | 'failed' | 'ready' | 'installFailed' | 'permission' | 'settingsFailed';

async function getIOSUpdate(manifest: unknown): Promise<IOSUpdate | undefined> {
  const { nativeApplicationVersion, nativeBuildVersion } = await import('expo-application');
  return selectIOSUpdate(manifest, nativeApplicationVersion, nativeBuildVersion, String(Platform.Version));
}

export function AppUpdater() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const noticeRef = useRef<Notice | null>(null);
  const skipped = useRef(new Map<string, string>());
  const busy = useRef(false);
  const [phase, setPhase] = useState<Phase>('available');
  const [sideStoreFailed, setSideStoreFailed] = useState(false);

  function show(next: Notice | null) {
    noticeRef.current = next;
    setNotice(next);
  }

  useEffect(() => {
    if (__DEV__ || (Platform.OS !== 'ios' && !(Platform.OS === 'android' && android))) return;
    let pending: AbortController | null = null;
    let nextCheck = 0;

    async function check() {
      if (AppState.currentState !== 'active' || pending || noticeRef.current || Date.now() < nextCheck) return;
      const controller = new AbortController();
      pending = controller;
      const timeout = setTimeout(() => controller.abort(), 15000);
      nextCheck = Date.now() + retryIntervalMs;
      try {
        const installed = Platform.OS === 'android' ? await android?.getInstalledRelease() : null;
        if (Platform.OS === 'android' && !installed) return;
        const manifest = await fetchManifest(controller.signal);
        const update = installed
          ? selectAndroidUpdate(manifest, installed)
          : await getIOSUpdate(manifest);
        const storageKey = installed
          ? `@disaylix/update-dismissed/${installed.applicationId}/${installed.track}`
          : '@disaylix/update-dismissed/ios';
        const dismissed = skipped.current.get(storageKey) ?? await AsyncStorage.getItem(storageKey);
        if (controller.signal.aborted || AppState.currentState !== 'active') return;
        nextCheck = Date.now() + checkIntervalMs;
        if (update && !isDismissed(update, dismissed)) {
          setPhase('available');
          setSideStoreFailed(false);
          show({ update, storageKey });
        }
      } catch {
        // An unavailable catalog must not interrupt startup or playback.
      } finally {
        clearTimeout(timeout);
        if (pending === controller) pending = null;
      }
    }

    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void check();
      } else if (pending) {
        pending.abort();
        pending = null;
        nextCheck = 0;
      }
    });
    const interval = setInterval(() => void check(), retryIntervalMs);
    void check();
    return () => {
      pending?.abort();
      subscription.remove();
      clearInterval(interval);
    };
  }, []);

  function dismiss() {
    if (!notice || busy.current) return;
    const dismissed = dismissalValue(notice.update);
    skipped.current.set(notice.storageKey, dismissed);
    show(null);
    void AsyncStorage.setItem(notice.storageKey, dismissed).catch(() => {});
  }

  async function download() {
    if (notice?.update.platform !== 'android' || !android || busy.current) return;
    busy.current = true;
    setPhase('downloading');
    const { downloadURL, sha256, size, versionCode } = notice.update;
    try {
      await android.downloadApk(downloadURL, sha256, size, versionCode);
      setPhase('ready');
      if (AppState.currentState === 'active') await presentInstaller(sha256);
    } catch (error) {
      setPhase((error as { code?: string })?.code === 'E_UPDATE_PAUSED' ? 'paused' : 'failed');
    } finally {
      busy.current = false;
    }
  }

  async function presentInstaller(sha256: string) {
    if (!android) return;
    try {
      if (await android.openInstaller(sha256) === 'opened') show(null);
      else setPhase('permission');
    } catch {
      setPhase(AppState.currentState === 'active' ? 'installFailed' : 'ready');
    }
  }

  async function openInstaller() {
    if (notice?.update.platform !== 'android' || busy.current) return;
    busy.current = true;
    try {
      await presentInstaller(notice.update.sha256);
    } finally {
      busy.current = false;
    }
  }

  async function openSettings() {
    if (!android || busy.current) return;
    busy.current = true;
    try {
      await android.openInstallSettings();
      setPhase('ready');
    } catch {
      setPhase('settingsFailed');
    } finally {
      busy.current = false;
    }
  }

  async function openSideStore() {
    if (busy.current) return;
    busy.current = true;
    try {
      await Linking.openURL(`sidestore://source?url=${encodeURIComponent(sideStoreSourceURL)}`);
      show(null);
    } catch {
      setSideStoreFailed(true);
    } finally {
      busy.current = false;
    }
  }

  if (!notice) return null;
  const { update } = notice;
  const isIOS = update.platform === 'ios';
  const downloading = phase === 'downloading';
  const pause = () => android?.pauseDownload();
  const dialog = {
    available: { body: null, action: 'Descargar', run: download },
    downloading: { body: 'Descargando y verificando el APK…', action: 'Pausar', run: pause },
    paused: { body: 'La descarga está en pausa.', action: 'Reanudar descarga', run: download },
    failed: { body: 'No fue posible descargar o verificar el APK. Revisa tu conexión e inténtalo de nuevo.', action: 'Reintentar descarga', run: download },
    ready: { body: 'El APK está verificado. Confirma la actualización en el instalador de Android.', action: 'Abrir instalador', run: openInstaller },
    installFailed: { body: 'Android no pudo abrir el instalador.', action: 'Volver a verificar', run: download },
    permission: { body: 'En Ajustes, habilita «Permitir desde esta fuente» para Disaylix. Regresa y abre el instalador.', action: 'Abrir ajustes', run: openSettings },
    settingsFailed: { body: 'Android no pudo abrir los ajustes de instalación. Revisa el permiso de Disaylix e intenta abrir el instalador.', action: 'Abrir instalador', run: openInstaller },
  }[phase];
  const title = isIOS ? 'Hay una versión nueva, actualízala en SideStore' : phase === 'available'
    ? 'Hay una nueva versión disponible, ¿la quieres descargar?'
    : 'Actualización de Disaylix';

  return (
    <Modal transparent animationType="fade" onRequestClose={downloading ? pause : dismiss}>
      <View style={styles.overlay}>
        <View accessibilityViewIsModal style={styles.panel}>
          <Text accessibilityRole="header" style={styles.title}>{title}</Text>
          <Text style={styles.version}>Disaylix {update.version}</Text>
          {phase === 'available' && !!update.notes && (
            <ScrollView style={styles.notes} persistentScrollbar>
              <Text style={styles.text}>{update.notes}</Text>
            </ScrollView>
          )}
          {isIOS && (
            <>
              <Text style={styles.text}>
                Si ya agregaste la fuente Disaylix, abre Mis apps en SideStore e instala la actualización.
                Si es la primera vez, agrega la fuente en Explorar → Fuentes.
              </Text>
              <Text selectable style={styles.source}>{sideStoreSourceURL}</Text>
              {sideStoreFailed && <Text style={styles.text}>No se pudo abrir SideStore. Agrega la URL de la fuente desde SideStore.</Text>}
            </>
          )}
          {!isIOS && dialog.body && <Text accessibilityLiveRegion="polite" style={styles.text}>{dialog.body}</Text>}
          {downloading && <ActivityIndicator color="#FFD08A" />}
          <View key={phase} style={styles.actions}>
            {!downloading && <UpdateButton label="Más tarde" onPress={dismiss} preferred />}
            <UpdateButton label={isIOS ? 'Abrir fuente en SideStore' : dialog.action}
              onPress={isIOS ? openSideStore : dialog.run} preferred={downloading} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

function UpdateButton({ label, onPress, preferred }: { label: string; onPress: () => void; preferred: boolean }) {
  const caption = <Text style={styles.buttonLabel}>{label}</Text>;
  if (isTelevision) {
    return (
      <TVFocusable style={styles.button} label={label} onPress={onPress} hasTVPreferredFocus={preferred}>
        {caption}
      </TVFocusable>
    );
  }
  return <Pressable accessibilityRole="button" style={styles.button} onPress={onPress}>{caption}</Pressable>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: '#000B' },
  panel: { width: '100%', maxWidth: 580, maxHeight: '94%', padding: 20, borderRadius: 18, gap: 12, backgroundColor: '#202020' },
  title: { color: '#FFF', fontSize: 21, fontWeight: '700' },
  version: { color: '#FFD08A', fontSize: 16 },
  text: { color: '#EEE', fontSize: 16 },
  source: { color: '#FFD08A', fontSize: 13 },
  notes: { maxHeight: 128, flexGrow: 0, flexShrink: 1 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 },
  button: { backgroundColor: '#3A332B', borderColor: 'transparent', minHeight: 48, borderRadius: 12, paddingHorizontal: 12, justifyContent: 'center' },
  buttonLabel: { color: '#FFF', fontSize: 15, fontWeight: '600' },
});

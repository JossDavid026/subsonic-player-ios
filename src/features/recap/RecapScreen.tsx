import React, { useCallback, useEffect, useMemo } from 'react';
import { useAuthStore } from '../../store/authStore';
import { useConfigStore } from '../../store/configStore';
import { useListeningStatsStore } from '../../store/listeningStatsStore';
import { useNetworkStore } from '../../store/networkStore';
import { isTelevision } from '../../services/television';
import { subsonicApi } from '../../api/subsonic';
import { CacheManager } from '../../services/CacheManager';
import { emptyYear } from '../listening/model';
import { useRecapAvailability } from './RecapAvailability';
import { RecapExperience } from './RecapExperience';
import { RECAP_YEAR } from './availability';
import { buildRecap, type RecapArtwork } from './recapData';

const emptyStats = buildRecap(emptyYear());

function RecapForAccount({ onClose, canOpen }: { onClose: () => void; canOpen: () => boolean }) {
  const { user, token } = useAuthStore();
  const { ready, tvSession, scope, sync, syncing, syncError, storageError, getYear, years, cloudYears, buckets } = useListeningStatsStore();
  const isOffline = useNetworkStore(state => state.isOffline);
  const server = useConfigStore(state => state.serverConfig);
  const fingerprint = useConfigStore.getState().getCloudFingerprint();
  const email = (isTelevision ? tvSession?.user?.email : user?.email)?.trim().toLowerCase();
  const sessionToken = isTelevision ? tvSession?.token : token;
  const sameAccount = ready && scope === (email || 'guest');
  const stats = useMemo(() => sameAccount ? buildRecap(getYear(RECAP_YEAR)) : emptyStats,
    [sameAccount, scope, getYear, years, cloudYears, buckets]);

  const syncYear = useCallback(async () => {
    if (!canOpen() || isOffline || !sessionToken || !email) return;
    await sync(sessionToken, email, RECAP_YEAR);
  }, [canOpen, email, isOffline, sessionToken, sync]);

  useEffect(() => {
    if (sameAccount) void syncYear();
  }, [sameAccount, syncYear]);

  const refresh = () => {
    if (!canOpen()) return;
    if (!ready) void useListeningStatsStore.getState().load();
    else void syncYear();
  };

  const canUseAccount = () => {
    const current = useListeningStatsStore.getState();
    const activeUser = isTelevision ? current.tvSession?.user : useAuthStore.getState().user;
    return canOpen() && current.ready && current.scope === scope && current.scope === (activeUser?.email?.trim().toLowerCase() || 'guest');
  };

  const resolveArtwork = useCallback(({ source, cover }: RecapArtwork) => {
    if (source === 'local') {
      return /^(file|content|ph):\/\//i.test(cover) ? cover : cover.startsWith('/') ? `file://${cover}` : undefined;
    }
    if (!server || source !== fingerprint || /[:/?\\]/.test(cover)) return;
    const url = subsonicApi.getCoverArtUrl(cover, 512);
    return CacheManager.getCoverArtUri(cover, url) ?? undefined;
  }, [server, fingerprint]);

  const offlineNote = sessionToken && isOffline ? 'Sin conexión. Estás viendo las escuchas guardadas en este dispositivo.' : null;
  return <RecapExperience key={scope} stats={stats} onClose={onClose} resolveArtwork={resolveArtwork}
    canOpen={canUseAccount} ready={sameAccount} syncing={sameAccount && syncing}
    error={storageError || (sameAccount ? offlineNote || (syncError && 'No se pudo actualizar el historial. Puedes ver las escuchas disponibles y volver a sincronizar.') : null)}
    refresh={storageError || (sameAccount && sessionToken && !isOffline) ? refresh : undefined} />;
}

export function RecapScreen({ navigation }: { navigation: { goBack: () => void } }) {
  const { available, canOpen } = useRecapAvailability();
  if (!available || !canOpen()) return null;
  return <RecapForAccount onClose={navigation.goBack} canOpen={canOpen} />;
}

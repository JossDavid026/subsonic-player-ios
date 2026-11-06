import { useEffect } from 'react';
import { AppState } from 'react-native';
import { useAuthStore } from '../store/authStore';
import { useConfigStore } from '../store/configStore';
import { useNetworkStore } from '../store/networkStore';
import { useDeemixStore } from '../store/deemixStore';

const ACCESS_RETRY_MS = 15000;

/** Una consulta fallida no debe ocultar Deezer durante toda la sesión. */
export function useDeemixAccess(): void {
  const token = useAuthStore(state => state.token);
  const appMode = useConfigStore(state => state.appMode);
  const isOffline = useNetworkStore(state => state.isOffline);
  const status = useDeemixStore(state => state.status);
  const statusError = useDeemixStore(state => state.statusError);
  const checkStatus = useDeemixStore(state => state.checkStatus);
  const canCheck = Boolean(token) && appMode === 'cloud' && !isOffline;
  const accessDenied = status?.reason === 'session_required' || status?.reason === 'not_admin';
  const needsRetry = (!accessDenied && Boolean(statusError)) || Boolean(status?.reason?.startsWith('navidrome_unreachable'));

  useEffect(() => {
    if (!token || canCheck) void checkStatus();
    if (!canCheck) return;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void checkStatus();
    });
    return () => subscription.remove();
  }, [token, canCheck, checkStatus]);

  useEffect(() => {
    if (!canCheck || !needsRetry) return;
    const timer = setTimeout(() => {
      if (AppState.currentState === 'active') void checkStatus();
    }, ACCESS_RETRY_MS);
    return () => clearTimeout(timer);
  }, [canCheck, needsRetry, status, statusError, checkStatus]);
}

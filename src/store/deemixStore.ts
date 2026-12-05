import { create } from 'zustand/react';
import { accountStorage as AsyncStorage } from '../services/tvAccountStorage';
import { AppState, type AppStateStatus } from 'react-native';
import {
  deemixApi,
  isImportActive,
  isJobActive,
  type DeemixImport,
  type DeemixJob,
  type DeemixLibrary,
  type DeemixBitrate,
  type DeemixResult,
  type DeemixArtist,
  type DeemixAlbumSummary,
  type DeemixAlbumDetail,
  type DeemixSearchType,
  type DeemixStatus,
} from '../api/deemix';
import { useAuthStore } from './authStore';

const PREFS_KEY = 'deemix_prefs';
const ACTIVE_POLL_MS = 2500;
const IDLE_POLL_MS = 20000;
const CSV_ABORT_RECHECK_MS = 30000;

type DeemixPrefs = { libraryId: string | null; bitrate: number };

interface DeemixState {
  status: DeemixStatus | null;
  isCheckingStatus: boolean;
  statusError: string | null;

  searchTerm: string;
  searchType: DeemixSearchType;
  results: DeemixResult[];
  isSearching: boolean;
  searchError: string | null;

  /** Navegación del catálogo: búsqueda → artista → álbum. */
  browseLevel: 'search' | 'artist' | 'album';
  artistResults: DeemixArtist[];
  currentArtist: DeemixArtist | null;
  artistAlbums: DeemixAlbumSummary[];
  artistOwnedCount: number;
  currentAlbum: DeemixAlbumDetail | null;
  isBrowsing: boolean;
  browseError: string | null;

  jobs: DeemixJob[];
  /** enlaces recién encolados, para dar respuesta inmediata en la lista */
  pendingLinks: string[];

  imports: DeemixImport[];
  importsError: string | null;

  libraryId: string | null;
  bitrate: number;

  loadPrefs: () => Promise<void>;
  setLibraryId: (id: string) => void;
  setBitrate: (value: number) => void;

  checkStatus: () => Promise<void>;
  saveArl: (arl: string) => Promise<{ ok: boolean; deezerUser?: string | null; error?: string }>;
  removeArl: () => Promise<{ ok: boolean; error?: string }>;
  setSearchType: (type: DeemixSearchType) => void;
  search: (term: string) => Promise<void>;
  clearSearch: () => void;

  enqueue: (result: DeemixResult) => Promise<{ ok: boolean; error?: string }>;
  enqueueLink: (payload: { link: string; title: string; artist: string; cover?: string | null }) => Promise<{ ok: boolean; error?: string }>;
  openArtist: (id: string) => Promise<void>;
  openAlbum: (id: string) => Promise<void>;
  browseBack: () => void;
  resetBrowse: () => void;
  loadJobs: (current?: () => boolean) => Promise<void>;
  importCsv: (name: string, csv: string, signal?: AbortSignal, importId?: string) => Promise<{ ok: boolean; error?: string }>;
  loadImports: (current?: () => boolean) => Promise<void>;
  retryImport: (id: string) => Promise<{ ok: boolean; error?: string }>;
  cancelImport: (id: string, pendingUpload: boolean) => Promise<{ ok: boolean; error?: string }>;
  cancelJob: (id: string) => Promise<void>;
  clearFinished: () => Promise<void>;

  startPolling: () => void;
  stopPolling: () => void;
  reset: () => void;
}

const ERROR_MESSAGES: Record<string, string> = {
  admin_required: 'Necesitas ser administrador en Navidrome para usar esta sección.',
  session_required: 'Tu sesión expiró. Vuelve a iniciar sesión.',
  arl_not_configured: 'Falta configurar el ARL de Deezer.',
  arl_invalid_or_expired: 'El ARL no es válido o ya caducó.',
  already_queued: 'Eso ya está en la cola de descargas.',
  invalid_deezer_url: 'El enlace de Deezer no es válido.',
  invalid_library: 'Elige una biblioteca de destino.',
  invalid_bitrate: 'Calidad no soportada.',
  bitrate_not_available: 'Tu cuenta de Deezer no permite esa calidad. Elige una de las disponibles.',
  artist_download_not_supported: 'No se puede descargar un artista completo; elige álbumes.',
  deemix_unreachable: 'No se pudo contactar con deemix.',
  csv_no_usable_rows: 'Ese CSV no tiene filas utilizables. Exportify escribe "undefined" cuando el playlist no son canciones (audiolibros, podcasts).',
  csv_missing_title_column: 'No encontré la columna del título en ese CSV.',
  csv_empty_or_unreadable: 'No pude leer ese CSV.',
  no_songs_found_in_library: 'Ninguna canción del CSV está en tu biblioteca todavía. Descárgalas primero.',
  name_required: 'Ponle un nombre a la playlist.',
  body_too_large: 'La petición supera el límite de 2 MB.',
  csv_row_limit: 'El CSV supera el límite de 5,000 filas.',
  too_many_active_imports: 'Ya hay una importación en marcha.',
  import_canceled: 'La importación se canceló.',
  not_cancelable: 'La importación ya terminó.',
  navidrome_credentials_missing: 'Guarda tus credenciales de Navidrome en Configuración del servidor.',
  navidrome_account_changed: 'La cuenta de Navidrome cambió. Vuelve a conectar la cuenta de esta importación.',
  library_unavailable: 'No se pudo verificar en Navidrome.',
  download_not_allowed: 'La cuenta no tiene permiso de descarga.',
  download_not_requested: 'No está en tu biblioteca.',
  download_canceled: 'La descarga se canceló.',
  download_failed: 'Deemix no completó la descarga.',
  deemix_search_unavailable: 'No se pudo consultar el catálogo de Deezer.',
  not_in_deezer: 'No se encontró una grabación que coincida en Deezer.',
  not_indexed: 'El archivo no apareció en Navidrome después del escaneo.',
  scan_unavailable: 'No se pudo consultar o iniciar el escaneo de Navidrome.',
  scan_timeout: 'Se agotó el tiempo de espera del escaneo.',
  scan_waiting_for_automatic: 'Esperando el escaneo automático de Navidrome.',
  playlist_creation_unconfirmed: 'Navidrome no confirmó la creación. El reintento buscará esa misma playlist.',
  playlist_write_failed: 'No se pudo guardar la playlist en Navidrome.',
  playlist_tracks_unconfirmed: 'Navidrome no confirmó todas las pistas de la playlist.',
  playlist_report_not_saved: 'No se pudo guardar el reporte en el comentario de Navidrome.',
  ambiguous: 'Hay varias grabaciones posibles.',
  not_found: 'No está en tu biblioteca.',
  no_match: 'No se encontró una coincidencia en tu biblioteca.',
};

export function describeDeemixError(code: string | undefined): string {
  if (!code) return 'Ocurrió un error inesperado.';
  return ERROR_MESSAGES[code] || code;
}

let pollTimer: ReturnType<typeof setTimeout> | null = null;
let appStateSubscription: { remove: () => void } | null = null;
let pollingRequested = false;
let pollingGeneration = 0;

const pendingStatusRequests = new Map<string, Promise<void>>();
let statusToken: string | null = null;
let importsToken: string | null = null;
let abortedUpload: { token: string; recheckUntil: number } | null = null;
let importsRequestId = 0;
let lastImportsUpdate = 0;

export const useDeemixStore = create<DeemixState>((set, get) => ({
  status: null,
  isCheckingStatus: false,
  statusError: null,

  searchTerm: '',
  searchType: 'track',
  results: [],
  isSearching: false,
  searchError: null,

  browseLevel: 'search',
  artistResults: [],
  currentArtist: null,
  artistAlbums: [],
  artistOwnedCount: 0,
  currentAlbum: null,
  isBrowsing: false,
  browseError: null,

  jobs: [],
  pendingLinks: [],
  imports: [],
  importsError: null,

  libraryId: null,
  bitrate: 1,

  loadPrefs: async () => {
    try {
      const raw = await AsyncStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const prefs = JSON.parse(raw) as DeemixPrefs;
      set({
        libraryId: prefs.libraryId ?? null,
        bitrate: typeof prefs.bitrate === 'number' ? prefs.bitrate : 1,
      });
    } catch {
      /* preferencias corruptas: se ignoran */
    }
  },

  setLibraryId: (id: string) => {
    set({ libraryId: id });
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ libraryId: id, bitrate: get().bitrate })).catch(() => {});
  },

  setBitrate: (value: number) => {
    set({ bitrate: value });
    AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ libraryId: get().libraryId, bitrate: value })).catch(() => {});
  },

  checkStatus: () => {
    const token = useAuthStore.getState().token;
    if (!token) {
      statusToken = null;
      set({ status: { allowed: false, reason: 'session_required' }, statusError: null, isCheckingStatus: false });
      return Promise.resolve();
    }
    const pending = pendingStatusRequests.get(token);
    if (pending) return pending;
    const previousStatus = statusToken === token ? get().status : null;
    statusToken = token;
    set({ isCheckingStatus: true, statusError: null, status: previousStatus });
    const request = (async () => {
      try {
        const status = await deemixApi.status(token);
        // Una respuesta anterior no debe sobrescribir la cuenta que acaba de entrar.
        if (useAuthStore.getState().token !== token) return;
        const libraries: DeemixLibrary[] = status.libraries || [];
        const current = get().libraryId;
        const libraryId = current && libraries.some(library => library.id === current) ? current : libraries[0]?.id ?? null;
        const bitrates: DeemixBitrate[] = status.bitrates || [];
        const bitrate = bitrates.some(option => option.value === get().bitrate) ? get().bitrate : bitrates[0]?.value ?? 1;
        set({ status, libraryId, bitrate, isCheckingStatus: false });
      } catch (error: any) {
        if (useAuthStore.getState().token !== token) return;
        // La red no puede revocar un permiso. Cada operación sigue validándose en el servidor.
        const denied = error?.status === 401 || error?.status === 403;
        set({
          isCheckingStatus: false,
          statusError: describeDeemixError(error?.code || error?.message),
          ...(denied ? { status: { allowed: false, reason: error.status === 401 ? 'session_required' : 'not_admin' } } : {}),
        });
      } finally {
        pendingStatusRequests.delete(token);
      }
    })();
    pendingStatusRequests.set(token, request);
    return request;
  },

  saveArl: async (arl: string) => {
    const token = useAuthStore.getState().token;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    try {
      const { deezerUser } = await deemixApi.saveArl(token, arl.trim());
      await get().checkStatus();
      return { ok: true, deezerUser };
    } catch (e: any) {
      return { ok: false, error: describeDeemixError(e?.code) };
    }
  },

  /**
   * Borra el ARL guardado en el servidor. Es la única salida cuando el guardado
   * caducó: el estado sigue diciendo que existe, así que sin esto la pantalla
   * daba por hecho que no hacía falta pedir uno nuevo.
   */
  removeArl: async () => {
    const token = useAuthStore.getState().token;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    try {
      await deemixApi.deleteArl(token);
      await get().checkStatus();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: describeDeemixError(e?.code) };
    }
  },

  setSearchType: (type: DeemixSearchType) => {
    set({ searchType: type, results: [], artistResults: [], searchError: null, browseLevel: 'search' });
    const term = get().searchTerm.trim();
    if (term) get().search(term);
  },

  search: async (term: string) => {
    const token = useAuthStore.getState().token;
    const trimmed = term.trim();
    set({ searchTerm: term });
    if (!token || !trimmed) {
      set({ results: [], isSearching: false, searchError: null });
      return;
    }
    set({ isSearching: true, searchError: null });
    try {
      if (get().searchType === 'artist') {
        const { results } = await deemixApi.searchArtists(token, trimmed);
        if (get().searchTerm.trim() !== trimmed) return;
        set({ artistResults: results, results: [], isSearching: false });
        return;
      }
      const { results } = await deemixApi.search(token, trimmed, get().searchType);
      // Descarta respuestas de búsquedas que ya quedaron obsoletas.
      if (get().searchTerm.trim() !== trimmed) return;
      set({ results, artistResults: [], isSearching: false });
    } catch (e: any) {
      set({ isSearching: false, results: [], searchError: describeDeemixError(e?.code) });
    }
  },

  clearSearch: () => set({ searchTerm: '', results: [], artistResults: [], searchError: null }),

  enqueue: async (result: DeemixResult) => {
    const token = useAuthStore.getState().token;
    const libraryId = get().libraryId;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    if (!libraryId) return { ok: false, error: describeDeemixError('invalid_library') };

    set({ pendingLinks: [...get().pendingLinks, result.link] });
    try {
      const { job } = await deemixApi.createJob(token, {
        url: result.link,
        libraryId,
        bitrate: get().bitrate,
        title: result.title,
        artist: result.artist,
        cover: result.cover,
      });
      set({ jobs: [job, ...get().jobs.filter((j) => j.id !== job.id)] });
      get().startPolling();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: describeDeemixError(e?.code) };
    } finally {
      set({ pendingLinks: get().pendingLinks.filter((link) => link !== result.link) });
    }
  },

  /** Encola cualquier enlace de Deezer; lo usan el artista y el tracklist. */
  enqueueLink: async ({ link, title, artist, cover = null }) => {
    const token = useAuthStore.getState().token;
    const libraryId = get().libraryId;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    if (!libraryId) return { ok: false, error: describeDeemixError('invalid_library') };

    set({ pendingLinks: [...get().pendingLinks, link] });
    try {
      const { job } = await deemixApi.createJob(token, {
        url: link,
        libraryId,
        bitrate: get().bitrate,
        title,
        artist,
        cover,
      });
      set({ jobs: [job, ...get().jobs.filter((j) => j.id !== job.id)] });
      get().startPolling();
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: describeDeemixError(e?.code) };
    } finally {
      set({ pendingLinks: get().pendingLinks.filter((l) => l !== link) });
    }
  },

  openArtist: async (id: string) => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    set({ isBrowsing: true, browseError: null, browseLevel: 'artist', currentAlbum: null });
    try {
      const { artist, albums, ownedCount } = await deemixApi.artistAlbums(token, id);
      set({ currentArtist: artist, artistAlbums: albums, artistOwnedCount: ownedCount, isBrowsing: false });
    } catch (e: any) {
      set({ isBrowsing: false, browseError: describeDeemixError(e?.code), artistAlbums: [] });
    }
  },

  openAlbum: async (id: string) => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    set({ isBrowsing: true, browseError: null, browseLevel: 'album' });
    try {
      const detail = await deemixApi.album(token, id);
      set({ currentAlbum: detail, isBrowsing: false });
    } catch (e: any) {
      set({ isBrowsing: false, browseError: describeDeemixError(e?.code), currentAlbum: null });
    }
  },

  /** Sube un nivel. Desde un álbum sólo se vuelve al artista si se llegó por él. */
  browseBack: () => {
    const { browseLevel, currentArtist } = get();
    if (browseLevel === 'album' && currentArtist) {
      set({ browseLevel: 'artist', currentAlbum: null });
      return;
    }
    set({ browseLevel: 'search', currentAlbum: null, currentArtist: null, artistAlbums: [] });
  },

  resetBrowse: () =>
    set({
      browseLevel: 'search',
      currentArtist: null,
      currentAlbum: null,
      artistAlbums: [],
      artistResults: [],
      browseError: null,
    }),

  loadJobs: async (current = () => true) => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    try {
      const { jobs } = await deemixApi.listJobs(token);
      if (current() && useAuthStore.getState().token === token) set({ jobs });
    } catch {
      /* la siguiente vuelta del sondeo reintenta */
    }
  },

  importCsv: async (name, csv, signal, importId) => {
    const token = useAuthStore.getState().token;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    if (signal?.aborted) return { ok: false };
    const { libraryId, status, bitrate } = get();
    try {
      const { import: item } = await deemixApi.createImport(token, {
        name, csv, libraryId: status?.allowed ? libraryId ?? undefined : undefined, bitrate, importId,
      }, signal);
      if (signal?.aborted) return { ok: false };
      if (useAuthStore.getState().token === token) {
        const previous = importsToken === token ? get().imports : [];
        importsToken = token;
        lastImportsUpdate = ++importsRequestId;
        set({ imports: [item, ...previous.filter(existing => existing.id !== item.id)], importsError: null });
        void get().loadImports();
        if (pollingRequested) get().startPolling();
      }
      return { ok: true };
    } catch (error: any) {
      if (signal?.aborted) {
        if (useAuthStore.getState().token === token) {
          // El POST puede quedar guardado después de que el cliente cierre la conexión.
          abortedUpload = { token, recheckUntil: Date.now() + CSV_ABORT_RECHECK_MS };
          void get().loadImports();
          if (pollingRequested) get().startPolling();
        }
        return { ok: false };
      }
      return { ok: false, error: describeDeemixError(error?.code) };
    }
  },

  loadImports: async (current = () => true) => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    if (importsToken !== token) {
      importsToken = token;
      set({ imports: [], importsError: null });
    }
    const requestId = ++importsRequestId;
    let update: Partial<Pick<DeemixState, 'imports' | 'importsError'>>;
    try {
      const { imports } = await deemixApi.listImports(token);
      update = { imports, importsError: null };
    } catch (error: any) {
      update = { importsError: describeDeemixError(error?.code) };
    }
    if (!current() || useAuthStore.getState().token !== token || requestId <= lastImportsUpdate) return;
    lastImportsUpdate = requestId;
    set(update);
  },

  retryImport: async (id: string) => {
    const token = useAuthStore.getState().token;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    try {
      await deemixApi.retryImport(token, id);
      if (useAuthStore.getState().token === token) {
        await get().loadImports();
        if (pollingRequested) get().startPolling();
      }
      return { ok: true };
    } catch (error: any) {
      return { ok: false, error: describeDeemixError(error?.code) };
    }
  },

  cancelImport: async (id, pendingUpload) => {
    const token = useAuthStore.getState().token;
    if (!token) return { ok: false, error: describeDeemixError('session_required') };
    try {
      await deemixApi.cancelImport(token, id, pendingUpload);
      if (useAuthStore.getState().token === token && importsToken === token) {
        lastImportsUpdate = ++importsRequestId;
        set({ imports: get().imports.map(item => item.id === id
          ? { ...item, status: 'failed', error: 'import_canceled' }
          : item) });
        void get().loadImports();
        if (get().status?.allowed) void get().loadJobs();
      }
      return { ok: true };
    } catch (error: any) {
      if (useAuthStore.getState().token === token) void get().loadImports();
      return { ok: false, error: describeDeemixError(error?.code || error?.message) };
    }
  },

  cancelJob: async (id: string) => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    try {
      await deemixApi.cancelJob(token, id);
    } finally {
      await get().loadJobs();
    }
  },

  clearFinished: async () => {
    const token = useAuthStore.getState().token;
    if (!token) return;
    await deemixApi.clearFinished(token).catch(() => {});
    await get().loadJobs();
  },

  /**
   * Sondea el estado de la cola. En móvil el sondeo se suspende mientras la app
   * está en segundo plano: las descargas corren en el servidor, así que seguir
   * pidiendo desde el teléfono sólo gasta batería y datos sin aportar nada.
   */
  startPolling: () => {
    get().stopPolling();
    pollingRequested = true;
    let foreground = AppState.currentState === 'active';
    const clearTimer = () => {
      if (pollTimer !== null) clearTimeout(pollTimer);
      pollTimer = null;
    };
    const resume = () => {
      const generation = ++pollingGeneration;
      clearTimer();
      const current = () => pollingRequested && foreground && generation === pollingGeneration;
      const tick = async () => {
        pollTimer = null;
        if (!current()) return;
        const shouldPollImports = () => get().imports.some(isImportActive)
          || Boolean(abortedUpload && abortedUpload.token === useAuthStore.getState().token && Date.now() < abortedUpload.recheckUntil);
        const shouldLoadJobs = get().status?.allowed !== false;
        if (shouldLoadJobs) await get().loadJobs(current);
        if (!current()) return;
        if (get().importsError || shouldPollImports()) await get().loadImports(current);
        if (!current()) return;
        const hasActive = (shouldLoadJobs && get().jobs.some(isJobActive)) || shouldPollImports();
        pollTimer = setTimeout(tick, hasActive ? ACTIVE_POLL_MS : IDLE_POLL_MS);
      };
      if (current()) pollTimer = setTimeout(tick, 0);
    };
    appStateSubscription = AppState.addEventListener('change', (state: AppStateStatus) => {
      foreground = state === 'active';
      resume(); // Invalidates the request that may still be in flight.
    });
    resume();
  },

  stopPolling: () => {
    pollingRequested = false;
    pollingGeneration++;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
  },

  reset: () => {
    get().stopPolling();
    abortedUpload = null;
    lastImportsUpdate = ++importsRequestId;
    set({
      status: null,
      searchTerm: '',
      results: [],
      artistResults: [],
      currentArtist: null,
      currentAlbum: null,
      artistAlbums: [],
      browseLevel: 'search',
      searchError: null,
      jobs: [],
      pendingLinks: [],
      imports: [],
      importsError: null,
    });
  },
}));

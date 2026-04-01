// Individual stores (preferred for new code)
export { usePlayerStore } from './playerStore';
export { useLibraryStore } from './libraryStore';

// Combined store (backwards compatibility)
export { useMusicStore } from './musicStore';

// Other stores
export { useConfigStore } from './configStore';
export { useThemeStore, Theme, defaultTheme, spicetifyCatTheme } from './themeStore';
export { useWidgetStore, type WidgetStyle } from './widgetStore';
export { useDownloadStore } from './downloadStore';
export type { DownloadedSong } from './downloadStore';
export { useModalStore } from './modalStore';
export { useSleepTimerStore } from './sleepTimerStore';
export * from './alarmStore';
export { useNetworkStore } from './networkStore';
export { useLocalMetadataStore } from './localMetadataStore';
export type { SongMetadataOverride, AlbumMetadataOverride, ArtistMetadataOverride } from './localMetadataStore';
export { useLocalPlaylistStore } from './localPlaylistStore';
export type { LocalPlaylist } from './localPlaylistStore';
export { useFavoritesStore } from './favoritesStore';
export { useListeningStatsStore } from './listeningStatsStore';
export { useAuthStore } from './authStore';
export { useStartupStore } from './startupStore';
export { useDialogStore } from './dialogStore';

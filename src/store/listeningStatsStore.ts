import { create } from 'zustand/react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { Album, Song } from '../types';

const STORAGE_KEY = '@listening_stats_v1';
const MAX_TRACKS = 500;
const AUTH_USER_KEY = 'auth_user';

type PlayMeta = { count: number; lastAt: number };
type PlayEvent = {
  songId: string;
  title: string;
  artist: string;
  playedAt: number;
  listenedSeconds: number;
};
const MAX_EVENTS = 2000;

interface ListeningStatsState {
  songPlayCounts: Record<string, PlayMeta>;
  songSnapshots: Record<string, Song>;
  totalSecondsListened: number;
  playEvents: PlayEvent[];
  load: () => Promise<void>;
  recordPlay: (song: Song, listenedSeconds?: number) => void;
  getTopSongs: (limit: number) => Song[];
  getTopAlbums: (limit: number) => Album[];
  getWrappedStats: () => {
    totalMinutes: number;
    totalPlays: number;
    topSongs: Array<{ song: Song; plays: number }>;
    recentEvents: PlayEvent[];
  };
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;

async function getScopedStorageKey(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(AUTH_USER_KEY);
    if (!raw) return `${STORAGE_KEY}:guest`;
    const parsed = JSON.parse(raw) as { email?: string };
    const scope = String(parsed?.email || 'guest').trim().toLowerCase() || 'guest';
    return `${STORAGE_KEY}:${scope}`;
  } catch {
    return `${STORAGE_KEY}:guest`;
  }
}

function schedulePersist(get: () => ListeningStatsState) {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const { songPlayCounts, songSnapshots } = get();
    getScopedStorageKey()
      .then((key) => AsyncStorage.setItem(key, JSON.stringify({
        songPlayCounts,
        songSnapshots,
        totalSecondsListened: get().totalSecondsListened,
        playEvents: get().playEvents,
      })))
      .catch(console.warn);
  }, 450);
}

function trimStore(
  counts: Record<string, PlayMeta>,
  snaps: Record<string, Song>
): { songPlayCounts: Record<string, PlayMeta>; songSnapshots: Record<string, Song> } {
  const keys = Object.keys(counts);
  if (keys.length <= MAX_TRACKS) {
    return { songPlayCounts: counts, songSnapshots: snaps };
  }
  const ranked = keys.sort(
    (a, b) => counts[b].count - counts[a].count || counts[b].lastAt - counts[a].lastAt
  );
  const keep = ranked.slice(0, MAX_TRACKS);
  const songPlayCounts: Record<string, PlayMeta> = {};
  const songSnapshots: Record<string, Song> = {};
  for (const k of keep) {
    songPlayCounts[k] = counts[k];
    if (snaps[k]) songSnapshots[k] = snaps[k];
  }
  return { songPlayCounts, songSnapshots };
}

export const useListeningStatsStore = create<ListeningStatsState>((set, get) => ({
  songPlayCounts: {},
  songSnapshots: {},
  totalSecondsListened: 0,
  playEvents: [],

  load: async () => {
    try {
      const key = await getScopedStorageKey();
      const raw = await AsyncStorage.getItem(key);
      if (!raw) {
        set({ songPlayCounts: {}, songSnapshots: {}, totalSecondsListened: 0, playEvents: [] });
        return;
      }
      const parsed = JSON.parse(raw) as {
        songPlayCounts?: Record<string, PlayMeta>;
        songSnapshots?: Record<string, Song>;
        totalSecondsListened?: number;
        playEvents?: PlayEvent[];
      };
      set({
        songPlayCounts: parsed.songPlayCounts || {},
        songSnapshots: parsed.songSnapshots || {},
        totalSecondsListened: Number(parsed.totalSecondsListened || 0),
        playEvents: Array.isArray(parsed.playEvents) ? parsed.playEvents.slice(0, MAX_EVENTS) : [],
      });
    } catch {
      /* ignore */
    }
  },

  recordPlay: (song: Song, listenedSeconds?: number) => {
    if (!song?.id) return;
    set((state) => {
      const prev = state.songPlayCounts[song.id]?.count ?? 0;
      const seconds = Math.max(0, Math.floor(
        listenedSeconds ?? (Number(song.duration || 0) > 0 ? Number(song.duration) : 180)
      ));
      const nextCounts = {
        ...state.songPlayCounts,
        [song.id]: { count: prev + 1, lastAt: Date.now() },
      };
      const nextSnaps = { ...state.songSnapshots, [song.id]: { ...song } };
      const trimmed = trimStore(nextCounts, nextSnaps);
      const nextEvents: PlayEvent[] = [
        {
          songId: song.id,
          title: song.title || '',
          artist: song.artist || '',
          playedAt: Date.now(),
          listenedSeconds: seconds,
        },
        ...state.playEvents,
      ].slice(0, MAX_EVENTS);
      return {
        ...trimmed,
        totalSecondsListened: state.totalSecondsListened + seconds,
        playEvents: nextEvents,
      };
    });
    schedulePersist(get);
  },

  getTopSongs: (limit: number) => {
    const { songPlayCounts, songSnapshots } = get();
    return Object.entries(songPlayCounts)
      .sort((a, b) => b[1].count - a[1].count || b[1].lastAt - a[1].lastAt)
      .slice(0, limit)
      .map(([id]) => songSnapshots[id])
      .filter(Boolean) as Song[];
  },

  getTopAlbums: (limit: number) => {
    const { songPlayCounts, songSnapshots } = get();
    const byAlbum: Record<string, { score: number; song: Song }> = {};
    for (const [songId, meta] of Object.entries(songPlayCounts)) {
      const song = songSnapshots[songId];
      if (!song?.albumId) continue;
      const aid = song.albumId;
      if (!byAlbum[aid]) byAlbum[aid] = { score: 0, song };
      byAlbum[aid].score += meta.count;
    }
    return Object.entries(byAlbum)
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, limit)
      .map(([, v]) => ({
        id: v.song.albumId!,
        name: v.song.album,
        artist: v.song.artist,
        artistId: v.song.artistId,
        coverArt: v.song.coverArt,
      }));
  },

  getWrappedStats: () => {
    const { songPlayCounts, songSnapshots, totalSecondsListened, playEvents } = get();
    const topSongs = Object.entries(songPlayCounts)
      .sort((a, b) => b[1].count - a[1].count || b[1].lastAt - a[1].lastAt)
      .slice(0, 20)
      .map(([id, meta]) => ({ song: songSnapshots[id], plays: meta.count }))
      .filter((i) => Boolean(i.song)) as Array<{ song: Song; plays: number }>;
    return {
      totalMinutes: Math.floor(totalSecondsListened / 60),
      totalPlays: Object.values(songPlayCounts).reduce((acc, v) => acc + Number(v.count || 0), 0),
      topSongs,
      recentEvents: playEvents.slice(0, 50),
    };
  },
}));

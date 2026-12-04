interface DiscoveryIdentity {
  fingerprint: string;
  song: { id: string };
}

export interface DiscoveryHistoryEntry {
  combinationSignature: string;
  trackFingerprints: readonly string[];
  outcome: 'generated' | 'accepted' | 'discarded' | 'saved';
  timestamp: number;
}

export function discoveryIdentity(track: DiscoveryIdentity): string {
  'worklet';
  return track.fingerprint || track.song.id;
}

export function combinationSignature(tracks: readonly DiscoveryIdentity[]): string {
  'worklet';
  return JSON.stringify([...new Set(tracks.map(discoveryIdentity))].sort());
}

export function scopedDiscoverySources(sourceIds: readonly string[], included?: ReadonlySet<string>, excluded?: ReadonlySet<string>): string[] {
  'worklet';
  return sourceIds.filter(id => (!included || included.has(id)) && !excluded?.has(id));
}

export function recentDiscovery(history: readonly DiscoveryHistoryEntry[], limit = 48): DiscoveryHistoryEntry[] {
  'worklet';
  return [...history].sort((left, right) => right.timestamp - left.timestamp).slice(0, limit);
}

export function discoveryUsage(history: readonly DiscoveryHistoryEntry[]): Map<string, number> {
  'worklet';
  const usage = new Map<string, number>();
  for (const [index, entry] of history.entries()) {
    for (const fingerprint of entry.trackFingerprints) {
      usage.set(fingerprint, (usage.get(fingerprint) ?? 0) + 1 / (1 + index / 8));
    }
  }
  return usage;
}

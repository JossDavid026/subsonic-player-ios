import type { Song } from '../types';

export interface CsvComparisonTrack {
  title: string;
  artist: string;
  album: string;
}

export interface CsvComparisonResult {
  matched: number;
  ignored: number;
  duplicates: number;
  missing: CsvComparisonTrack[];
  ambiguous: CsvComparisonTrack[];
}

export function comparePlaylistCsv(csv: string, songs: Song[]): CsvComparisonResult;
export function comparePlaylistCsvAsync(csv: string, songs: Song[], signal: AbortSignal): Promise<CsvComparisonResult | undefined>;

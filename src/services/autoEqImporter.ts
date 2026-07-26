/**
 * Fetches the public AutoEq headphone measurement database
 * (github.com/jaakkopasanen/AutoEq, 4000+ profiles) directly from GitHub —
 * no proxy of any kind, no Monochrome infrastructure involved.
 * Ported from Monochrome's js/autoeq-importer.js (MIT), swapping its
 * IndexedDB cache for AsyncStorage to match this app's conventions.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseRawData, type FreqGainPoint } from './autoEqData';

export interface HeadphoneEntry {
    name: string;
    type: 'over-ear' | 'in-ear';
    path: string;
    fileName: string;
}

const CACHE_KEY = 'subsonic_autoeq_index_v1';
const CACHE_EXPIRY = 24 * 60 * 60 * 1000; // 24h

export const POPULAR_HEADPHONES: HeadphoneEntry[] = [
    {
        name: 'Sony WH-1000XM5 (Rtings)',
        type: 'over-ear',
        path: 'Rtings/Bruel & Kjaer 5128 over-ear/Sony WH-1000XM5',
        fileName: 'Sony WH-1000XM5.csv',
    },
    {
        name: 'Apple AirPods Pro2 (Rtings)',
        type: 'in-ear',
        path: 'Rtings/Bruel & Kjaer 5128 in-ear/Apple AirPods Pro2',
        fileName: 'Apple AirPods Pro2.csv',
    },
    {
        name: 'Sony WF-1000XM5 (Rtings)',
        type: 'in-ear',
        path: 'Rtings/Bruel & Kjaer 5128 in-ear/Sony WF-1000XM5',
        fileName: 'Sony WF-1000XM5.csv',
    },
    {
        name: 'Samsung Galaxy Buds3 Pro (Rtings)',
        type: 'in-ear',
        path: 'Rtings/Bruel & Kjaer 5128 in-ear/Samsung Galaxy Buds3 Pro',
        fileName: 'Samsung Galaxy Buds3 Pro.csv',
    },
    {
        name: 'Sennheiser HD 600 (Rtings)',
        type: 'over-ear',
        path: 'Rtings/Bruel & Kjaer 5128 over-ear/Sennheiser HD 600',
        fileName: 'Sennheiser HD 600.csv',
    },
];

const FALLBACK_INDEX: HeadphoneEntry[] = [
    ...POPULAR_HEADPHONES,
    {
        name: 'Sennheiser HD 600 (Innerfidelity)',
        type: 'over-ear',
        path: 'Innerfidelity/over-ear/Sennheiser HD 600',
        fileName: 'Sennheiser HD 600.csv',
    },
    {
        name: 'Samsung Galaxy Buds2 Pro (Rtings)',
        type: 'in-ear',
        path: 'Rtings/Bruel & Kjaer 5128 in-ear/Samsung Galaxy Buds2 Pro',
        fileName: 'Samsung Galaxy Buds2 Pro.csv',
    },
    {
        name: 'Apple AirPods Pro (Super Review)',
        type: 'in-ear',
        path: 'Super Review/in-ear/Apple AirPods Pro',
        fileName: 'Apple AirPods Pro.csv',
    },
];

interface CacheEnvelope {
    timestamp: number;
    data: HeadphoneEntry[];
}

async function readCache(): Promise<CacheEnvelope | null> {
    try {
        const raw = await AsyncStorage.getItem(CACHE_KEY);
        return raw ? (JSON.parse(raw) as CacheEnvelope) : null;
    } catch {
        return null;
    }
}

async function writeCache(data: HeadphoneEntry[]): Promise<void> {
    try {
        await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ timestamp: Date.now(), data }));
    } catch {
        /* ignore quota errors */
    }
}

async function fetchWithTimeout(url: string, timeoutMs = 8000): Promise<Response> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(url, { signal: controller.signal });
    } finally {
        clearTimeout(timeoutId);
    }
}

/**
 * Fetches the full AutoEq headphone index (name/path per measured device) via
 * the GitHub tree API, with a 24h cache and a small static fallback list.
 */
export async function fetchAutoEqIndex(): Promise<HeadphoneEntry[]> {
    const cached = await readCache();
    if (cached?.timestamp && cached.data && Date.now() - cached.timestamp < CACHE_EXPIRY) {
        return cached.data;
    }

    try {
        const response = await fetchWithTimeout(
            'https://api.github.com/repos/jaakkopasanen/AutoEq/git/trees/master?recursive=1'
        );

        if (!response.ok) {
            if (cached?.data) return cached.data;
            return FALLBACK_INDEX;
        }

        const data = await response.json();
        const entries: HeadphoneEntry[] = [];

        for (const item of data.tree as { path: string }[]) {
            if (!item.path.startsWith('results/')) continue;
            if (!item.path.endsWith('.csv') && !item.path.endsWith('.txt')) continue;

            const parts = item.path.split('/');
            if (parts.length < 4) continue;

            const fileName = parts.pop() as string;
            const fileNameLower = fileName.toLowerCase();

            if (
                fileNameLower.includes('parametriceq') ||
                fileNameLower.includes('fixedbandeq') ||
                fileNameLower.includes('graphiceq') ||
                fileNameLower.includes('convolution') ||
                fileNameLower.includes('fixed band eq') ||
                fileNameLower.includes('parametric eq') ||
                fileNameLower.includes('graphic eq')
            ) {
                continue;
            }

            const headphoneName = parts[parts.length - 1];
            const folderPath = parts.slice(1).join('/');
            const source = parts[1];

            let type: HeadphoneEntry['type'] = 'over-ear';
            const lowerPath = item.path.toLowerCase();
            if (lowerPath.includes('in-ear') || lowerPath.includes('iem') || lowerPath.includes('earbud')) {
                type = 'in-ear';
            }

            entries.push({ name: `${headphoneName} (${source})`, type, path: folderPath, fileName });
        }

        if (entries.length === 0) return FALLBACK_INDEX;

        const sorted = entries.sort((a, b) => a.name.localeCompare(b.name));
        await writeCache(sorted);
        return sorted;
    } catch {
        if (cached?.data) return cached.data;
        return FALLBACK_INDEX;
    }
}

/**
 * Fetches the raw measured frequency-response points for one headphone.
 * Tries GitHub raw content first, falls back to the jsDelivr CDN mirror.
 */
export async function fetchHeadphoneData(entry: HeadphoneEntry): Promise<FreqGainPoint[]> {
    const encodedPath = entry.path
        .split('/')
        .map((p) => encodeURIComponent(p))
        .join('/');
    const encodedFileName = encodeURIComponent(entry.fileName);

    const urls = [
        `https://raw.githubusercontent.com/jaakkopasanen/AutoEq/master/results/${encodedPath}/${encodedFileName}`,
        `https://cdn.jsdelivr.net/gh/jaakkopasanen/AutoEq@master/results/${encodedPath}/${encodedFileName}`,
    ];

    for (const url of urls) {
        try {
            const response = await fetchWithTimeout(url);
            if (!response.ok) continue;
            const text = await response.text();
            if (text.trim().startsWith('<!') || text.trim().startsWith('<html')) continue;
            const points = parseRawData(text);
            if (points.length > 0) return points;
        } catch {
            /* try next mirror */
        }
    }

    throw new Error(`No se pudo obtener la medicion para ${entry.name}`);
}

export function searchHeadphones(
    query: string,
    entries: HeadphoneEntry[],
    typeFilter: 'all' | 'over-ear' | 'in-ear' = 'all',
    limit = 100
): HeadphoneEntry[] {
    let filtered = entries;
    if (typeFilter !== 'all') {
        filtered = filtered.filter((e) => e.type === typeFilter);
    }
    if (query && query.trim()) {
        const lower = query.toLowerCase().trim();
        filtered = filtered.filter((e) => e.name.toLowerCase().includes(lower));
    }
    return filtered.slice(0, limit);
}

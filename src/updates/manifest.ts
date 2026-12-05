const releases = 'https://github.com/JossDavid026/subsonic-player-ios/releases/latest/download';
export const manifestURL = `${releases}/manifest.json`;
export const sideStoreSourceURL = `${releases}/apps.json`;
const iosBundleIdentifier = 'com.subsonic.player';

export interface InstalledAndroid {
  applicationId: string;
  versionCode: number;
  track: 'mobile' | 'tv';
  supportedAbis: string[];
  sdkVersion: number;
}

export interface AndroidUpdate {
  platform: 'android';
  version: string;
  versionCode: number;
  downloadURL: string;
  sha256: string;
  size: number;
  notes: string;
}

export interface IOSUpdate {
  platform: 'ios';
  version: string;
  buildVersion: string;
  notes: string;
}

type Update = AndroidUpdate | IOSUpdate;
type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function httpsURL(value: string, base?: string): string {
  const url = new URL(value, base);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new Error('Se requiere una URL HTTPS sin credenciales ni fragmento.');
  }
  return url.href;
}

function isArtifact(entry: JsonObject | undefined): entry is JsonObject & {
  version: string; downloadURL: string; sha256: string; size: number; notes: string;
} {
  if (!entry || typeof entry.version !== 'string' || !entry.version.trim() ||
    typeof entry.notes !== 'string' || !positiveInteger(entry.size) || entry.size >= 2 ** 31 ||
    typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(entry.sha256) ||
    typeof entry.downloadURL !== 'string') return false;
  try {
    httpsURL(entry.downloadURL);
    return true;
  } catch {
    return false;
  }
}

export function selectAndroidUpdate(manifest: unknown, installed: InstalledAndroid): AndroidUpdate | undefined {
  const root = object(manifest);
  const entries = root?.schemaVersion === 1 ? object(root.android)?.[installed.track] : undefined;
  if (!Array.isArray(entries)) return;

  const candidates = entries.flatMap((value) => {
    const entry = object(value);
    if (!isArtifact(entry) || entry.applicationId !== installed.applicationId ||
      !positiveInteger(entry.versionCode) ||
      !positiveInteger(entry.minSdkVersion) || entry.minSdkVersion > installed.sdkVersion ||
      !Array.isArray(entry.abis)) return [];
    const abis = entry.abis;
    const abiRank = installed.supportedAbis.findIndex(abi => abis.includes(abi));
    if (abiRank < 0) return [];
    const { version, versionCode, downloadURL, sha256, size, notes } = entry;
    const update: AndroidUpdate = {
      platform: 'android', version, versionCode, downloadURL, sha256: sha256.toLowerCase(), size, notes,
    };
    return [{ update, abiRank, abiCount: abis.length }];
  });
  candidates.sort((a, b) => a.abiRank - b.abiRank ||
    b.update.versionCode - a.update.versionCode || a.abiCount - b.abiCount);
  const update = candidates[0]?.update;
  if (update && update.versionCode > installed.versionCode) return update;
}

function numericVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,9}(\.\d{1,9}){0,7}$/.test(value);
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}

function compareIOS(left: Pick<IOSUpdate, 'version' | 'buildVersion'>, right: typeof left): number {
  return compareVersions(left.version, right.version) || compareVersions(left.buildVersion, right.buildVersion);
}

export function selectIOSUpdate(
  manifest: unknown, version: string | null, buildVersion: string | null, osVersion: string,
): IOSUpdate | undefined {
  const root = object(manifest);
  const entry = root?.schemaVersion === 1 ? object(root.ios) : undefined;
  if (!isArtifact(entry) || entry.bundleIdentifier !== iosBundleIdentifier ||
    !numericVersion(entry.version) || !numericVersion(entry.buildVersion) ||
    !numericVersion(entry.minOSVersion) || !numericVersion(osVersion) ||
    !numericVersion(version) || !numericVersion(buildVersion) ||
    compareVersions(osVersion, entry.minOSVersion) < 0) return;
  const update: IOSUpdate = {
    platform: 'ios', version: entry.version, buildVersion: entry.buildVersion, notes: entry.notes,
  };
  if (compareIOS(update, { version, buildVersion }) > 0) return update;
}

export function dismissalValue(update: Update): string {
  return update.platform === 'android' ? String(update.versionCode) : `${update.version}/${update.buildVersion}`;
}

export function isDismissed(update: Update, stored: string | null): boolean {
  if (!stored) return false;
  if (update.platform === 'android') {
    const versionCode = Number(stored);
    return positiveInteger(versionCode) && versionCode >= update.versionCode;
  }
  const [version, buildVersion] = stored.split('/');
  return numericVersion(version) && numericVersion(buildVersion) && compareIOS({ version, buildVersion }, update) >= 0;
}

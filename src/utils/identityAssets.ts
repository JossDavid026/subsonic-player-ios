import type { ImageSourcePropType } from 'react-native';

export type IdentityPack = 'dvg' | 'somnia';

interface IdentityAssets {
  wallpaperPortrait: ImageSourcePropType;
  wallpaperWide: ImageSourcePropType;
  mark: ImageSourcePropType;
  thumb: ImageSourcePropType;
  icons: Record<string, ImageSourcePropType>;
}

const ASSETS: Record<IdentityPack, IdentityAssets> = {
  dvg: {
    wallpaperPortrait: require('../../assets/identity/dvg/wallpaper-portrait.webp'),
    wallpaperWide: require('../../assets/identity/dvg/wallpaper-wide.webp'),
    mark: require('../../assets/identity/dvg/mark.webp'),
    thumb: require('../../assets/identity/dvg/thumb.svg'),
    icons: {
      'play': require('../../assets/identity/dvg/icons/play.svg'),
      'play-ink': require('../../assets/identity/dvg/icons/play-ink.svg'),
      'pause': require('../../assets/identity/dvg/icons/pause.svg'),
      'pause-ink': require('../../assets/identity/dvg/icons/pause-ink.svg'),
      'next': require('../../assets/identity/dvg/icons/next.svg'),
      'previous': require('../../assets/identity/dvg/icons/previous.svg'),
      'shuffle': require('../../assets/identity/dvg/icons/shuffle.svg'),
      'repeat': require('../../assets/identity/dvg/icons/repeat.svg'),
      'note': require('../../assets/identity/dvg/icons/note.svg'),
      'home': require('../../assets/identity/dvg/icons/home.svg'),
      'library': require('../../assets/identity/dvg/icons/library.svg'),
      'search': require('../../assets/identity/dvg/icons/search.svg'),
      'download': require('../../assets/identity/dvg/icons/download.svg'),
      'heart': require('../../assets/identity/dvg/icons/heart.svg'),
    },
  },
  somnia: {
    wallpaperPortrait: require('../../assets/identity/somnia/wallpaper-portrait.webp'),
    wallpaperWide: require('../../assets/identity/somnia/wallpaper-wide.webp'),
    mark: require('../../assets/identity/somnia/mark.webp'),
    thumb: require('../../assets/identity/somnia/thumb.svg'),
    icons: {
      'play': require('../../assets/identity/somnia/icons/play.svg'),
      'play-ink': require('../../assets/identity/somnia/icons/play-ink.svg'),
      'pause': require('../../assets/identity/somnia/icons/pause.svg'),
      'pause-ink': require('../../assets/identity/somnia/icons/pause-ink.svg'),
      'next': require('../../assets/identity/somnia/icons/next.svg'),
      'previous': require('../../assets/identity/somnia/icons/previous.svg'),
      'shuffle': require('../../assets/identity/somnia/icons/shuffle.svg'),
      'repeat': require('../../assets/identity/somnia/icons/repeat.svg'),
      'note': require('../../assets/identity/somnia/icons/note.svg'),
      'home': require('../../assets/identity/somnia/icons/home.svg'),
      'library': require('../../assets/identity/somnia/icons/library.svg'),
      'search': require('../../assets/identity/somnia/icons/search.svg'),
      'download': require('../../assets/identity/somnia/icons/download.svg'),
      'heart': require('../../assets/identity/somnia/icons/heart.svg'),
    },
  },
};

const ICON_NAMES: Record<string, string> = {
  play: 'play', pause: 'pause', shuffle: 'shuffle', repeat: 'repeat',
  'play-skip-forward': 'next', 'play-forward': 'next', 'play-skip-back': 'previous', 'play-back': 'previous',
  home: 'home', 'home-outline': 'home', library: 'library', 'library-outline': 'library',
  search: 'search', 'search-outline': 'search', heart: 'heart', 'heart-outline': 'heart',
  download: 'download', 'download-outline': 'download', 'cloud-download-outline': 'download',
  'musical-note': 'note', 'musical-notes': 'note',
};

export function getIdentityAssets(pack: string | undefined): IdentityAssets | null {
  return pack === 'dvg' || pack === 'somnia' ? ASSETS[pack] : null;
}

export function getIdentityIconSource(pack: string | undefined, name: string, darkInk = false): ImageSourcePropType | null {
  const assets = getIdentityAssets(pack);
  const key = ICON_NAMES[name];
  if (!assets || !key) return null;
  return (darkInk ? assets.icons[`${key}-ink`] : null) ?? assets.icons[key];
}

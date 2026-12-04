import type { ImageSourcePropType } from 'react-native';
import type { Theme } from '../store/themeStore';
import { getIdentityAssets } from './identityAssets';

const FONDO = require('../../assets/fondo.jpg');

export function getThemeBackgroundImageSource(flags: Theme['flags'] | undefined, wide: boolean): ImageSourcePropType {
  const assets = getIdentityAssets(flags?.assetPack);
  return assets ? (wide ? assets.wallpaperWide : assets.wallpaperPortrait) : FONDO;
}

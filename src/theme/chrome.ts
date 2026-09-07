import { processColor } from 'react-native';
import type { Theme } from '../store/themeStore';

function colorChannels(color: string): [number, number, number] {
  const processed = processColor(color);
  const value = typeof processed === 'number' ? processed : 0xffffffff;
  return [(value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

export function withOpacity(color: string, opacity: number): string {
  const [red, green, blue] = colorChannels(color);
  return `rgba(${red}, ${green}, ${blue}, ${opacity})`;
}

/** Choose readable controls without changing a theme's accent color. */
export function getOnPrimaryColor(color: string): string {
  const [red, green, blue] = colorChannels(color).map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  return luminance > 0.179 ? '#000000' : '#ffffff';
}

export function getThemeChrome(theme: Theme) {
  return {
    onPrimary: getOnPrimaryColor(theme.colors.primary),
    border: withOpacity(theme.colors.text, 0.12),
    primarySoft: withOpacity(theme.colors.primary, 0.14),
    mutedSurface: withOpacity(theme.colors.text, 0.06),
    dock: theme.flags?.useGlassmorphism
      ? withOpacity(theme.colors.black, 0.84)
      : theme.colors.background,
    elevatedSurface: theme.flags?.useGlassmorphism
      ? withOpacity(theme.colors.black, 0.64)
      : theme.colors.surface,
  };
}

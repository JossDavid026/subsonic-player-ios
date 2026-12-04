import { getIdentityAssets } from '../utils/identityAssets';
import React from 'react';
import { View, Image, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { subsonicApi } from '../api/subsonic';
import { CacheManager } from '../services/CacheManager';
import { useThemeStore } from '../store';

interface AlbumArtProps {
  coverArtId?: string;
  /** Explicit local URI override — takes priority over coverArtId */
  localUri?: string | null;
  size?: number;
  borderRadius?: number;
  iconSize?: number;
  /** Icon to show when no image is available */
  placeholderIcon?: string;
}

/**
 * Returns true if the given string looks like a local file/content URI
 * rather than a Subsonic cover art ID.
 */
function isLocalUri(value: string): boolean {
  return (
    value.startsWith('file://') ||
    value.startsWith('content://') ||
    value.startsWith('/') ||
    value.startsWith('ph://') ||
    value.startsWith('data:')
  );
}

export const AlbumArt: React.FC<AlbumArtProps> = ({
  coverArtId,
  localUri,
  size = 150,
  borderRadius = 8,
  iconSize = 50,
  placeholderIcon = 'musical-note',
}) => {
  const currentTheme = useThemeStore(state => state.currentTheme);
  const identityAssets = getIdentityAssets(currentTheme.flags?.assetPack);
  // Explicit localUri prop takes highest priority
  if (localUri) {
    return (
      <Image
        source={{ uri: localUri }}
        style={{ width: size, height: size, borderRadius }}
        resizeMode="cover"
      />
    );
  }

  // If coverArtId is actually a local URI (set by metadata override), render directly
  if (coverArtId && isLocalUri(coverArtId)) {
    return (
      <Image
        source={{ uri: coverArtId }}
        style={{ width: size, height: size, borderRadius }}
        resizeMode="cover"
      />
    );
  }

  const remoteUrl = subsonicApi.getCoverArtUrl(coverArtId, size * 2);
  // Use cached cover art if available (offline support), fall back to remote
  const imageUrl = CacheManager.getCoverArtUri(coverArtId, remoteUrl);

  if (!imageUrl) {
    return (
      <View
        style={[
          styles.placeholder,
          {
            backgroundColor: currentTheme.colors.surface,
            width: size,
            height: size,
            borderRadius,
          },
        ]}
      >
        {identityAssets ? (
          <Image source={identityAssets.mark} style={{ width: Math.min(size * 0.76, iconSize * 1.8), height: Math.min(size * 0.76, iconSize * 1.8) }} resizeMode="contain" />
        ) : (
          <Ionicons name={placeholderIcon as any} size={iconSize} color={currentTheme.colors.textSecondary} />
        )}
      </View>
    );
  }

  return (
    <Image
      source={{ uri: imageUrl }}
      style={{
        width: size,
        height: size,
        borderRadius,
      }}
      resizeMode="cover"
    />
  );
};

const styles = StyleSheet.create({
  placeholder: {
    justifyContent: 'center',
    alignItems: 'center',
  },
});

export default AlbumArt;

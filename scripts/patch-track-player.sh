#!/bin/bash
# Patch react-native-track-player MusicModule.kt for Kotlin 2.x compatibility
# Fixes: "Argument type mismatch: actual type is 'Bundle?', but 'Bundle' was expected"

set -e

MUSIC_MODULE="node_modules/react-native-track-player/android/src/main/java/com/doublesymmetry/trackplayer/module/MusicModule.kt"

if [ -f "$MUSIC_MODULE" ]; then
  # Un sufijo unido a -i funciona con sed de BSD y GNU. La última regla
  # cubre el argumento escrito en una línea independiente.
  sed -E -i.subsonic-backup \
    -e 's/Arguments\.fromBundle\(musicService\.tracks\[index\]\.originalItem\)/Arguments.fromBundle(musicService.tracks[index].originalItem ?: android.os.Bundle())/g' \
    -e 's/Arguments\.fromBundle\(track\)/Arguments.fromBundle(track ?: android.os.Bundle())/g' \
    -e 's/^([[:space:]]*)(musicService\.tracks\[[^]]*\]\.originalItem)$/\1\2 ?: android.os.Bundle()/' \
    "$MUSIC_MODULE"
  rm "$MUSIC_MODULE.subsonic-backup"

  echo "[patch] react-native-track-player MusicModule.kt patched for Kotlin 2.x"
  node scripts/patch-audio-session.cjs
  node rust/android/patch-track-player.cjs
else
  echo "[patch] MusicModule.kt not found, skipping patch"
fi

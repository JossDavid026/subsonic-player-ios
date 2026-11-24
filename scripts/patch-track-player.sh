#!/bin/bash
# Patch react-native-track-player MusicModule.kt for Kotlin 2.x compatibility
# Fixes: "Argument type mismatch: actual type is 'Bundle?', but 'Bundle' was expected"

MUSIC_MODULE="node_modules/react-native-track-player/android/src/main/java/com/doublesymmetry/trackplayer/module/MusicModule.kt"

if [ -f "$MUSIC_MODULE" ]; then
  # Patch line with getTrack - originalItem is Bundle?
  sed -i 's/Arguments\.fromBundle(musicService\.tracks\[index\]\.originalItem)/Arguments.fromBundle(musicService.tracks[index].originalItem ?: android.os.Bundle())/g' "$MUSIC_MODULE"
  
  # Patch line with getActiveTrack - track is Bundle?
  sed -i 's/Arguments\.fromBundle(track)/Arguments.fromBundle(track ?: android.os.Bundle())/g' "$MUSIC_MODULE"

  # getActiveTrack parte la llamada en varias líneas y deja el argumento solo en
  # la suya, así que las reglas de arriba —que buscan la llamada completa— no lo
  # alcanzan. El ancla final evita volver a parchear una línea ya corregida.
  sed -i -E 's/^([[:space:]]*)(musicService\.tracks\[[^]]*\]\.originalItem)$/\1\2 ?: android.os.Bundle()/' "$MUSIC_MODULE"

  echo "[patch] react-native-track-player MusicModule.kt patched for Kotlin 2.x"
  node scripts/patch-audio-session.cjs && node rust/android/patch-track-player.cjs
else
  echo "[patch] MusicModule.kt not found, skipping patch"
fi

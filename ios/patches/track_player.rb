# iOS-only hooks for the AVPlayer transport and the RNTrackPlayer queue.
module SubsonicTrackPlayer
  def self.insert(path, anchor, addition)
    source = File.read(path)
    return if source.include?(addition)
    raise "Subsonic could not locate the Swift playback hook in #{path}" unless source.scan(anchor).size == 1

    updated = source.sub(anchor) { anchor + addition }
    File.chmod(File.stat(path).mode | 0200, path)
    File.write(path, updated)
  end

  def self.install(ios_root, pods_root)
    swift_audio = File.join(pods_root, 'SwiftAudioEx', 'Sources', 'SwiftAudioEx',
                            'AVPlayerWrapper', 'AVPlayerWrapper.swift')
    track_player = File.join(ios_root, '..', 'node_modules', 'react-native-track-player',
                            'ios', 'RNTrackPlayer', 'RNTrackPlayer.swift')
    insert(swift_audio, '                    self.avPlayer.replaceCurrentItem(with: item)', <<~'SWIFT')

                      NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerItem"),
                                                      object: self.avPlayer, userInfo: ["item": item])
    SWIFT
    insert(track_player, '    func handleAudioPlayerSecondElapse(seconds: Double) {', <<~'SWIFT')

          let next = player.currentIndex + 1
          if player.repeatMode != .track, player.items.indices.contains(next),
             let current = player.currentItem as? Track, let upcoming = player.items[next] as? Track {
              let queueIndex = player.currentIndex
              let handoff: (Double) -> Bool = { [weak self, weak current, weak upcoming] time in
                  guard let self = self, let current = current, let upcoming = upcoming,
                        self.player.currentIndex == queueIndex, (self.player.currentItem as? Track) === current,
                        self.player.items.indices.contains(next), (self.player.items[next] as? Track) === upcoming,
                        self.player.repeatMode != .track, self.player.playWhenReady else { return false }
                  do {
                      try self.player.jumpToItem(atIndex: next, playWhenReady: true)
                      self.player.seek(to: time)
                      return true
                  } catch {
                      return false
                  }
              }
              NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerPair"), object: nil,
                  userInfo: ["current": current.getSourceUrl(), "next": upcoming.getSourceUrl(),
                             "profileA": current.toObject()["iosAnalysisSource"] as? String ?? current.getSourceUrl(),
                             "profileB": upcoming.toObject()["iosAnalysisSource"] as? String ?? upcoming.getSourceUrl(),
                             "handoff": handoff])
          } else {
              NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerPair"), object: nil)
          }
    SWIFT
  end
end

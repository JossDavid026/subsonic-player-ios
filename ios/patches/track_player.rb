# iOS-only hooks for the AVPlayer transport and the RNTrackPlayer queue.
module SubsonicTrackPlayer
  def self.insert(path, anchor, addition, marker = addition)
    source = File.read(path)
    return if source.include?(marker)
    raise "Subsonic could not locate the Swift playback hook in #{path}" unless source.scan(anchor).size == 1

    updated = source.sub(anchor) { anchor + addition }
    File.chmod(File.stat(path).mode | 0200, path)
    File.write(path, updated)
  end

  def self.replace(path, anchor, replacement)
    source = File.read(path)
    return if source.include?(replacement)
    raise "Subsonic could not locate the Swift playback hook in #{path}" unless source.scan(anchor).size == 1

    File.chmod(File.stat(path).mode | 0200, path)
    File.write(path, source.sub(anchor) { replacement })
  end

  def self.install(ios_root, pods_root)
    swift_audio = File.join(pods_root, 'SwiftAudioEx', 'Sources', 'SwiftAudioEx',
                            'AVPlayerWrapper', 'AVPlayerWrapper.swift')
    track_player = File.join(ios_root, '..', 'node_modules', 'react-native-track-player',
                            'ios', 'RNTrackPlayer', 'RNTrackPlayer.swift')
    track = File.join(File.dirname(track_player), 'Models', 'Track.swift')
    insert(track_player, '    private var hasInitialized = false', <<-'SWIFT')

    private var subsonicAlarmStartObserver: NSObjectProtocol?
    SWIFT
    insert(track_player, '        audioSessionController.delegate = self', <<-'SWIFT', 'subsonicAlarmStartObserver = NotificationCenter.default.addObserver')

        subsonicAlarmStartObserver = NotificationCenter.default.addObserver(
            forName: Notification.Name("SubsonicMusicAlarmWillPlay"), object: nil, queue: .main
        ) { [weak self] _ in
            guard let self = self, self.player.playWhenReady else { return }
            self.player.pause()
        }
    SWIFT
    insert(track_player, '    deinit {', <<-'SWIFT')

        if let observer = subsonicAlarmStartObserver { NotificationCenter.default.removeObserver(observer) }
    SWIFT
    replace(track_player, "    private func configureAudioSession() {\n", <<-'SWIFT')
    private func subsonicAlarmOwnsAudioSession(takingOver: Bool = false) -> Bool {
        var reserved = false
        let reserve: () -> Void = { reserved = true }
        NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerAudioSession"),
                                        object: nil, userInfo: ["takingOver": takingOver, "reserve": reserve])
        return reserved
    }

    private func configureAudioSession() {
        if subsonicAlarmOwnsAudioSession(takingOver: player.currentItem != nil && player.playWhenReady) { return }
    SWIFT
    insert(track_player, '    public func handleInterruption(type: InterruptionType) {', <<-'SWIFT')

        if subsonicAlarmOwnsAudioSession() { return }
    SWIFT
    insert(swift_audio, '                    self.avPlayer.replaceCurrentItem(with: item)', <<~'SWIFT')

                      NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerItem"),
                                                      object: self.avPlayer, userInfo: ["item": item])
    SWIFT
    insert(track_player, '    func handleAudioPlayerSecondElapse(seconds: Double) {', <<~'SWIFT', 'let next = player.currentIndex + 1')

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
    insert(track, '        var options: [String: Any] = [:]', <<~'SWIFT')

        options["SubsonicPlaybackPitchKey"] = originalObject["playbackPitchKey"]
    SWIFT
    replace(track_player, 'let current = player.currentItem as? Track, let upcoming = player.items[next] as? Track {', <<~'SWIFT'.chomp)
      let current = player.currentItem as? Track, let upcoming = player.items[next] as? Track,
           [current, upcoming].allSatisfy({ track in
               guard let key = track.toObject()["playbackPitchKey"] as? String else { return true }
               return UserDefaults.standard.integer(forKey: "playback-pitch." + key) == 0
           }) {
    SWIFT
    replace(swift_audio, "    func load() {\n", <<~'SWIFT')
      private var subsonicPitchLoad = UUID()

      func load() {
          loadSubsonicPitchAsset()
      }

      private func loadSubsonicPitchAsset(pitchURL: URL? = nil) {
    SWIFT
    replace(swift_audio, '            let pendingAsset = AVURLAsset(url: url, options: urlOptions)', <<~'SWIFT'.chomp)
      var playbackURL = pitchURL ?? url
      var assetOptions = urlOptions
      let songKey = assetOptions?.removeValue(forKey: "SubsonicPlaybackPitchKey") as? String
      if pitchURL == nil {
          let load = UUID()
          subsonicPitchLoad = load
          let select: (URL) -> Void = { playbackURL = $0 }
          let apply: (URL) -> Void = { [weak self] source in
              guard let self = self, self.subsonicPitchLoad == load, let asset = self.asset as? AVURLAsset,
                    asset.url != source else { return }
              let position = self.timeToSeekToAfterLoading ?? self.currentTime
              self.loadSubsonicPitchAsset(pitchURL: source)
              if position.isFinite && position > 0 { self.seek(to: position) }
          }
          NotificationCenter.default.post(name: Notification.Name("SubsonicPlaybackPitchSource"), object: nil,
              userInfo: ["key": songKey as Any, "url": url, "select": select, "apply": apply,
                         "options": assetOptions ?? [:]])
      }
      let pendingAsset = AVURLAsset(url: playbackURL, options: playbackURL == url ? assetOptions : nil)
    SWIFT
  end
end

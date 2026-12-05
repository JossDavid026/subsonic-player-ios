import AVFoundation
import Foundation
import OSLog

@MainActor
final class AlarmAudioManager {
  static let shared = AlarmAudioManager()

  private let session = AVAudioSession.sharedInstance()
  private let log = Logger(subsystem: "com.subsonic.player", category: "MusicAlarm")
  private var player: AVQueuePlayer?
  private var request = UUID()
  private var interrupted = false
  private var currentItemObserver: NSKeyValueObservation?
  private var itemStatusObserver: NSKeyValueObservation?
  private var playerStatusObserver: NSKeyValueObservation?
  private var observers: [NSObjectProtocol] = []

  var isPlaying: Bool { player != nil }

  private init() {
    let center = NotificationCenter.default
    observers = [
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] note in
        MainActor.assumeIsolated { self?.handleInterruption(note) }
      },
      center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
        MainActor.assumeIsolated { self?.stop() }
      },
      center.addObserver(forName: .AVPlayerItemFailedToPlayToEndTime, object: nil, queue: nil) { [weak self] note in
        guard let item = note.object as? AVPlayerItem else { return }
        DispatchQueue.main.async { self?.skipFailedItem(item) }
      },
      center.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: nil, queue: nil) { [weak self] note in
        guard let item = note.object as? AVPlayerItem else { return }
        DispatchQueue.main.async {
          if let queue = self?.player,
             queue.currentItem === item, queue.items().count == 1 { self?.stop() }
        }
      },
      center.addObserver(forName: Notification.Name("SubsonicTrackPlayerAudioSession"), object: nil, queue: .main) { [weak self] note in
        MainActor.assumeIsolated {
          guard let self, self.isPlaying else { return }
          if note.userInfo?["takingOver"] as? Bool == true {
            self.stop(deactivateSession: false)
          } else {
            (note.userInfo?["reserve"] as? () -> Void)?()
          }
        }
      }
    ]
  }

  func playConfiguredPlaylist() async throws {
    let config = AlarmConfigStore.shared
    guard config.enabled, !isPlaying else { return }
    let files = config.localFiles()
    guard !files.isEmpty else { throw AlarmPlaylistFiles.noTracks }
    let request = UUID()
    self.request = request
    let ordered = config.shuffle ? files.shuffled() : files
    let generation = config.playlist?.generation
    let assets = try await Self.playableAssets(ordered)
    guard self.request == request, config.enabled, config.playlist?.generation == generation else { return }
    guard !assets.isEmpty else { throw AlarmPlaylistFiles.noTracks }

    let queue = AVQueuePlayer(items: assets.map { AVPlayerItem(asset: $0) })
    queue.actionAtItemEnd = .advance
    do {
      try session.setCategory(.playback, mode: .default)
      try session.setActive(true)
    } catch {
      log.error("No se pudo activar la sesión de la alarma: \(error.localizedDescription)")
      throw AudioFailure.message("iOS no pudo iniciar el audio de la alarma. Revisa si otra app, una llamada o una alerta está usando el audio.")
    }
    player = queue
    IOSAlarmAgenda.shared.finish()
    AudioPreview.shared.stop()
    NotificationCenter.default.post(name: Notification.Name("SubsonicMusicAlarmWillPlay"), object: nil)
    observe(queue)
    queue.play()
  }

  // The files were validated during preparation. Check them again in bounded batches,
  // preserving playlist order and avoiding a burst of open assets for large playlists.
  private static func playableAssets(_ urls: [URL]) async throws -> [AVURLAsset] {
    var output: [AVURLAsset] = []
    for start in stride(from: 0, to: urls.count, by: 8) {
      try Task.checkCancellation()
      let batch = urls[start..<min(start + 8, urls.count)]
      let playable = await withTaskGroup(of: (Int, AVURLAsset?).self) { group in
        for index in batch.indices {
          let url = urls[index]
          group.addTask {
            let asset = AVURLAsset(url: url)
            return (index, (try? await asset.load(.isPlayable)) == true ? asset : nil)
          }
        }
        var results: [(Int, AVURLAsset?)] = []
        for await result in group { results.append(result) }
        return results.sorted { $0.0 < $1.0 }.compactMap { $0.1 }
      }
      output.append(contentsOf: playable)
    }
    try Task.checkCancellation()
    return output
  }

  private func observe(_ queue: AVQueuePlayer) {
    currentItemObserver = queue.observe(\.currentItem, options: [.initial, .new]) { [weak self] queue, _ in
      DispatchQueue.main.async {
        guard let self, self.player === queue else { return }
        self.observeCurrentItem(queue.currentItem)
      }
    }
    playerStatusObserver = queue.observe(\.status, options: [.initial, .new]) { [weak self] queue, _ in
      DispatchQueue.main.async {
        guard let self, self.player === queue, queue.status == .failed else { return }
        self.log.error("El reproductor de la alarma dejó de funcionar.")
        self.stop()
      }
    }
  }

  private func observeCurrentItem(_ item: AVPlayerItem?) {
    itemStatusObserver = nil
    guard let item else { stop(); return }
    itemStatusObserver = item.observe(\.status, options: [.initial, .new]) { [weak self] item, _ in
      DispatchQueue.main.async {
        if item.status == .failed { self?.skipFailedItem(item) }
      }
    }
  }

  private func skipFailedItem(_ item: AVPlayerItem) {
    guard let player, player.items().contains(where: { $0 === item }) else { return }
    log.error("Se omitió una pista de la alarma que AVPlayer no pudo reproducir.")
    if player.currentItem === item {
      player.advanceToNextItem()
      if !interrupted, player.currentItem != nil { player.play() }
    } else {
      player.remove(item)
    }
  }

  private func handleInterruption(_ note: Notification) {
    guard let player, let value = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          let type = AVAudioSession.InterruptionType(rawValue: value) else { return }
    if type == .began {
      interrupted = true
      player.pause()
      return
    }
    guard interrupted else { return }
    interrupted = false
    let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
    guard AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume) else { stop(); return }
    do {
      try session.setActive(true)
      player.play()
    } catch {
      log.error("No se pudo reanudar la alarma tras la interrupción: \(error.localizedDescription)")
      stop()
    }
  }

  func stop() { stop(deactivateSession: true) }

  private func stop(deactivateSession: Bool) {
    request = UUID()
    guard let queue = player else { return }
    player = nil
    interrupted = false
    currentItemObserver = nil
    itemStatusObserver = nil
    playerStatusObserver = nil
    queue.pause()
    queue.removeAllItems()
    guard deactivateSession else { return }
    do { try session.setActive(false, options: .notifyOthersOnDeactivation) }
    catch { log.error("No se pudo desactivar la sesión de la alarma: \(error.localizedDescription)") }
  }
}

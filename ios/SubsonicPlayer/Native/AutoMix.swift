import AVFoundation
import Foundation
import UIKit

final class PlaybackEffects {
  static let shared = PlaybackEffects()
  static let playbackChanged = Notification.Name("SubsonicIOSPlaybackChanged")
  private(set) weak var transport: AVPlayer?
  private(set) weak var item: AVPlayerItem?
  private var rateObservation: NSKeyValueObservation?
  private var itemObservation: NSKeyValueObservation?

  private init() {
    let center = NotificationCenter.default
    center.addObserver(forName: Notification.Name("SubsonicTrackPlayerItem"), object: nil, queue: .main) { [weak self] note in
      guard let self, let transport = note.object as? AVPlayer, let item = note.userInfo?["item"] as? AVPlayerItem else { return }
      self.rateObservation?.invalidate()
      self.transport = transport
      self.item = item
      SubsonicAttachPlaybackTap(item)
      AutoMixState.shared.bind(transport, item: item)
      StemsState.shared.bindPlayback(item)
      self.itemObservation?.invalidate()
      self.itemObservation = transport.observe(\.currentItem, options: [.new]) { [weak self] player, _ in
        DispatchQueue.main.async {
          guard let self, self.transport === player, player.currentItem == nil else { return }
          self.item = nil
          StemsState.shared.bindPlayback(nil)
        }
      }
      self.rateObservation = transport.observe(\.rate, options: [.new]) { _, _ in
        DispatchQueue.main.async {
          if self.isPlaying { AudioPreview.shared.stop() }
          center.post(name: Self.playbackChanged, object: nil)
        }
      }
    }
  }

  var isPlaying: Bool { (transport?.rate ?? 0) != 0 }
}

final class AutoMixState {
  static let shared = AutoMixState()
  private let defaults = UserDefaults.standard
  private let transitions = DispatchQueue(label: "com.subsonic.player.transitions", qos: .userInitiated)
  private var scopes = ""
  private var pending: [AudioJSON] = []
  private var active: (title: String, work: AudioWork)?
  private var paused = false
  private var total = 0
  private var failures = 0
  private var transport: AVPlayer?
  private weak var sourceItem: AVPlayerItem?
  private var clock: Any?
  private var pair: String?
  private var work: AudioWork?
  private var prepared: Transition?
  private var handoff: ((Double) -> Bool)?
  private var overlay: AVPlayer?
  private var originalMute: Bool?
  private var lastStrategy = 0
  private var lastReason: String?
  private var tapping = false
  private var seekObserver: NSObjectProtocol?
  private var finishObserver: NSObjectProtocol?

  private struct Transition {
    let url: URL
    let start: Double
    let duration: Double
    let handoff: Double
    let strategy: Int
    let reason: String?
  }

  var enabled: Bool { defaults.bool(forKey: "ios.automix.enabled") }
  var seconds: Int { defaults.object(forKey: "ios.automix.seconds") as? Int ?? 6 }
  var personality: Int { defaults.object(forKey: "ios.automix.personality") as? Int ?? 2 }
  var fast: Bool {
    get { defaults.bool(forKey: "ios.automix.fast") }
    set { defaults.set(newValue, forKey: "ios.automix.fast"); if !newValue && !plugged { active?.work.cancel() }; pump() }
  }

  private var plugged: Bool { [.charging, .full].contains(UIDevice.current.batteryState) }

  private init() {
    UIDevice.current.isBatteryMonitoringEnabled = true
    let center = NotificationCenter.default
    center.addObserver(forName: Notification.Name("SubsonicTrackPlayerPair"), object: nil, queue: .main) {
      [weak self] note in self?.receive(note.userInfo)
    }
    for name in [UIApplication.didBecomeActiveNotification, UIDevice.batteryStateDidChangeNotification] {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.pump() }
    }
    center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) {
      [weak self] _ in self?.active?.work.cancel()
    }
  }

  func configuration() -> AudioJSON {
    ["available": true, "usingRust": true, "enabled": enabled, "fadeSeconds": seconds, "personality": personality,
     "lastStrategy": lastStrategy, "lastReason": lastReason as Any? ?? NativeAudio.null]
  }

  func configure(_ enabled: Bool, _ seconds: Int, _ personality: Int) {
    defaults.set(enabled, forKey: "ios.automix.enabled")
    defaults.set(min(12, max(0, seconds)), forKey: "ios.automix.seconds")
    defaults.set(min(3, max(0, personality)), forKey: "ios.automix.personality")
    clear()
    if !enabled { active?.work.cancel() } else { pump() }
  }

  func setScope(_ scope: String) {
    guard scope != scopes else { return }
    active?.work.cancel()
    pending = []
    failures = 0
    total = 0
    scopes = scope
  }

  func enqueue(_ rows: [AudioJSON]) {
    active?.work.cancel()
    pending = rows.filter { $0["uri"] is String && $0["id"] is String }
    total = pending.count
    failures = 0
    paused = false
    pump()
  }

  func downloaded(_ uri: String, _ id: String, _ title: String) {
    guard enabled, !pending.contains(where: { $0["uri"] as? String == uri }) else { return }
    pending.append(["uri": uri, "id": id, "title": title])
    total += 1
    pump()
  }

  func pause() { paused = true; active?.work.cancel() }

  func preparationStatus() -> AudioJSON {
    let progress = active.map { ["stage": "Analizando", "title": $0.title, "percent": $0.work.percent,
                                 "seconds": NativeAudio.null] as AudioJSON }
    return ["fast": fast, "plugged": plugged, "paused": paused, "total": total,
            "remaining": pending.count, "failures": failures, "progress": progress as Any? ?? NativeAudio.null]
  }

  private func pump() {
    guard enabled, !paused, active == nil, fast || plugged, UIApplication.shared.applicationState == .active,
          let next = pending.first, let uri = next["uri"] as? String, let id = next["id"] as? String else { return }
    let work = AudioWork()
    let scope = scopes
    active = (next["title"] as? String ?? id, work)
    NativeAudio.work.async {
      let result = Result { try Self.profile(uri, id: id, cached: false, work: work) }
      DispatchQueue.main.async {
        self.active = nil
        if self.scopes == scope, work.report(-1), self.pending.first?["uri"] as? String == uri {
          self.pending.removeFirst()
          if case .failure = result { self.failures += 1 }
        }
        self.pump()
      }
    }
  }

  static func profile(_ uri: String, id: String = "", cached: Bool, work: AudioWork = AudioWork()) throws -> Any {
    try NativeAudio.rust(cached ? "cachedProfile" : "analyze",
                        ["audio": try NativeAudio.file(uri).path, "id": id], work: work)
  }

  static func analysisStatus(_ profile: Any) -> Int {
    guard let record = profile as? AudioJSON else { return 0 }
    if record["deep_status"] as? String == "Pending" { return 1 }
    guard let beats = record["downbeats_secs"] as? [Double], beats.count > 1 else { return 3 }
    return (record["bpm_confidence"] as? Double ?? 0) >= 0.55 ? 2 : 4
  }

  func bind(_ player: AVPlayer, item: AVPlayerItem) {
    clear()
    if let clock, let transport { transport.removeTimeObserver(clock) }
    if let seekObserver { NotificationCenter.default.removeObserver(seekObserver) }
    transport = player
    sourceItem = item
    seekObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemTimeJumped, object: item, queue: .main) {
      [weak self] _ in if self?.overlay != nil { self?.clear() }
    }
    clock = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.045, preferredTimescale: 1000), queue: .main) {
      [weak self] time in self?.tick(time.seconds)
    }
  }

  func suspendForStemRemix() {
    if work != nil || overlay != nil { clear() }
  }

  private func receive(_ message: [AnyHashable: Any]?) {
    guard enabled, seconds > 0, let transport, let sourceItem,
          transport.currentItem === sourceItem, let message,
          let current = message["current"] as? String, let next = message["next"] as? String,
          let outgoing = try? NativeAudio.file(current), let incoming = try? NativeAudio.file(next), outgoing != incoming,
          let source = (sourceItem.asset as? AVURLAsset)?.url, source.standardizedFileURL.resolvingSymlinksInPath().path == outgoing.path,
          let jump = message["handoff"] as? (Double) -> Bool else { clear(); return }
    let analysisB = message["profileB"] as? String ?? next
    // A rendered transition cannot follow gain changes made on the primary player's tap.
    guard !StemsState.shared.isRemixingPlayback, !StemsState.shared.hasPlaybackMix(analysisB) else { clear(); return }
    handoff = jump
    let pair = outgoing.path + "\n" + incoming.path
    guard self.pair != pair else { return }
    clear(keepHandoff: true)
    let position = transport.currentTime().seconds
    let length = sourceItem.duration.seconds
    guard position.isFinite, length.isFinite, length - position > 0.8 else { return }
    self.pair = pair
    let work = AudioWork()
    self.work = work
    let options = (seconds, personality)
    let analysisA = message["profileA"] as? String ?? current
    transitions.async {
      let output = NativeAudio.cache.appendingPathComponent("Transitions/" + UUID().uuidString + ".wav")
      let result = Result { () throws -> Transition in
        try NativeAudio.directory(output.deletingLastPathComponent())
        let profileA = (try? Self.profile(analysisA, cached: true)) ?? NativeAudio.null
        let profileB = (try? Self.profile(analysisB, cached: true)) ?? NativeAudio.null
        let duration = NativeAudio.duration(incoming)
        guard let response = try NativeAudio.rust("transition", [
          "outgoing": outgoing.path, "incoming": incoming.path, "output": output.path,
          "profileA": profileA, "profileB": profileB, "position": position + 0.35, "durationA": length - 0.18,
          "durationB": duration, "seconds": options.0, "personality": options.1
        ], work: work) as? AudioJSON, let start = response["start"] as? Double,
              let handoff = response["handoff"] as? Double, let length = response["duration"] as? Double,
              let strategy = response["strategy"] as? Int else {
          throw AudioFailure.message("No se pudo preparar la transición")
        }
        return Transition(url: output, start: start, duration: length, handoff: handoff,
                          strategy: strategy, reason: response["reason"] as? String)
      }
      DispatchQueue.main.async {
        guard work.report(-1), self.work === work, case .success(let transition) = result,
              let clock = self.transport?.currentTime().seconds, clock < transition.start + 0.15 else {
          try? NativeAudio.files.removeItem(at: output)
          if self.work === work { self.lastStrategy = 0; self.lastReason = "processing_failed" }
          return
        }
        self.prepared = transition
        let item = AVPlayerItem(url: transition.url)
        SubsonicAttachPlaybackTap(item)
        self.overlay = AVPlayer(playerItem: item)
        self.overlay?.automaticallyWaitsToMinimizeStalling = false
        self.finishObserver = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime,
          object: item, queue: .main) { [weak self] _ in self?.finish() }
      }
    }
  }

  private func tick(_ position: Double) {
    guard let transport, transport.currentItem === sourceItem, let prepared, let overlay else { return }
    if tapping {
      overlay.volume = transport.volume
      if transport.rate == 0 { overlay.pause() }
      else if overlay.rate == 0, overlay.currentTime().seconds < prepared.duration - 0.03 { overlay.rate = transport.rate }
      if position >= prepared.start + prepared.duration - 0.07 { finish() }
      return
    }
    guard transport.rate > 0, position >= prepared.start else { return }
    guard position - prepared.start < 0.18, overlay.currentItem?.status == .readyToPlay else {
      if position - prepared.start >= 0.18 { clear() }
      return
    }
    tapping = true
    originalMute = transport.isMuted
    overlay.volume = transport.volume
    overlay.isMuted = transport.isMuted
    overlay.setRate(transport.rate, time: CMTime(seconds: position - prepared.start, preferredTimescale: 48000),
                    atHostTime: CMClockGetTime(CMClockGetHostTimeClock()))
    transport.isMuted = true
  }

  private func finish() {
    guard tapping, let prepared else { return }
    let jump = handoff
    let playing = (transport?.rate ?? 0) != 0
    clear()
    if playing, jump?(prepared.handoff) == true {
      lastStrategy = prepared.strategy
      lastReason = prepared.reason
    }
  }

  private func clear(keepHandoff: Bool = false) {
    if let originalMute { transport?.isMuted = originalMute }
    originalMute = nil
    tapping = false
    overlay?.pause()
    overlay = nil
    if let finishObserver { NotificationCenter.default.removeObserver(finishObserver) }
    finishObserver = nil
    if let prepared { try? NativeAudio.files.removeItem(at: prepared.url) }
    prepared = nil
    work?.cancel()
    work = nil
    pair = nil
    if !keepHandoff { handoff = nil }
  }
}

@objc(SubsonicAudioProcessing)
final class AudioProcessingModule: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc func methodQueue() -> DispatchQueue { .main }
  private var autoMix: AutoMixState { .shared }
  private let defaults = UserDefaults.standard

  @objc func getAutoMixConfiguration(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(autoMix.configuration())
  }
  @objc func configureAutoMix(_ enabled: Bool, seconds: Int, personality: Int,
                             resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    autoMix.configure(enabled, seconds, personality); resolver(autoMix.configuration())
  }
  @objc func getAutoMixAnalysis(_ urls: [String], resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      urls.map { uri in AutoMixState.analysisStatus((try? AutoMixState.profile(uri, cached: true)) ?? NativeAudio.null) }
    }
  }
  @objc func analyzeAutoMix(_ uri: String, trackId: String, whenEnabled: Bool,
                           resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    if whenEnabled && !autoMix.enabled { resolver(0); return }
    NativeAudio.perform(NativeAudio.work, resolver, rejecter) {
      AutoMixState.analysisStatus(try AutoMixState.profile(uri, id: trackId, cached: false))
    }
  }
  @objc func getAutoMixFileIdentity(_ uri: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) { try NativeAudio.identity(uri) }
  }
  @objc func publishAutoMixDownload(_ temporary: String, destination: String, expected: String, bytes: NSNumber,
                                   resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      try NativeAudio.checkedPublish(temporary, destination, expected, bytes); return nil
    }
  }
  private func sound() -> AudioJSON {
    let enabled = defaults.bool(forKey: "ios.sound.enabled")
    let spatial = defaults.integer(forKey: "ios.sound.spatial")
    let hrtf = defaults.integer(forKey: "ios.sound.hrtf")
    let comparison = defaults.object(forKey: "ios.sound.comparison") as? Int ?? 1
    let status = SubsonicEnhancementStatus()
    return ["available": true, "hrtfAvailable": subsonic_ios_hrtf_available(), "failed": status < 0, "enabled": enabled,
            "spatial": spatial, "hrtf": hrtf, "original": comparison == 0, "comparison": comparison,
            "matchReady": status > 0 && status & 1 != 0, "matchLimited": status > 0 && status & 2 != 0]
  }
  static func applySound() {
    let defaults = UserDefaults.standard
    SubsonicSetEnhancement(defaults.bool(forKey: "ios.sound.enabled"),
                           Int32(defaults.integer(forKey: "ios.sound.spatial")),
                           Int32(defaults.integer(forKey: "ios.sound.hrtf")),
                           Int32(defaults.object(forKey: "ios.sound.comparison") as? Int ?? 1))
  }
  @objc func getSoundEnhancement(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(sound()) }
  @objc func configureSoundEnhancement(_ enabled: Bool, spatial: Int, hrtf: Int, original: Bool,
                                      resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    defaults.set(enabled, forKey: "ios.sound.enabled")
    defaults.set(min(2, max(0, spatial)), forKey: "ios.sound.spatial")
    defaults.set(min(2, max(0, hrtf)), forKey: "ios.sound.hrtf")
    defaults.set(original ? 0 : 1, forKey: "ios.sound.comparison")
    Self.applySound()
    resolver(sound())
  }
  @objc func compareSoundEnhancement(_ position: Int, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    defaults.set(min(2, max(0, position)), forKey: "ios.sound.comparison")
    Self.applySound()
    resolver(sound())
  }
}

@objc(EqualizerModule)
final class EqualizerModule: NSObject {
  @objc func methodQueue() -> DispatchQueue { .main }
  private var frequencies: [NSNumber] = []
  private var gains: [NSNumber] = []
  private var enabled = false
  @objc func isSupported(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(true) }
  @objc func setBands(_ freqs: [NSNumber], gains: [NSNumber]) {
    frequencies = Array(freqs.prefix(16)); self.gains = Array(gains.prefix(16))
    SubsonicSetEqualizer(frequencies, self.gains, enabled)
  }
  @objc func setEnabled(_ value: Bool) { enabled = value; SubsonicSetEqualizer(frequencies, gains, enabled) }
  @objc func releaseEffects() { setEnabled(false) }
}

@objc(AudioEffectsModule)
final class AudioEffectsModule: NSObject {
  @objc func methodQueue() -> DispatchQueue { .main }
  private var bass: Float = 0
  private var virtualizer: Float = 0
  private var loudness: Float = 0
  @objc func isSupported(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(true) }
  private func apply() { SubsonicSetAudioEffects(bass, virtualizer, loudness) }
  @objc func setBassBoost(_ value: NSNumber) { bass = max(0, min(1, value.floatValue)); apply() }
  @objc func setVirtualizer(_ value: NSNumber) { virtualizer = max(0, min(1, value.floatValue)); apply() }
  @objc func setLoudnessGain(_ value: NSNumber) { loudness = max(0, min(24, value.floatValue)); apply() }
  @objc func releaseEffects() { bass = 0; virtualizer = 0; loudness = 0; apply() }
}

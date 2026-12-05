import React
import AVFoundation
import Foundation
import UIKit

private struct StemTask: Codable {
  var id: String
  var title: String
  var song: Data
  var uri: String?
  var quality: String?
  var state: String
  var reason: String?
}

private struct StemBatch: Codable {
  var id: String
  var name: String
  var mode = "running"
  var tracks: [StemTask]
}

private struct StemMixSettings: Codable, Equatable {
  var gains = [0, 0, 0, 0]
  var muted = 0

  var adjusted: Bool { muted != 0 || gains.contains { $0 != 0 } }
}

private struct StemRecord: Codable {
  var identity: String
  var directory: String
  var quality: String?
  var engine: String?
  var engineReason: String?
  var preparationMs: Int?
  var saved: StemMixSettings?
}

final class StemsState {
  static let shared = StemsState()
  static let transferEvent = "SubsonicIOSStemDownload"
  private let defaults = UserDefaults.standard
  private let recordKey = "ios.stems.records"
  private var records: [String: StemRecord] = [:]
  private var scope = ""
  private var batches: [StemBatch] = []
  private var active: (batch: String, task: String, uri: String, work: AudioWork)?
  private var transfer: (batch: String, task: String, ticket: String, percent: Int)?
  private var waiting: String?
  private var drafts: [String: StemMixSettings] = [:]
  private weak var playbackItem: AVPlayerItem?
  private var playbackSource: (uri: String, key: String, identity: String)?
  private var playbackAliases: [String: (uri: String, identity: String)] = [:]
  private var playbackDirectory: String?
  private(set) var isRemixingPlayback = false
  private var comparisons: [String: URL] = [:]
  private var compared: Set<String> = []
  private var render: (key: String, work: AudioWork)?
  private var transferTickets: Set<String> = []
  var emit: ((String, Any) -> Void)?
  var fast: Bool { defaults.bool(forKey: "ios.stems.fast") }
  var whilePlaying: Bool { defaults.bool(forKey: "ios.stems.whilePlaying") }
  private var plugged: Bool {
    [.charging, .full].contains(UIDevice.current.batteryState)
  }

  private init() {
    UIDevice.current.isBatteryMonitoringEnabled = true
    records = defaults.data(forKey: recordKey).flatMap { try? JSONDecoder().decode([String: StemRecord].self, from: $0) } ?? [:]
    let center = NotificationCenter.default
    for name in [UIApplication.didBecomeActiveNotification, UIDevice.batteryStateDidChangeNotification,
                 PlaybackEffects.playbackChanged] {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.pump() }
    }
    center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
      self?.active?.work.cancel()
      self?.render?.work.cancel()
    }
  }

  func configure(_ scope: String, _ waiting: String?) {
    self.waiting = waiting
    if self.scope != scope {
      active?.work.cancel()
      stopTransfer()
      self.scope = scope
      batches = defaults.data(forKey: "ios.stems.queue." + NativeAudio.key(scope))
        .flatMap { try? JSONDecoder().decode([StemBatch].self, from: $0) } ?? []
      for batch in batches.indices {
        for index in batches[batch].tracks.indices where batches[batch].tracks[index].state == "processing" {
          batches[batch].tracks[index].state = batches[batch].tracks[index].uri == nil ? "missing" : "pending"
        }
      }
    }
    pump()
  }

  func setFast(_ enabled: Bool) {
    defaults.set(enabled, forKey: "ios.stems.fast")
    if !enabled && !plugged { active?.work.cancel() }
    pump()
  }

  func setWhilePlaying(_ enabled: Bool) {
    defaults.set(enabled, forKey: "ios.stems.whilePlaying")
    pump()
  }

  private func saveQueue() {
    defaults.set(try? JSONEncoder().encode(batches), forKey: "ios.stems.queue." + NativeAudio.key(scope))
  }

  private func saveRecords() {
    defaults.set(try? JSONEncoder().encode(records), forKey: recordKey)
  }

  private func index(_ batch: String, _ task: String) -> (Int, Int)? {
    guard let b = batches.firstIndex(where: { $0.id == batch }),
          let t = batches[b].tracks.firstIndex(where: { $0.id == task }) else { return nil }
    return (b, t)
  }

  func enqueue(_ id: String, _ name: String, _ entries: [AudioJSON], replace: Bool) throws {
    if let index = batches.firstIndex(where: { $0.id == id }) {
      if !replace && batches[index].mode == "running" &&
        batches[index].tracks.contains(where: { ["processing", "missing", "pending"].contains($0.state) }) { return }
      if active?.batch == id { active?.work.cancel() }
      if transfer?.batch == id { stopTransfer() }
      batches.remove(at: index)
    }
    let tasks = try entries.enumerated().map { position, entry -> StemTask in
      guard let song = entry["song"] as? AudioJSON, let title = song["title"] as? String else {
        throw AudioFailure.message("Falta una canción en la cola")
      }
      let uri = entry["uri"] as? String
      return StemTask(id: (song["id"] as? String ?? "") + ":" + String(position),
                      title: title, song: Data(try NativeAudio.json(song).utf8), uri: uri,
                      quality: entry["quality"] as? String, state: uri == nil ? "missing" : "pending")
    }
    batches.append(StemBatch(id: id, name: name, tracks: tasks))
    saveQueue()
    pump()
  }

  func enqueueSong(_ song: AudioJSON, _ uri: String?, _ quality: String?) throws {
    let id = song["id"] as? String ?? uri.map(NativeAudio.sourceKey) ?? UUID().uuidString
    var entry: AudioJSON = ["song": song]
    entry["uri"] = uri
    entry["quality"] = quality
    try enqueue("song:" + id, song["title"] as? String ?? "Stems", [entry], replace: true)
  }

  func control(_ id: String, mode: String) {
    guard let index = batches.firstIndex(where: { $0.id == id }) else { return }
    batches[index].mode = mode
    if mode != "running" {
      if active?.batch == id { active?.work.cancel() }
      if transfer?.batch == id { stopTransfer() }
    }
    if mode == "cancelled" {
      for task in batches[index].tracks.indices where batches[index].tracks[task].state != "ready" {
        batches[index].tracks[task].state = "cancelled"
      }
    }
    saveQueue()
    pump()
  }

  func prioritize(_ id: String, _ task: String) {
    guard let (batch, row) = index(id, task) else { return }
    let item = batches[batch].tracks.remove(at: row)
    batches[batch].tracks.insert(item, at: 0)
    let batchItem = batches.remove(at: batch)
    batches.insert(batchItem, at: 0)
    saveQueue()
    pump()
  }

  private func stopTransfer() {
    if let transfer { emit?("StemTransferPaused", transfer.ticket) }
    transfer = nil
  }

  func beginTransfer() -> String {
    let ticket = UUID().uuidString
    transferTickets.insert(ticket)
    return ticket
  }

  func transferProgress(_ ticket: String, _ percent: Int) -> Bool {
    if transfer?.ticket == ticket { transfer?.percent = percent; return true }
    return transferTickets.contains(ticket)
  }

  func endTransfer(_ ticket: String) { transferTickets.remove(ticket) }

  func finishTransfer(_ ticket: String, _ uri: String?, _ reason: String?) {
    guard let current = transfer, current.ticket == ticket else { return }
    transfer = nil
    if let (b, t) = index(current.batch, current.task) {
      batches[b].tracks[t].uri = uri
      batches[b].tracks[t].state = uri != nil ? "pending" : (reason == nil ? "missing" : "failed")
      batches[b].tracks[t].reason = reason
      saveQueue()
    }
    if uri != nil || reason != nil { pump() }
  }

  func pump() {
    guard NativeAudio.stemAvailable, UIApplication.shared.applicationState == .active else { return }
    if PlaybackEffects.shared.isPlaying && !whilePlaying {
      active?.work.cancel()
      return
    }
    guard fast || plugged else { return }
    let runnable = batches.filter { $0.mode == "running" }
    if active == nil, let batch = runnable.first(where: { $0.tracks.contains { $0.state == "pending" } }),
       let task = batch.tracks.first(where: { $0.state == "pending" }), let uri = task.uri {
      start(batch: batch.id, task: task, uri: uri)
    }
    if transfer == nil, waiting == nil, let emit,
       let batch = runnable.first(where: { $0.tracks.contains { $0.state == "missing" } }),
       let task = batch.tracks.first(where: { $0.state == "missing" }) {
      let ticket = UUID().uuidString
      transfer = (batch.id, task.id, ticket, 0)
      emit(Self.transferEvent, ["scope": scope, "ticket": ticket, "song": String(decoding: task.song, as: UTF8.self)])
    }
  }

  private func start(batch: String, task: StemTask, uri: String) {
    guard let (b, t) = index(batch, task.id) else { return }
    let work = AudioWork()
    let jobScope = scope
    let prior = record(uri)
    let key = NativeAudio.sourceKey(uri)
    batches[b].tracks[t].state = "processing"
    active = (batch, task.id, uri, work)
    saveQueue()
    NativeAudio.work.async {
      let result = Result { () throws -> StemRecord in
        let audio = try NativeAudio.file(uri)
        let identity = try NativeAudio.identity(uri)
        var fields: AudioJSON = ["audio": audio.path, "runtime": NativeAudio.runtime.path,
                                 "model": NativeAudio.models.appendingPathComponent("scnet.int8.onnx").path]
        fields["quality"] = task.quality
        let info = try NativeAudio.rust("separate", fields, work: work) as? AudioJSON
        guard let directory = info?["directory"] as? String, try NativeAudio.identity(uri) == identity else {
          throw AudioFailure.message("El audio cambió durante la separación")
        }
        return StemRecord(identity: identity, directory: URL(fileURLWithPath: directory).lastPathComponent,
                          quality: task.quality ?? prior?.quality, engine: info?["engine"] as? String,
                          engineReason: info?["engineReason"] as? String, preparationMs: info?["preparationMs"] as? Int,
                          saved: prior?.saved)
      }
      DispatchQueue.main.async {
        self.active = nil
        defer { self.pump() }
        guard jobScope == self.scope, let (b, t) = self.index(batch, task.id),
              self.batches[b].tracks[t].state == "processing" else { return }
        switch result {
        case .success(let record):
          self.records[key] = record
          self.saveRecords()
          self.updatePlaybackMix(for: key, reload: true)
          self.batches[b].tracks[t].state = "ready"
        case .failure(let error):
          self.batches[b].tracks[t].state = work.report(-1) ? "failed" : "pending"
          self.batches[b].tracks[t].reason = work.report(-1) ? error.localizedDescription : nil
        }
        self.saveQueue()
      }
    }
  }

  private func record(_ uri: String) -> StemRecord? {
    guard let record = records[NativeAudio.sourceKey(uri)],
          (try? NativeAudio.identity(uri)) == record.identity,
          NativeAudio.files.fileExists(atPath: stemDirectory(record)) else { return nil }
    return record
  }

  private func stemDirectory(_ record: StemRecord) -> String {
    NativeAudio.cache.appendingPathComponent("scnet-int8-98228931-v1").appendingPathComponent(record.directory).path
  }

  func registerPlaybackAlias(_ rendered: URL, source: URL, identity: String) {
    playbackAliases[rendered.resolvingSymlinksInPath().path] = (source.absoluteString, identity)
  }

  func bindPlayback(_ item: AVPlayerItem?) {
    if let previous = playbackItem, previous === item { return }
    if let previous = playbackItem, playbackDirectory != nil {
      SubsonicSetPlaybackStems(previous, nil, nil, [], 0)
    }
    playbackItem = item
    playbackDirectory = nil
    playbackSource = nil
    isRemixingPlayback = false
    guard let uri = (item?.asset as? AVURLAsset)?.url.absoluteString,
          let file = try? NativeAudio.file(uri) else { return }
    let alias = playbackAliases[file.path]
    let original = alias?.uri ?? file.absoluteString
    guard let identity = try? NativeAudio.identity(original), alias == nil || alias?.identity == identity else { return }
    let key = NativeAudio.sourceKey(original)
    playbackSource = (original, key, identity)
    updatePlaybackMix(for: key)
  }

  func hasPlaybackMix(_ uri: String) -> Bool {
    let key = NativeAudio.sourceKey(uri)
    let mix = drafts[key] ?? records[key]?.saved
    return mix?.adjusted == true && record(uri) != nil
  }

  private func updatePlaybackMix(for key: String, reload: Bool = false) {
    guard let item = playbackItem, let playback = playbackSource, playback.key == key else { return }
    let prepared = record(playback.uri).flatMap { $0.identity == playback.identity ? $0 : nil }
    let mix = drafts[key] ?? prepared?.saved ?? StemMixSettings()
    let directory = prepared.map(stemDirectory)
    isRemixingPlayback = directory != nil && mix.adjusted
    // Keep the current pages warm when the controls come back to unity.
    let nextDirectory = isRemixingPlayback || playbackDirectory == directory ? directory : nil
    if reload && playbackDirectory != nil { SubsonicSetPlaybackStems(item, nil, nil, [], 0) }
    if nextDirectory != nil || playbackDirectory != nil {
      SubsonicSetPlaybackStems(item, nextDirectory, (try? NativeAudio.file(playback.uri))?.path,
                               mix.gains.map { NSNumber(value: $0) }, UInt8(mix.muted))
    }
    playbackDirectory = nextDirectory
    if isRemixingPlayback { AutoMixState.shared.suspendForStemRemix() }
  }

  private func validatedMix(_ gains: [NSNumber], _ muted: NSNumber) throws -> StemMixSettings {
    let integers = gains.map(\.intValue)
    guard integers.count == 4, zip(gains, integers).allSatisfy({ (number, gain) in
      (-6...6).contains(gain) && number.doubleValue == Double(gain)
    }), (0...15).contains(muted.intValue), muted.doubleValue == Double(muted.intValue) else {
      throw AudioFailure.message("La remezcla requiere cuatro ganancias entre −6 y +6 dB")
    }
    return StemMixSettings(gains: integers, muted: muted.intValue)
  }

  func setLiveMix(_ uri: String, _ gains: [NSNumber], _ muted: NSNumber) throws -> Bool {
    let key = NativeAudio.sourceKey(uri)
    guard record(uri) != nil, comparisons[key] == nil, render?.key != key else { return false }
    drafts[key] = try validatedMix(gains, muted)
    updatePlaybackMix(for: key)
    return true
  }

  func invalidate(_ uri: String) {
    DispatchQueue.main.async {
      let key = NativeAudio.sourceKey(uri)
      self.records.removeValue(forKey: key)
      self.drafts.removeValue(forKey: key)
      self.compared.remove(key)
      self.clearComparison(key)
      self.saveRecords()
      self.updatePlaybackMix(for: key)
    }
  }

  func cancel(_ uri: String) {
    let key = NativeAudio.sourceKey(uri)
    if active?.uri == uri, let active { control(active.batch, mode: "cancelled") }
    if render?.key == key { render?.work.cancel() }
    clearComparison(key)
  }

  private func savedURL(_ uri: String) -> URL {
    NativeAudio.support.appendingPathComponent("StemMixes/" + NativeAudio.sourceKey(uri) + ".wav")
  }

  func resolve(_ uri: String) -> String? {
    guard record(uri)?.saved != nil else { return nil }
    let file = savedURL(uri)
    return NativeAudio.files.fileExists(atPath: file.path) ? file.absoluteString : nil
  }

  func original(_ uri: String) {
    let key = NativeAudio.sourceKey(uri)
    if render?.key == key { render?.work.cancel() }
    records[key]?.saved = nil
    drafts.removeValue(forKey: key)
    try? NativeAudio.files.removeItem(at: savedURL(uri))
    clearComparison(key)
    saveRecords()
    updatePlaybackMix(for: key)
  }

  private func clearComparison(_ key: String) {
    _ = AudioPreview.shared.control("stems:" + key, "stop")
    if let url = comparisons.removeValue(forKey: key) { try? NativeAudio.files.removeItem(at: url) }
    compared.remove(key)
  }

  func compare(_ uri: String) throws {
    let key = NativeAudio.sourceKey(uri)
    guard let directory = comparisons[key] else { throw AudioFailure.message("Prepara primero la comparación") }
    try AudioPreview.shared.play(directory.appendingPathComponent("ab.wav"), owner: "stems:" + key, restart: true)
    compared.insert(key)
  }

  func stopComparison() {
    for key in comparisons.keys { _ = AudioPreview.shared.control("stems:" + key, "stop") }
  }

  func renderMix(_ uri: String, _ gains: [NSNumber], _ muted: NSNumber, compare: Bool,
                 resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let key = NativeAudio.sourceKey(uri)
    guard let initial = record(uri), render == nil else {
      reject("stems", "Prepara los stems o espera la mezcla actual", nil)
      return
    }
    let mix: StemMixSettings
    do { mix = try validatedMix(gains, muted) }
    catch { reject("stems", error.localizedDescription, error); return }
    drafts[key] = mix
    updatePlaybackMix(for: key)
    let work = AudioWork()
    let destination = savedURL(uri)
    let staged = NativeAudio.cache.appendingPathComponent("StemPreviews/" + UUID().uuidString, isDirectory: true)
    render = (key, work)
    NativeAudio.work.async {
      let result = Result { () throws -> Void in
        try NativeAudio.directory(staged)
        let audio = try NativeAudio.file(uri)
        _ = try NativeAudio.rust("stemMix", [
          "audio": audio.path, "gains": mix.gains, "muted": mix.muted, "compare": compare,
          "output": compare ? staged.path : staged.appendingPathComponent("mix.wav").path
        ], work: work)
        guard work.report(-1), try NativeAudio.identity(uri) == initial.identity else {
          throw AudioFailure.message("Se canceló la remezcla o cambió la canción")
        }
      }
      DispatchQueue.main.async {
        defer { self.render = nil }
        do {
          try result.get()
          guard work.report(-1), self.record(uri)?.identity == initial.identity else {
            throw AudioFailure.message("Se canceló la remezcla o cambió la canción")
          }
          self.clearComparison(key)
          if compare {
            self.comparisons[key] = staged
          } else {
            try NativeAudio.publish(staged.appendingPathComponent("mix.wav"), destination)
            self.records[key]?.saved = mix
            self.saveRecords()
            try? NativeAudio.files.removeItem(at: staged)
          }
          resolve(nil)
        } catch {
          try? NativeAudio.files.removeItem(at: staged)
          reject("stems", error.localizedDescription, error)
        }
      }
    }
  }

  func approve(_ uri: String) throws {
    let key = NativeAudio.sourceKey(uri)
    guard compared.contains(key), let preview = comparisons[key], let draft = drafts[key], record(uri) != nil else {
      throw AudioFailure.message("Escucha primero la comparación")
    }
    try NativeAudio.publish(preview.appendingPathComponent("mix.wav"), savedURL(uri))
    records[key]?.saved = draft
    saveRecords()
    clearComparison(key)
    updatePlaybackMix(for: key)
  }

  func status(_ uri: String?, id: String? = nil) -> AudioJSON {
    let relevant = batches.flatMap(\.tracks).last {
      if let uri, $0.uri == uri { return true }
      guard let id else { return false }
      return $0.id.hasPrefix(id + ":")
    }
    let key = uri.map(NativeAudio.sourceKey) ?? ""
    let record = uri.flatMap(self.record)
    let separating = relevant.map { ["pending", "processing", "missing"].contains($0.state) } ?? false
    let work = active?.uri == uri ? active?.work : nil
    let rendering = render?.key == key
    let progress = rendering ? render?.work.percent : work?.percent
    let comparison = comparisons[key] != nil
    let mix = drafts[key] ?? record?.saved ?? StemMixSettings()
    let stage = rendering ? "Remezclando" : "Separando en CPU"
    var response: AudioJSON = [
      "available": NativeAudio.stemAvailable, "fast": fast, "plugged": plugged, "whilePlaying": whilePlaying,
      "phase": rendering ? "render" : (separating ? "separate" : (comparison ? "compare" :
        (record != nil ? "ready" : (relevant?.state == "failed" ? "failed" : "none")))),
      "remaining": separating || rendering ? 1 : 0, "hasStems": record != nil, "gains": mix.gains,
      "editedGains": mix.gains, "editedMuted": mix.muted, "muted": mix.muted,
      "active": work != nil || rendering, "waitingForPlayback": PlaybackEffects.shared.isPlaying && (!whilePlaying || comparison),
      "playing": AudioPreview.shared.control("stems:" + key, "state") == "playing",
      "compared": compared.contains(key), "saved": record?.saved != nil,
      "error": relevant?.reason as Any? ?? NativeAudio.null
    ]
    response["progress"] = progress.map { ["stage": stage, "title": relevant?.title ?? "Stems",
                                           "percent": $0, "seconds": NativeAudio.null] as AudioJSON } as Any? ?? NativeAudio.null
    response["quality"] = record?.quality
    response["engine"] = record?.engine
    response["engineReason"] = record?.engineReason
    response["preparationMs"] = record?.preparationMs
    return response
  }

  func queue(_ selected: String?) -> AudioJSON {
    let rows: [AudioJSON] = batches.map { batch in
      let tracks: [AudioJSON] = batch.tracks.map { track in
        let processing = active?.batch == batch.id && active?.task == track.id
        let downloading = transfer?.batch == batch.id && transfer?.task == track.id
        let record = track.uri.flatMap(self.record)
        var row: AudioJSON = ["id": track.id, "title": track.title, "state": track.state, "skipped": false,
                              "percent": track.state == "ready" ? 100 :
                                (processing ? active?.work.percent ?? 0 : (downloading ? transfer?.percent ?? 0 : 0))]
        row["reason"] = track.reason
        row["engine"] = record?.engine
        row["engineReason"] = record?.engineReason
        row["preparationMs"] = record?.preparationMs
        return row
      }
      return ["id": batch.id, "name": batch.name, "mode": batch.mode, "total": tracks.count,
              "ready": batch.tracks.filter { $0.state == "ready" }.count,
              "failed": batch.tracks.filter { $0.state == "failed" }.count,
              "missing": batch.tracks.filter { $0.state == "missing" }.count,
              "percent": tracks.reduce(0) { $0 + ($1["percent"] as? Int ?? 0) } / max(1, tracks.count),
              "active": active?.batch == batch.id || transfer?.batch == batch.id,
              "stage": transfer?.batch == batch.id ? "Descargando" : "Separando en CPU",
              "tracks": selected == batch.id ? tracks : []]
    }
    return ["available": NativeAudio.stemAvailable, "fast": fast, "whilePlaying": whilePlaying,
            "plugged": plugged, "playing": PlaybackEffects.shared.isPlaying,
            "networkWaiting": waiting as Any? ?? NativeAudio.null, "batches": rows]
  }
}

@objc(OfflineStems)
final class OfflineStemsModule: RCTEventEmitter {
  private var state: StemsState { .shared }
  override static func requiresMainQueueSetup() -> Bool { true }
  override var methodQueue: DispatchQueue { .main }
  override func supportedEvents() -> [String] { [StemsState.transferEvent, "StemTransferPaused"] }
  override func startObserving() {
    state.emit = { [weak self] in self?.sendEvent(withName: $0, body: $1) }
    state.pump()
  }
  override func stopObserving() { state.emit = nil }

  private func respond(_ resolve: RCTPromiseResolveBlock, _ reject: RCTPromiseRejectBlock, _ body: () throws -> Any?) {
    do { resolve(try body()) } catch { reject("stems", error.localizedDescription, error) }
  }

  @objc func status(_ uri: String?, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(state.status(uri)) }
  @objc func stemSongStatus(_ uri: String?, songId: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(state.status(uri, id: songId))
  }
  @objc func setFast(_ kind: String, fast: Bool, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    if kind == "STEMS" { state.setFast(fast) } else { AutoMixState.shared.fast = fast }
    resolver(nil)
  }
  @objc func setStemsWhilePlaying(_ enabled: Bool, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.setWhilePlaying(enabled); resolver(nil)
  }
  @objc func configurePlaylistStems(_ scope: String, waiting: String?, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.configure(scope, waiting); resolver(nil)
  }
  @objc func enqueuePlaylistStems(_ id: String, name: String, entries: String, force: Bool,
                                 resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) {
      guard let decoded = try NativeAudio.decode(entries) as? [AudioJSON] else { throw AudioFailure.message("Cola de stems inválida") }
      try state.enqueue(id, name, decoded, replace: force)
      return nil
    }
  }
  @objc func controlPlaylistStems(_ id: String, mode: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.control(id, mode: mode); resolver(nil)
  }
  @objc func prioritizePlaylistStem(_ id: String, task: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.prioritize(id, task); resolver(nil)
  }
  @objc func playlistStemsStatus(_ selected: String?, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try NativeAudio.json(state.queue(selected)) }
  }
  @objc func enqueueStemSong(_ song: String, uri: String?, quality: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) {
      guard let parsed = try NativeAudio.decode(song) as? AudioJSON else { throw AudioFailure.message("Canción inválida") }
      try state.enqueueSong(parsed, uri, quality); return nil
    }
  }
  @objc func enqueue(_ uri: String, title: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.enqueueSong(["title": title], uri, nil); return nil }
  }
  @objc func enqueueQuality(_ uri: String, title: String, quality: String, ticket: String?,
                           resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.enqueueSong(["title": title], uri, quality); return true }
  }
  @objc func enqueueDownloaded(_ uri: String, title: String, ticket: String?,
                               resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.enqueueSong(["title": title], uri, nil); return true }
  }
  @objc func beginStemTransfer(_ title: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(state.beginTransfer())
  }
  @objc func stemTransferProgress(_ ticket: String, percent: Int, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(state.transferProgress(ticket, percent))
  }
  @objc func endStemTransfer(_ ticket: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.endTransfer(ticket); resolver(nil)
  }
  @objc func finishPlaylistStemDownload(_ ticket: String, uri: String?, reason: String?,
                                       resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    state.finishTransfer(ticket, uri, reason); resolver(nil)
  }
  @objc func publishStemDownload(_ ticket: String, temporary: String, destination: String, expected: String, bytes: NSNumber,
                                 resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try NativeAudio.checkedPublish(temporary, destination, expected, bytes); return nil }
  }
  @objc func requestMix(_ uri: String, gains: [NSNumber], resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    state.renderMix(uri, gains, 0, compare: true, resolve: resolver, reject: rejecter)
  }
  @objc func setLiveMix(_ uri: String, gains: [NSNumber], muted: NSNumber,
                        resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.setLiveMix(uri, gains, muted) }
  }
  @objc func requestStemComparison(_ uri: String, gains: [NSNumber], muted: NSNumber,
                                   resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    state.renderMix(uri, gains, muted, compare: true, resolve: resolver, reject: rejecter)
  }
  @objc func saveLiveMix(_ uri: String, gains: [NSNumber], muted: NSNumber,
                         resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    state.renderMix(uri, gains, muted, compare: false, resolve: resolver, reject: rejecter)
  }
  @objc func compare(_ uri: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.compare(uri); return nil }
  }
  @objc func stopComparison(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { state.stopComparison(); resolver(nil) }
  @objc func approve(_ uri: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    respond(resolver, rejecter) { try state.approve(uri); return nil }
  }
  @objc func cancel(_ uri: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { state.cancel(uri); resolver(nil) }
  @objc func useOriginal(_ uri: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { state.original(uri); resolver(nil) }
  @objc func resolve(_ uri: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(state.resolve(uri)) }
  @objc func setAutoMixScope(_ scope: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    AutoMixState.shared.setScope(scope); resolver(nil)
  }
  @objc func autoMixStatus(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(AutoMixState.shared.preparationStatus())
  }
  @objc func prepareAutoMix(_ songs: [AudioJSON], resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    AutoMixState.shared.enqueue(songs); resolver(nil)
  }
  @objc func pauseAutoMix(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    AutoMixState.shared.pause(); resolver(nil)
  }
  @objc func onAutoMixDownload(_ uri: String, id: String, title: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    AutoMixState.shared.downloaded(uri, id, title); resolver(nil)
  }
}

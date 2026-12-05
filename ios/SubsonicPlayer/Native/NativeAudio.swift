import AVFoundation
import CryptoKit
import Darwin
import Foundation
import React
import UIKit

typealias AudioJSON = [String: Any]

enum AudioFailure: LocalizedError {
  case message(String)
  var errorDescription: String? {
    switch self { case .message(let reason): return reason }
  }
}

final class AudioWork {
  private let lock = NSLock()
  private var valid = true
  private var value = 0

  var percent: Int {
    lock.lock()
    defer { lock.unlock() }
    return value
  }

  func report(_ percent: Int32) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if percent >= 0 { value = Int(percent) }
    return valid
  }

  func cancel() {
    lock.lock()
    valid = false
    lock.unlock()
  }
}

enum NativeAudio {
  static let files = FileManager.default
  static let work = DispatchQueue(label: "com.subsonic.player.audio-work", qos: .utility)
  static let reads = DispatchQueue(label: "com.subsonic.player.audio-reads", qos: .utility)
  static let documents = files.urls(for: .documentDirectory, in: .userDomainMask)[0]
  static let support = files.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("SubsonicAudio", isDirectory: true)
  static let cache = files.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("SubsonicAudio", isDirectory: true)
  static let models = (Bundle.main.resourceURL ?? Bundle.main.bundleURL)
    .appendingPathComponent("SubsonicModels", isDirectory: true)
  static let runtime = (Bundle.main.privateFrameworksURL ?? Bundle.main.bundleURL.appendingPathComponent("Frameworks"))
    .appendingPathComponent("onnxruntime.framework/onnxruntime")
  static let database = support.appendingPathComponent("music.sqlite")
  static let null = NSNull()

  @discardableResult static func directory(_ url: URL) throws -> URL {
    try files.createDirectory(at: url, withIntermediateDirectories: true)
    return url
  }

  static func file(_ uri: String) throws -> URL {
    let url = uri.hasPrefix("/") ? URL(fileURLWithPath: uri) : URL(string: uri)
    guard let url, url.isFileURL else { throw AudioFailure.message("Se requiere un archivo local") }
    let resolved = url.standardizedFileURL.resolvingSymlinksInPath()
    let home = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.resolvingSymlinksInPath()
    if resolved.path.hasPrefix(home.path + "/") { return resolved }
    // iOS may relocate the container across installs. Saved playlists must keep
    // working when they refer to a file imported in an older container.
    let old = resolved.pathComponents
    if let containers = old.firstIndex(of: "Application"), containers > 0,
       old[containers - 1] == "Data", old.count > containers + 4,
       UUID(uuidString: old[containers + 1]) != nil,
       old[containers + 2] == "Documents", old[containers + 3] == "MusicLibrary" {
      let relative = old.dropFirst(containers + 2).joined(separator: "/")
      let imported = home.appendingPathComponent(relative).standardizedFileURL.resolvingSymlinksInPath()
      if imported.path.hasPrefix(home.path + "/Documents/MusicLibrary/") { return imported }
    }
    throw AudioFailure.message("El archivo no pertenece a la biblioteca de Disaylix")
  }

  static func key(_ text: String) -> String {
    SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  static func sourceKey(_ uri: String) -> String {
    guard let url = try? file(uri) else { return key(uri) }
    let root = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.resolvingSymlinksInPath().path
    return key(String(url.path.dropFirst(root.count)))
  }

  static func json(_ value: Any) throws -> String {
    let data = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])
    return String(decoding: data, as: UTF8.self)
  }

  static func decode(_ text: String) throws -> Any {
    try JSONSerialization.jsonObject(with: Data(text.utf8), options: [.fragmentsAllowed])
  }

  static func rust(_ job: String, _ fields: AudioJSON = [:], work: AudioWork = AudioWork()) throws -> Any {
    try directory(support)
    let request = fields.merging([
      "job": job, "database": database.path, "cache": cache.path, "runtime": runtime.path,
      "models": models.path, "checkpoints": cache.appendingPathComponent("beats").path
    ]) { supplied, _ in supplied }
    let encoded = try json(request)
    let context = Unmanaged.passUnretained(work).toOpaque()
    let response = encoded.withCString { pointer in
      subsonic_ios_run(pointer, { context, percent in
        guard let context else { return false }
        return Unmanaged<AudioWork>.fromOpaque(context).takeUnretainedValue().report(percent)
      }, context)
    }
    guard let response else { throw AudioFailure.message("El motor de audio no respondió") }
    defer { subsonic_ios_free(response) }
    let decoded = try decode(String(cString: response)) as? AudioJSON
    if let error = decoded?["error"] as? String { throw AudioFailure.message(error) }
    guard let value = decoded?["value"] else { throw AudioFailure.message("Respuesta de audio inválida") }
    return value
  }

  static func perform(_ queue: DispatchQueue = work, _ resolve: @escaping RCTPromiseResolveBlock,
                      _ reject: @escaping RCTPromiseRejectBlock, _ action: @escaping () throws -> Any?) {
    queue.async {
      do { resolve(try action() ?? null) }
      catch { reject("subsonic_audio", error.localizedDescription, error) }
    }
  }

  static func publish(_ source: URL, _ destination: URL) throws {
    guard source != destination else { return }
    try directory(destination.deletingLastPathComponent())
    // Both files are in the container. rename performs a single atomic replacement.
    guard Darwin.rename(source.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
  }

  static func identity(_ uri: String) throws -> String {
    let file = try self.file(uri)
    let values = try files.attributesOfItem(atPath: file.path)
    let attributes: [FileAttributeKey] = [.size, .systemNumber, .systemFileNumber]
    let identity = attributes.map { (values[$0] as? NSNumber)?.stringValue ?? "" }
    let modified = (values[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
    return ([sourceKey(uri), String(modified)] + identity).joined(separator: ":")
  }

  static func checkedPublish(_ input: String, _ destination: String, _ identity: String, _ bytes: NSNumber) throws {
    let output = try file(destination)
    let source = try file(input)
    guard try self.identity(destination) == identity,
          try source.resourceValues(forKeys: [.fileSizeKey]).fileSize == bytes.intValue else {
      throw AudioFailure.message("El archivo cambió mientras se descargaba")
    }
    try publish(source, output)
    StemsState.shared.invalidate(destination)
  }

  static var stemAvailable: Bool {
    files.fileExists(atPath: runtime.path) && files.fileExists(atPath: models.appendingPathComponent("scnet.int8.onnx").path)
  }

  static func duration(_ url: URL) -> Double {
    let duration = AVURLAsset(url: url).duration.seconds
    return duration.isFinite ? duration : 0
  }
}

final class AudioPreview {
  static let shared = AudioPreview()
  private var player: AVAudioPlayer?
  private var owner: String?
  private var file: URL?

  func play(_ url: URL, owner: String, restart: Bool) throws {
    guard !MainActor.assumeIsolated({ AlarmAudioManager.shared.isPlaying }) else {
      throw AudioFailure.message("Detén la alarma antes de escuchar la previsualización")
    }
    guard !PlaybackEffects.shared.isPlaying else { throw AudioFailure.message("Pausa el reproductor antes de escuchar") }
    if self.owner != owner || file != url || player == nil {
      stop()
      player = try AVAudioPlayer(contentsOf: url)
      self.owner = owner
      file = url
    }
    if restart { player?.currentTime = 0 }
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playback, mode: .default)
    try session.setActive(true)
    guard player?.play() == true else { throw AudioFailure.message("No se pudo reproducir la previsualización") }
  }

  func control(_ owner: String, _ action: String) -> String {
    guard self.owner == owner, let player else { return "stopped" }
    switch action {
    case "stop": stop()
    case "pause": player.pause()
    default: break
    }
    if player.isPlaying { return "playing" }
    return player.currentTime > 0 && player.currentTime < player.duration ? "paused" : "stopped"
  }

  func stop() {
    player?.stop()
    player = nil
    owner = nil
    file = nil
  }
}

final class PlaybackPitchIOS {
  static let shared = PlaybackPitchIOS()
  private let renderQueue = DispatchQueue(label: "com.subsonic.player.playback-pitch", qos: .userInitiated)
  private let defaults = UserDefaults.standard
  private let directory = NativeAudio.cache.appendingPathComponent("PlaybackPitch", isDirectory: true)
  private var source: Source?
  private var work: AudioWork?
  private var transfer: URLSessionDownloadTask?
  private var currentVariant: URL?
  private var failure: String?

  private struct Source {
    let key: String
    let url: URL
    let options: AudioJSON
    let apply: (URL) -> Void
  }

  private init() {
    NotificationCenter.default.addObserver(forName: Notification.Name("SubsonicPlaybackPitchSource"),
                                            object: nil, queue: .main) { [weak self] notice in
      self?.load(notice.userInfo)
    }
  }

  private func value(_ key: String) -> Int {
    min(6, max(-6, defaults.integer(forKey: "playback-pitch." + key)))
  }

  func status(_ key: String) -> AudioJSON {
    var result: AudioJSON = ["available": true, "semitones": value(key)]
    if key == source?.key {
      result["pending"] = work != nil
      result["error"] = failure
    }
    return result
  }

  func set(_ key: String, to semitones: Int) {
    let preference = "playback-pitch." + key
    if semitones == 0 { defaults.removeObject(forKey: preference) }
    else { defaults.set(semitones, forKey: preference) }
    guard let source, source.key == key else { return }
    cancel()
    if semitones != 0 {
      NotificationCenter.default.post(name: Notification.Name("SubsonicTrackPlayerPair"), object: nil)
    }
    currentVariant = prepare(source, semitones: semitones) ?? currentVariant
  }

  private func cancel() {
    work?.cancel()
    transfer?.cancel()
    work = nil
    transfer = nil
    failure = nil
  }

  private func load(_ payload: [AnyHashable: Any]?) {
    cancel()
    source = nil
    currentVariant = nil
    guard let key = payload?["key"] as? String, let url = payload?["url"] as? URL,
          let select = payload?["select"] as? (URL) -> Void,
          let apply = payload?["apply"] as? (URL) -> Void else { return }
    let source = Source(key: key, url: url, options: payload?["options"] as? AudioJSON ?? [:], apply: apply)
    self.source = source
    if let variant = prepare(source, semitones: value(key), duringLoad: true) {
      currentVariant = variant
      select(variant)
    }
  }

  private func prepare(_ source: Source, semitones: Int, duringLoad: Bool = false) -> URL? {
    if semitones == 0 {
      if !duringLoad { source.apply(source.url) }
      return source.url
    }
    do {
      let identity = try audioIdentity(source.url)
      let filename = NativeAudio.key("playback-pitch-v1|\(source.key)|\(identity)|\(semitones)") + ".wav"
      let output = directory.appendingPathComponent(filename)
      if NativeAudio.files.fileExists(atPath: output.path) {
        try? NativeAudio.files.setAttributes([.modificationDate: Date()], ofItemAtPath: output.path)
        if !duringLoad { source.apply(output) }
        return output
      }
      let request = AudioWork()
      work = request
      let playingVariant = currentVariant
      if source.url.isFileURL {
        render(try NativeAudio.file(source.url.absoluteString), output, semitones, request, source,
               playingVariant: playingVariant, removeInput: false)
      } else {
        download(source, output, semitones, request, playingVariant: playingVariant)
      }
    } catch {
      work = nil
      failure = error.localizedDescription
      if !duringLoad { source.apply(source.url) }
    }
    return nil
  }

  private func audioIdentity(_ url: URL) throws -> String {
    if url.isFileURL { return try NativeAudio.identity(url.absoluteString) }
    guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
          parts.scheme == "https" || parts.scheme == "http",
          url.pathExtension.lowercased() != "m3u8" else {
      throw AudioFailure.message("Descarga esta canción para cambiar su tono.")
    }
    parts.queryItems = parts.queryItems?.filter { !["s", "t", "p"].contains($0.name) }
    return parts.string ?? url.absoluteString
  }

  private func download(_ source: Source, _ output: URL, _ semitones: Int, _ work: AudioWork, playingVariant: URL?) {
    var request = URLRequest(url: source.url)
    for (header, value) in source.options["AVURLAssetHTTPHeaderFieldsKey"] as? [String: String] ?? [:] {
      request.setValue(value, forHTTPHeaderField: header)
    }
    if #available(iOS 16, *), let agent = source.options[AVURLAssetHTTPUserAgentKey] as? String {
      request.setValue(agent, forHTTPHeaderField: "User-Agent")
    }
    transfer = URLSession.shared.downloadTask(with: request) { [weak self] temporary, response, error in
      guard let self, work.report(-1) else { return }
      do {
        if let error { throw error }
        guard let temporary, let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
          throw AudioFailure.message("No se pudo descargar el audio para cambiar su tono.")
        }
        if response.mimeType?.lowercased().contains("mpegurl") == true {
          throw AudioFailure.message("Descarga esta canción para cambiar su tono.")
        }
        let input = try NativeAudio.directory(self.directory).appendingPathComponent(UUID().uuidString + ".input")
        try NativeAudio.publish(temporary, input)
        self.render(input, output, semitones, work, source, playingVariant: playingVariant, removeInput: true)
      } catch {
        self.finish(work, source, result: .failure(error))
      }
    }
    transfer?.resume()
  }

  private func render(_ input: URL, _ output: URL, _ semitones: Int, _ work: AudioWork,
                      _ source: Source, playingVariant: URL?, removeInput: Bool) {
    renderQueue.async {
      let temporary = self.directory.appendingPathComponent(UUID().uuidString + ".partial")
      defer {
        try? NativeAudio.files.removeItem(at: temporary)
        if removeInput { try? NativeAudio.files.removeItem(at: input) }
      }
      guard work.report(-1) else { return }
      do {
        try NativeAudio.directory(self.directory)
        _ = try NativeAudio.rust("playbackPitch", ["audio": input.path, "output": temporary.path,
                                                  "semitones": semitones], work: work)
        guard work.report(-1) else { return }
        try NativeAudio.publish(temporary, output)
        self.prune(keeping: [output, playingVariant].compactMap { $0 })
        self.finish(work, source, result: .success(output))
      } catch {
        self.finish(work, source, result: .failure(error))
      }
    }
  }

  private func finish(_ work: AudioWork, _ source: Source, result: Result<URL, Error>) {
    DispatchQueue.main.async {
      guard self.work === work else { return }
      self.work = nil
      self.transfer = nil
      switch result {
      case .success(let url):
        self.currentVariant = url
        source.apply(url)
      case .failure(let error):
        self.failure = error.localizedDescription
        self.currentVariant = source.url
        source.apply(source.url)
      }
    }
  }

  private func prune(keeping active: [URL]) {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
    let cache = (try? NativeAudio.files.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))) ?? []
    let entries = cache.filter { $0.pathExtension == "wav" }.compactMap { url -> (URL, Int, Date)? in
      guard let values = try? url.resourceValues(forKeys: keys) else { return nil }
      return (url, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
    }.sorted { $0.2 < $1.2 }
    var bytes = entries.reduce(0) { $0 + $1.1 }
    for (url, size, _) in entries where bytes > 256 * 1024 * 1024 && !active.contains(url) {
      if (try? NativeAudio.files.removeItem(at: url)) != nil { bytes -= size }
    }
  }
}

@objc(SubsonicPlaybackPitch)
final class PlaybackPitchModule: NSObject {
  @objc static func requiresMainQueueSetup() -> Bool { false }

  @objc(getPlaybackPitch:resolver:rejecter:)
  func getPlaybackPitch(_ key: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    DispatchQueue.main.async { resolver(PlaybackPitchIOS.shared.status(key)) }
  }

  @objc(setPlaybackPitch:semitones:resolver:rejecter:)
  func setPlaybackPitch(_ key: String, semitones: Int, resolver: @escaping RCTPromiseResolveBlock,
                        rejecter: RCTPromiseRejectBlock) {
    guard !key.isEmpty, (-6...6).contains(semitones) else {
      rejecter("playback_pitch", "El tono debe estar entre −6 y +6 semitonos.", nil)
      return
    }
    DispatchQueue.main.async {
      PlaybackPitchIOS.shared.set(key, to: semitones)
      resolver(PlaybackPitchIOS.shared.status(key))
    }
  }
}

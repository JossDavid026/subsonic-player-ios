import AVFoundation
import CryptoKit
import Darwin
import Foundation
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

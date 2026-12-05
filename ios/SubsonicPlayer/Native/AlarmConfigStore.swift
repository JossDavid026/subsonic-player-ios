import AVFoundation
import CoreFoundation
import Darwin
import Foundation

@MainActor
final class AlarmConfigStore {
  static let shared = AlarmConfigStore()

  private enum Key {
    static let enabled = "subsonic_alarm_enabled"
    static let files = "subsonic_alarm_playlist_files"
    static let shuffle = "subsonic_alarm_shuffle"
    static let playlist = "subsonic_alarm_playlist"
    static let guideShown = "subsonic_alarm_guide_shown"
  }

  struct Playlist {
    let id: String
    let name: String
    let generation: String
    let total: Int
  }

  private struct Preparation {
    let playlist: Playlist
    let previousDirectory: URL?
    let previousTracks: [String: [String]]
    var stagedTracks: [String: String] = [:]
    var orderedFiles: [String] = []
  }

  private let defaults = UserDefaults.standard
  private var preparation: Preparation?
  private var addingTrack = false
  private init() {}

  private func flag(_ key: String) -> Bool {
    guard let value = defaults.object(forKey: key) as? NSNumber,
          CFGetTypeID(value) == CFBooleanGetTypeID() else { return false }
    return value.boolValue
  }

  var enabled: Bool { flag(Key.enabled) }
  var shuffle: Bool { flag(Key.shuffle) }

  var playlist: Playlist? {
    guard let value = defaults.dictionary(forKey: Key.playlist),
          let id = value["id"] as? String, !id.isEmpty,
          let name = value["name"] as? String, !name.isEmpty,
          let generation = value["generation"] as? String, UUID(uuidString: generation) != nil,
          let total = value["total"] as? Int, total > 0 else { return nil }
    return Playlist(id: id, name: name, generation: generation, total: total)
  }

  private var filenames: [String] {
    guard let generation = playlist?.generation,
          let paths = defaults.stringArray(forKey: Key.files) else { return [] }
    return paths.compactMap { path in
      let components = path.split(separator: "/", omittingEmptySubsequences: false)
      guard components.count == 2, components[0] == generation,
            AlarmPlaylistFiles.isTrackFilename(components[1]) else { return nil }
      return String(components[1])
    }
  }

  func localFiles() -> [URL] {
    guard let generation = playlist?.generation else { return [] }
    let directory = AlarmPlaylistFiles.directory(generation)
    return filenames.map { directory.appendingPathComponent($0) }.filter(AlarmPlaylistFiles.isReadable)
  }

  func setEnabled(_ enabled: Bool) throws -> Bool {
    guard !enabled || !localFiles().isEmpty else {
      throw AudioFailure.message("Prepara una playlist con canciones disponibles antes de activar la alarma.")
    }
    defaults.set(enabled, forKey: Key.enabled)
    if !enabled { AlarmAudioManager.shared.stop() }
    guard enabled, !flag(Key.guideShown) else { return false }
    defaults.set(true, forKey: Key.guideShown)
    return true
  }

  func setShuffle(_ shuffle: Bool) { defaults.set(shuffle, forKey: Key.shuffle) }

  func beginPlaylist(id: String, name: String, total: Int) throws -> String {
    guard preparation == nil, !addingTrack else { throw AudioFailure.message("Ya se está preparando una playlist.") }
    guard !id.isEmpty, !name.isEmpty, total > 0 else { throw AlarmPlaylistFiles.noTracks }
    AlarmPlaylistFiles.clean(keeping: playlist?.generation)
    let generation = UUID().uuidString
    try AlarmPlaylistFiles.createDirectory(generation)
    preparation = Preparation(playlist: Playlist(id: id, name: name, generation: generation, total: total),
                              previousDirectory: playlist.map { AlarmPlaylistFiles.directory($0.generation) },
                              previousTracks: Dictionary(grouping: filenames) { String($0.prefix(65)) })
    return generation
  }

  func addTrack(generation: String, trackKey: String, source: String?) async throws -> Bool {
    guard let preparation, preparation.playlist.generation == generation, !addingTrack else { throw CancellationError() }
    let prefix = NativeAudio.key(trackKey) + "-"
    let stagedFile = preparation.stagedTracks[prefix]
    let previousDirectory = preparation.previousDirectory
    let previousFiles = preparation.previousTracks[prefix] ?? []
    addingTrack = true
    defer { addingTrack = false }
    let filename = try await Task.detached(priority: .utility) {
      try await AlarmPlaylistFiles.prepare(generation: generation, prefix: prefix, source: source, stagedFile: stagedFile,
                                           previousDirectory: previousDirectory, previousFiles: previousFiles)
    }.value
    guard self.preparation?.playlist.generation == generation else { throw CancellationError() }
    guard let filename else { return false }
    self.preparation?.stagedTracks[prefix] = filename
    self.preparation?.orderedFiles.append(filename)
    return true
  }

  func commitPlaylist(_ generation: String) throws {
    guard let staged = preparation, staged.playlist.generation == generation, !addingTrack else { throw CancellationError() }
    guard !staged.orderedFiles.isEmpty else { throw AlarmPlaylistFiles.noTracks }
    AlarmAudioManager.shared.stop()
    defaults.set(staged.orderedFiles.map { generation + "/" + $0 }, forKey: Key.files)
    defaults.set(["id": staged.playlist.id, "name": staged.playlist.name,
                  "generation": generation, "total": staged.playlist.total], forKey: Key.playlist)
    preparation = nil
    // Keep the previous folder until the next preparation or removal. Defaults persist asynchronously.
  }

  func cancelPlaylist(_ generation: String) {
    guard preparation?.playlist.generation == generation else { return }
    preparation = nil
    AlarmPlaylistFiles.clean(keeping: playlist?.generation)
  }

  func removePlaylist() throws {
    guard preparation == nil, !addingTrack else { throw AudioFailure.message("Espera a que termine la preparación de la playlist.") }
    _ = try setEnabled(false)
    defaults.removeObject(forKey: Key.files)
    defaults.removeObject(forKey: Key.playlist)
    AlarmPlaylistFiles.clean(keeping: nil)
  }
}

enum AlarmPlaylistFiles {
  static let noTracks = AudioFailure.message("No hay canciones disponibles para la alarma. Revisa la conexión, las descargas y el formato de las pistas.")
  private static let root = NativeAudio.support.appendingPathComponent("AlarmPlaylist", isDirectory: true)

  static func directory(_ generation: String) -> URL {
    root.appendingPathComponent(generation, isDirectory: true)
  }

  static func createDirectory(_ generation: String) throws {
    let attributes: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    do {
      try NativeAudio.files.createDirectory(at: directory(generation), withIntermediateDirectories: true, attributes: attributes)
      var folder = root
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try folder.setResourceValues(values)
    } catch where isOutOfSpace(error) { throw storageError }
  }

  static func isReadable(_ url: URL) -> Bool {
    guard let values = try? url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]),
          values.isRegularFile == true, values.isSymbolicLink != true, (values.fileSize ?? 0) > 0 else { return false }
    return NativeAudio.files.isReadableFile(atPath: url.path)
  }

  static func isTrackFilename(_ filename: Substring) -> Bool {
    let parts = filename.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 2, parts[0].count == 129, parts[1].count <= 12,
          !parts[1].isEmpty, parts[1].allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }) else { return false }
    let keys = parts[0].split(separator: "-", omittingEmptySubsequences: false)
    return keys.count == 2 && keys.allSatisfy { $0.count == 64 && $0.allSatisfy(\.isHexDigit) }
  }

  static func clean(keeping generation: String?) {
    guard let folders = try? NativeAudio.files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil) else { return }
    for folder in folders where folder.lastPathComponent != generation {
      try? NativeAudio.files.removeItem(at: folder)
    }
  }

  static func prepare(generation: String, prefix: String, source: String?, stagedFile: String?,
                      previousDirectory: URL?, previousFiles: [String]) async throws -> String? {
    let folder = directory(generation)
    let original = source.flatMap { try? NativeAudio.file($0) }
    let identity = original.flatMap { try? NativeAudio.identity($0.absoluteString) }.map { NativeAudio.key($0) }
    let matches: (String) -> Bool = { $0.hasPrefix(prefix + (identity ?? "")) }
    if let stagedFile, matches(stagedFile), isReadable(folder.appendingPathComponent(stagedFile)) { return stagedFile }
    if let filename = previousFiles.first(where: matches), let previousDirectory {
      let previous = previousDirectory.appendingPathComponent(filename)
      let destination = folder.appendingPathComponent(filename)
      if isReadable(destination) { return filename }
      if isReadable(previous) {
        // Prepared tracks are immutable. A link keeps the bytes alive if the old playlist is removed.
        do { try NativeAudio.files.linkItem(at: previous, to: destination) }
        catch where isOutOfSpace(error) { throw storageError }
        return filename
      }
    }
    guard let original, let identity, isReadable(original) else { return nil }
    let playable: URL
    do { playable = try DownloadAudioModule.localPlaybackFile(original).url }
    catch where isOutOfSpace(error) { throw storageError }
    catch { return nil }
    let filename = prefix + identity + "." + playable.pathExtension.lowercased()
    guard isTrackFilename(filename[...]) else { return nil }
    let destination = folder.appendingPathComponent(filename)
    if isReadable(destination) { return filename }
    var ready = false
    defer { if !ready { try? NativeAudio.files.removeItem(at: destination) } }
    do {
      try NativeAudio.files.copyItem(at: playable, to: destination)
      try NativeAudio.files.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
                                          ofItemAtPath: destination.path)
    } catch where isOutOfSpace(error) { throw storageError }
    catch where !isReadable(playable) { return nil }
    guard (try? NativeAudio.identity(original.absoluteString)).map({ NativeAudio.key($0) }) == identity else { return nil }
    let asset = AVURLAsset(url: destination)
    guard let duration = try? await asset.load(.duration), duration.seconds.isFinite, duration.seconds > 0,
          (try? await asset.load(.isPlayable)) == true,
          let tracks = try? await asset.loadTracks(withMediaType: .audio), !tracks.isEmpty else { return nil }
    ready = true
    return filename
  }

  private static var storageError: AudioFailure { .message("No hay espacio suficiente para preparar la música de la alarma.") }

  private static func isOutOfSpace(_ error: Error) -> Bool {
    let error = error as NSError
    return (error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError)
      || (error.domain == NSPOSIXErrorDomain && error.code == Int(ENOSPC))
      || (error.userInfo[NSUnderlyingErrorKey] as? NSError).map { isOutOfSpace($0) } == true
  }
}

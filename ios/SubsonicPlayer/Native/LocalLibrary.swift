import AVFoundation
import UIKit
import UniformTypeIdentifiers

@objc(LocalLibraryIOS)
final class LocalLibraryModule: NSObject, UIDocumentPickerDelegate {
  private let io = DispatchQueue(label: "com.subsonic.player.local-library", qos: .utility)
  private let root = NativeAudio.documents.appendingPathComponent("MusicLibrary", isDirectory: true)
  private let extensions: Set<String> = ["mp3", "flac", "m4a", "wav", "ogg", "opus", "aac", "m4b", "alac", "aiff", "aif", "caf"]
  private var pickerPromise: (RCTPromiseResolveBlock, RCTPromiseRejectBlock)?

  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc func methodQueue() -> DispatchQueue { .main }

  @objc func pickFolder(_ resolve: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    guard pickerPromise == nil, let screen = RCTPresentedViewController() else {
      rejecter("library", "El selector de Archivos no está disponible", nil)
      return
    }
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
    picker.delegate = self
    pickerPromise = (resolve, rejecter)
    screen.present(picker, animated: true)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    pickerPromise?.0(nil)
    pickerPromise = nil
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    guard let (resolve, reject) = pickerPromise else { return }
    pickerPromise = nil
    guard let source = urls.first else { resolve(nil); return }
    NativeAudio.perform(io, resolve, reject) { try self.importFolder(source) }
  }

  private func audioFiles(in folder: URL, sidecars: Bool = false) throws -> [URL] {
    var failure: Error?
    guard let results = NativeAudio.files.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey],
      options: [.skipsHiddenFiles, .skipsPackageDescendants], errorHandler: { _, error in failure = error; return false }) else {
      throw AudioFailure.message("No se pudo recorrer la carpeta")
    }
    var output: [URL] = []
    for case let file as URL in results {
      if let values = try? file.resourceValues(forKeys: [.isRegularFileKey]), values.isRegularFile == true,
         extensions.contains(file.pathExtension.lowercased()) || (sidecars && file.pathExtension.lowercased() == "lrc") {
        output.append(file)
      }
    }
    if let failure { throw failure }
    return output.sorted { $0.path < $1.path }
  }

  private func importFolder(_ selected: URL) throws -> String {
    let access = selected.startAccessingSecurityScopedResource()
    defer { if access { selected.stopAccessingSecurityScopedResource() } }
    try NativeAudio.directory(root)
    let key = NativeAudio.key(selected.standardizedFileURL.path)
    let destination = root.appendingPathComponent(key, isDirectory: true)
    let staging = try NativeAudio.directory(root.appendingPathComponent("." + UUID().uuidString, isDirectory: true))
    defer { try? NativeAudio.files.removeItem(at: staging) }
    var coordinationError: NSError?
    var result: Result<Void, Error>?
    NSFileCoordinator().coordinate(readingItemAt: selected, options: [], error: &coordinationError) { source in
      result = Result {
        let prefix = source.standardizedFileURL.path + "/"
        let files = try audioFiles(in: source, sidecars: true)
        guard files.contains(where: { extensions.contains($0.pathExtension.lowercased()) }) else {
          throw AudioFailure.message("La carpeta no contiene archivos de audio compatibles")
        }
        for file in files where file.standardizedFileURL.path.hasPrefix(prefix) {
          let path = String(file.standardizedFileURL.path.dropFirst(prefix.count))
          let target = staging.appendingPathComponent(path)
          try NativeAudio.directory(target.deletingLastPathComponent())
          try NativeAudio.files.copyItem(at: file, to: target)
        }
      }
    }
    if let coordinationError { throw coordinationError }
    guard let result else { throw AudioFailure.message("Archivos no entregó la carpeta") }
    try result.get()
    if NativeAudio.files.fileExists(atPath: destination.path) {
      _ = try NativeAudio.files.replaceItemAt(destination, withItemAt: staging)
    } else {
      try NativeAudio.files.moveItem(at: staging, to: destination)
    }
    return "subsonic-library:" + key
  }

  @objc func listFiles(_ library: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(io, resolver, rejecter) {
      let prefix = "subsonic-library:"
      guard library.hasPrefix(prefix) else { throw AudioFailure.message("Importa una carpeta desde Archivos") }
      let key = String(library.dropFirst(prefix.count))
      guard key.count == 64, key.allSatisfy({ $0.isHexDigit }) else { throw AudioFailure.message("Biblioteca inválida") }
      return try self.audioFiles(in: self.root.appendingPathComponent(key)).map(\.absoluteString)
    }
  }

  @objc func getMetadataBatch(_ urls: [String], resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(io, resolver, rejecter) {
      urls.map { uri -> AudioJSON in
        guard let file = try? NativeAudio.file(uri) else { return [:] }
        return self.metadata(file, id: NativeAudio.sourceKey(uri))
      }
    }
  }

  private func metadata(_ url: URL, id: String) -> AudioJSON {
    let asset = AVURLAsset(url: url)
    let common = asset.commonMetadata
    func tag(_ key: AVMetadataKey) -> String? {
      AVMetadataItem.metadataItems(from: common, withKey: key, keySpace: .common).first?.stringValue
    }
    var seconds = asset.duration.seconds
    if !seconds.isFinite || seconds <= 0 {
      seconds = (try? NativeAudio.rust("duration", ["audio": url.path]) as? Double) ?? 0
    }
    let metadata = asset.metadata
    let title = tag(.commonKeyTitle)
    let artist = tag(.commonKeyArtist)
    let album = tag(.commonKeyAlbumName)
    let date = tag(.commonKeyCreationDate)
    let track = metadata.first { item in
      guard let identifier = item.identifier?.rawValue.lowercased() else { return false }
      return identifier.hasSuffix("/trck") || identifier.hasSuffix("/trkn") || identifier.hasSuffix("/tracknumber")
    }
    let genre = metadata.first { $0.identifier?.rawValue.lowercased().hasSuffix("/tcon") == true }?.stringValue
    var row: AudioJSON = ["id": id, "suffix": url.pathExtension.lowercased(),
                          "durationMs": seconds.isFinite ? max(0, seconds * 1000) : 0]
    row["title"] = title
    row["artist"] = artist
    row["album"] = album
    row["year"] = date.map { String($0.prefix(4)) }
    row["track"] = track?.stringValue ?? track?.numberValue?.stringValue
    row["genre"] = genre
    if let image = AVMetadataItem.metadataItems(from: common, withKey: AVMetadataKey.commonKeyArtwork, keySpace: .common).first?.dataValue,
       image.count <= 15_000_000, let uiImage = UIImage(data: image), let jpeg = uiImage.jpegData(compressionQuality: 0.82),
       let directory = try? NativeAudio.directory(NativeAudio.cache.appendingPathComponent("LibraryArtwork")) {
      let output = directory.appendingPathComponent(id + ".jpg")
      if (try? jpeg.write(to: output, options: .atomic)) != nil { row["coverArt"] = output.absoluteString }
    }
    return row
  }
}

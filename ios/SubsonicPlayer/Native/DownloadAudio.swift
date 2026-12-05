import AVFoundation
import Foundation
import UIKit

final class BackgroundAudioTransfers: NSObject, URLSessionDownloadDelegate {
  static let shared = BackgroundAudioTransfers()
  static let identifier = (Bundle.main.bundleIdentifier ?? "com.subsonic.player") + ".audio-downloads"
  private let queue = DispatchQueue(label: "com.subsonic.player.download-transfers", qos: .utility)
  private var waiters: [String: Waiter] = [:]
  private var completion: (() -> Void)?
  private var eventsFinishedBeforeReconnect = false
  private var stagedResponse: [Int: AudioJSON] = [:]
  private var cancelledTasks: Set<Int> = []
  private var restoredAt = Date.distantPast

  private struct Waiter {
    let token: String
    let destination: URL
    let resolve: RCTPromiseResolveBlock
    let reject: RCTPromiseRejectBlock
    var task: URLSessionTask?
  }

  private var store: URL { NativeAudio.support.appendingPathComponent("Transfers", isDirectory: true) }
  private lazy var session: URLSession = {
    let config = URLSessionConfiguration.background(withIdentifier: Self.identifier)
    config.sessionSendsLaunchEvents = true
    config.isDiscretionary = false
    config.httpMaximumConnectionsPerHost = 3
    config.timeoutIntervalForResource = 60 * 60
    let callbacks = OperationQueue()
    callbacks.maxConcurrentOperationCount = 1
    callbacks.underlyingQueue = queue
    return URLSession(configuration: config, delegate: self, delegateQueue: callbacks)
  }()

  private func base(_ key: String) -> URL { store.appendingPathComponent(key) }

  func restore() { queue.async { _ = self.session } }

  func reconnect(_ completion: @escaping () -> Void) {
    queue.async {
      if self.eventsFinishedBeforeReconnect {
        self.eventsFinishedBeforeReconnect = false
        DispatchQueue.main.async(execute: completion)
      } else {
        self.completion = completion
        _ = self.session
      }
    }
  }

  func key(_ url: URL, _ target: String) -> String {
    var stable = URLComponents(url: url, resolvingAgainstBaseURL: false)
    // Subsonic creates a new salt and token on every request. Account, host,
    // audio ID and format stay in the digest used to reattach to the task.
    let query = stable?.queryItems?.filter { !["s", "t", "p"].contains($0.name) }
      .sorted { ($0.name, $0.value ?? "") < ($1.name, $1.value ?? "") }
    stable?.queryItems = query
    return NativeAudio.key(target + "\n" + (stable?.string ?? url.absoluteString))
  }

  func start(_ address: String, destination: String, target: String, token: String,
             resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    guard let url = URL(string: address), ["https", "http"].contains(url.scheme ?? ""),
          let destination = try? NativeAudio.file(destination) else {
      reject("transfer", "La ruta de descarga es inválida", nil); return
    }
    let key = key(url, target)
    queue.async {
      let waiter = Waiter(token: token, destination: destination, resolve: resolve, reject: reject)
      if self.waiters[key] != nil {
        reject("transfer", "La descarga ya está activa", nil); return
      }
      if let response = self.savedResponse(key) { self.deliver(waiter, key, response); return }
      self.waiters[key] = waiter
      self.session.getAllTasks { tasks in
        self.queue.async {
          self.sweepIfNeeded(tasks)
          guard self.waiters[key]?.token == token else { return }
          if let response = self.savedResponse(key) {
            self.waiters.removeValue(forKey: key)
            self.deliver(waiter, key, response)
          } else if let task = tasks.first(where: { $0.taskDescription == key && $0.state != .canceling && $0.state != .completed }) {
            self.waiters[key]?.task = task
            if task.state == .suspended { task.resume() }
          } else {
            let task = self.session.downloadTask(with: url)
            task.taskDescription = key
            self.waiters[key]?.task = task
            task.resume()
          }
        }
      }
    }
  }

  func cancel(_ token: String) {
    queue.async {
      guard let (key, waiter) = self.waiters.first(where: { $0.value.token == token }) else { return }
      self.waiters.removeValue(forKey: key)
      if let task = waiter.task {
        self.stop(task)
      } else {
        self.session.getAllTasks { tasks in
          self.queue.async {
            guard self.waiters[key] == nil else { return }
            for task in tasks where task.taskDescription == key && task.state != .completed {
              self.stop(task)
            }
          }
        }
      }
      waiter.resolve(["kind": "cancelled"])
    }
  }

  private func stop(_ task: URLSessionTask) {
    cancelledTasks.insert(task.taskIdentifier)
    task.cancel()
  }

  func discard(_ address: String, target: String) {
    guard let url = URL(string: address) else { return }
    let key = key(url, target)
    queue.async { self.delete(key) }
  }

  func progress(_ token: String, resolve: @escaping RCTPromiseResolveBlock) {
    queue.async {
      guard let task = self.waiters.values.first(where: { $0.token == token })?.task else { resolve(nil); return }
      resolve(["bytesWritten": task.countOfBytesReceived, "bytesExpected": task.countOfBytesExpectedToReceive])
    }
  }

  private func savedResponse(_ key: String) -> AudioJSON? {
    let item = base(key)
    guard NativeAudio.files.fileExists(atPath: item.appendingPathExtension("audio").path),
          let data = try? Data(contentsOf: item.appendingPathExtension("json")),
          let response = (try? JSONSerialization.jsonObject(with: data)) as? AudioJSON else { return nil }
    return response
  }

  private func delete(_ key: String) {
    for ext in ["audio", "json"] { try? NativeAudio.files.removeItem(at: base(key).appendingPathExtension(ext)) }
  }

  private func sweepIfNeeded(_ tasks: [URLSessionTask]) {
    guard Date().timeIntervalSince(restoredAt) > 3600 else { return }
    restoredAt = Date()
    let active = Set(tasks.compactMap(\.taskDescription))
    let files = (try? NativeAudio.files.contentsOfDirectory(at: store,
      includingPropertiesForKeys: [.contentModificationDateKey], options: .skipsHiddenFiles)) ?? []
    for file in files {
      let key = file.deletingPathExtension().lastPathComponent
      guard !active.contains(key), waiters[key] == nil, let date = try? file.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
            Date().timeIntervalSince(date) > 3 * 86400 else { continue }
      delete(key)
    }
  }

  private func deliver(_ waiter: Waiter, _ key: String, _ response: AudioJSON) {
    do {
      try NativeAudio.directory(waiter.destination.deletingLastPathComponent())
      try NativeAudio.files.copyItem(at: base(key).appendingPathExtension("audio"), to: waiter.destination)
      waiter.resolve(response)
    } catch { waiter.reject("transfer", error.localizedDescription, error) }
  }

  func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
    guard !cancelledTasks.contains(downloadTask.taskIdentifier), let key = downloadTask.taskDescription,
          let response = downloadTask.response as? HTTPURLResponse else { return }
    let headers = ["content-type", "content-length"].reduce(into: [String: String]()) {
      $0[$1] = response.value(forHTTPHeaderField: $1)
    }
    let result: AudioJSON = ["kind": "done", "status": response.statusCode, "headers": headers]
    do {
      try NativeAudio.directory(store)
      try NativeAudio.publish(location, base(key).appendingPathExtension("audio"))
      try JSONSerialization.data(withJSONObject: result).write(to: base(key).appendingPathExtension("json"), options: .atomic)
      stagedResponse[downloadTask.taskIdentifier] = result
    } catch {
      delete(key)
      if waiters[key]?.task?.taskIdentifier == downloadTask.taskIdentifier {
        waiters.removeValue(forKey: key)?.reject("transfer", error.localizedDescription, error)
      }
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let key = task.taskDescription else { return }
    let response = stagedResponse.removeValue(forKey: task.taskIdentifier)
    guard cancelledTasks.remove(task.taskIdentifier) == nil,
          waiters[key]?.task?.taskIdentifier == task.taskIdentifier,
          let waiter = waiters.removeValue(forKey: key) else { return }
    if let error { waiter.reject("transfer", error.localizedDescription, error) }
    else if let response = response ?? savedResponse(key) { deliver(waiter, key, response) }
    else { waiter.reject("transfer", "iOS no entregó el archivo descargado", nil) }
  }

  func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
    guard let completion else {
      eventsFinishedBeforeReconnect = true
      return
    }
    self.completion = nil
    DispatchQueue.main.async(execute: completion)
  }
}

@objc(DownloadAudio)
final class DownloadAudioModule: NSObject {
  private let playbackIO = DispatchQueue(label: "com.subsonic.player.opus-playback", qos: .userInitiated)
  private let background = BackgroundAudioTransfers.shared

  @objc func transcode(_ input: String, output: String, quality: String,
                       resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.work, resolver, rejecter) {
      let source = try NativeAudio.file(input)
      let destination = try NativeAudio.file(output)
      _ = try NativeAudio.rust("transcode", ["audio": source.path, "output": destination.path, "quality": quality])
      return nil
    }
  }

  @objc func publish(_ input: String, output: String, preserveStems: Bool,
                     resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      let destination = try NativeAudio.file(output)
      try NativeAudio.publish(NativeAudio.file(input), destination)
      if !preserveStems { DispatchQueue.main.async { StemsState.shared.invalidate(output) } }
      return nil
    }
  }

  static func localPlaybackFile(_ source: URL) throws -> (url: URL, aliasIdentity: String?) {
    let handle = try FileHandle(forReadingFrom: source)
    defer { try? handle.close() }
    let header = try handle.read(upToCount: 4)
    guard header == Data("OggS".utf8) else { return (source, nil) }
    let root = try NativeAudio.directory(NativeAudio.cache.appendingPathComponent("PlaybackPCM", isDirectory: true))
    let input = source.absoluteString
    let identity = try NativeAudio.identity(input)
    let output = root.appendingPathComponent(NativeAudio.key(identity) + ".wav")
    if !NativeAudio.files.fileExists(atPath: output.path) {
      let temporary = root.appendingPathComponent(UUID().uuidString + ".part")
      defer { try? NativeAudio.files.removeItem(at: temporary) }
      _ = try NativeAudio.rust("decodeWav", ["audio": source.path, "output": temporary.path])
      guard try NativeAudio.identity(input) == identity else { throw AudioFailure.message("El audio cambió durante la lectura") }
      try NativeAudio.publish(temporary, output)
    }
    return (output, identity)
  }

  @objc func playbackUri(_ input: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(playbackIO, resolver, rejecter) {
      let source = try NativeAudio.file(input)
      let (output, aliasIdentity) = try Self.localPlaybackFile(source)
      if let aliasIdentity {
        DispatchQueue.main.async { StemsState.shared.registerPlaybackAlias(output, source: source, identity: aliasIdentity) }
      }
      return output.absoluteString
    }
  }

  @objc func start(_ url: String, destination: String, target: String, token: String,
                    resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    background.start(url, destination: destination, target: target, token: token, resolve: resolver, reject: rejecter)
  }
  @objc func cancelTransfer(_ token: String) { background.cancel(token) }
  @objc func transferProgress(_ token: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    background.progress(token, resolve: resolver)
  }
  @objc func discardTransfer(_ url: String, target: String) { background.discard(url, target: target) }
}

import Foundation
import UIKit

@objc(Mashup)
final class MashupModule: NSObject {
  private struct Session {
    let scope: String
    var work: AudioWork
  }

  private struct LanguageJob {
    let work: AudioWork
    let uri: String
    let automatic: Bool
    var state: String
    var error: String?
  }

  private var sessions: [String: Session] = [:]
  private var languageScope: String?
  private var recognition: [String: LanguageJob] = [:]
  private var lyricsJob: (id: String, work: AudioWork)?
  private let defaults = UserDefaults.standard
  private let model = NativeAudio.models.appendingPathComponent("ggml-tiny-q5_1.bin")
  private let modelBytes = 32_152_673
  private let fileIO = DispatchQueue(label: "com.subsonic.player.mashup-files", qos: .utility)

  @objc static func requiresMainQueueSetup() -> Bool { true }
  @objc func methodQueue() -> DispatchQueue { .main }
  @objc func constantsToExport() -> AudioJSON { ["stemSupport": NativeAudio.stemAvailable] }

  override init() {
    super.init()
    UIDevice.current.isBatteryMonitoringEnabled = true
    let center = NotificationCenter.default
    for event in [UIApplication.didBecomeActiveNotification, UIDevice.batteryStateDidChangeNotification,
                  PlaybackEffects.playbackChanged] {
      center.addObserver(forName: event, object: nil, queue: .main) { [weak self] _ in self?.pumpRecognition() }
    }
    center.addObserver(forName: UIApplication.willResignActiveNotification,
      object: nil, queue: .main) { [weak self] _ in
        guard let self else { return }
        for session in self.sessions.values { session.work.cancel() }
        for job in self.recognition.values where job.state == "processing" { job.work.cancel() }
        self.lyricsJob?.work.cancel()
        for key in self.sessions.keys { _ = AudioPreview.shared.control("mashup:" + key, "stop") }
    }
  }

  private func folder(_ scope: String, _ session: String, _ key: String, saved: Bool) -> URL {
    let root = saved ? NativeAudio.support : NativeAudio.cache
    let directory = root.appendingPathComponent("Mashup/" + NativeAudio.key(scope), isDirectory: true)
    if saved { return directory.appendingPathComponent(NativeAudio.key(key), isDirectory: true) }
    return directory.appendingPathComponent(NativeAudio.key(session), isDirectory: true)
      .appendingPathComponent(NativeAudio.key(key), isDirectory: true)
  }

  private func audio(_ scope: String, _ session: String, _ key: String, _ saved: Bool) -> URL {
    folder(scope, session, key, saved: saved).appendingPathComponent("mix.wav")
  }

  private func requireSession(_ session: String, _ scope: String? = nil) throws -> Session {
    guard var current = sessions[session], scope == nil || current.scope == scope else {
      throw AudioFailure.message("La sesión de Mashup se cerró")
    }
    if !current.work.report(-1) {
      current.work = AudioWork()
      sessions[session] = current
    }
    return current
  }

  private func job(_ queue: DispatchQueue, _ session: String, _ scope: String? = nil,
                   _ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
                   _ action: @escaping (AudioWork) throws -> Any?) {
    do {
      let work = try requireSession(session, scope).work
      NativeAudio.perform(queue, resolve, reject) {
        guard work.report(-1) else { throw AudioFailure.message("Se canceló la operación") }
        return try action(work)
      }
    } catch { reject("mashup", error.localizedDescription, error) }
  }

  @objc func begin(_ scope: String, session: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    sessions[session]?.work.cancel()
    sessions[session] = Session(scope: scope, work: AudioWork())
    resolver(nil)
  }

  @objc func cancel(_ session: String) { sessions[session]?.work.cancel() }

  @objc func releaseSession(_ scope: String, session: String) {
    guard sessions[session]?.scope == scope else { return }
    sessions.removeValue(forKey: session)?.work.cancel()
    _ = AudioPreview.shared.control("mashup:" + session, "stop")
    let target = folder(scope, session, "", saved: false).deletingLastPathComponent()
    NativeAudio.work.async { try? NativeAudio.files.removeItem(at: target) }
  }

  @objc func cachedProfile(_ uri: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) { try NativeAudio.json(AutoMixState.profile(uri, cached: true)) }
  }

  @objc func readableAudio(_ uri: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      guard let path = try? NativeAudio.file(uri).path else { return false }
      return (try? NativeAudio.rust("readable", ["audio": path]) as? Bool) == true
    }
  }

  @objc func inspect(_ session: String, uri: String, song: String, resolver: @escaping RCTPromiseResolveBlock,
                     rejecter: @escaping RCTPromiseRejectBlock) {
    job(NativeAudio.work, session, nil, resolver, rejecter) { work in
      let profile = try AutoMixState.profile(uri, id: song, cached: false, work: work)
      let stem = try NativeAudio.rust("stemDirectory", ["audio": try NativeAudio.file(uri).path], work: work)
      return try NativeAudio.json(["profile": profile, "hasStems": stem is String])
    }
  }

  private func localPlan(_ encoded: String, _ work: AudioWork) throws -> AudioJSON {
    guard var plan = try NativeAudio.decode(encoded) as? AudioJSON, let sources = plan["sources"] as? [AudioJSON],
          var clips = plan["clips"] as? [AudioJSON], let duration = plan["durationSeconds"] as? Double,
          duration > 0, duration.isFinite, !clips.isEmpty else { throw AudioFailure.message("Arreglo inválido") }
    let volume = try NativeAudio.cache.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    if let bytes = volume.volumeAvailableCapacityForImportantUsage, Double(bytes) < duration * 48000 * 12 + 1024 * 1024 {
      throw AudioFailure.message("No hay espacio para generar la mezcla")
    }
    let needsStems = Set(clips.filter { $0["stem"] as? String != "mix" }.compactMap { $0["trackId"] as? String })
    var verified: [String: (path: String, stem: String?)] = [:]
    for source in sources {
      guard work.report(-1), let id = source["id"] as? String, let uri = source["uri"] as? String,
            let fingerprint = source["fingerprint"] as? String else { throw AudioFailure.message("La fuente ya no está disponible") }
      let path = try NativeAudio.file(uri).path
      let current = try NativeAudio.rust("fingerprint", ["audio": path], work: work) as? AudioJSON
      guard current?["sha256"] as? String == fingerprint else { throw AudioFailure.message("La fuente cambió. Vuelve a analizar la canción.") }
      let stem = needsStems.contains(id) ? try NativeAudio.rust("stemDirectory", ["audio": path], work: work) as? String : nil
      if needsStems.contains(id) && stem == nil { throw AudioFailure.message("Faltan stems preparados para esta capa.") }
      verified[id] = (path, stem)
    }
    for index in clips.indices {
      guard let id = clips[index]["trackId"] as? String, let file = verified[id] else { throw AudioFailure.message("Falta una pista del arreglo") }
      clips[index]["sourcePath"] = file.path
      clips[index]["stemDirectory"] = file.stem
    }
    plan["clips"] = clips
    return plan
  }

  @objc func render(_ scope: String, session: String, key: String, plan: String,
                    resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    job(NativeAudio.work, session, scope, resolver, rejecter) { work in
      let destination = self.audio(scope, session, key, false)
      let directory = try NativeAudio.directory(destination.deletingLastPathComponent())
      let staged = directory.appendingPathComponent(UUID().uuidString + ".part")
      defer { try? NativeAudio.files.removeItem(at: staged) }
      let local = try self.localPlan(plan, work)
      guard var result = try NativeAudio.rust("mashup", ["plan": local, "output": staged.path], work: work) as? AudioJSON,
            work.report(-1) else { throw AudioFailure.message("Se canceló el render de la mezcla") }
      try NativeAudio.publish(staged, destination)
      result["uri"] = destination.absoluteString
      return try NativeAudio.json(result)
    }
  }

  @objc func available(_ scope: String, session: String, key: String, saved: Bool,
                       resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    job(fileIO, session, scope, resolver, rejecter) { _ in
      NativeAudio.files.fileExists(atPath: self.audio(scope, session, key, saved).path)
    }
  }

  @objc func save(_ scope: String, session: String, key: String, saved: Bool, id: String, project: String,
                  resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    job(fileIO, session, scope, resolver, rejecter) { work in
      let destination = self.folder(scope, session, id, saved: true)
      try NativeAudio.directory(destination.deletingLastPathComponent())
      let staged = try NativeAudio.directory(destination.deletingLastPathComponent()
        .appendingPathComponent("." + UUID().uuidString, isDirectory: true))
      defer { try? NativeAudio.files.removeItem(at: staged) }
      guard let decoded = try NativeAudio.decode(project) as? AudioJSON,
            let header = decoded["header"] as? AudioJSON, header["id"] as? String == id else {
        throw AudioFailure.message("Proyecto de Mashup inválido")
      }
      try NativeAudio.files.copyItem(at: self.audio(scope, session, key, saved), to: staged.appendingPathComponent("mix.wav"))
      try Data(project.utf8).write(to: staged.appendingPathComponent("project.json"), options: .atomic)
      guard work.report(-1), !NativeAudio.files.fileExists(atPath: destination.path) else {
        throw AudioFailure.message("El proyecto ya existe o se canceló el guardado")
      }
      try NativeAudio.files.moveItem(at: staged, to: destination)
      return nil
    }
  }

  @objc func list(_ scope: String, session: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    job(fileIO, session, scope, resolver, rejecter) { _ in
      let root = self.folder(scope, session, "", saved: true).deletingLastPathComponent()
      let contents = (try? NativeAudio.files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil, options: .skipsHiddenFiles)) ?? []
      let headers: [AudioJSON] = contents.compactMap { url in
        guard let data = try? Data(contentsOf: url.appendingPathComponent("project.json")),
              let project = (try? JSONSerialization.jsonObject(with: data)) as? AudioJSON else { return nil }
        return project["header"] as? AudioJSON
      }
      return try NativeAudio.json(headers)
    }
  }

  @objc func open(_ scope: String, session: String, key: String, resolver: @escaping RCTPromiseResolveBlock,
                  rejecter: @escaping RCTPromiseRejectBlock) {
    job(fileIO, session, scope, resolver, rejecter) { _ in
      let project = self.folder(scope, session, key, saved: true).appendingPathComponent("project.json")
      let url = self.audio(scope, session, key, true)
      let file: Any = NativeAudio.files.fileExists(atPath: url.path) ? url.absoluteString as Any : NativeAudio.null
      return try NativeAudio.json(["project": JSONSerialization.jsonObject(with: Data(contentsOf: project)), "uri": file])
    }
  }

  private func removeFile(_ scope: String, _ session: String, _ key: String, _ saved: Bool,
                          _ resolver: @escaping RCTPromiseResolveBlock, _ rejecter: @escaping RCTPromiseRejectBlock) {
    _ = AudioPreview.shared.control("mashup:" + session, "stop")
    job(fileIO, session, scope, resolver, rejecter) { _ in
      let target = self.folder(scope, session, key, saved: saved)
      if NativeAudio.files.fileExists(atPath: target.path) { try NativeAudio.files.removeItem(at: target) }
      return nil
    }
  }

  @objc func remove(_ scope: String, session: String, key: String, resolver: @escaping RCTPromiseResolveBlock,
                    rejecter: @escaping RCTPromiseRejectBlock) { removeFile(scope, session, key, true, resolver, rejecter) }
  @objc func drop(_ scope: String, session: String, key: String, resolver: @escaping RCTPromiseResolveBlock,
                  rejecter: @escaping RCTPromiseRejectBlock) { removeFile(scope, session, key, false, resolver, rejecter) }

  @objc func listen(_ scope: String, session: String, key: String, saved: Bool, restart: Bool,
                    resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    do {
      _ = try requireSession(session, scope)
      try AudioPreview.shared.play(audio(scope, session, key, saved), owner: "mashup:" + session, restart: restart)
      resolver(nil)
    } catch { rejecter("mashup", error.localizedDescription, error) }
  }

  @objc func control(_ session: String, action: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    resolver(AudioPreview.shared.control("mashup:" + session, action))
  }

  private func languageKey(_ scope: String, _ field: String) -> String { "ios.mashup." + NativeAudio.key(scope) + "." + field }
  private var modelPresent: Bool {
    (try? model.resourceValues(forKeys: [.fileSizeKey]).fileSize) == modelBytes
  }
  private func hasModel(_ scope: String) -> Bool { modelPresent && !defaults.bool(forKey: languageKey(scope, "modelRemoved")) }

  @objc func activateLanguage(_ scope: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    if languageScope != scope {
      for job in recognition.values { job.work.cancel() }
      recognition = [:]
      languageScope = scope
    }
    resolver(nil)
  }

  @objc func languageStatus(_ scope: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    do {
      let installed = hasModel(scope)
      let rows = recognition.mapValues { job -> AudioJSON in
        var record: AudioJSON = ["state": job.state, "percent": job.work.percent]
        record["error"] = job.error
        return record
      }
      let status: AudioJSON = [
        "quality": defaults.string(forKey: languageKey(scope, "quality")) ?? "rapid",
        "mode": defaults.string(forKey: languageKey(scope, "mode")) ?? "off",
        "supported": modelPresent, "tracks": scope == languageScope ? rows : [:],
        "model": ["name": "Tiny multilingüe Q5_1", "bytes": modelBytes, "requiredBytes": 0,
                  "availableBytes": 0, "downloadedBytes": installed ? modelBytes : 0,
                  "state": installed ? "installed" : "missing"]
      ]
      resolver(try NativeAudio.json(status))
    } catch { rejecter("whisper", error.localizedDescription, error) }
  }

  @objc func configureLanguage(_ scope: String, field: String, value: String,
                               resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    let allows: [String: [String]] = ["quality": ["rapid", "detailed"], "mode": ["off", "demand", "automatic"]]
    guard allows[field]?.contains(value) == true else { rejecter("whisper", "Ajuste de idioma inválido", nil); return }
    defaults.set(value, forKey: languageKey(scope, field))
    if scope == languageScope, field == "mode", value == "off" {
      for key in Array(recognition.keys) { stopRecognition(key) }
    }
    resolver(nil)
  }

  @objc func whisperModel(_ scope: String, action: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    switch action {
    case "download":
      guard modelPresent else { rejecter("whisper", "El modelo no está en el paquete de iOS", nil); return }
      defaults.set(false, forKey: languageKey(scope, "modelRemoved"))
    case "remove":
      defaults.set(true, forKey: languageKey(scope, "modelRemoved"))
      if scope == languageScope { for key in Array(recognition.keys) { stopRecognition(key) } }
    case "cancel": break
    default: rejecter("whisper", "Acción de modelo inválida", nil); return
    }
    resolver(nil)
  }

  @objc func lyricsWhisperStatus(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    do {
      resolver(try NativeAudio.json(["supported": modelPresent, "state": modelPresent ? "installed" : "missing"]))
    } catch { rejecter("lyrics", error.localizedDescription, error) }
  }

  @objc func generateLyrics(_ scope: String, uri: String, id: String,
                            resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    guard modelPresent, UIApplication.shared.applicationState == .active else {
      rejecter("lyrics", "Se requiere Tiny Q5_1 y la app en primer plano.", nil)
      return
    }
    guard lyricsJob == nil else { rejecter("lyrics", "Ya se está generando otra letra.", nil); return }
    let work = AudioWork()
    lyricsJob = (id, work)
    NativeAudio.work.async {
      let result = Result {
        let path = try NativeAudio.file(uri).path
        let identity = try NativeAudio.rust("fingerprint", ["audio": path], work: work) as? AudioJSON
        guard let fingerprint = identity?["sha256"] as? String else { throw AudioFailure.message("No se pudo identificar el audio.") }
        return try NativeAudio.rust("whisper", ["scope": scope, "audio": path, "fingerprint": fingerprint,
                                                "model": self.model.path], work: work)
      }
      DispatchQueue.main.async {
        if self.lyricsJob?.work === work { self.lyricsJob = nil }
        switch result {
        case .success(let evidence): resolver(evidence)
        case .failure(let error): rejecter("lyrics", error.localizedDescription, error)
        }
      }
    }
  }

  @objc func cancelLyricsWhisper(_ id: String) {
    if lyricsJob?.id == id { lyricsJob?.work.cancel() }
  }

  @objc func queueWhisper(_ scope: String, uri: String, fingerprint: String, title: String, automatic: Bool,
                          resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    let mode = defaults.string(forKey: languageKey(scope, "mode")) ?? "off"
    guard scope == languageScope, hasModel(scope), mode != "off", !automatic || mode == "automatic" else {
      rejecter("whisper", "Activa el reconocimiento local para esta biblioteca", nil); return
    }
    if let state = recognition[fingerprint]?.state, ["pending", "processing"].contains(state) { resolver(nil); return }
    recognition[fingerprint] = LanguageJob(work: AudioWork(), uri: uri, automatic: automatic, state: "pending", error: nil)
    pumpRecognition()
    resolver(nil)
  }

  private func pumpRecognition() {
    guard UIApplication.shared.applicationState == .active, let scope = languageScope,
          !recognition.values.contains(where: { $0.state == "processing" }), hasModel(scope) else { return }
    let allowAutomatic = !PlaybackEffects.shared.isPlaying && [.charging, .full].contains(UIDevice.current.batteryState)
    guard let (fingerprint, job) = recognition.first(where: { $0.value.state == "pending" &&
      (!$0.value.automatic || allowAutomatic) }) else { return }
    let work = job.work
    recognition[fingerprint]?.state = "processing"
    NativeAudio.work.async {
      let result = Result {
        try NativeAudio.rust("whisper", ["scope": scope, "audio": try NativeAudio.file(job.uri).path,
                                        "fingerprint": fingerprint, "model": self.model.path], work: work)
      }
      DispatchQueue.main.async {
        guard self.languageScope == scope, self.recognition[fingerprint]?.work === work else { return }
        switch result {
        case .success: self.recognition[fingerprint]?.state = "ready"
        case .failure(let error):
          self.recognition[fingerprint]?.state = work.report(-1) ? "error" : "cancelled"
          self.recognition[fingerprint]?.error = work.report(-1) ? error.localizedDescription : nil
        }
        self.pumpRecognition()
      }
    }
  }

  private func stopRecognition(_ fingerprint: String) {
    recognition[fingerprint]?.work.cancel()
    if recognition[fingerprint]?.state == "pending" { recognition[fingerprint]?.state = "cancelled" }
  }

  @objc func cancelWhisper(_ scope: String, fingerprint: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    if scope == languageScope { stopRecognition(fingerprint) }
    resolver(nil)
  }

  private func evidence(_ kind: String, _ scope: String, _ uri: String, _ fingerprint: String,
                        extras: AudioJSON = [:]) throws -> Any {
    let values: AudioJSON = ["scope": scope, "audio": try NativeAudio.file(uri).path, "fingerprint": fingerprint]
    return try NativeAudio.rust(kind, values.merging(extras) { _, new in new })
  }

  @objc func languageEvidence(_ scope: String, uri: String, fingerprint: String, includeWhisper: Bool,
                               resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    let whisper = includeWhisper && scope == languageScope
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      let lrc = try self.evidence("lrcEvidence", scope, uri, fingerprint)
      let transcript = whisper ? try self.evidence("whisperEvidence", scope, uri, fingerprint) : NativeAudio.null
      return try NativeAudio.json(["lrc": try self.decodeEvidence(lrc), "whisper": try self.decodeEvidence(transcript)])
    }
  }

  private func decodeEvidence(_ value: Any) throws -> Any {
    if let value = value as? String { return try NativeAudio.decode(value) }
    return NativeAudio.null
  }

  @objc func storeMashupLrc(_ scope: String, uri: String, fingerprint: String, encoded: String,
                            resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      try self.evidence("storeLrc", scope, uri, fingerprint, extras: ["encoded": encoded])
    }
  }

  @objc func storeLanguageEvents(_ scope: String, uri: String, fingerprint: String, source: String, events: String,
                                  resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      try self.evidence("storeLanguageEvents", scope, uri, fingerprint, extras: ["source": source, "encoded": events])
    }
  }

  @objc func exportAudio(_ uri: String, title: String, resolver: @escaping RCTPromiseResolveBlock,
                         rejecter: @escaping RCTPromiseRejectBlock) {
    fileIO.async {
      do {
        let source = try NativeAudio.file(uri)
        let root = try NativeAudio.directory(NativeAudio.cache.appendingPathComponent("Exports/" + UUID().uuidString))
        let forbidden = CharacterSet(charactersIn: "/\\:").union(.controlCharacters)
        let label = String(title.components(separatedBy: forbidden).joined(separator: "-").prefix(100))
          .trimmingCharacters(in: .whitespacesAndNewlines)
        let file = root.appendingPathComponent((label.isEmpty ? "Mashup" : label) + ".wav")
        try NativeAudio.files.copyItem(at: source, to: file)
        DispatchQueue.main.async {
          guard let screen = RCTPresentedViewController() else {
            try? NativeAudio.files.removeItem(at: root)
            rejecter("export", "No se puede abrir la hoja de compartir", nil)
            return
          }
          let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
          share.popoverPresentationController?.sourceView = screen.view
          share.popoverPresentationController?.sourceRect = CGRect(x: screen.view.bounds.midX, y: screen.view.bounds.midY,
                                                                    width: 1, height: 1)
          share.completionWithItemsHandler = { _, _, _, error in
            self.fileIO.async { try? NativeAudio.files.removeItem(at: root) }
            if let error { rejecter("export", error.localizedDescription, error) } else { resolver(nil) }
          }
          screen.present(share, animated: true)
        }
      } catch { rejecter("export", error.localizedDescription, error) }
    }
  }

  @objc func readMashupLrc(_ uri: String, sidecar: Bool, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    NativeAudio.perform(NativeAudio.reads, resolver, rejecter) {
      var file = try NativeAudio.file(uri)
      if sidecar { file = file.deletingPathExtension().appendingPathExtension("lrc") }
      guard NativeAudio.files.fileExists(atPath: file.path) else { return nil }
      guard try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0 <= 2_000_000 else {
        throw AudioFailure.message("El archivo LRC excede el tamaño permitido")
      }
      return try String(contentsOf: file, encoding: .utf8)
    }
  }
}

import React
import AVFoundation
import UIKit
import UserNotifications

final class IOSAlarmAgenda: NSObject, UNUserNotificationCenterDelegate {
  static let shared = IOSAlarmAgenda()
  private let center = UNUserNotificationCenter.current()
  private let defaults = UserDefaults.standard
  private let prefix = "subsonic.alarm."
  private let toneName = "alarm_fallback.wav"
  private weak var previousDelegate: UNUserNotificationCenterDelegate?
  private var alarms: [String: AudioJSON] = [:]
  private var session: AudioJSON?
  private var tone: AVAudioPlayer?
  private var expiration: DispatchWorkItem?
  var emit: ((AudioJSON) -> Void)?

  private override init() {
    super.init()
    if let data = defaults.data(forKey: "ios.alarm.agenda"),
       let stored = (try? JSONSerialization.jsonObject(with: data)) as? [String: AudioJSON] {
      alarms = stored
    }
  }

  func install() {
    if center.delegate !== self { previousDelegate = center.delegate; center.delegate = self }
  }

  private func save() {
    if let data = try? JSONSerialization.data(withJSONObject: alarms) { defaults.set(data, forKey: "ios.alarm.agenda") }
  }

  func permission() async throws -> Bool {
    let status = await center.notificationSettings().authorizationStatus
    if status == .notDetermined {
      return try await center.requestAuthorization(options: [.alert, .sound])
    }
    return [.authorized, .provisional, .ephemeral].contains(status)
  }

  private func requests(_ alarm: AudioJSON) throws -> [UNNotificationRequest] {
    guard let id = alarm["id"] as? String, let hour = alarm["hour"] as? Int, let minute = alarm["minute"] as? Int,
          (0...23).contains(hour), (0...59).contains(minute),
          let days = alarm["days"] as? [Bool], days.count == 7 else { throw AudioFailure.message("Horario inválido") }
    let content = UNMutableNotificationContent()
    content.title = alarm["name"] as? String ?? "Disaylix"
    content.body = "Abre Disaylix para escuchar la alarma."
    content.sound = UNNotificationSound(named: UNNotificationSoundName(rawValue: toneName))
    content.userInfo = ["alarmId": id]
    let start = prefix + id
    var output: [UNNotificationRequest] = []
    if alarm["enabled"] as? Bool == true {
      for (index, scheduled) in days.enumerated() where scheduled {
        let date = DateComponents(hour: hour, minute: minute, weekday: index + 1)
        output.append(UNNotificationRequest(identifier: start + ".day." + String(index),
          content: content, trigger: UNCalendarNotificationTrigger(dateMatching: date, repeats: true)))
      }
      if !days.contains(true) {
        let time = DateComponents(hour: hour, minute: minute)
        let next = alarm["nextFireTime"] as? Double
        if let next, next > 0, next <= Date().timeIntervalSince1970 * 1000 { return output }
        let date = next.map { Date(timeIntervalSince1970: $0 / 1000) } ??
          Calendar.current.nextDate(after: Date(), matching: time, matchingPolicy: .nextTime)
        if let date {
          let components = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
          output.append(UNNotificationRequest(identifier: start + ".once", content: content,
                                              trigger: UNCalendarNotificationTrigger(dateMatching: components, repeats: false)))
        }
      }
    }
    if let snoozeAt = alarm["snoozeAt"] as? Double, snoozeAt > Date().timeIntervalSince1970 * 1000 {
      let duration = max(1, snoozeAt / 1000 - Date().timeIntervalSince1970)
      output.append(UNNotificationRequest(identifier: start + ".snooze", content: content,
                                          trigger: UNTimeIntervalNotificationTrigger(timeInterval: duration, repeats: false)))
    }
    return output
  }

  @MainActor func update(_ input: AudioJSON) async throws -> AudioJSON {
    guard let id = input["id"] as? String else { throw AudioFailure.message("Identificador de alarma inválido") }
    let requested = try requests(input)
    let pending = await center.pendingNotificationRequests()
    let group = prefix + id + "."
    let existing = pending.filter { $0.identifier.hasPrefix(group) }
    guard pending.count - existing.count + requested.count <= 64 else {
      throw AudioFailure.message("iOS llegó al límite de avisos pendientes. Reduce los días u otras alarmas.")
    }
    if !requested.isEmpty {
      let authorization = await center.notificationSettings().authorizationStatus
      if ![.authorized, .provisional, .ephemeral].contains(authorization) {
        throw AudioFailure.message("Activa las notificaciones de Disaylix en Ajustes")
      }
    }
    var alarm = input
    do {
      for request in requested { try await center.add(request) }
    } catch {
      center.removePendingNotificationRequests(withIdentifiers: requested.map(\.identifier))
      for request in existing { try? await center.add(request) }
      throw error
    }
    let identifiers = Set(requested.map(\.identifier))
    center.removePendingNotificationRequests(withIdentifiers: existing.map(\.identifier).filter { !identifiers.contains($0) })
    let next = requested.compactMap { request in
      if let calendar = request.trigger as? UNCalendarNotificationTrigger { return calendar.nextTriggerDate() }
      return (request.trigger as? UNTimeIntervalNotificationTrigger)?.nextTriggerDate()
    }.min()
    alarm["nextFireTime"] = next.map { $0.timeIntervalSince1970 * 1000 }
    alarm.removeValue(forKey: "schedulingError")
    if next == nil { alarm["enabled"] = false }
    if let snooze = alarm["snoozeAt"] as? Double, snooze <= Date().timeIntervalSince1970 * 1000 {
      alarm["snoozeAt"] = 0
    }
    alarms[id] = alarm
    save()
    return alarm
  }

  @MainActor func reconcile(_ input: [AudioJSON]) async -> [AudioJSON] {
    var current: [AudioJSON] = []
    for row in input {
      guard let id = row["id"] as? String else { continue }
      var alarm = alarms[id] ?? row
      do { alarm = try await update(alarm) }
      catch { alarm["schedulingError"] = error.localizedDescription }
      current.append(alarm)
    }
    return current
  }

  @MainActor func remove(_ id: String) async {
    let group = prefix + id + "."
    let pending = await center.pendingNotificationRequests()
    center.removePendingNotificationRequests(withIdentifiers: pending.map(\.identifier).filter { $0.hasPrefix(group) })
    let delivered = await center.deliveredNotifications()
    center.removeDeliveredNotifications(withIdentifiers: delivered.map(\.request.identifier).filter { $0.hasPrefix(group) })
    alarms.removeValue(forKey: id)
    save()
    if session?["alarmId"] as? String == id { finish() }
  }

  private func begin(_ notification: UNNotification) {
    guard let id = notification.request.content.userInfo["alarmId"] as? String,
          var alarm = alarms[id], session?["alarmId"] as? String != id else { return }
    finish()
    if notification.request.identifier.hasSuffix(".once") {
      alarm["enabled"] = false
      alarm.removeValue(forKey: "nextFireTime")
    }
    if notification.request.identifier.hasSuffix(".snooze") { alarm["snoozeAt"] = 0 }
    alarms[id] = alarm
    save()
    let idSession = UUID().uuidString
    session = ["sessionId": idSession, "alarmId": id, "alarm": alarm, "startedAt": Date().timeIntervalSince1970 * 1000,
               "muted": false, "music": false]
    if (alarm["maxRingMinutes"] as? Int ?? 0) > 0, let minutes = alarm["maxRingMinutes"] as? Int {
      let expiration = DispatchWorkItem { [weak self] in
        if self?.active(idSession) == true { self?.finish() }
      }
      self.expiration = expiration
      DispatchQueue.main.asyncAfter(deadline: .now() + Double(minutes) * 60, execute: expiration)
    }
    playTone()
    emit?(["reason": "started", "sessionId": idSession])
  }

  private func playTone() {
    // Both alarm paths share the application's audio session.
    MainActor.assumeIsolated { AlarmAudioManager.shared.stop() }
    if tone == nil, let file = Bundle.main.resourceURL?.appendingPathComponent(toneName) {
      tone = try? AVAudioPlayer(contentsOf: file)
    }
    guard let tone else { return }
    try? AVAudioSession.sharedInstance().setCategory(.playback)
    try? AVAudioSession.sharedInstance().setActive(true)
    tone.numberOfLoops = -1
    tone.volume = session?["muted"] as? Bool == true ? 0 : 1
    tone.play()
  }

  func pending() throws -> String? { try session.map { try NativeAudio.json($0) } }
  func active(_ id: String) -> Bool { session?["sessionId"] as? String == id }

  func music(_ id: String, enabled: Bool) -> Bool {
    guard active(id) else { return false }
    session?["music"] = enabled
    if enabled { tone?.stop() } else { playTone() }
    return true
  }

  func mute(_ id: String, _ muted: Bool) -> Bool {
    guard active(id) else { return false }
    session?["muted"] = muted
    tone?.volume = muted ? 0 : 1
    return true
  }

  func finish() {
    guard let id = session?["sessionId"] as? String else { return }
    expiration?.cancel()
    expiration = nil
    session = nil
    tone?.stop()
    tone = nil
    emit?(["reason": "ended", "sessionId": id])
  }

  @MainActor func snooze(_ id: String, minutes: Int) async throws {
    guard active(id), let alarmId = session?["alarmId"] as? String, var alarm = alarms[alarmId],
          alarm["snoozeEnabled"] as? Bool == true else { throw AudioFailure.message("La alarma ya no está activa") }
    alarm["snoozeAt"] = Date().timeIntervalSince1970 * 1000 + Double(max(1, min(30, minutes))) * 60_000
    _ = try await update(alarm)
    if active(id) { finish() }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                              withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    guard notification.request.identifier.hasPrefix(prefix) else {
      if previousDelegate?.userNotificationCenter?(center, willPresent: notification,
          withCompletionHandler: completionHandler) == nil { completionHandler([]) }
      return
    }
    DispatchQueue.main.async { self.begin(notification); completionHandler([]) }
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                              withCompletionHandler completionHandler: @escaping () -> Void) {
    guard response.notification.request.identifier.hasPrefix(prefix) else {
      if previousDelegate?.userNotificationCenter?(center, didReceive: response,
          withCompletionHandler: completionHandler) == nil { completionHandler() }
      return
    }
    DispatchQueue.main.async {
      if response.actionIdentifier == UNNotificationDefaultActionIdentifier { self.begin(response.notification) }
      completionHandler()
    }
  }
}

@objc(AlarmModule)
final class IOSAlarmModule: RCTEventEmitter {
  private let agenda = IOSAlarmAgenda.shared
  override static func requiresMainQueueSetup() -> Bool { true }
  override var methodQueue: DispatchQueue { .main }
  override func supportedEvents() -> [String] { ["AlarmSessionChanged"] }
  override func startObserving() { agenda.emit = { [weak self] in self?.sendEvent(withName: "AlarmSessionChanged", body: $0) } }
  override func stopObserving() { agenda.emit = nil }

  private func run(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock,
                   _ operation: @escaping @MainActor () async throws -> Any?) {
    Task { @MainActor in
      do { resolve(try await operation()) }
      catch { reject("alarm", error.localizedDescription, error) }
    }
  }

  @objc func checkAllAlarmPermissions(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      let allowed = try await self.agenda.permission()
      return ["canScheduleExactAlarms": allowed, "areNotificationsEnabled": allowed]
    }
  }
  @objc func reconcileAlarms(_ encoded: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      let rows = try NativeAudio.decode(encoded) as? [AudioJSON] ?? []
      return try NativeAudio.json(await self.agenda.reconcile(rows))
    }
  }
  @objc func upsertAlarm(_ encoded: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      guard var row = try NativeAudio.decode(encoded) as? AudioJSON else { throw AudioFailure.message("Alarma inválida") }
      row.removeValue(forKey: "nextFireTime")
      if row["enabled"] as? Bool == false { row["snoozeAt"] = 0 }
      return try NativeAudio.json(await self.agenda.update(row))
    }
  }
  @objc func removeAlarm(_ id: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) { await self.agenda.remove(id); return nil }
  }
  @objc func checkPendingAlarm(_ resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    do { resolver(try agenda.pending()) } catch { rejecter("alarm", error.localizedDescription, error) }
  }
  @objc func isSessionActive(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(agenda.active(id)) }
  @objc func prepareMusic(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(agenda.active(id)) }
  @objc func confirmMusic(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(agenda.music(id, enabled: true)) }
  @objc func resumeTone(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(agenda.music(id, enabled: false)) }
  @objc func setSessionMuted(_ id: String, muted: Bool, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(agenda.mute(id, muted)) }
  @objc func acknowledgeStop(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) { resolver(nil) }
  @objc func finishSession(_ id: String, resolver: RCTPromiseResolveBlock, rejecter: RCTPromiseRejectBlock) {
    if agenda.active(id) { agenda.finish() }; resolver(nil)
  }
  @objc func snoozeSession(_ id: String, minutes: Int,
                           resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) { try await self.agenda.snooze(id, minutes: minutes); return nil }
  }

  @MainActor private func musicAlarmState(showGuide: Bool = false) -> AudioJSON {
    let store = AlarmConfigStore.shared
    var state: AudioJSON = ["enabled": store.enabled, "shuffle": store.shuffle, "ready": store.localFiles().count,
                            "showGuide": showGuide, "playing": AlarmAudioManager.shared.isPlaying]
    if let playlist = store.playlist {
      state["playlist"] = ["id": playlist.id, "name": playlist.name, "total": playlist.total]
    }
    return state
  }

  @objc func getMusicAlarm(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) { self.musicAlarmState() }
  }

  @objc func setMusicAlarmEnabled(_ enabled: Bool, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      let showGuide = try AlarmConfigStore.shared.setEnabled(enabled)
      return self.musicAlarmState(showGuide: showGuide)
    }
  }

  @objc func setMusicAlarmShuffle(_ shuffle: Bool, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      AlarmConfigStore.shared.setShuffle(shuffle)
      return self.musicAlarmState()
    }
  }

  @objc func beginMusicAlarmPlaylist(_ id: String, name: String, total: Int, resolver: @escaping RCTPromiseResolveBlock,
                                    rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) { try AlarmConfigStore.shared.beginPlaylist(id: id, name: name, total: total) }
  }

  @objc func addMusicAlarmTrack(_ generation: String, trackKey: String, source: String?,
                               resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      try await AlarmConfigStore.shared.addTrack(generation: generation, trackKey: trackKey, source: source)
    }
  }

  @objc func commitMusicAlarmPlaylist(_ generation: String, resolver: @escaping RCTPromiseResolveBlock,
                                     rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      try AlarmConfigStore.shared.commitPlaylist(generation)
      return self.musicAlarmState()
    }
  }

  @objc func cancelMusicAlarmPlaylist(_ generation: String, resolver: @escaping RCTPromiseResolveBlock,
                                     rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) { AlarmConfigStore.shared.cancelPlaylist(generation); return nil }
  }

  @objc func removeMusicAlarmPlaylist(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      try AlarmConfigStore.shared.removePlaylist()
      return self.musicAlarmState()
    }
  }

  @objc func stopMusicAlarm(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      AlarmAudioManager.shared.stop()
      return self.musicAlarmState()
    }
  }

  @objc func openMusicAlarmShortcuts(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
    run(resolver, rejecter) {
      if let automation = URL(string: "shortcuts://create-automation"), await UIApplication.shared.open(automation, options: [:]) {
        return true
      }
      guard let shortcuts = URL(string: "shortcuts://") else { return false }
      return await UIApplication.shared.open(shortcuts, options: [:])
    }
  }
}

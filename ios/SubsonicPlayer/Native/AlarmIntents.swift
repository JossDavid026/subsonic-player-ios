import AppIntents
import Foundation

@available(iOS 17.0, *)
struct PlaySubsonicAlarmIntent: AudioPlaybackIntent {
  static let title: LocalizedStringResource = "Reproducir alarma de Subsonic"
  static let description: IntentDescription? = IntentDescription("Reproduce la playlist preparada en Alarmas de Disaylix.")
  static let openAppWhenRun = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @MainActor
  func perform() async throws -> some IntentResult {
    if AlarmConfigStore.shared.enabled {
      try await AlarmAudioManager.shared.playConfiguredPlaylist()
    }
    return .result()
  }
}

@available(iOS 17.0, *)
struct StopSubsonicAlarmIntent: AppIntent {
  static let title: LocalizedStringResource = "Detener alarma de Subsonic"
  static let description: IntentDescription? = IntentDescription("Detiene la playlist de la alarma musical de Disaylix.")
  static let openAppWhenRun = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

  @MainActor
  func perform() async throws -> some IntentResult {
    AlarmAudioManager.shared.stop()
    return .result()
  }
}

@available(iOS 17.0, *)
struct SubsonicAlarmShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(intent: PlaySubsonicAlarmIntent(),
                phrases: ["Reproducir alarma de \(.applicationName)"],
                shortTitle: "Reproducir alarma de Subsonic", systemImageName: "play.fill")
    AppShortcut(intent: StopSubsonicAlarmIntent(),
                phrases: ["Detener alarma de \(.applicationName)"],
                shortTitle: "Detener alarma de Subsonic", systemImageName: "stop.fill")
  }
}

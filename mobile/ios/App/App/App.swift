import AlarmKit
import AppIntents
import Capacitor
import MealTimerPlugin
import SwiftUI

/// The second button of a cooking alarm. The locked phone has no other way from the alarm into
/// the app. It has to stay in this target, see OpenButton in MealTimerPlugin.swift.
@available(iOS 26.0, *)
struct OpenTimer: LiveActivityIntent {
    static let title: LocalizedStringResource = "Open Mealbot"
    /// Only for the alarm: not in Shortcuts, not for Siri.
    static let isDiscoverable = false
    static let supportedModes: IntentModes = .foreground(.immediate)

    @Parameter(title: "Alarm") var alarm: String

    init() {}
    init(alarm: UUID) { self.alarm = alarm.uuidString }

    func perform() async throws -> some IntentResult {
        // Gone already is no error.
        if let id = UUID(uuidString: alarm) { try? AlarmManager.shared.stop(id: id) }
        return .result()
    }
}

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    @State private var loaded = false

    init() {
        if #available(iOS 26.0, *) { OpenButton.action = { OpenTimer(alarm: $0) } }
    }

    var body: some Scene {
        WindowGroup {
            CapacitorView(onLoaded: { loaded = true })
                // The page starts below the status bar and runs to the bottom edge: the
                // site's tab bar floats above that edge itself (TAB_BAR_BOTTOM in
                // Navigation.tsx). "contentInset": "never" in capacitor.config.json keeps
                // the scroll view from adding the home indicator's inset again at the end
                // of a page. The keyboard stays the web view's to handle.
                .ignoresSafeArea(.container, edges: .bottom)
                .ignoresSafeArea(.keyboard)
                // Behind the status bar, the page's own ground instead of white or black.
                // "Ground" copies bg from frontend/public/brand/tokens.json (light and
                // dark): change the two together.
                .background(Color("Ground"))
                // The launch screen stays until the first page is there. The site comes
                // over the network, and until then the web view is an empty sheet. It leaves
                // after 10 seconds in any case: one picture that hangs keeps a page "loading"
                // although everything else on it is ready.
                .overlay {
                    if !loaded {
                        ZStack {
                            Color("Ground")
                            Image("Splash")
                        }
                        .ignoresSafeArea()
                        .task {
                            try? await Task.sleep(for: .seconds(10))
                            loaded = true
                        }
                    }
                }
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}

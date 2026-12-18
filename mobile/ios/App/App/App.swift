import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                // The page starts below the status bar and runs to the bottom edge: the
                // site's tab bar floats above that edge itself (TAB_BAR_BOTTOM in
                // Navigation.tsx). "contentInset": "never" in capacitor.config.json keeps
                // the scroll view from adding the home indicator's inset again at the end
                // of a page. The keyboard stays the web view's to handle.
                .ignoresSafeArea(.container, edges: .bottom)
                .ignoresSafeArea(.keyboard)
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}

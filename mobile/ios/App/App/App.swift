import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                // The web view stops above the home indicator: the site's tab bar sits at
                // bottom: 0 and, without viewport-fit=cover, env(safe-area-inset-bottom) is 0
                // there, so full-screen it ran under the indicator and the rounded corners.
                // The top stays full-screen; "contentInset": "always" in capacitor.config.json keeps
                // the page below the status bar. The keyboard stays the web view's to handle.
                // shortcut: the strip under the indicator is the window's plain background, not
                // the tab bar's colour; a real app would use viewport-fit=cover in the site.
                .ignoresSafeArea(.container, edges: .top)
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

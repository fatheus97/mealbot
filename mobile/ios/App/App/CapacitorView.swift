import SwiftUI
import Capacitor

public struct CapacitorView: UIViewControllerRepresentable {
    /// Called when the first page is there, be it the site or the offline screen.
    let onLoaded: () -> Void

    public final class Coordinator {
        var loading: NSKeyValueObservation?
    }

    public func makeCoordinator() -> Coordinator { Coordinator() }

    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        let vc = CAPBridgeViewController()
        vc.loadViewIfNeeded() // makes the web view and starts loading
        guard let webView = vc.webView else {
            DispatchQueue.main.async(execute: onLoaded)
            return vc
        }
        webView.backgroundColor = UIColor(named: "Ground")
        context.coordinator.loading = webView.observe(\.isLoading) { webView, _ in
            if !webView.isLoading { DispatchQueue.main.async(execute: onLoaded) }
        }
        return vc
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

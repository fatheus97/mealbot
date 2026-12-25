import ActivityKit
import AlarmKit
import AppIntents
import Capacitor
import Foundation
import SwiftUI

/// Cooking timers as iOS alarms. A notification makes no sound on a phone that is on
/// silent or in a Focus mode; an alarm rings there too, until somebody stops it.
/// AlarmKit came with iOS 26, and an older phone keeps the notifications.
/// Called from frontend/src/contexts/timerNotifications.ts.
@objc(MealTimerPlugin)
public class MealTimerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MealTimerPlugin"
    public let jsName = "MealTimer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setAlarms", returnType: CAPPluginReturnPromise)
    ]

    /// Makes the phone's alarms match `timers`: `[{ id, at, title, stop, open }]`, with `at` in
    /// milliseconds since 1970, and `stop` and `open` as the texts of the buttons. An alarm whose
    /// id is in `keep` stays as it is, it may be ringing. Every other one goes, and falls silent.
    ///
    /// Answers `{ allowed }`. False on an older iOS and when the person said no: then the
    /// phone has no alarm and the page has to find another way. Asks only when there is a
    /// timer to ring, and only once, because iOS remembers the answer.
    @objc func setAlarms(_ call: CAPPluginCall) {
        guard #available(iOS 26.0, *) else {
            call.resolve(["allowed": false])
            return
        }
        // The page is a web page, so what it sends is checked here too.
        var timers: [UUID: CookingTimer] = [:]
        for case let raw as JSObject in call.getArray("timers") ?? [] {
            guard let id = raw["id"] as? Int, let at = (raw["at"] as? NSNumber)?.doubleValue, at.isFinite,
                let title = raw["title"] as? String, (1...300).contains(title.count),
                let stop = raw["stop"] as? String, (1...40).contains(stop.count),
                let open = raw["open"] as? String, (1...40).contains(open.count)
            else {
                call.reject("A timer needs id, at, title, stop and open", "BAD_INPUT")
                return
            }
            timers[Self.uuid(id)] = CookingTimer(
                at: Date(timeIntervalSince1970: at / 1000), title: title, stop: stop, open: open)
        }
        let keep = Set((call.getArray("keep") ?? []).compactMap { ($0 as? Int).map(Self.uuid) })
        Task {
            do {
                call.resolve(["allowed": try await Self.match(timers, keep: keep)])
            } catch {
                // Better none than some: the page now hands all of them to the notifications.
                Self.clear(except: keep)
                call.reject("The alarm could not be set", "FAILED", error)
            }
        }
    }

    /// The same id gives the same alarm after a reload and after a restart of the app.
    private static func uuid(_ id: Int) -> UUID {
        UUID(uuidString: String(format: "4D65616C-0000-4000-8000-%012lX", id & 0xFFFF_FFFF)) ?? UUID()
    }
}

private struct CookingTimer {
    let at: Date
    let title: String
    let stop: String
    let open: String
}

/// The alarm's second button. The locked phone has no other way from the alarm into the app.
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

/// Tells the app, in App.swift, that this package has an intent.
@available(iOS 17.0, *)
public struct MealTimerIntents: AppIntentsPackage {}

@available(iOS 26.0, *)
extension MealTimerPlugin {
    private struct Nothing: AlarmMetadata {}

    private static func match(_ timers: [UUID: CookingTimer], keep: Set<UUID>) async throws -> Bool {
        let manager = AlarmManager.shared
        if !timers.isEmpty, manager.authorizationState == .notDetermined {
            _ = try await manager.requestAuthorization()
        }
        let allowed = manager.authorizationState == .authorized
        let there = (try? manager.alarms) ?? []
        // One that is there for the same time is left alone: this runs often.
        let same = !allowed ? [] : Set(there.filter { alarm in
            guard case .fixed(let at) = alarm.schedule, let timer = timers[alarm.id] else { return false }
            return abs(at.timeIntervalSince(timer.at)) < 0.5
        }.map(\.id))
        clear(except: keep.union(same))
        guard allowed else { return false }
        for (id, timer) in timers where !same.contains(id) {
            let alert = AlarmPresentation.Alert(
                title: LocalizedStringResource(stringLiteral: timer.title),
                stopButton: AlarmButton(
                    text: LocalizedStringResource(stringLiteral: timer.stop), textColor: .white, systemImageName: "stop.circle"),
                secondaryButton: AlarmButton(
                    text: LocalizedStringResource(stringLiteral: timer.open), textColor: .white, systemImageName: "arrow.up.forward.app"),
                secondaryButtonBehavior: .custom)
            _ = try await manager.schedule(
                id: id,
                configuration: .alarm(
                    // The question above can take longer than a short timer.
                    schedule: .fixed(max(timer.at, Date(timeIntervalSinceNow: 1))),
                    attributes: AlarmAttributes(
                        presentation: AlarmPresentation(alert: alert), metadata: Nothing(),
                        // The brand's green text on dark, frontend/public/brand/tokens.json: iOS
                        // writes the title with it on a dark strip when the app is open.
                        tintColor: Color(red: 0x8F / 255, green: 0xD3 / 255, blue: 0xA1 / 255)),
                    stopIntent: nil,
                    secondaryIntent: OpenTimer(alarm: id),
                    sound: .default))
        }
        return true
    }

    /// Every alarm of this app is a cooking timer. One that is gone already is no error.
    private static func clear(except keep: Set<UUID>) {
        let manager = AlarmManager.shared
        for alarm in (try? manager.alarms) ?? [] where !keep.contains(alarm.id) {
            if alarm.state == .alerting { try? manager.stop(id: alarm.id) } else { try? manager.cancel(id: alarm.id) }
        }
    }
}

import XCTest

/// Cooking timers as iOS alarms, on the simulator, from the page (alarm.html) over the
/// MealTimer plugin to the alert iOS shows. The simulator has no silent switch: that an
/// alarm rings there is Apple's word, and one more thing to try on a real phone.
@MainActor
final class AlarmTests: XCTestCase {
    private let ios = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    func testAnIPhoneBeforeIOS26OpensTheAppAndHasNoAlarms() throws {
        if #available(iOS 26.0, *) { throw XCTSkip("This one has alarms") }
        let app = XCUIApplication()
        app.launch()
        press(app, "Start one", "One set: {\"allowed\":false}")
        picture("alarm-none")
    }

    func testATimerRingsInFrontAndOnTheLockedPhone() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("This one has no alarms") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        press(app, "Start two, cancel one")
        let allow = ios.buttons["Allow"]
        // A simulator that has just started takes its time with the first alarm.
        let asked = allow.waitForExistence(timeout: 90)
        picture("alarm-1-question")
        XCTAssertTrue(asked, "\(app.debugDescription)\n\(ios.debugDescription)")
        allow.tap()
        says(app, "Two set, one cancelled: {\"allowed\":true}")

        let first = rings("Rajská polévka: časovač na 10 min doběhl", within: 90)
        sleep(2)
        picture("alarm-2-in-front")
        XCTAssertFalse(alert("CANCELLED, MUST NOT RING").exists)
        XCTAssertTrue(first.exists, "The page's timer ended and took the alarm with it")

        // Dismissed in the page, the phone falls silent.
        press(app, "Dismiss", "Dismissed: {\"allowed\":true}")
        XCTAssertTrue(first.waitForNonExistence(timeout: 10), ios.debugDescription)

        // As patient as above: on 2026-12-24 the recording of a failed run showed the simulator's
        // screen standing still for half a minute, and the alarm ringing once it moved again.
        for locked in [false, true] {
            // The locked phone gets a longer one. On 2026-12-24 the simulator stood still for 17 s, and
            // the lock button only came through when the alarm was due.
            press(app, locked ? "Start one for later" : "Start one", "One set: {\"allowed\":true}")
            if locked { XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton")) }
            let one = rings("Svíčková: časovač na 1 h 30 min doběhl", within: 90)
            sleep(2)
            picture(locked ? "alarm-4-locked" : "alarm-3-in-front-again")
            if !locked {
                press(app, "Dismiss", "Dismissed: {\"allowed\":true}")
                XCTAssertTrue(one.waitForNonExistence(timeout: 10), ios.debugDescription)
            }
        }
    }

    /// "Download my data". A download would vanish in the app's web view.
    func testTheShareSheetTakesAFile() {
        let app = XCUIApplication()
        app.launch()
        press(app, "Save after 4 s")
        let files = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        XCTAssertTrue(files.waitForExistence(timeout: 40), app.debugDescription)
        sleep(1)
        picture("save")
    }

    private func rings(_ title: String, within seconds: TimeInterval) -> XCUIElement {
        let found = alert(title)
        XCTAssertTrue(found.waitForExistence(timeout: seconds), ios.debugDescription)
        return found
    }

    private func press(_ app: XCUIApplication, _ button: String) {
        let found = app.webViews.buttons[button]
        XCTAssertTrue(found.waitForExistence(timeout: 60), app.debugDescription)
        found.tap()
    }

    /// The page answers every press. On 2026-12-24 a stalled iPad simulator took 4 s over a tap and
    /// the page got no click from it, so a press without an answer is repeated once.
    private func press(_ app: XCUIApplication, _ button: String, _ answer: String) {
        press(app, button)
        if !app.webViews.staticTexts[answer].waitForExistence(timeout: 20) { press(app, button) }
        says(app, answer)
    }

    private func says(_ app: XCUIApplication, _ text: String) {
        XCTAssertTrue(app.webViews.staticTexts[text].waitForExistence(timeout: 20), app.debugDescription)
    }

    /// iOS draws the alert, not the app.
    private func alert(_ title: String) -> XCUIElement {
        ios.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
    }

    private func picture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

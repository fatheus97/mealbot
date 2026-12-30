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
        // A simulator that has just started takes its time with the first alarm. On a second try
        // (ios.yml) iOS has its answer already and asks nothing. The page says so, but only until
        // its first timer ends, so whichever comes first ends the wait.
        let answered = app.webViews.staticTexts["Two set, one cancelled: {\"allowed\":true}"]
        let patience = Date(timeIntervalSinceNow: 90)
        while !allow.exists, !answered.exists, Date() < patience { usleep(300_000) }
        if allow.exists {
            picture("alarm-1-question")
            allow.tap()
        }
        says(app, "Two set, one cancelled: {\"allowed\":true}")

        let first = rings("10 min: Rajská polévka", within: 90)
        sleep(2)
        picture("alarm-2-in-front")
        XCTAssertFalse(alert("CANCELLED, MUST NOT RING").exists)
        XCTAssertTrue(first.exists, "The page's timer ended and took the alarm with it")

        // Dismissed in the page, the phone falls silent.
        press(app, "Dismiss", "Dismissed: {\"allowed\":true}")
        XCTAssertTrue(first.waitForNonExistence(timeout: 10), ios.debugDescription)

        // As patient as above: on 2026-12-24 the recording of a failed run showed the simulator's
        // screen standing still for half a minute, and the alarm ringing once it moved again.
        for (round, locked, closed) in [("3-in-front-again", false, false), ("4-locked", true, false), ("5-locked-app-closed", true, true)] {
            // The locked phone gets a longer one: the lock button silences an alarm that rings. On
            // 2026-12-24 the simulator stood still for 17 s and only then took the press.
            press(app, locked ? "Start one for later" : "Start one", "One set: {\"allowed\":true}")
            if closed { app.terminate() }
            if locked { XCUIDevice.shared.perform(NSSelectorFromString("pressLockButton")) }
            let one = rings("1 h 30 min: Svíčková", within: 90)
            sleep(2)
            picture("alarm-\(round)")
            if locked {
                // The alarm's second button: past the lock screen into the app, and it is quiet.
                ios.descendants(matching: .button).matching(NSPredicate(format: "label CONTAINS 'Otevřít'")).firstMatch.tap()
                XCTAssertTrue(app.wait(for: .runningForeground, timeout: 40), ios.debugDescription)
                XCTAssertTrue(app.webViews.buttons["Dismiss"].waitForExistence(timeout: 40), app.debugDescription)
                sleep(2) // The page is there a moment before it is drawn.
                picture("alarm-\(round)-opened")
            } else {
                press(app, "Dismiss", "Dismissed: {\"allowed\":true}")
            }
            XCTAssertTrue(one.waitForNonExistence(timeout: 10), ios.debugDescription)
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

    /// Settings, "Add meals cooked before": many at once, and once more without a second copy.
    func testMealsCookedBeforeGoToAppleHealth() {
        let app = XCUIApplication()
        app.launch()
        press(app, "Save two past meals")
        // On a second try (ios.yml) iOS has its answer already and asks nothing.
        let all = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Turn On All'")).firstMatch
        if all.waitForExistence(timeout: 40) {
            picture("health-1-question")
            all.tap()
            app.buttons["Allow"].firstMatch.tap()
            // An iPad with no iCloud account says on top that Health data stay on it.
            let later = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Not Now'")).firstMatch
            if later.waitForExistence(timeout: 8) { later.tap() }
        }
        says(app, "Past meals: {\"saved\":true}")
        press(app, "Save two past meals", "Past meals: {\"saved\":true}")
        let health = XCUIApplication(bundleIdentifier: "com.apple.Health")
        health.launch()
        sleep(8)
        picture("health-2-app")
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

    private func press(_ app: XCUIApplication, _ button: String, _ answer: String) {
        press(app, button)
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

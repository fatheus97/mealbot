import Capacitor
import Foundation
import HealthKit

/// Writes one serving of a cooked meal to Apple Health as a food entry: a
/// `.food` correlation holding energy, protein, fat and carbohydrate, named
/// by `HKMetadataKeyFoodType`. Write-only: it asks for no read access and
/// reads nothing back. Called from frontend/src/health/appleHealth.ts.
@objc(MealHealthPlugin)
public class MealHealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MealHealthPlugin"
    public let jsName = "MealHealth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveMeal", returnType: CAPPluginReturnPromise)
    ]

    private let store = HKHealthStore()

    /// The page is a web page, so its numbers are checked here too: finite,
    /// not negative, and below what one serving could hold.
    private static let nutrients: [(key: String, type: HKQuantityTypeIdentifier, unit: HKUnit, max: Double)] = [
        ("kcal", .dietaryEnergyConsumed, .kilocalorie(), 10_000),
        ("protein", .dietaryProtein, .gram(), 1_000),
        ("fat", .dietaryFatTotal, .gram(), 1_000),
        ("carbohydrate", .dietaryCarbohydrates, .gram(), 2_000)
    ]

    @objc func saveMeal(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("Apple Health is not available on this device", "UNAVAILABLE")
            return
        }
        let name = (call.getString("name") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 200 else {
            call.reject("name must be 1 to 200 characters", "BAD_INPUT")
            return
        }
        var quantities: [(HKQuantityType, HKQuantity)] = []
        for nutrient in Self.nutrients {
            guard let value = call.getDouble(nutrient.key), value.isFinite, value >= 0, value <= nutrient.max else {
                call.reject("\(nutrient.key) must be a number from 0 to \(Int(nutrient.max))", "BAD_INPUT")
                return
            }
            quantities.append((HKQuantityType(nutrient.type), HKQuantity(unit: nutrient.unit, doubleValue: value)))
        }

        // Permission is asked per quantity type: HealthKit refuses a request
        // for the food correlation type itself.
        let types = Set(quantities.map { $0.0 as HKSampleType })
        store.requestAuthorization(toShare: types, read: nil) { [weak self] _, error in
            guard let self else { return }
            if let error {
                call.reject("Apple Health access failed", "AUTH_FAILED", error)
                return
            }
            // The request succeeds even when the person says no; the status
            // of each type is the real answer.
            guard types.allSatisfy({ self.store.authorizationStatus(for: $0) == .sharingAuthorized }) else {
                call.reject("Mealbot may not write meals to Apple Health", "DENIED")
                return
            }
            let now = Date()
            let samples = quantities.map { HKQuantitySample(type: $0.0, quantity: $0.1, start: now, end: now) }
            let food = HKCorrelation(
                type: HKCorrelationType(.food),
                start: now,
                end: now,
                objects: Set(samples),
                metadata: [HKMetadataKeyFoodType: name])
            self.store.save(food) { saved, error in
                if let error {
                    call.reject("Saving to Apple Health failed", "SAVE_FAILED", error)
                    return
                }
                call.resolve(["saved": saved])
            }
        }
    }
}

import Capacitor
import Foundation
import HealthKit

/// Writes one serving of each cooked meal to Apple Health as a food entry: a
/// `.food` correlation holding energy, protein, fat and carbohydrate, named
/// by `HKMetadataKeyFoodType`. Takes the entry back when the meal is no longer
/// cooked. Write-only: it asks for no read access and reads nothing back.
/// Called from frontend/src/health/appleHealth.ts.
@objc(MealHealthPlugin)
public class MealHealthPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MealHealthPlugin"
    public let jsName = "MealHealth"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "saveMeal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveMeals", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "removeMeal", returnType: CAPPluginReturnPromise)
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

    /// A meal just cooked.
    @objc func saveMeal(_ call: CAPPluginCall) {
        save([call.jsObjectRepresentation], call)
    }

    /// Many at once, for the ones cooked before (Settings): all of them are written or none.
    /// What they replace goes first, so after a failure the import has to run again.
    @objc func saveMeals(_ call: CAPPluginCall) {
        guard let meals = call.getArray("meals", JSObject.self), !meals.isEmpty, meals.count <= 1_000 else {
            call.reject("meals must be a list of 1 to 1000", "BAD_INPUT")
            return
        }
        save(meals, call)
    }

    private struct BadInput: Error {
        let message: String
    }

    /// `at`, the time it was eaten in milliseconds, may be left out: now. Never in the future.
    private static func food(_ meal: JSObject) throws -> (id: String, food: HKCorrelation) {
        let name = (meal["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, name.count <= 200 else {
            throw BadInput(message: "name must be 1 to 200 characters")
        }
        guard let id = meal["id"] as? String, !id.isEmpty else {
            throw BadInput(message: "id is missing")
        }
        var at = Date()
        if let given = meal["at"] {
            guard let ms = (given as? NSNumber)?.doubleValue, ms.isFinite, ms > 0 else {
                throw BadInput(message: "at must be a time in milliseconds")
            }
            at = min(at, Date(timeIntervalSince1970: ms / 1_000))
        }
        // The id goes on each quantity too, so that remove() finds every part.
        let samples = try nutrients.map { nutrient -> HKSample in
            guard let value = (meal[nutrient.key] as? NSNumber)?.doubleValue,
                value.isFinite, value >= 0, value <= nutrient.max
            else {
                throw BadInput(message: "\(nutrient.key) must be a number from 0 to \(Int(nutrient.max))")
            }
            return HKQuantitySample(
                type: HKQuantityType(nutrient.type), quantity: HKQuantity(unit: nutrient.unit, doubleValue: value),
                start: at, end: at, metadata: [HKMetadataKeyExternalUUID: id])
        }
        let food = HKCorrelation(
            type: HKCorrelationType(.food),
            start: at,
            end: at,
            objects: Set(samples),
            metadata: [HKMetadataKeyFoodType: name, HKMetadataKeyExternalUUID: id])
        return (id, food)
    }

    private func save(_ meals: [JSObject], _ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.reject("Apple Health is not available on this device", "UNAVAILABLE")
            return
        }
        let foods: [(id: String, food: HKCorrelation)]
        do {
            foods = try meals.map(Self.food)
        } catch {
            call.reject((error as? BadInput)?.message ?? "bad input", "BAD_INPUT")
            return
        }

        // Permission is asked per quantity type: HealthKit refuses a request
        // for the food correlation type itself.
        let types = Set(Self.nutrients.map { HKQuantityType($0.type) as HKSampleType })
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
            // What the app wrote for the same meals before goes first.
            self.remove(foods.map(\.id)) { _ in
                self.store.save(foods.map(\.food)) { saved, error in
                    if let error {
                        call.reject("Saving to Apple Health failed", "SAVE_FAILED", error)
                        return
                    }
                    call.resolve(["saved": saved])
                }
            }
        }
    }

    /// Resolves also when there is nothing to remove.
    @objc func removeMeal(_ call: CAPPluginCall) {
        guard HKHealthStore.isHealthDataAvailable() else {
            call.resolve()
            return
        }
        guard let id = call.getString("id"), !id.isEmpty else {
            call.reject("id is missing", "BAD_INPUT")
            return
        }
        remove([id]) { error in
            if let error {
                call.reject("Removing from Apple Health failed", "REMOVE_FAILED", error)
            } else {
                call.resolve()
            }
        }
    }

    /// Deletes the meals' food entries and their quantities, type by type, and reports
    /// the first error after it has tried them all. HealthKit lets an app delete only
    /// what it saved itself.
    private func remove(_ ids: [String], then done: @escaping (Error?) -> Void) {
        let mine = HKQuery.predicateForObjects(withMetadataKey: HKMetadataKeyExternalUUID, allowedValues: ids)
        let types: [HKObjectType] = [HKCorrelationType(.food)] + Self.nutrients.map { HKQuantityType($0.type) }
        func next(_ index: Int, _ failed: Error?) {
            guard index < types.count else {
                done(failed)
                return
            }
            store.deleteObjects(of: types[index], predicate: mine) { _, _, error in
                next(index + 1, failed ?? error)
            }
        }
        next(0, nil)
    }
}

import Capacitor
import Foundation
import StoreKit
import UIKit

/// The subscription, sold by the App Store. The contract with the page, and why
/// each rule is there, is in docs/mobile-apps.md, "The MealbotStore plugin"; the
/// web half is frontend/src/appstore/mealbotStore.ts. Change them together.
///
/// The plugin decides nothing. It passes on what Apple signed, also when the phone
/// could not verify it: our server checks the signature and asks Apple itself.
@objc(MealbotStorePlugin)
public class MealbotStorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "MealbotStorePlugin"
    public let jsName = "MealbotStore"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProducts", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "purchase", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "currentTransactions", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restore", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finish", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "manageSubscriptions", returnType: CAPPluginReturnPromise)
    ]

    private var updates: Task<Void, Never>?

    /// Apple wants this listener from the launch on: a renewal, an approved Ask to
    /// Buy or a purchase on another device comes only here.
    public override func load() {
        updates = Task { [weak self] in
            for await _ in StoreKit.Transaction.updates {
                self?.notifyListeners("transactionsChanged", data: [:])
            }
        }
    }

    deinit {
        updates?.cancel()
    }

    @objc func getProducts(_ call: CAPPluginCall) {
        guard let ids = call.getArray("ids", String.self) else {
            call.reject("ids must be a list of strings", "BAD_INPUT")
            return
        }
        guard AppStore.canMakePayments else {
            call.resolve(["products": JSArray()])
            return
        }
        Task {
            do {
                let products: JSArray = try await Product.products(for: ids).compactMap(Self.describe)
                call.resolve(["products": products])
            } catch {
                call.reject("The App Store did not answer", "FAILED", error)
            }
        }
    }

    @objc func purchase(_ call: CAPPluginCall) {
        guard let productId = call.getString("productId"), !productId.isEmpty else {
            call.reject("productId is missing", "BAD_INPUT")
            return
        }
        // Without it the server could not tell whose purchase it is.
        guard let token = UUID(uuidString: call.getString("appAccountToken") ?? "") else {
            call.reject("appAccountToken must be a UUID", "BAD_INPUT")
            return
        }
        Task { @MainActor in
            do {
                guard let product = try await Product.products(for: [productId]).first else {
                    call.reject("The App Store does not know this product", "NOT_FOUND")
                    return
                }
                let options: Set<Product.PurchaseOption> = [.appAccountToken(token)]
                let result: Product.PurchaseResult
                if #available(iOS 17.0, *) {
                    guard let scene = self.scene else {
                        call.reject("No window to show the purchase in", "FAILED")
                        return
                    }
                    result = try await product.purchase(confirmIn: scene, options: options)
                } else {
                    result = try await product.purchase(options: options)
                }
                switch result {
                case .success(let transaction):
                    // Not finished here: that is for the page, once the server has it.
                    call.resolve(["status": "purchased", "transaction": Self.describe(transaction)])
                case .userCancelled:
                    call.resolve(["status": "cancelled"])
                case .pending:
                    call.resolve(["status": "pending"])
                @unknown default:
                    call.reject("Unknown purchase result", "FAILED")
                }
            } catch StoreKitError.userCancelled {
                call.resolve(["status": "cancelled"])
            } catch {
                call.reject("The purchase failed", "FAILED", error)
            }
        }
    }

    @objc func currentTransactions(_ call: CAPPluginCall) {
        Task {
            call.resolve(["transactions": await Self.transactions()])
        }
    }

    @objc func restore(_ call: CAPPluginCall) {
        Task {
            do {
                try await AppStore.sync()
                call.resolve(["transactions": await Self.transactions()])
            } catch StoreKitError.userCancelled {
                call.reject("Sign-in was dismissed", "CANCELLED")
            } catch {
                call.reject("The App Store did not answer", "FAILED", error)
            }
        }
    }

    @objc func finish(_ call: CAPPluginCall) {
        guard let id = call.getString("transactionId") else {
            call.reject("transactionId is missing", "BAD_INPUT")
            return
        }
        Task {
            for await result in StoreKit.Transaction.unfinished {
                let transaction = result.unsafePayloadValue
                if String(transaction.id) == id {
                    await transaction.finish()
                }
            }
            call.resolve()
        }
    }

    @objc func manageSubscriptions(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let scene = self.scene else {
                call.reject("No window to show the subscriptions in", "FAILED")
                return
            }
            do {
                try await AppStore.showManageSubscriptions(in: scene)
                call.resolve()
            } catch {
                call.reject("Apple's subscription page did not open", "FAILED", error)
            }
        }
    }

    @MainActor private var scene: UIWindowScene? {
        bridge?.viewController?.view.window?.windowScene
    }

    /// What this Apple account has now and what nobody finished yet, each once.
    private static func transactions() async -> JSArray {
        var found: [UInt64: JSObject] = [:]
        for await result in StoreKit.Transaction.currentEntitlements {
            found[result.unsafePayloadValue.id] = describe(result)
        }
        for await result in StoreKit.Transaction.unfinished {
            found[result.unsafePayloadValue.id] = describe(result)
        }
        return Array(found.values)
    }

    private static func describe(_ result: VerificationResult<StoreKit.Transaction>) -> JSObject {
        // The id as text: a UInt64 does not fit a JavaScript number.
        ["id": String(result.unsafePayloadValue.id), "proof": result.jwsRepresentation]
    }

    private static func describe(_ product: Product) -> JSObject? {
        guard let period = product.subscription?.subscriptionPeriod else { return nil }
        let unit: String
        switch period.unit {
        case .day: unit = "day"
        case .week: unit = "week"
        case .month: unit = "month"
        case .year: unit = "year"
        @unknown default: return nil
        }
        let length: JSObject = ["unit": unit, "value": period.value]
        return ["id": product.id, "price": product.displayPrice, "period": length]
    }
}

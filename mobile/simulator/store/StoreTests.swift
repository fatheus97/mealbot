import StoreKit
import StoreKitTest
import WebKit
import XCTest

/// Buys in Xcode's test App Store, through the real app: the calls go from its web
/// page over Capacitor to the MealbotStore plugin, as the site makes them. What each
/// method has to answer is in docs/mobile-apps.md, "The MealbotStore plugin".
@MainActor
final class StoreTests: XCTestCase {
    private let token = "00000000-0000-4000-8000-00000000000a"
    private var session: SKTestSession!
    private var page: WKWebView!

    override func setUp() async throws {
        continueAfterFailure = false
        let file = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "Store", withExtension: "storekit"))
        session = try SKTestSession(contentsOf: file)
        session.resetToDefaultState()
        session.disableDialogs = true
        session.clearTransactions()
        for _ in 0..<60 {
            page = Self.webView()
            let ready = try? await page?.evaluateJavaScript("'nativePromise' in (window.Capacitor ?? {})") as? Bool
            if ready == true { return }
            try await Task.sleep(for: .seconds(1))
        }
        XCTFail("The page has no Capacitor")
    }

    func testPricesAndLengths() async throws {
        let answer = try await call("getProducts", ["ids": ["m", "y", "unknown"]])
        let products = try XCTUnwrap(answer["products"] as? [[String: Any]], "\(answer)")
        let found = Dictionary(uniqueKeysWithValues: products.map { ($0["id"] as! String, $0) })
        XCTAssertEqual(Set(found.keys), ["m", "y"])
        XCTAssertEqual(found["m"]?["price"] as? String, "$4.99")
        XCTAssertEqual(found["m"]?["period"] as? NSDictionary, ["unit": "month", "value": 1])
        XCTAssertEqual(found["y"]?["period"] as? NSDictionary, ["unit": "year", "value": 1])
    }

    func testAPurchaseStaysUnfinishedUntilThePageSaysSo() async throws {
        let bought = try await call("purchase", ["productId": "m", "appAccountToken": token])
        XCTAssertEqual(bought["status"] as? String, "purchased", "\(bought)")
        let transaction = try XCTUnwrap(bought["transaction"] as? [String: String])
        let id = try XCTUnwrap(transaction["id"])
        let signed = try payload(XCTUnwrap(transaction["proof"]))
        XCTAssertEqual((signed["appAccountToken"] as? String)?.lowercased(), token)
        XCTAssertEqual(signed["productId"] as? String, "m")

        // Owned and unfinished at once, and still one transaction.
        var ids = try await currentIds()
        XCTAssertEqual(ids, [id])
        var unfinished = await unfinishedIds()
        XCTAssertEqual(unfinished, [id])

        _ = try await call("finish", ["transactionId": "1234567"])
        unfinished = await unfinishedIds()
        XCTAssertEqual(unfinished, [id], "finished somebody else's")
        _ = try await call("finish", ["transactionId": id])
        unfinished = await unfinishedIds()
        XCTAssertEqual(unfinished, [])
        ids = try await currentIds()
        XCTAssertEqual(ids, [id], "the subscription runs on")
    }

    func testAskToBuyComesLaterWithTheEvent() async throws {
        try await page.evaluateJavaScript("""
            window.changes = 0;
            Capacitor.nativeCallback("MealbotStore", "addListener", { eventName: "transactionsChanged" }, () => window.changes++);
            0
            """)
        session.askToBuyEnabled = true
        let asked = try await call("purchase", ["productId": "y", "appAccountToken": token])
        XCTAssertEqual(asked["status"] as? String, "pending", "\(asked)")
        var ids = try await currentIds()
        XCTAssertEqual(ids, [])

        let waiting = try XCTUnwrap(session.allTransactions().first { $0.pendingAskToBuyConfirmation })
        try session.approveAskToBuyTransaction(identifier: waiting.identifier)
        for _ in 0..<20 {
            if try await page.evaluateJavaScript("window.changes") as? Int ?? 0 > 0 { break }
            try await Task.sleep(for: .seconds(1))
        }
        let changes = try await page.evaluateJavaScript("window.changes") as? Int
        XCTAssertGreaterThan(changes ?? 0, 0)
        ids = try await currentIds()
        XCTAssertEqual(ids.count, 1)
    }

    func testWhatCannotBeBought() async throws {
        let noOwner = try await call("purchase", ["productId": "m", "appAccountToken": "nobody"])
        XCTAssertEqual(noOwner["code"] as? String, "BAD_INPUT")
        let unknown = try await call("purchase", ["productId": "unknown", "appAccountToken": token])
        XCTAssertEqual(unknown["code"] as? String, "NOT_FOUND")
        if #available(iOS 17.0, *) {
            try await session.setSimulatedError(.generic(.userCancelled), forAPI: .purchase)
            let cancelled = try await call("purchase", ["productId": "m", "appAccountToken": token])
            XCTAssertEqual(cancelled["status"] as? String, "cancelled", "\(cancelled)")
            try await session.setSimulatedError(.generic(.notAvailableInStorefront), forAPI: .purchase)
            let refused = try await call("purchase", ["productId": "m", "appAccountToken": token])
            XCTAssertEqual(refused["code"] as? String, "FAILED", "\(refused)")
        }
        let ids = try await currentIds()
        XCTAssertEqual(ids, [])
    }

    /// What the page gets: the answer, or the error with its code.
    private func call(_ method: String, _ options: [String: Any] = [:]) async throws -> [String: Any] {
        let answer = try await page.callAsyncJavaScript(
            """
            try { return (await Capacitor.nativePromise("MealbotStore", method, options)) ?? {}; }
            catch (e) { return { code: e.code, message: e.message }; }
            """,
            arguments: ["method": method, "options": options], contentWorld: .page)
        return try XCTUnwrap(answer as? [String: Any])
    }

    private func currentIds() async throws -> [String] {
        let answer = try await call("currentTransactions")
        return try XCTUnwrap(answer["transactions"] as? [[String: String]]).compactMap { $0["id"] }
    }

    private func unfinishedIds() async -> [String] {
        var ids: [String] = []
        for await result in StoreKit.Transaction.unfinished { ids.append(String(result.unsafePayloadValue.id)) }
        return ids
    }

    private func payload(_ jws: String) throws -> [String: Any] {
        var part = jws.split(separator: ".")[1].replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        part += String(repeating: "=", count: (4 - part.count % 4) % 4)
        let data = try XCTUnwrap(Data(base64Encoded: part))
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private static func webView() -> WKWebView? {
        func find(_ view: UIView) -> WKWebView? {
            (view as? WKWebView) ?? view.subviews.lazy.compactMap(find).first
        }
        return UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap(\.windows).lazy.compactMap(find).first
    }
}

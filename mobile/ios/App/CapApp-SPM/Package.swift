// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "symlinks/capacitor-ios"),
        .package(name: "CapacitorLocalNotifications", path: "../../../node_modules/@capacitor/local-notifications"),
        .package(name: "MealbotMealHealth", path: "../../../meal-health"),
        .package(name: "MealbotMealStore", path: "../../../meal-store"),
        .package(name: "MealbotMealTimer", path: "../../../meal-timer")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios"),
                .product(name: "CapacitorLocalNotifications", package: "CapacitorLocalNotifications"),
                .product(name: "MealbotMealHealth", package: "MealbotMealHealth"),
                .product(name: "MealbotMealStore", package: "MealbotMealStore"),
                .product(name: "MealbotMealTimer", package: "MealbotMealTimer")
            ]
        )
    ]
)

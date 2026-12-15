// swift-tools-version: 5.9
import PackageDescription

// Shape from `npx @capacitor/create-plugin` (Capacitor 9). The capacitor-ios
// path is the symlink `cap sync ios` makes, the same one the app's
// CapApp-SPM package uses, so both resolve to one package.
let package = Package(
    name: "MealbotMealHealth",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "MealbotMealHealth",
            targets: ["MealHealthPlugin"])
    ],
    dependencies: [
        .package(name: "capacitor-ios", path: "../ios/App/CapApp-SPM/symlinks/capacitor-ios")
    ],
    targets: [
        .target(
            name: "MealHealthPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-ios")
            ],
            path: "ios/Sources/MealHealthPlugin")
    ]
)

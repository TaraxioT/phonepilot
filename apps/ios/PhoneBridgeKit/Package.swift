// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "PhoneBridgeKit",
    platforms: [.iOS(.v18), .macOS(.v15)],
    products: [.library(name: "PhoneBridgeKit", targets: ["PhoneBridgeKit"])],
    targets: [
        .target(name: "PhoneBridgeKit"),
        .testTarget(name: "PhoneBridgeKitTests", dependencies: ["PhoneBridgeKit"]),
    ]
)

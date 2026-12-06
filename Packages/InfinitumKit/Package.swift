// swift-tools-version: 5.9
// InfinitumKit: the shared shell every Infinitum Apple app runs on.
// Cumulus ID sign-in (OAuth 2.0 code + PKCE S256), the product web view, and Amplitude
// (page views and sessions only) for commercial products.
import PackageDescription

let package = Package(
    name: "InfinitumKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "InfinitumKit", targets: ["InfinitumKit"]),
    ],
    dependencies: [
        // Official SDK, pinned (standing rule: Amplitude-Swift 1.20.0).
        .package(url: "https://github.com/amplitude/Amplitude-Swift.git", exact: "1.20.0"),
        // inf512-v1 at-rest crypto, vendored from InfinitumCorp/infinitum-crypto (see
        // third_party/UPSTREAM.md). Local package so the frozen sources never drift.
        .package(path: "../Inf5"),
    ],
    targets: [
        .target(
            name: "InfinitumKit",
            dependencies: [
                .product(name: "AmplitudeSwift", package: "Amplitude-Swift"),
                // inf512-v1 (512-bit key material) reference, vendored byte-identical.
                .product(name: "Inf5", package: "Inf5"),
            ]
        ),
        .testTarget(name: "InfinitumKitTests", dependencies: ["InfinitumKit"]),
    ]
)

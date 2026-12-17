// swift-tools-version: 6.2
import PackageDescription

// The Rust core comes in as an XCFramework of a static library. Build it first with ../scripts/build-xcframework.sh
// (../scripts/build-mac-app.sh does that for you); it lands in build/, the Swift bindings UniFFI generates for it in
// Sources/TressoKit/Generated.
let package = Package(
    name: "TressoNative",
    defaultLocalization: "en",
    platforms: [.macOS(.v26)],
    products: [
        .executable(name: "TressoMac", targets: ["TressoMac"]),
        .library(name: "TressoKit", targets: ["TressoKit"]),
    ],
    targets: [
        // tresso-ffi: the static library and its C header, as UniFFI describes it.
        .binaryTarget(name: "TressoFFI", path: "build/TressoFFI.xcframework"),
        // The generated Swift interface of the core, and what the core asks of the platform (the keychain). No UI.
        .target(
            name: "TressoKit",
            dependencies: ["TressoFFI"],
            linkerSettings: [
                // rustls-platform-verifier checks certificates with the system's trust store.
                .linkedFramework("Security"),
                .linkedFramework("CoreFoundation"),
            ]
        ),
        .executableTarget(
            name: "TressoMac",
            dependencies: ["TressoKit"],
            swiftSettings: [.defaultIsolation(MainActor.self)]
        ),
    ]
)

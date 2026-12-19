// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "CodeAssistant",
    platforms: [
        .macOS(.v14),
    ],
    products: [
        .library(
            name: "CodeAssistantCore",
            targets: ["CodeAssistantCore"]
        ),
        .executable(
            name: "CodeAssistantApp",
            targets: ["CodeAssistantApp"]
        ),
    ],
    targets: [
        .target(
            name: "CodeAssistantCore",
            path: "Sources/CodeAssistantCore"
        ),
        .executableTarget(
            name: "CodeAssistantApp",
            dependencies: ["CodeAssistantCore"],
            path: "Sources/CodeAssistantApp"
        ),
        .testTarget(
            name: "CodeAssistantCoreTests",
            dependencies: ["CodeAssistantCore"],
            path: "Tests/CodeAssistantCoreTests"
        ),
    ]
)

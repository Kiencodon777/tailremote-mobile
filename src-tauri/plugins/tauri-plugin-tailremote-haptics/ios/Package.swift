// swift-tools-version:5.3
import PackageDescription

let package = Package(
  name: "tauri-plugin-tailremote-haptics",
  platforms: [
    .macOS(.v10_13),
    .iOS(.v13),
  ],
  products: [
    .library(
      name: "tauri-plugin-tailremote-haptics",
      type: .static,
      targets: ["tauri-plugin-tailremote-haptics"])
  ],
  dependencies: [
    .package(name: "Tauri", path: "../.tauri/tauri-api")
  ],
  targets: [
    .target(
      name: "tauri-plugin-tailremote-haptics",
      dependencies: [
        .byName(name: "Tauri")
      ],
      path: "Sources")
  ]
)

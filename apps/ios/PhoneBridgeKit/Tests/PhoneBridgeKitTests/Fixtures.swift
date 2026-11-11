import Foundation

/// Golden vectors live in the repo's `contracts/fixtures`; tests read them in place so they never drift.
enum Fixtures {
    static let dir: URL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent()  // PhoneBridgeKitTests
        .deletingLastPathComponent()  // Tests
        .deletingLastPathComponent()  // PhoneBridgeKit
        .deletingLastPathComponent()  // ios
        .deletingLastPathComponent()  // apps
        .deletingLastPathComponent()  // repo root
        .appendingPathComponent("contracts/fixtures")

    static func url(_ name: String) -> URL { dir.appendingPathComponent(name) }

    static func names(prefix: String, invalid: Bool = false) throws -> [String] {
        let d = invalid ? dir.appendingPathComponent("invalid") : dir
        return try FileManager.default.contentsOfDirectory(atPath: d.path)
            .filter { $0.hasPrefix(prefix + ".") && $0.hasSuffix(".json") }
            .sorted()
            .map { invalid ? "invalid/\($0)" : $0 }
    }

    static func data(_ name: String) throws -> Data { try Data(contentsOf: url(name)) }
}

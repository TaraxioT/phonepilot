import XCTest
@testable import PhoneBridgeKit

final class BroadcastStatsTests: XCTestCase {
    func testWriterTracksFramesPeakAndState() throws {
        let defaults = UserDefaults(suiteName: "stats.\(UUID().uuidString)")!
        let w = BroadcastStatsWriter(defaults: defaults, probe: { 30_000_000 }, logURL: nil)
        w.started()
        w.state(.connected)
        w.frameServed(.init(encodeMs: 40, ocrMs: 120, bytes: 90_000))
        w.sample()
        let s = try XCTUnwrap(BroadcastStats.load(from: defaults))
        XCTAssertTrue(s.connected)
        XCTAssertEqual(s.framesServed, 1)
        XCTAssertEqual(s.lastOcrMs, 120)
        XCTAssertEqual(s.peakFootprintMB, 30_000_000 / 1_048_576, accuracy: 0.01)
        w.state(.stopped)
        XCTAssertEqual(BroadcastStats.load(from: defaults)?.state, "stopped")
    }

    func testMetricsLogWritesCsvRows() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("m-\(UUID().uuidString).csv")
        let w = BroadcastStatsWriter(defaults: UserDefaults(suiteName: "stats.\(UUID().uuidString)")!, probe: { 1_048_576 },
                                     available: { 2 * 1_048_576 }, logURL: url)
        XCTAssertNil(w.logError)
        w.started()
        w.frameServed(.init(encodeMs: 1, ocrMs: 2, bytes: 3, encodeMB: 4, ocrMB: 5))
        w.flush()
        let lines = try String(contentsOf: url, encoding: .utf8).split(separator: "\n")
        XCTAssertEqual(String(lines.first!), BroadcastStatsWriter.csvHeader)
        XCTAssertTrue(lines.contains { $0.contains(",frame,1.0,2.0,1.0,2.0,3,4.0,5.0,") }, "\(lines)")
    }

    func testUnwritableLogIsReportedNotFatal() {
        let w = BroadcastStatsWriter(defaults: UserDefaults(suiteName: "stats.\(UUID().uuidString)")!,
                                     logURL: URL(fileURLWithPath: "/dev/null/nope/m.csv"))
        XCTAssertNotNil(w.logError)
        w.started()
    }

    func testMemoryProbeReadsFootprint() {
        XCTAssertGreaterThan(MemoryProbe.footprintBytes(), 1_000_000)
    }
}

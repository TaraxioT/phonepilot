import CoreGraphics
import XCTest
@testable import PhoneBridgeKit

final class FrameServerTests: XCTestCase {
    func testNotBroadcastingWhenNoBuffer() async {
        let server = FrameServer(store: FrameStore(), ocr: nil)
        let out = await server.respond(to: FrameRequest(id: "r1", settleMs: 0))
        XCTAssertEqual(out, .frameError(FrameError(id: "r1", err: .notBroadcasting)))
    }

    func testRespondsWithScaledFrame() async throws {
        let store = FrameStore<ScreenBuffer>()
        store.put(ScreenBuffer(TestImages.buffer(w: 1179, h: 2556)))
        let server = FrameServer(store: store, ocr: { _ in [OcrBox(text: "Send", x: 0.1, y: 0.2, w: 0.1, h: 0.05, conf: 0.9)] },
                                 now: { Date(timeIntervalSince1970: 1_762_880_000) })
        let out = await server.respond(to: FrameRequest(id: "r2", settleMs: 0))
        guard case .frame(let f) = out else { return XCTFail("\(out)") }
        XCTAssertEqual(f.id, "r2")
        XCTAssertEqual(f.h, 1024)
        XCTAssertEqual(f.ts, 1_762_880_000_000)
        XCTAssertEqual(f.ocr.first?.text, "Send")
        XCTAssertTrue(f.pointer == .none, "pointer only when findPointer was requested")
        XCTAssertFalse(f.jpegB64.isEmpty)
        XCTAssertNotNil(Data(base64Encoded: f.jpegB64))
    }

    func testSkipsOcrWhenNotRequested() async throws {
        let store = FrameStore<ScreenBuffer>()
        store.put(ScreenBuffer(TestImages.buffer(w: 100, h: 200)))
        let server = FrameServer(store: store, ocr: { _ in XCTFail("ocr ran"); return [] })
        let out = await server.respond(to: FrameRequest(id: "r3", ocr: false, settleMs: 0))
        guard case .frame(let f) = out else { return XCTFail("\(out)") }
        XCTAssertEqual(f.ocr, [])
    }

    func testClipboardIsRefusedOnIos() async {
        let server = FrameServer(store: FrameStore(), ocr: nil)
        let out = await server.handle(.clipboardSet(ClipboardSet(id: "c1", text: "x")))
        XCTAssertEqual(out, .ack(PhoneAck(id: "c1", ok: false)))
    }
}

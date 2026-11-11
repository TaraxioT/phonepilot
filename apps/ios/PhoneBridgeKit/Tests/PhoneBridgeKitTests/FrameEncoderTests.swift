import CoreGraphics
import ImageIO
import XCTest
@testable import PhoneBridgeKit

final class FrameEncoderTests: XCTestCase {
    let encoder = FrameEncoder()

    private func jpegSize(_ data: Data) -> (Int, Int) {
        let src = CGImageSourceCreateWithData(data as CFData, nil)!
        let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
        return (props[kCGImagePropertyPixelWidth] as! Int, props[kCGImagePropertyPixelHeight] as! Int)
    }

    func testEncoderRespectsMaxSide() throws {
        let (data, w, h) = try encoder.encode(TestImages.buffer(w: 1179, h: 2556), maxSide: 1024, quality: 0.7)
        XCTAssertEqual(h, 1024)
        XCTAssertEqual(w, 472)
        XCTAssertEqual(jpegSize(data).0, w)
        XCTAssertEqual(jpegSize(data).1, h)
        XCTAssertEqual(Array(data.prefix(2)), [0xFF, 0xD8])
    }

    func testEncoderNeverUpscales() throws {
        let (_, w, h) = try encoder.encode(TestImages.buffer(w: 300, h: 600), maxSide: 1024, quality: 0.7)
        XCTAssertEqual(w, 300)
        XCTAssertEqual(h, 600)
    }

    func testEncoderShrinksQualityToFit() throws {
        let buf = TestImages.buffer(w: 1024, h: 1024, noise: true)
        let image = try encoder.scaled(buf, maxSide: 1024)
        XCTAssertGreaterThan(try encoder.jpegOnce(image, quality: 0.95).count, FrameEncoder.maxBytes, "test image must start too big")
        let (data, _, _) = try encoder.encode(buf, maxSide: 1024, quality: 0.95)
        XCTAssertLessThanOrEqual(data.count, FrameEncoder.maxBytes)
    }

    func testEncoderThrowsTooLarge() {
        let buf = TestImages.buffer(w: 512, h: 512, noise: true)
        XCTAssertThrowsError(try encoder.encode(buf, maxSide: 512, quality: 0.7, maxBytes: 1000)) {
            XCTAssertEqual($0 as? FrameEncoder.EncodeError, .tooLarge)
        }
    }

    func testOrientationRotatesLandscape() throws {
        let (_, w, h) = try encoder.encode(TestImages.buffer(w: 400, h: 800), maxSide: 1024, quality: 0.7, orientation: .left)
        XCTAssertEqual(w, 800)
        XCTAssertEqual(h, 400)
    }
}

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

import CoreImage

final class FrameEncoderOrientationTests: XCTestCase {
    /// 40×80 black buffer with a red 10×10 block in the top-left corner of the stored pixels.
    private func marked() -> CVPixelBuffer {
        let buf = TestImages.buffer(w: 40, h: 80)
        CVPixelBufferLockBaseAddress(buf, [])
        let base = CVPixelBufferGetBaseAddress(buf)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(buf)
        for y in 0..<80 { for x in 0..<40 {
            let p = base + y * stride + x * 4
            let red = x < 10 && y < 10
            p[0] = 0; p[1] = 0; p[2] = red ? 255 : 0; p[3] = 255
        } }
        CVPixelBufferUnlockBaseAddress(buf, [])
        return buf
    }

    /// Which quadrant (0 TL, 1 TR, 2 BL, 3 BR) holds the red block, in top-left image coordinates.
    private func redQuadrant(_ img: CGImage) -> Int {
        let w = img.width, h = img.height
        var px = [UInt8](repeating: 0, count: w * h * 4)
        let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: w, height: h))
        var sx = 0, sy = 0, n = 0
        for y in 0..<h { for x in 0..<w where px[(y * w + x) * 4] > 128 && px[(y * w + x) * 4 + 2] < 100 { sx += x; sy += y; n += 1 } }
        precondition(n > 0)
        return (sy / n < h / 2 ? 0 : 2) + (sx / n < w / 2 ? 0 : 1)
    }

    func testOrientationMatchesCoreImage() throws {
        let encoder = FrameEncoder()
        let ci = CIContext()
        for o: CGImagePropertyOrientation in [.up, .down, .left, .right, .upMirrored, .leftMirrored] {
            let ref = CIImage(cvPixelBuffer: marked()).oriented(o)
            let refImg = ci.createCGImage(ref, from: ref.extent)!
            let got = try encoder.scaled(marked(), maxSide: 1024, orientation: o)
            XCTAssertEqual(got.width, refImg.width, "\(o)")
            XCTAssertEqual(redQuadrant(got), redQuadrant(refImg), "orientation \(o.rawValue)")
        }
    }
}

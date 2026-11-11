import CoreGraphics
import CoreText
import XCTest
@testable import PhoneBridgeKit

final class OcrRunnerTests: XCTestCase {
    /// White 600×1200 image with `text` drawn so its glyph box's top-left sits at (left, top) in top-left pixels.
    private func render(_ text: String, left: CGFloat, top: CGFloat, size: CGFloat = 56) -> (CGImage, CGRect) {
        let w = 600, h = 1200
        let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        let font = CTFontCreateWithName("Helvetica" as CFString, size, nil)
        let attr = NSAttributedString(string: text, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): font,
            NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(gray: 0, alpha: 1),
        ])
        let line = CTLineCreateWithAttributedString(attr)
        let glyphs = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
        // CG origin is bottom-left: baseline y so that the glyph top is `top` pixels from the image top.
        let baseline = CGFloat(h) - top - glyphs.maxY
        ctx.textPosition = CGPoint(x: left - glyphs.minX, y: baseline)
        CTLineDraw(line, ctx)
        let expected = CGRect(x: left / CGFloat(w), y: top / CGFloat(h), width: glyphs.width / CGFloat(w), height: glyphs.height / CGFloat(h))
        return (ctx.makeImage()!, expected)
    }

    func testFindsSendWithTopLeftBox() throws {
        let (image, expected) = render("Send", left: 120, top: 260)
        let boxes = try OcrRunner.run(image)
        let send = try XCTUnwrap(boxes.first { $0.text.contains("Send") }, "\(boxes)")
        XCTAssertEqual(send.y, expected.minY, accuracy: 0.02)
        XCTAssertEqual(send.x, expected.minX, accuracy: 0.03)
        XCTAssertEqual(send.y + send.h, expected.maxY, accuracy: 0.02)
        XCTAssertGreaterThan(send.conf, 0.3)
    }

    func testBoxesStayNormalized() throws {
        let (image, _) = render("Edge", left: 2, top: 2)
        for b in try OcrRunner.run(image) {
            for v in [b.x, b.y, b.w, b.h, b.x + b.w, b.y + b.h] { XCTAssert((0...1).contains(v), "\(b)") }
        }
    }

    func testEmptyImageHasNoBoxes() throws {
        let (image, _) = render(" ", left: 10, top: 10)
        XCTAssertEqual(try OcrRunner.run(image), [])
    }
}

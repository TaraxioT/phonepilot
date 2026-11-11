import CoreImage
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A ReplayKit buffer and its orientation (`RPVideoSampleOrientationKey`).
public struct ScreenBuffer: @unchecked Sendable {
    public let pixels: CVPixelBuffer
    public let orientation: CGImagePropertyOrientation
    public init(_ pixels: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) {
        self.pixels = pixels
        self.orientation = orientation
    }
}

/// Scales a screen buffer and encodes a JPEG under the payload cap. One shared `CIContext`; keep one encoder per process.
public final class FrameEncoder: @unchecked Sendable {
    public static let maxBytes = 512 * 1024

    public enum EncodeError: Error, Equatable { case tooLarge, renderFailed }

    private let context = CIContext(options: [.cacheIntermediates: false, .name: "PhoneBridgeFrameEncoder"])
    private let colorSpace = CGColorSpace(name: CGColorSpace.sRGB)!

    public init() {}

    /// Rotated upright, longest side ≤ `maxSide`, never upscaled.
    public func scaled(_ buf: CVPixelBuffer, maxSide: Int, orientation: CGImagePropertyOrientation = .up) throws -> CGImage {
        var image = CIImage(cvPixelBuffer: buf).oriented(orientation)
        let longest = max(image.extent.width, image.extent.height)
        let scale = min(1, CGFloat(maxSide) / longest)
        let outW = (image.extent.width * scale).rounded(), outH = (image.extent.height * scale).rounded()
        if scale < 1 {
            image = image.applyingFilter("CILanczosScaleTransform", parameters: [
                kCIInputScaleKey: outH / image.extent.height,
                kCIInputAspectRatioKey: (outW / image.extent.width) / (outH / image.extent.height),
            ])
        }
        let rect = CGRect(x: image.extent.minX, y: image.extent.minY, width: outW, height: outH)
        guard let cg = context.createCGImage(image, from: rect, format: .RGBA8, colorSpace: colorSpace) else {
            throw EncodeError.renderFailed
        }
        return cg
    }

    func jpegOnce(_ image: CGImage, quality: Double) throws -> Data {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw EncodeError.renderFailed
        }
        CGImageDestinationAddImage(dest, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { throw EncodeError.renderFailed }
        return data as Data
    }

    /// Lowers quality in steps of 0.1 until the JPEG fits `maxBytes`, else throws `tooLarge`.
    public func jpeg(_ image: CGImage, quality: Double, maxBytes: Int = FrameEncoder.maxBytes) throws -> Data {
        var q = quality
        while true {
            let data = try jpegOnce(image, quality: q)
            if data.count <= maxBytes { return data }
            q -= 0.1
            if q < 0.1 - 1e-9 { throw EncodeError.tooLarge }
        }
    }

    public func encode(_ buf: CVPixelBuffer, maxSide: Int, quality: Double, maxBytes: Int = FrameEncoder.maxBytes,
                       orientation: CGImagePropertyOrientation = .up) throws -> (Data, Int, Int) {
        let image = try scaled(buf, maxSide: maxSide, orientation: orientation)
        return (try jpeg(image, quality: quality, maxBytes: maxBytes), image.width, image.height)
    }
}

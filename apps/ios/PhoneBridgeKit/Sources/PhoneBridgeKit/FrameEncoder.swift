import CoreGraphics
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers
import VideoToolbox

/// A ReplayKit buffer and its orientation (`RPVideoSampleOrientationKey`).
public struct ScreenBuffer: @unchecked Sendable {
    public let pixels: CVPixelBuffer
    public let orientation: CGImagePropertyOrientation
    public init(_ pixels: CVPixelBuffer, orientation: CGImagePropertyOrientation = .up) {
        self.pixels = pixels
        self.orientation = orientation
    }
}

/// Scales a screen buffer and encodes a JPEG under the payload cap.
/// Uses VideoToolbox's pixel-transfer scaler (no Core Image / Metal context, to keep the extension's memory low)
/// into one reused BGRA buffer. Not thread-safe: the frame server calls it one request at a time.
public final class FrameEncoder: @unchecked Sendable {
    public static let maxBytes = 512 * 1024

    public enum EncodeError: Error, Equatable { case tooLarge, renderFailed }

    private var session: VTPixelTransferSession?
    private var rotator: VTPixelRotationSession?
    private var output: CVPixelBuffer?
    private var rotated: CVPixelBuffer?

    public init() {}

    deinit {
        if let session { VTPixelTransferSessionInvalidate(session) }
        if let rotator { VTPixelRotationSessionInvalidate(rotator) }
    }

    /// Rotated upright, longest side ≤ `maxSide`, never upscaled. The returned image shares the encoder's
    /// output buffer: use it before the next call.
    public func scaled(_ buf: CVPixelBuffer, maxSide: Int, orientation: CGImagePropertyOrientation = .up) throws -> CGImage {
        let srcW = CVPixelBufferGetWidth(buf), srcH = CVPixelBufferGetHeight(buf)
        let scale = min(1, Double(maxSide) / Double(max(srcW, srcH)))
        let outW = Int((Double(srcW) * scale).rounded()), outH = Int((Double(srcH) * scale).rounded())

        // Scale + convert to BGRA in hardware, then rotate only when ReplayKit says the buffer isn't upright.
        let session = try transferSession()
        var dest = try Self.buffer(&output, w: outW, h: outH)
        guard VTPixelTransferSessionTransferImage(session, from: buf, to: dest) == noErr else { throw EncodeError.renderFailed }
        let t = Self.transform(for: orientation)
        if t.rotation != kVTRotation_0 || t.flipH || t.flipV {
            let rot = try rotationSession()
            VTSessionSetProperty(rot, key: kVTPixelRotationPropertyKey_Rotation, value: t.rotation)
            VTSessionSetProperty(rot, key: kVTPixelRotationPropertyKey_FlipHorizontalOrientation, value: t.flipH as CFBoolean)
            VTSessionSetProperty(rot, key: kVTPixelRotationPropertyKey_FlipVerticalOrientation, value: t.flipV as CFBoolean)
            let target = try Self.buffer(&rotated, w: t.swapsAxes ? outH : outW, h: t.swapsAxes ? outW : outH)
            guard VTPixelRotationSessionRotateImage(rot, dest, target) == noErr else { throw EncodeError.renderFailed }
            dest = target
        }
        var image: CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(dest, options: nil, imageOut: &image) == noErr, let image else {
            throw EncodeError.renderFailed
        }
        return image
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

    private func transferSession() throws -> VTPixelTransferSession {
        if let session { return session }
        var s: VTPixelTransferSession?
        guard VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &s) == noErr, let s else { throw EncodeError.renderFailed }
        VTSessionSetProperty(s, key: kVTPixelTransferPropertyKey_ScalingMode, value: kVTScalingMode_Normal)
        VTSessionSetProperty(s, key: kVTPixelTransferPropertyKey_DownsamplingMode, value: kVTDownsamplingMode_Average)
        session = s
        return s
    }

    private func rotationSession() throws -> VTPixelRotationSession {
        if let rotator { return rotator }
        var r: VTPixelRotationSession?
        guard VTPixelRotationSessionCreate(nil, &r) == noErr, let r else { throw EncodeError.renderFailed }
        rotator = r
        return r
    }

    /// Reuses `slot` while the size is unchanged.
    private static func buffer(_ slot: inout CVPixelBuffer?, w: Int, h: Int) throws -> CVPixelBuffer {
        if let b = slot, CVPixelBufferGetWidth(b) == w, CVPixelBufferGetHeight(b) == h { return b }
        slot = nil
        var pb: CVPixelBuffer?
        let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:], kCVPixelBufferCGImageCompatibilityKey: true] as CFDictionary
        guard CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, attrs, &pb) == kCVReturnSuccess, let pb else {
            throw EncodeError.renderFailed
        }
        slot = pb
        return pb
    }

    /// What VideoToolbox must do to display a buffer tagged with `o` upright (EXIF semantics).
    static func transform(for o: CGImagePropertyOrientation) -> (rotation: CFString, flipH: Bool, flipV: Bool, swapsAxes: Bool) {
        switch o {
        case .up: (kVTRotation_0, false, false, false)
        case .upMirrored: (kVTRotation_0, true, false, false)
        case .down: (kVTRotation_180, false, false, false)
        case .downMirrored: (kVTRotation_0, false, true, false)
        case .right: (kVTRotation_CW90, false, false, true)
        case .rightMirrored: (kVTRotation_CW90, false, true, true)
        case .left: (kVTRotation_CCW90, false, false, true)
        case .leftMirrored: (kVTRotation_CCW90, false, true, true)
        @unknown default: (kVTRotation_0, false, false, false)
        }
    }
}

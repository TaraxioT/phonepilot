import CoreVideo
import Foundation

enum TestImages {
    /// BGRA buffer; `noise` fills random bytes (hard to compress), otherwise a smooth gradient.
    static func buffer(w: Int, h: Int, noise: Bool = false) -> CVPixelBuffer {
        var pb: CVPixelBuffer?
        let attrs = [kCVPixelBufferIOSurfacePropertiesKey: [:]] as CFDictionary
        CVPixelBufferCreate(nil, w, h, kCVPixelFormatType_32BGRA, attrs, &pb)
        let buf = pb!
        CVPixelBufferLockBaseAddress(buf, [])
        let base = CVPixelBufferGetBaseAddress(buf)!.assumingMemoryBound(to: UInt8.self)
        let stride = CVPixelBufferGetBytesPerRow(buf)
        var rng = SystemRandomNumberGenerator()
        for y in 0..<h {
            let row = base + y * stride
            for x in 0..<w {
                let p = row + x * 4
                if noise {
                    let r = rng.next() as UInt32
                    p[0] = UInt8(truncatingIfNeeded: r); p[1] = UInt8(truncatingIfNeeded: r >> 8); p[2] = UInt8(truncatingIfNeeded: r >> 16)
                } else {
                    p[0] = UInt8(x * 255 / max(w - 1, 1)); p[1] = UInt8(y * 255 / max(h - 1, 1)); p[2] = 128
                }
                p[3] = 255
            }
        }
        CVPixelBufferUnlockBaseAddress(buf, [])
        return buf
    }
}

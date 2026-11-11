import CoreGraphics
import Foundation

/// Answers hub requests from the newest screen buffer. Requests are handled one at a time, so at most
/// one scaled image exists at once (the extension has ~50 MB).
public final class FrameServer: @unchecked Sendable {
    public typealias OcrFn = @Sendable (CGImage) throws -> [OcrBox]

    public struct Timing: Sendable {
        public var encodeMs: Double, ocrMs: Double, bytes: Int
        /// Footprint right after encoding and right after OCR, in MB.
        public var encodeMB: Double = 0, ocrMB: Double = 0
        public init(encodeMs: Double, ocrMs: Double, bytes: Int, encodeMB: Double = 0, ocrMB: Double = 0) {
            self.encodeMs = encodeMs; self.ocrMs = ocrMs; self.bytes = bytes; self.encodeMB = encodeMB; self.ocrMB = ocrMB
        }
    }

    private let store: FrameStore<ScreenBuffer>
    private let encoder: FrameEncoder
    private let ocr: OcrFn?
    private let now: @Sendable () -> Date
    /// Called after each successful frame, for stats.
    public var onFrame: (@Sendable (Timing) -> Void)?

    public init(store: FrameStore<ScreenBuffer>, encoder: FrameEncoder = FrameEncoder(), ocr: OcrFn?,
                now: @escaping @Sendable () -> Date = Date.init) {
        self.store = store; self.encoder = encoder; self.ocr = ocr; self.now = now
    }

    public func handle(_ msg: Incoming) async -> Outgoing? {
        switch msg {
        case .frameRequest(let r): return await respond(to: r)
        case .clipboardSet(let c): return .ack(PhoneAck(id: c.id, ok: false))
        case .pong, .unknown: return nil
        }
    }

    public func respond(to req: FrameRequest) async -> Outgoing {
        guard let (buf, _) = await store.latest(after: .milliseconds(req.settleMs)) else {
            return .frameError(FrameError(id: req.id, err: .notBroadcasting))
        }
        let ts = Int64((now().timeIntervalSince1970 * 1000).rounded())
        return autoreleasepool {
            do {
                let t0 = DispatchTime.now()
                let image = try encoder.scaled(buf.pixels, maxSide: req.maxSide, orientation: buf.orientation)
                let jpeg = try encoder.jpeg(image, quality: req.quality)
                let t1 = DispatchTime.now()
                let encodeMB = MemoryProbe.footprintMB()
                let boxes = (req.ocr ? try ocr?(image) : nil) ?? []
                let t2 = DispatchTime.now()
                onFrame?(Timing(encodeMs: ms(t0, t1), ocrMs: ms(t1, t2), bytes: jpeg.count,
                                encodeMB: encodeMB, ocrMB: MemoryProbe.footprintMB()))
                return .frame(FrameResponse(id: req.id, ts: ts, w: image.width, h: image.height,
                                            jpegB64: jpeg.base64EncodedString(), ocr: boxes))
            } catch FrameEncoder.EncodeError.tooLarge {
                return .frameError(FrameError(id: req.id, err: .tooLarge))
            } catch {
                return .frameError(FrameError(id: req.id, err: .internal))
            }
        }
    }
}

private func ms(_ a: DispatchTime, _ b: DispatchTime) -> Double { Double(b.uptimeNanoseconds - a.uptimeNanoseconds) / 1e6 }

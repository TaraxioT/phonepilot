import CoreGraphics
import Vision

/// On-device text recognition for frame responses.
public enum OcrRunner {
    /// `.fast` level, no language correction. Vision's boxes are normalized with a bottom-left origin;
    /// these are converted to top-left and clamped to [0,1].
    public static func run(_ image: CGImage) throws -> [OcrBox] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .fast
        request.usesLanguageCorrection = false
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        return (request.results ?? []).compactMap { obs in
            guard let top = obs.topCandidates(1).first else { return nil }
            let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { return nil }
            let bb = obs.boundingBox
            let x0 = clamp(bb.minX), x1 = clamp(bb.maxX)
            let y0 = clamp(1 - bb.maxY), y1 = clamp(1 - bb.minY)
            return OcrBox(text: text, x: x0, y: y0, w: x1 - x0, h: y1 - y0, conf: clamp(Double(top.confidence)))
        }
    }

    private static func clamp(_ v: Double) -> Double { min(1, max(0, v)) }
}

import PhoneBridgeKit
@preconcurrency import AVFoundation
import SwiftUI
import UIKit

/// Linking. Usually never seen: the computer's QR opens `/pair` in Safari, whose "Open in PhoneBridge" links at once.
/// Here as a fallback: scan the code in-app, or paste the link. Also shown when the server removed this phone.
struct PairView: View {
    @Environment(AppModel.self) private var model
    @State private var manual = ""
    @State private var showPaste = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.s7) {
                hero.rise(0)
                if model.removed {
                    Card(tone: .broken) {
                        HStack(alignment: .top, spacing: Space.s4) {
                            Stamp(state: .failed, size: Size.stampLarge)
                            Text(AppApiError.removedMessage).neo(.bodyStrong).foregroundStyle(Neo.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Card(label: "Scan the code", tone: .computer, icon: "qrcode.viewfinder") {
                    QRScannerView { model.open($0) }
                        .frame(height: 300)
                        .overlay { ScanOverlay() }
                        .clipShape(RoundedRectangle(cornerRadius: Radius.md, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: Radius.md, style: .continuous).strokeBorder(Neo.border, lineWidth: Border.regular))
                        .accessibilityLabel("Camera viewfinder for the code")
                }
                .rise(1)
                if let err = model.pairError {
                    Card {
                        HStack(alignment: .top, spacing: Space.s4) {
                            Stamp(state: .failed)
                            Text(err).neo(.small).foregroundStyle(Neo.ink).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                paste
            }
            .padding(Space.gutter)
            .frame(maxWidth: 560)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Phonepilot")
        .toolbar(.hidden, for: .navigationBar)
    }

    private var hero: some View {
        VStack(alignment: .leading, spacing: Space.s4) {
            HStack(spacing: Space.s4) {
                PilotMark(size: 84)
                VStack(alignment: .leading, spacing: Space.s3) {
                    Wordmark().minimumScaleFactor(0.7).lineLimit(1)
                    StatusPill(state: .attaching, text: "Waiting for a code")
                }
            }
            .padding(.top, Space.s3)
            Text(model.removed ? "Link this iPhone again" : "Link this iPhone").neo(.display).foregroundStyle(Neo.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("On the computer, open Phonepilot and choose Add phone. Point this iPhone's Camera at the code, then tap Open in Phonepilot.")
                .neo(.body).foregroundStyle(Neo.inkMuted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var paste: some View {
        if showPaste {
            Card(label: "Paste the link") {
                TextField("Link", text: $manual, prompt: Text(verbatim: "https://…/pair#p=…&t=…").foregroundStyle(Neo.inkSubtle), axis: .vertical)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .neoField()
                Button("Link this iPhone") { Haptics.primary(); model.open(manual) }
                    .buttonStyle(.primary)
                    .disabled(manual.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        } else {
            Button("Paste a link instead") { withAnimation(Motion.standard) { showPaste = true } }
                .buttonStyle(.ghost)
        }
    }
}

/// Corner brackets and a sweeping line over the camera: it's looking for the code.
private struct ScanOverlay: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var down = false

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height) * 0.62
            ZStack {
                Brackets()
                    .stroke(Color.white, style: StrokeStyle(lineWidth: 5, lineCap: .round, lineJoin: .round))
                    .shadow(color: Neo.brandMid.opacity(0.9), radius: 0, x: 2, y: 2)
                    .frame(width: side, height: side)
                if !reduceMotion {
                    LinearGradient(colors: [Neo.brandStart.opacity(0), Neo.brandMid, Neo.brandEnd.opacity(0)], startPoint: .leading, endPoint: .trailing)
                        .frame(width: side * 0.9, height: 3)
                        .shadow(color: Neo.brandMid, radius: 6)
                        .offset(y: down ? side * 0.4 : -side * 0.4)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .allowsHitTesting(false)
        .onAppear { withAnimation(.easeInOut(duration: 1.6).repeatForever(autoreverses: true)) { down = true } }
        .accessibilityHidden(true)
    }
}

private struct Brackets: Shape {
    func path(in r: CGRect) -> Path {
        let l = r.width * 0.22
        return Path { p in
            for (c, dx, dy) in [(CGPoint(x: r.minX, y: r.minY), 1.0, 1.0), (CGPoint(x: r.maxX, y: r.minY), -1.0, 1.0),
                                (CGPoint(x: r.minX, y: r.maxY), 1.0, -1.0), (CGPoint(x: r.maxX, y: r.maxY), -1.0, -1.0)] {
                p.move(to: CGPoint(x: c.x, y: c.y + dy * l))
                p.addLine(to: c)
                p.addLine(to: CGPoint(x: c.x + dx * l, y: c.y))
            }
        }
    }
}

/// Camera preview that reports the first QR payload it sees.
struct QRScannerView: UIViewControllerRepresentable {
    let onCode: @MainActor (String) -> Void

    func makeUIViewController(context: Context) -> ScannerController {
        let vc = ScannerController()
        vc.onCode = onCode
        return vc
    }

    func updateUIViewController(_ vc: ScannerController, context: Context) {}
}

final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onCode: (@MainActor (String) -> Void)?
    private let session = AVCaptureSession()
    private var preview: AVCaptureVideoPreviewLayer?
    private var lastCode: String?

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let device = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: device),
              session.canAddInput(input) else {
            let label = UILabel()
            label.text = "Camera unavailable"
            label.textColor = .white
            label.frame = view.bounds
            label.textAlignment = .center
            label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            view.addSubview(label)
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        view.layer.addSublayer(layer)
        preview = layer
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let s = session
        DispatchQueue.global(qos: .userInitiated).async { if !s.isRunning { s.startRunning() } }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let s = session
        DispatchQueue.global(qos: .userInitiated).async { s.stopRunning() }
    }

    nonisolated func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let code = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue else { return }
        MainActor.assumeIsolated {
            guard code != lastCode else { return }
            lastCode = code
            onCode?(code)
        }
    }
}

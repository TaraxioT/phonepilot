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
                hero
                if model.removed {
                    Card {
                        HStack(alignment: .top, spacing: Space.s4) {
                            Stamp(state: .failed, size: Size.stampLarge)
                            Text(AppApiError.removedMessage).neo(.bodyStrong).foregroundStyle(Neo.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Card(label: "Scan the code") {
                    QRScannerView { model.open($0) }
                        .frame(height: 300)
                        .clipShape(RoundedRectangle(cornerRadius: Radius.md))
                        .overlay(RoundedRectangle(cornerRadius: Radius.md).strokeBorder(Neo.border, lineWidth: Border.regular))
                        .accessibilityLabel("Camera viewfinder for the code")
                }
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
        .navigationTitle("PhoneBridge")
        .navigationBarTitleDisplayMode(.large)
    }

    private var hero: some View {
        VStack(alignment: .leading, spacing: Space.s4) {
            HStack(spacing: Space.s3) {
                StatusDot(state: .attaching)
                Text("Waiting for a code").neo(.small).foregroundStyle(Neo.inkMuted)
            }
            .accessibilityElement(children: .combine)
            Text(model.removed ? "Link this iPhone again" : "Link this iPhone").neo(.title).foregroundStyle(Neo.ink)
                .fixedSize(horizontal: false, vertical: true)
            Text("On the computer, open esp-auto and choose Add phone. Point this iPhone's Camera at the code, then tap Open in PhoneBridge.")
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

@preconcurrency import AVFoundation
import SwiftUI
import UIKit

/// Pairing. The usual path never shows this screen: the Camera app opens the website's QR link straight into the app
/// (Universal Link). Here as a fallback: scan the code in-app, or paste either link form.
struct PairView: View {
    @Environment(AppModel.self) private var model
    @State private var manual = ""
    @State private var showPaste = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Space.l) {
                hero
                Card(label: "Or scan it here") {
                    QRScannerView { model.open($0) }
                        .frame(height: 280)
                        .clipShape(RoundedRectangle(cornerRadius: Radius.md))
                        .overlay(RoundedRectangle(cornerRadius: Radius.md).strokeBorder(Color.ink, lineWidth: Metrics.border))
                        .accessibilityLabel("Camera viewfinder for the pairing code")
                }
                if let err = model.pairError {
                    Card {
                        StatusRow(state: .danger, label: "Can't pair", value: err)
                    }
                }
                paste
            }
            .padding(Space.screen)
        }
        .scrollDismissesKeyboard(.interactively)
        .toolbar(.hidden, for: .navigationBar)
    }

    /// Straight on the board, like the silkscreen legend next to a connector.
    private var hero: some View {
        VStack(alignment: .leading, spacing: Space.s) {
            Lamp(state: .working, label: "PhoneBridge", value: "waiting for a pairing code")
            Text("Pair this phone").type(.display).foregroundStyle(.onBoard)
                .fixedSize(horizontal: false, vertical: true)
            Text("On your computer, open esp-auto and choose Add phone. Point the Camera app at the code: PhoneBridge opens and pairs by itself.")
                .type(.body).foregroundStyle(.onBoard2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, Space.l)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var paste: some View {
        if showPaste {
            Card(label: "Paste the link") {
                TextField("Pairing link", text: $manual,
                          prompt: Text(verbatim: "https://…/pair#r=…&t=…").foregroundStyle(Color.ink2), axis: .vertical)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .keyboardType(.URL)
                    .type(.mono)
                    .foregroundStyle(.ink)
                    .tint(.ink)
                    .boardField()
                Button("Pair") { model.open(manual) }
                    .buttonStyle(.primary)
                    .disabled(manual.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .padding(.top, Space.xxs)
            }
        } else {
            Button("Paste a link instead") { withAnimation(Motion.base) { showPaste = true } }
                .buttonStyle(.secondary)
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

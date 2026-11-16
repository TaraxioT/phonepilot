// bt-keepalive: plays continuous digital silence to the default output so macOS
// never suspends the Bluetooth (A2DP) stream between sounds. Ctrl-C to stop.
import AVFoundation
import Foundation

final class KeepAlive {
    let engine = AVAudioEngine()
    init() {
        let fmt = engine.outputNode.inputFormat(forBus: 0)
        let src = AVAudioSourceNode { _, _, frames, abl -> OSStatus in
            for b in UnsafeMutableAudioBufferListPointer(abl) { memset(b.mData, 0, Int(b.mDataByteSize)) }
            return noErr
        }
        engine.attach(src)
        engine.connect(src, to: engine.mainMixerNode, format: AVAudioFormat(standardFormatWithSampleRate: fmt.sampleRate, channels: 2))
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            self?.start(reason: "output device changed")
        }
        start(reason: "launch")
    }
    func start(reason: String) {
        engine.stop()
        do { try engine.start(); print("\(Date()) silence running (\(reason))") }
        catch { print("\(Date()) start failed: \(error); retrying in 2s")
            DispatchQueue.main.asyncAfter(deadline: .now() + 2) { self.start(reason: "retry") } }
    }
}
setvbuf(stdout, nil, _IOLBF, 0)
let k = KeepAlive()
signal(SIGINT) { _ in exit(0) }
withExtendedLifetime(k) { RunLoop.main.run() }

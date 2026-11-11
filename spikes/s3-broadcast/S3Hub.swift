// Spike S3 stand-in for the DeviceHub: accepts the iOS broadcast extension on /ws/phone, asks for a frame
// every --interval seconds for --minutes, and records round-trip latency, JPEG size and OCR box count.
// Never stores images or OCR text (it is the user's daily phone).
//
//   swiftc -O S3Hub.swift -o s3hub && ./s3hub --port 8787 --token T --minutes 30 --interval 2 --out results.csv
import Foundation
import Network

func arg(_ name: String, _ def: String) -> String {
    let a = CommandLine.arguments
    if let i = a.firstIndex(of: "--\(name)"), i + 1 < a.count { return a[i + 1] }
    return def
}
let port = UInt16(arg("port", "8787"))!
let token = arg("token", "s3-token")
let minutes = Double(arg("minutes", "30"))!
let interval = Double(arg("interval", "2"))!
let outPath = arg("out", "results.csv")
let q = DispatchQueue(label: "s3hub")

func now() -> Double { Date().timeIntervalSince1970 }
func log(_ s: String) {
    let f = ISO8601DateFormatter(); f.timeZone = .current
    print("[\(f.string(from: Date()))] \(s)"); fflush(stdout)
}

FileManager.default.createFile(atPath: outPath, contents: Data("ts,event,id,rttMs,jpegBytes,w,h,ocrBoxes,meanConf,detail\n".utf8))
let out = FileHandle(forWritingAtPath: outPath)!
out.seekToEndOfFile()
func row(_ cols: [Any]) { out.write(Data((cols.map { "\($0)" }.joined(separator: ",") + "\n").utf8)) }

var lastAuth: String?
var current: NWConnection?
var startedAt: Double?
var pending: [String: Double] = [:]
var rtts: [Double] = []
var sizes: [Int] = []
var errors: [String: Int] = [:]
var missed = 0, disconnects = 0, connects = 0, sent = 0
var seq = 0

let ws = NWProtocolWebSocket.Options()
ws.autoReplyPing = true
ws.maximumMessageSize = 8 * 1024 * 1024
ws.setClientRequestHandler(q) { _, headers in
    lastAuth = headers.first { $0.name.lowercased() == "authorization" }?.value
    if CommandLine.arguments.contains("--debug") { log("upgrade headers: \(headers.map { $0.name })") }
    return NWProtocolWebSocket.Response(status: lastAuth == "Bearer \(token)" ? .accept : .reject, subprotocol: nil)
}
let params = NWParameters.tcp
params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
let listener = try! NWListener(using: params, on: NWEndpoint.Port(rawValue: port)!)

func send(_ c: NWConnection, _ text: String) {
    let ctx = NWConnection.ContentContext(identifier: "t", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
    c.send(content: Data(text.utf8), contentContext: ctx, isComplete: true, completion: .idempotent)
}

func pct(_ xs: [Double], _ p: Double) -> Double {
    guard !xs.isEmpty else { return .nan }
    let s = xs.sorted(); return s[min(s.count - 1, Int((Double(s.count - 1) * p).rounded()))]
}

func summary() -> String {
    let dur = startedAt.map { (now() - $0) / 60 } ?? 0
    return String(format: "%.1f min · sent %d · frames %d · p50 %.0f ms · p95 %.0f ms · max %.0f ms · jpeg p50 %d KiB max %d KiB · missed %d · frame_err %@ · connects %d · disconnects %d",
                  dur, sent, rtts.count, pct(rtts, 0.5), pct(rtts, 0.95), rtts.max() ?? .nan,
                  (sizes.sorted().dropFirst(sizes.count / 2).first ?? 0) / 1024, (sizes.max() ?? 0) / 1024,
                  missed, "\(errors)", connects, disconnects)
}

func receive(_ c: NWConnection) {
    c.receiveMessage { data, _, _, error in
        if let error { log("receive error \(error)"); return }
        guard let data, let text = String(data: data, encoding: .utf8) else { return receive(c) }
        if text == "ping" { send(c, "pong"); return receive(c) }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let t = obj["t"] as? String else {
            log("non-json \(text.prefix(80))"); return receive(c)
        }
        switch t {
        case "hello":
            log("hello \(String(data: data, encoding: .utf8)!)")
            row([Int(now() * 1000), "hello", "", "", "", "", "", "", "", "\(obj["osVer"] ?? "")"])
            if startedAt == nil { startedAt = now(); log("measurement started: \(minutes) min, one frame_req every \(interval) s") }
        case "frame":
            let id = obj["id"] as? String ?? ""
            guard let t0 = pending.removeValue(forKey: id) else { break }
            let rtt = (now() - t0) * 1000
            let b64 = obj["jpegB64"] as? String ?? ""
            let bytes = b64.count * 3 / 4
            let ocr = obj["ocr"] as? [[String: Any]] ?? []
            let conf = ocr.isEmpty ? 0 : ocr.compactMap { $0["conf"] as? Double }.reduce(0, +) / Double(ocr.count)
            rtts.append(rtt); sizes.append(bytes)
            row([Int(now() * 1000), "frame", id, String(format: "%.0f", rtt), bytes, obj["w"] ?? 0, obj["h"] ?? 0, ocr.count, String(format: "%.2f", conf), ""])
        case "frame_err":
            let id = obj["id"] as? String ?? ""
            pending.removeValue(forKey: id)
            let e = obj["err"] as? String ?? "?"
            errors[e, default: 0] += 1
            row([Int(now() * 1000), "frame_err", id, "", "", "", "", "", "", e])
        default:
            log("other \(t)")
        }
        receive(c)
    }
}

listener.newConnectionHandler = { c in
    c.stateUpdateHandler = { state in
        switch state {
        case .ready:
            connects += 1
            current?.cancel()
            current = c
            log("phone connected (\(lastAuth ?? "no auth"))")
            row([Int(now() * 1000), "connect", "", "", "", "", "", "", "", ""])
            receive(c)
        case .failed(let e), .waiting(let e):
            log("connection \(e)")
            fallthrough
        case .cancelled:
            if current === c {
                current = nil; disconnects += 1
                row([Int(now() * 1000), "disconnect", "", "", "", "", "", "", "", ""])
                log("phone disconnected")
            }
        default: break
        }
    }
    c.start(queue: q)
}
listener.stateUpdateHandler = { log("listener \($0)") }
listener.start(queue: q)

// Request loop.
let timer = DispatchSource.makeTimerSource(queue: q)
timer.schedule(deadline: .now() + interval, repeating: interval)
timer.setEventHandler {
    for (id, t0) in pending where now() - t0 > 10 {
        pending.removeValue(forKey: id); missed += 1
        row([Int(now() * 1000), "missed", id, "", "", "", "", "", "", ""])
    }
    guard let c = current, let start = startedAt else { return }
    if now() - start > minutes * 60 {
        log("DONE " + summary())
        out.synchronizeFile()
        exit(0)
    }
    seq += 1
    let id = String(format: "S3%024d", seq)
    pending[id] = now()
    sent += 1
    send(c, #"{"t":"frame_req","id":"\#(id)","maxSide":1024,"quality":0.7,"ocr":true,"a11y":false,"settleMs":300}"#)
}
timer.resume()

let progress = DispatchSource.makeTimerSource(queue: q)
progress.schedule(deadline: .now() + 60, repeating: 60)
progress.setEventHandler { if startedAt != nil { log(summary()); out.synchronizeFile() } }
progress.resume()

signal(SIGINT, SIG_IGN)
let sigint = DispatchSource.makeSignalSource(signal: SIGINT, queue: q)
sigint.setEventHandler { log("STOPPED " + summary()); out.synchronizeFile(); exit(0) }
sigint.resume()

log("s3hub listening on :\(port)")
dispatchMain()

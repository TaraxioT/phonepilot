import Foundation

// Worker ⇄ phone app messages (`contracts/src/phone.ts`), JSON text frames over WSS.

public enum MessageError: Error, Equatable {
    case wrongType(expected: String, got: String)
    case outOfRange(String)
}

private enum TKey: String, CodingKey { case t }

private func checkType(_ decoder: Decoder, _ expected: String) throws {
    let got = try decoder.container(keyedBy: TKey.self).decode(String.self, forKey: .t)
    guard got == expected else { throw MessageError.wrongType(expected: expected, got: got) }
}

private func check(_ ok: Bool, _ what: String) throws { if !ok { throw MessageError.outOfRange(what) } }
private func isNorm(_ v: Double) -> Bool { v >= 0 && v <= 1 }

public enum Platform: String, Codable, Sendable { case ios, android }

public struct NormPoint: Codable, Equatable, Sendable {
    public var x: Double, y: Double
    public init(x: Double, y: Double) { self.x = x; self.y = y }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        x = try c.decode(Double.self, forKey: .x); y = try c.decode(Double.self, forKey: .y)
        try check(isNorm(x) && isNorm(y), "point")
    }
}

public struct OcrBox: Codable, Equatable, Sendable {
    public var text: String
    public var x: Double, y: Double, w: Double, h: Double
    public var conf: Double
    public init(text: String, x: Double, y: Double, w: Double, h: Double, conf: Double) {
        self.text = text; self.x = x; self.y = y; self.w = w; self.h = h; self.conf = conf
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        x = try c.decode(Double.self, forKey: .x); y = try c.decode(Double.self, forKey: .y)
        w = try c.decode(Double.self, forKey: .w); h = try c.decode(Double.self, forKey: .h)
        conf = try c.decode(Double.self, forKey: .conf)
        try check([x, y, w, h, conf].allSatisfy(isNorm), "ocr box")
    }
}

/// Android only; decoded so fixtures round-trip.
public struct A11yNode: Codable, Equatable, Sendable {
    public var id: String
    public var text: String?
    public var desc: String?
    public var cls: String
    public var clickable: Bool, editable: Bool
    public var x: Double, y: Double, w: Double, h: Double
    /// State flags (Android); absent means not applicable or false. `checked` is present only on checkable nodes.
    public var checked: Bool?, selected: Bool?, focused: Bool?, disabled: Bool?
}

public struct PhoneHello: Codable, Equatable, Sendable {
    public struct Screen: Codable, Equatable, Sendable { public var w: Int, h: Int; public init(w: Int, h: Int) { self.w = w; self.h = h } }
    public struct Caps: Codable, Equatable, Sendable {
        public var ocr: Bool, a11y: Bool, findPointer: Bool, clipboard: Bool
        /// Android-only capabilities (tree/wait events, save to gallery, launch by name, wake_req/state); absent means
        /// false. The iPhone never sets `wake`: its only socket lives in the screen-sharing extension.
        public var events: Bool?, saveImage: Bool?, launch: Bool?, wake: Bool?
        public init(ocr: Bool, a11y: Bool, findPointer: Bool, clipboard: Bool,
                    events: Bool? = nil, saveImage: Bool? = nil, launch: Bool? = nil, wake: Bool? = nil) {
            self.ocr = ocr; self.a11y = a11y; self.findPointer = findPointer; self.clipboard = clipboard
            self.events = events; self.saveImage = saveImage; self.launch = launch; self.wake = wake
        }
    }
    public var platform: Platform
    public var appVer: String
    public var osVer: String
    public var screen: Screen
    public var caps: Caps

    public init(platform: Platform, appVer: String, osVer: String, screen: Screen, caps: Caps) {
        self.platform = platform; self.appVer = appVer; self.osVer = osVer; self.screen = screen; self.caps = caps
    }

    enum CodingKeys: String, CodingKey { case t, role, platform, appVer, osVer, screen, caps }

    public init(from decoder: Decoder) throws {
        try checkType(decoder, "hello")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let role = try c.decode(String.self, forKey: .role)
        guard role == "phone" else { throw MessageError.wrongType(expected: "phone", got: role) }
        platform = try c.decode(Platform.self, forKey: .platform)
        appVer = try c.decode(String.self, forKey: .appVer)
        osVer = try c.decode(String.self, forKey: .osVer)
        screen = try c.decode(Screen.self, forKey: .screen)
        caps = try c.decode(Caps.self, forKey: .caps)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("hello", forKey: .t)
        try c.encode("phone", forKey: .role)
        try c.encode(platform, forKey: .platform)
        try c.encode(appVer, forKey: .appVer)
        try c.encode(osVer, forKey: .osVer)
        try c.encode(screen, forKey: .screen)
        try c.encode(caps, forKey: .caps)
    }
}

public struct FindPointer: Codable, Equatable, Sendable {
    public var rgb: [Int]
    public var tolerance: Int
    public init(rgb: [Int], tolerance: Int) { self.rgb = rgb; self.tolerance = tolerance }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        rgb = try c.decode([Int].self, forKey: .rgb)
        tolerance = try c.decode(Int.self, forKey: .tolerance)
        try check(rgb.count == 3 && tolerance <= 128, "findPointer")
    }
}

/// `frame_req`. Every field except `id` has the contract default.
public struct FrameRequest: Codable, Equatable, Sendable {
    public var id: String
    public var maxSide: Int
    public var quality: Double
    public var ocr: Bool
    public var a11y: Bool
    public var settleMs: Int
    public var findPointer: FindPointer?

    public init(id: String, maxSide: Int = 1024, quality: Double = 0.7, ocr: Bool = true, a11y: Bool = true,
                settleMs: Int = 300, findPointer: FindPointer? = nil) {
        self.id = id; self.maxSide = maxSide; self.quality = quality; self.ocr = ocr; self.a11y = a11y
        self.settleMs = settleMs; self.findPointer = findPointer
    }

    enum CodingKeys: String, CodingKey { case t, id, maxSide, quality, ocr, a11y, settleMs, findPointer }

    public init(from decoder: Decoder) throws {
        try checkType(decoder, "frame_req")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        maxSide = try c.decodeIfPresent(Int.self, forKey: .maxSide) ?? 1024
        quality = try c.decodeIfPresent(Double.self, forKey: .quality) ?? 0.7
        ocr = try c.decodeIfPresent(Bool.self, forKey: .ocr) ?? true
        a11y = try c.decodeIfPresent(Bool.self, forKey: .a11y) ?? true
        settleMs = try c.decodeIfPresent(Int.self, forKey: .settleMs) ?? 300
        findPointer = try c.decodeIfPresent(FindPointer.self, forKey: .findPointer)
        try check((256...1600).contains(maxSide), "maxSide")
        try check(quality >= 0.3 && quality <= 0.95, "quality")
        try check((0...3000).contains(settleMs), "settleMs")
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("frame_req", forKey: .t)
        try c.encode(id, forKey: .id)
        try c.encode(maxSide, forKey: .maxSide)
        try c.encode(quality, forKey: .quality)
        try c.encode(ocr, forKey: .ocr)
        try c.encode(a11y, forKey: .a11y)
        try c.encode(settleMs, forKey: .settleMs)
        try c.encodeIfPresent(findPointer, forKey: .findPointer)
    }
}

/// `frame`. `pointer` is three-state: absent (not requested), `null` (requested, not found) or a point.
public struct FrameResponse: Codable, Equatable, Sendable {
    public var id: String
    public var ts: Int64
    public var w: Int, h: Int
    public var jpegB64: String
    public var ocr: [OcrBox]
    public var a11y: [A11yNode]?
    public var pointer: NormPoint??
    /// Foreground app (Android package / iOS bundle id) when the phone knows it; at most 200 characters.
    public var fg: String?
    /// True when the image is blank because the foreground app hides itself from screen sharing.
    public var hidden: Bool?

    public init(id: String, ts: Int64, w: Int, h: Int, jpegB64: String, ocr: [OcrBox], a11y: [A11yNode]? = nil, pointer: NormPoint?? = .none,
                fg: String? = nil, hidden: Bool? = nil) {
        self.id = id; self.ts = ts; self.w = w; self.h = h; self.jpegB64 = jpegB64; self.ocr = ocr; self.a11y = a11y; self.pointer = pointer
        self.fg = fg; self.hidden = hidden
    }

    enum CodingKeys: String, CodingKey { case t, id, ts, w, h, jpegB64, ocr, a11y, pointer, fg, hidden }

    public init(from decoder: Decoder) throws {
        try checkType(decoder, "frame")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ts = try c.decode(Int64.self, forKey: .ts)
        w = try c.decode(Int.self, forKey: .w)
        h = try c.decode(Int.self, forKey: .h)
        jpegB64 = try c.decode(String.self, forKey: .jpegB64)
        ocr = try c.decode([OcrBox].self, forKey: .ocr)
        a11y = try c.decodeIfPresent([A11yNode].self, forKey: .a11y)
        if c.contains(.pointer) {
            pointer = .some(try c.decodeNil(forKey: .pointer) ? nil : try c.decode(NormPoint.self, forKey: .pointer))
        } else {
            pointer = .none
        }
        fg = try c.decodeIfPresent(String.self, forKey: .fg)
        hidden = try c.decodeIfPresent(Bool.self, forKey: .hidden)
        try check((fg?.utf16.count ?? 0) <= 200, "fg")
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("frame", forKey: .t)
        try c.encode(id, forKey: .id)
        try c.encode(ts, forKey: .ts)
        try c.encode(w, forKey: .w)
        try c.encode(h, forKey: .h)
        try c.encode(jpegB64, forKey: .jpegB64)
        try c.encode(ocr, forKey: .ocr)
        try c.encodeIfPresent(a11y, forKey: .a11y)
        switch pointer {
        case .none: break
        case .some(.none): try c.encodeNil(forKey: .pointer)
        case .some(.some(let p)): try c.encode(p, forKey: .pointer)
        }
        try c.encodeIfPresent(fg, forKey: .fg)
        try c.encodeIfPresent(hidden, forKey: .hidden)
    }
}

public struct FrameError: Codable, Equatable, Sendable {
    public enum Kind: String, Codable, Sendable { case notBroadcasting = "not_broadcasting", tooLarge = "too_large", `internal` }
    public var id: String
    public var err: Kind
    public init(id: String, err: Kind) { self.id = id; self.err = err }

    enum CodingKeys: String, CodingKey { case t, id, err }
    public init(from decoder: Decoder) throws {
        try checkType(decoder, "frame_err")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        err = try c.decode(Kind.self, forKey: .err)
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("frame_err", forKey: .t)
        try c.encode(id, forKey: .id)
        try c.encode(err, forKey: .err)
    }
}

/// Android only; iOS answers it with `ack ok:false`.
public struct ClipboardSet: Codable, Equatable, Sendable {
    public var id: String
    public var text: String
    public init(id: String, text: String) { self.id = id; self.text = text }

    enum CodingKeys: String, CodingKey { case t, id, text }
    public init(from decoder: Decoder) throws {
        try checkType(decoder, "clipboard_set")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        try check(text.utf16.count <= 4000, "text")  // zod .max counts UTF-16 units
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("clipboard_set", forKey: .t)
        try c.encode(id, forKey: .id)
        try c.encode(text, forKey: .text)
    }
}

public struct PhoneAck: Codable, Equatable, Sendable {
    public var id: String
    public var ok: Bool
    public init(id: String, ok: Bool) { self.id = id; self.ok = ok }

    enum CodingKeys: String, CodingKey { case t, id, ok }
    public init(from decoder: Decoder) throws {
        try checkType(decoder, "ack")
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        ok = try c.decode(Bool.self, forKey: .ok)
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode("ack", forKey: .t)
        try c.encode(id, forKey: .id)
        try c.encode(ok, forKey: .ok)
    }
}

/// What the hub can send the phone.
public enum Incoming: Equatable, Sendable {
    case frameRequest(FrameRequest)
    case clipboardSet(ClipboardSet)
    case pong
    case unknown(String)

    public static func decode(_ text: String) -> Incoming {
        if text == "pong" { return .pong }
        let data = Data(text.utf8)
        struct Head: Decodable { let t: String }
        guard let head = try? JSONDecoder().decode(Head.self, from: data) else { return .unknown(text) }
        switch head.t {
        case "frame_req": return (try? JSONDecoder().decode(FrameRequest.self, from: data)).map(Incoming.frameRequest) ?? .unknown(text)
        case "clipboard_set": return (try? JSONDecoder().decode(ClipboardSet.self, from: data)).map(Incoming.clipboardSet) ?? .unknown(text)
        default: return .unknown(text)
        }
    }
}

/// What the phone sends the hub after `hello`.
public enum Outgoing: Equatable, Sendable {
    case frame(FrameResponse)
    case frameError(FrameError)
    case ack(PhoneAck)

    public func text() throws -> String {
        let data: Data = switch self {
        case .frame(let m): try JSONEncoder().encode(m)
        case .frameError(let m): try JSONEncoder().encode(m)
        case .ack(let m): try JSONEncoder().encode(m)
        }
        return String(decoding: data, as: UTF8.self)
    }
}

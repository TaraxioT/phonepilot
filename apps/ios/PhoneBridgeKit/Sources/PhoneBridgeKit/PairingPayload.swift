import Foundation

/// A phone link: which Phonepilot server this phone talks to, which phone it is, and the phone's token.
///
/// The token identifies the PHONE (contracts/src/setup.ts, phones first): every `/app/*` call and `/ws/phone` send only
/// `Authorization: Bearer <token>`, and the server resolves the phone to wherever it is attached now. So attaching,
/// moving or detaching never changes what the app stores.
///
/// Link forms (contracts/src/api.ts, decisions D-3):
/// - `https://<origin>/pair#p=<phoneId>&t=<token>`: what the computer's QR code encodes. The origin is the link's own
///   scheme + host + port; the token sits in the fragment so it never reaches a server.
/// - `phonebridge://pair?u=<urlencoded origin>&p=<phoneId>&t=<token>`: the "Open in PhoneBridge" button on `/pair`.
/// - The older forms with `r=<rigId>` instead of `p=` still link (the server resolves by token; `r` is ignored).
public struct PairingPayload: Equatable, Sendable, Codable {
    public let origin: URL
    /// The phone's id from a `p=` link; nil for an older `r=` link (the server says who we are in `/app/status.you`).
    public let phoneId: String?
    public let token: String

    public enum ParseError: Error, Equatable {
        case wrongScheme, notPairLink, missingField(String), invalidOrigin, insecureOrigin
    }

    /// The Phonepilot server this build ships with: https:// + Info.plist `PPHubHost` = `$(PP_HUB_HOST)`
    /// (apps/ios/Config/Phonepilot.xcconfig, overridden by Local.xcconfig); the example host in unit tests. A link to it
    /// links at once, whatever form it came in.
    public static let defaultOrigin: URL = SharedConfig.infoString("PPHubHost").flatMap { URL(string: "https://\($0)") }
        ?? URL(string: "https://phonepilot.example.com")!

    public init(origin: URL, phoneId: String?, token: String) {
        self.origin = origin
        self.phoneId = phoneId
        self.token = token
    }

    /// The same phone on the same server (a re-scan of the code already linked).
    public func isSameLink(as other: PairingPayload?) -> Bool {
        guard let other else { return false }
        return origin == other.origin && token == other.token
    }

    /// Parses any link form. `allowInsecureLoopback` additionally accepts `http://localhost` / `http://127.0.0.1`
    /// origins (debug builds against `wrangler dev`); every other origin must be https.
    public static func parse(_ uri: String, allowInsecureLoopback: Bool = false) throws -> PairingPayload {
        try PairingLink.parse(uri, allowInsecureLoopback: allowInsecureLoopback).payload
    }

    /// Accepts `https://host[:port][/]` only (or loopback http when allowed).
    static func normalizeOrigin(_ raw: String, allowInsecureLoopback: Bool = false) throws -> URL {
        guard let c = URLComponents(string: raw), let scheme = c.scheme?.lowercased(), let host = c.host, !host.isEmpty else {
            throw ParseError.invalidOrigin
        }
        guard c.path.isEmpty || c.path == "/", c.query == nil, c.fragment == nil, c.user == nil else { throw ParseError.invalidOrigin }
        return try origin(scheme: scheme, host: host, port: c.port, allowInsecureLoopback: allowInsecureLoopback)
    }

    static func origin(scheme: String, host: String, port: Int?, allowInsecureLoopback: Bool) throws -> URL {
        let host = host.lowercased()
        guard scheme == "https" || (scheme == "http" && allowInsecureLoopback && isLoopback(host)) else {
            throw ParseError.insecureOrigin
        }
        var out = URLComponents()
        out.scheme = scheme
        out.host = host
        // The default port is the same origin as no port.
        out.port = (scheme == "https" && port == 443) || (scheme == "http" && port == 80) ? nil : port
        guard let url = out.url else { throw ParseError.invalidOrigin }
        return url
    }

    static func isLoopback(_ host: String) -> Bool { host == "localhost" || host == "127.0.0.1" }

    /// `wss://<host>/ws/phone` (`ws://` for a loopback http origin). No query: the token alone says which phone this is.
    public var phoneSocketURL: URL {
        var c = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "http" ? "ws" : "wss"
        c.path = "/ws/phone"
        return c.url!
    }
}

/// A parsed link and which form it came in.
public struct PairingLink: Equatable, Sendable {
    public enum Form: Equatable, Sendable {
        /// `https://<origin>/pair#p=…&t=…`
        case web
        /// `phonebridge://pair?u=…&p=…&t=…`
        case customScheme
    }

    public let payload: PairingPayload
    public let form: Form

    public init(payload: PairingPayload, form: Form) {
        self.payload = payload
        self.form = form
    }

    /// True when the link may link this phone without asking: its origin is the server this build ships with, or the
    /// server the phone is already linked to. That holds for `phonebridge://` links too: only that server can mint a
    /// token that works, so a page that fires such a link gains nothing. Any other origin decides where this phone's
    /// screen goes, so it asks first.
    public func linksWithoutConfirm(linkedOrigin: URL?, builtIn: URL = PairingPayload.defaultOrigin) -> Bool {
        payload.origin == builtIn || (linkedOrigin.map { $0 == payload.origin } ?? false)
    }

    public static func parse(_ uri: String, allowInsecureLoopback: Bool = false) throws -> PairingLink {
        typealias E = PairingPayload.ParseError
        guard let c = URLComponents(string: uri.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = c.scheme?.lowercased() else { throw E.wrongScheme }
        switch scheme {
        case "phonebridge":
            guard c.host?.lowercased() == "pair" else { throw E.notPairLink }
            var fields: [String: String] = [:]
            for item in c.queryItems ?? [] where fields[item.name] == nil { fields[item.name] = item.value ?? "" }
            guard let u = fields["u"], !u.isEmpty else { throw E.missingField("u") }
            let origin = try PairingPayload.normalizeOrigin(u, allowInsecureLoopback: allowInsecureLoopback)
            return PairingLink(payload: try payload(origin: origin, fields: fields), form: .customScheme)
        case "https", "http":
            guard let host = c.host, !host.isEmpty, c.user == nil, c.password == nil else { throw E.invalidOrigin }
            guard c.path == "/pair" || c.path == "/pair/" else { throw E.notPairLink }
            let origin = try PairingPayload.origin(scheme: scheme, host: host, port: c.port, allowInsecureLoopback: allowInsecureLoopback)
            return PairingLink(payload: try payload(origin: origin, fields: fragmentFields(c.percentEncodedFragment)), form: .web)
        default:
            throw E.wrongScheme
        }
    }

    /// `t` is required; `p` names the phone. An older link carries `r` (a rig id) instead, which nothing needs any more.
    private static func payload(origin: URL, fields: [String: String]) throws -> PairingPayload {
        guard let token = fields["t"], !token.isEmpty else { throw PairingPayload.ParseError.missingField("t") }
        let phone = fields["p"].flatMap { $0.isEmpty ? nil : $0 }
        guard phone != nil || !(fields["r"] ?? "").isEmpty else { throw PairingPayload.ParseError.missingField("p") }
        return PairingPayload(origin: origin, phoneId: phone, token: token)
    }

    /// `p=a&t=b` → ["p": "a", "t": "b"], percent-decoded; the first occurrence of a key wins.
    static func fragmentFields(_ fragment: String?) -> [String: String] {
        var out: [String: String] = [:]
        for pair in (fragment ?? "").split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let key = String(kv[0]).removingPercentEncoding ?? String(kv[0])
            let value = kv.count > 1 ? (String(kv[1]).removingPercentEncoding ?? String(kv[1])) : ""
            if out[key] == nil { out[key] = value }
        }
        return out
    }
}

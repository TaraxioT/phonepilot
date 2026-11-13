import Foundation

/// A phone pairing: which Worker to send frames to, for which rig, with which phone token.
///
/// Two link forms carry it (contracts/src/api.ts):
/// - `https://<worker origin>/pair#r=<rigId>&t=<phoneToken>`: what the website's QR encodes. The camera app opens it
///   as a Universal Link; the origin is the link's own scheme + host + port, and the token sits in the fragment so it
///   never reaches the server.
/// - `phonebridge://pair?u=<urlencoded worker origin>&r=<rigId>&t=<phoneToken>`: the older custom scheme.
public struct PairingPayload: Equatable, Sendable, Codable {
    public let origin: URL
    public let rigId: String
    public let token: String

    public enum ParseError: Error, Equatable {
        case wrongScheme, notPairLink, missingField(String), invalidOrigin, insecureOrigin
    }

    /// Origins whose https pairing links pair at once, without a confirmation (the app's own Worker, which is also the
    /// Associated Domain, so iOS only opens such links in this app when the domain vouches for it).
    public static let knownOrigins: [URL] = [URL(string: "https://esp-auto.mathew.workers.dev")!]

    public init(origin: URL, rigId: String, token: String) {
        self.origin = origin
        self.rigId = rigId
        self.token = token
    }

    /// Parses either link form. `allowInsecureLoopback` additionally accepts `http://localhost` / `http://127.0.0.1`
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
        out.port = port
        guard let url = out.url else { throw ParseError.invalidOrigin }
        return url
    }

    static func isLoopback(_ host: String) -> Bool { host == "localhost" || host == "127.0.0.1" }

    /// `wss://<host>/ws/phone?rig=<rigId>` (`ws://` for a loopback http origin); the token goes in the Authorization header.
    public var phoneSocketURL: URL {
        var c = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        c.scheme = c.scheme == "http" ? "ws" : "wss"
        c.path = "/ws/phone"
        c.queryItems = [URLQueryItem(name: "rig", value: rigId)]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url!
    }
}

/// A parsed pairing link and which form it came in.
public struct PairingLink: Equatable, Sendable {
    public enum Form: Equatable, Sendable {
        /// `https://<origin>/pair#r=…&t=…`
        case web
        /// `phonebridge://pair?u=…&r=…&t=…`
        case customScheme
    }

    public let payload: PairingPayload
    public let form: Form

    public init(payload: PairingPayload, form: Form) {
        self.payload = payload
        self.form = form
    }

    /// True for an https link from one of `known`: it pairs without asking. Custom-scheme links can be fired by any web
    /// page, so they always ask, whatever origin they name.
    public func isTrusted(known: [URL] = PairingPayload.knownOrigins) -> Bool {
        form == .web && known.contains(payload.origin)
    }

    public static func parse(_ uri: String, allowInsecureLoopback: Bool = false) throws -> PairingLink {
        typealias E = PairingPayload.ParseError
        guard let c = URLComponents(string: uri.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = c.scheme?.lowercased() else { throw E.wrongScheme }
        switch scheme {
        case "phonebridge":
            guard c.host == "pair" else { throw E.notPairLink }
            func field(_ name: String) throws -> String {
                guard let v = c.queryItems?.first(where: { $0.name == name })?.value, !v.isEmpty else { throw E.missingField(name) }
                return v
            }
            let origin = try PairingPayload.normalizeOrigin(field("u"), allowInsecureLoopback: allowInsecureLoopback)
            return PairingLink(payload: PairingPayload(origin: origin, rigId: try field("r"), token: try field("t")), form: .customScheme)
        case "https", "http":
            guard let host = c.host, !host.isEmpty, c.user == nil, c.password == nil else { throw E.invalidOrigin }
            guard c.path == "/pair" || c.path == "/pair/" else { throw E.notPairLink }
            let origin = try PairingPayload.origin(scheme: scheme, host: host, port: c.port, allowInsecureLoopback: allowInsecureLoopback)
            let fields = fragmentFields(c.percentEncodedFragment)
            func field(_ name: String) throws -> String {
                guard let v = fields[name], !v.isEmpty else { throw E.missingField(name) }
                return v
            }
            return PairingLink(payload: PairingPayload(origin: origin, rigId: try field("r"), token: try field("t")), form: .web)
        default:
            throw E.wrongScheme
        }
    }

    /// `r=a&t=b` → ["r": "a", "t": "b"], percent-decoded; the first occurrence of a key wins.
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

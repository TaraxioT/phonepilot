import Foundation

/// The phone pairing link the Worker hands out:
/// `phonebridge://pair?u=<urlencoded worker origin>&r=<rigId>&t=<phoneToken>`.
public struct PairingPayload: Equatable, Sendable, Codable {
    public let origin: URL
    public let rigId: String
    public let token: String

    public enum ParseError: Error, Equatable {
        case wrongScheme, notPairLink, missingField(String), invalidOrigin, insecureOrigin
    }

    public init(origin: URL, rigId: String, token: String) {
        self.origin = origin
        self.rigId = rigId
        self.token = token
    }

    public static func parse(_ uri: String) throws -> PairingPayload {
        guard let c = URLComponents(string: uri.trimmingCharacters(in: .whitespacesAndNewlines)) else { throw ParseError.wrongScheme }
        guard c.scheme?.lowercased() == "phonebridge" else { throw ParseError.wrongScheme }
        guard c.host == "pair" else { throw ParseError.notPairLink }
        func field(_ name: String) throws -> String {
            guard let v = c.queryItems?.first(where: { $0.name == name })?.value, !v.isEmpty else { throw ParseError.missingField(name) }
            return v
        }
        let origin = try normalizeOrigin(field("u"))
        return PairingPayload(origin: origin, rigId: try field("r"), token: try field("t"))
    }

    /// Accepts `https://host[:port][/]` only.
    static func normalizeOrigin(_ raw: String) throws -> URL {
        guard let c = URLComponents(string: raw), let scheme = c.scheme?.lowercased(), let host = c.host, !host.isEmpty else {
            throw ParseError.invalidOrigin
        }
        guard scheme == "https" else { throw ParseError.insecureOrigin }
        guard c.path.isEmpty || c.path == "/", c.query == nil, c.fragment == nil, c.user == nil else { throw ParseError.invalidOrigin }
        var out = URLComponents()
        out.scheme = "https"
        out.host = host.lowercased()
        out.port = c.port
        guard let url = out.url else { throw ParseError.invalidOrigin }
        return url
    }

    /// `wss://<host>/ws/phone?rig=<rigId>`; the token goes in the Authorization header.
    public var phoneSocketURL: URL {
        var c = URLComponents(url: origin, resolvingAgainstBaseURL: false)!
        c.scheme = "wss"
        c.path = "/ws/phone"
        c.queryItems = [URLQueryItem(name: "rig", value: rigId)]
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return c.url!
    }
}

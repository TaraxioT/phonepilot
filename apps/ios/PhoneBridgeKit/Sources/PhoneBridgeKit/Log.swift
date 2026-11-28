import os

/// Unified logging for PhoneBridge (Console.app / `log stream`): subsystem `<bundle prefix>.phonebridge`
/// (SharedConfig.appIdentifier, from the App Group).
/// Values that aren't secret are logged `.public` so they show on a device without a profile; the phone token, the
/// Clicker's bridge token and Wi-Fi passwords are never logged.
public enum Log {
    public static let subsystem = SharedConfig.appIdentifier
    /// Attach Clicker: phases, route, picker results, what the Clicker said, every exit.
    public static let attach = Logger(subsystem: subsystem, category: "attach")
    /// AccessorySetupKit session and CoreBluetooth link events.
    public static let ble = Logger(subsystem: subsystem, category: "ble")
    /// `/app/*` calls and their results.
    public static let api = Logger(subsystem: subsystem, category: "api")
    /// Setup-progress reports: queued, sent, failed, dropped.
    public static let setup = Logger(subsystem: subsystem, category: "setup")
}

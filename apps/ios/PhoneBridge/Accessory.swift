@preconcurrency import AccessorySetupKit
@preconcurrency import CoreBluetooth
import NetworkExtension
import PhoneBridgeKit
import SwiftUI
import UIKit

// The system side of Attach Clicker: the AccessorySetupKit picker (iOS 18.4+) that finds the Clicker by its setup
// service (firmware LEDGER F-46), and a CoreBluetooth connection to that service on the accessory the picker added.
// With AccessorySetupKit declared in Info.plist, CoreBluetooth only ever sees accessories the person picked, and iOS
// asks no separate Bluetooth permission.

enum AccessorySupport {
    /// AccessorySetupKit with `.bluetoothHID` needs iOS 18.4.
    static var available: Bool {
        if #available(iOS 18.4, *) { true } else { false }
    }
}

// MARK: - Picker

@MainActor final class ClickerPicker: AccessoryPicking {
    private let session = ASAccessorySession()
    private var activated = false
    private var waiting: CheckedContinuation<PickResult, Never>?
    private var picked: ASAccessory?
    /// An accessory was added during the current pick (only then does `accessoryChanged` count: before that it is an
    /// accessory from an earlier attach changing state, not the person's pick).
    private var addedThisPick = false
    private var pickNumber = 0
    private let log = Log.ble

    init() {}

    deinit { session.invalidate() }

    private func activate() {
        guard !activated else { return }
        activated = true
        log.notice("ASK: activating the accessory session")
        session.activate(on: .main) { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
        }
    }

    private static func describe(_ a: ASAccessory?) -> String {
        guard let a else { return "none" }
        return "\"\(a.displayName)\" bluetoothIdentifier=\(a.bluetoothIdentifier?.uuidString ?? "nil") state=\(a.state.rawValue)"
    }

    private func handle(_ event: ASAccessoryEvent) {
        let e = event.error as NSError?
        log.notice("""
            ASK event \(event.eventType.rawValue, privacy: .public) accessory=\(Self.describe(event.accessory), privacy: .public) \
            error=\(e.map { "\($0.domain) \($0.code) \($0.localizedDescription)" } ?? "nil", privacy: .public) waiting=\(self.waiting != nil, privacy: .public)
            """)
        switch event.eventType {
        case .activated:
            let known = session.accessories.map { Self.describe($0) }.joined(separator: "; ")
            log.notice("ASK: activated; accessories already added to this app: \(known.isEmpty ? "none" : known, privacy: .public)")
        case .accessoryAdded:
            addedThisPick = true
            take(event.accessory)
        case .accessoryChanged:
            guard addedThisPick else {
                log.notice("ASK: change of an accessory added earlier; not the person's pick, ignored")
                return
            }
            take(event.accessory)
        case .accessoryRemoved:
            log.notice("ASK: an accessory was removed: \(Self.describe(event.accessory), privacy: .public)")
        case .pickerSetupFailed:
            finish(Self.result(for: event.error))
        case .pickerDidDismiss:
            // The added event can trail the dismissal: give it a moment before calling it cancelled.
            let number = pickNumber
            Task { [weak self] in
                try? await Task.sleep(for: .seconds(1.5))
                guard let self, self.pickNumber == number, self.waiting != nil else { return }
                if self.addedThisPick {
                    self.log.error("ASK: the picker closed after adding an accessory without a Bluetooth identifier")
                    self.finish(.failed("iOS added the Phonepilot Keyboard but didn't open Bluetooth to it. Try again."))
                } else {
                    self.log.notice("ASK: the picker closed without a pick")
                    self.finish(.cancelled)
                }
            }
        default:
            break
        }
    }

    private func take(_ a: ASAccessory?) {
        guard let a, waiting != nil else { return }
        guard a.bluetoothIdentifier != nil else {
            log.notice("ASK: accessory \(Self.describe(a), privacy: .public) has no Bluetooth identifier yet; waiting for a change")
            return
        }
        picked = a
        finish(.picked(name: a.displayName))
    }

    private func finish(_ r: PickResult) {
        guard let w = waiting else {
            log.debug("ASK: result \(String(describing: r), privacy: .public) after the pick ended; ignored")
            return
        }
        log.notice("ASK: pick \(self.pickNumber) result \(String(describing: r), privacy: .public); picked \(Self.describe(self.picked), privacy: .public)")
        waiting = nil
        w.resume(returning: r)
    }

    static func result(for error: Error?) -> PickResult {
        guard let e = error as NSError?, e.domain == ASErrorDomain else {
            Log.ble.error("ASK: error outside ASErrorDomain: \(String(describing: error), privacy: .public)")
            return .failed("The Phonepilot Keyboard couldn't be added. Try again.")
        }
        Log.ble.error("ASK: error \(e.code, privacy: .public): \(e.localizedDescription, privacy: .public)")
        switch ASError.Code(rawValue: e.code) {
        case .userCancelled: return .cancelled
        case .discoveryTimeout: return .notFound
        case .connectionFailed: return .failed("Attaching over Bluetooth didn't finish. Keep the Phonepilot Keyboard close and try again.")
        case .pickerRestricted: return .blocked("Open Phonepilot on screen, then try again.")
        case .userRestricted: return .blocked("Bluetooth for Phonepilot is off. Turn it on in Settings → Phonepilot.")
        case .pickerAlreadyActive: return .blocked("The Bluetooth list is already open. Close it, then try again.")
        default: return .failed("The Phonepilot Keyboard couldn't be added (iOS error \(e.code)). Try again.")
        }
    }

    func pick(timeout: Duration) async -> PickResult {
        activate()
        if waiting != nil { finish(.cancelled) }
        pickNumber += 1
        var options: ASAccessory.SupportOptions = [.bluetoothPairingLE]
        if #available(iOS 18.4, *) { options.insert(.bluetoothHID) }
        // One display item per advertised name: a descriptor takes one name substring, and a Keyboard advertises
        // "Phonepilot" from fw 0.3.7, "Tappet Keyboard" on 0.3.6 and "Clicker-XXXX-M" before (ClickerBleName.pickerSubstrings). Each keeps the
        // setup service UUID: ASK requires an accessory identifier besides it, or showPicker crashes the app in
        // _validateDiscoveryDescriptor (LEDGER F-46), and every substring must be listed in NSAccessorySetupBluetoothNames
        // (project.yml), or ASK crashes too. A Keyboard advertises one name, so it is listed once.
        let image = ClickerArt.pickerImage()
        let items = ClickerBleName.pickerSubstrings.map { substring in
            let descriptor = ASDiscoveryDescriptor()
            descriptor.bluetoothServiceUUID = CBUUID(string: SetupUUID.service)
            descriptor.bluetoothNameSubstring = substring
            descriptor.supportedOptions = options
            return ASPickerDisplayItem(name: "Phonepilot Keyboard", productImage: image, descriptor: descriptor)
        }
        if #available(iOS 26.0, *) {
            let settings = ASPickerDisplaySettings.default
            settings.discoveryTimeout = ASPickerDisplaySettings.DiscoveryTimeout(rawValue: Double(timeout.components.seconds))
            session.pickerDisplaySettings = settings
        }
        picked = nil
        addedThisPick = false
        log.notice("ASK: pick \(self.pickNumber): showing the picker for service \(SetupUUID.service, privacy: .public), names \(ClickerBleName.pickerSubstrings, privacy: .public), options \(options.rawValue, privacy: .public), timeout \(timeout.components.seconds) s")
        return await withCheckedContinuation { c in
            waiting = c
            session.showPicker(for: items) { [weak self] error in
                MainActor.assumeIsolated {
                    guard let error else {
                        self?.log.notice("ASK: showPicker completed")
                        return
                    }
                    self?.log.error("ASK: showPicker failed: \(String(describing: error), privacy: .public)")
                    self?.finish(Self.result(for: error))
                }
            }
        }
    }

    func connectPicked() async throws(SetupLinkError) -> ClickerSetupLink {
        guard let id = picked?.bluetoothIdentifier else {
            log.error("connect: no picked accessory with a Bluetooth identifier")
            throw .failed("Pick the Phonepilot Keyboard again.")
        }
        log.notice("connect: opening the setup link to \(id.uuidString, privacy: .public)")
        let link = BluetoothSetupLink(peripheralId: id)
        try await link.open()
        return link
    }
}

// MARK: - CoreBluetooth link to the setup service

@MainActor final class BluetoothSetupLink: NSObject, ClickerSetupLink {
    private let peripheralId: UUID
    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var chars: [CBUUID: CBCharacteristic] = [:]
    private var latest: SetupStatus?
    private var latestNetworks: [WifiNetwork]?
    private var closed = false
    /// What `open` is waiting for, for the log (and timeouts).
    private var stage = "idle"
    private let log = Log.ble

    // One pending continuation per kind of operation.
    private var powered: CheckedContinuation<Void, Error>?
    /// Set while a "powered off" report is given time to turn into "on" (see centralManagerDidUpdateState).
    private var offGraceRunning = false
    private static let offGrace: Duration = .seconds(15)
    private var connected: CheckedContinuation<Void, Error>?
    private var discovered: CheckedContinuation<Void, Error>?
    private var subscribed: CheckedContinuation<Void, Error>?
    private var written: CheckedContinuation<Void, Error>?
    private var read: CheckedContinuation<SetupStatus, Error>?
    private var networks: CheckedContinuation<[WifiNetwork], Error>?
    private var watchers: [(id: UUID, until: (SetupStatus) -> Bool, c: CheckedContinuation<SetupStatus, Error>)] = []

    nonisolated private static var service: CBUUID { CBUUID(string: SetupUUID.service) }
    nonisolated private static var statusId: CBUUID { CBUUID(string: SetupUUID.status) }
    nonisolated private static var networksId: CBUUID { CBUUID(string: SetupUUID.networks) }
    nonisolated private static var controlId: CBUUID { CBUUID(string: SetupUUID.control) }

    init(peripheralId: UUID) { self.peripheralId = peripheralId }

    func open() async throws(SetupLinkError) {
        let started = ContinuousClock.now
        do {
            try await withDeadline(.seconds(25)) {
                self.stage = "Bluetooth power-on"
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    self.powered = c
                    self.central = CBCentralManager(delegate: self, queue: .main)
                }
                guard let central = self.central,
                      let p = central.retrievePeripherals(withIdentifiers: [self.peripheralId]).first else {
                    self.log.error("open: retrievePeripherals found no peripheral \(self.peripheralId.uuidString, privacy: .public)")
                    throw SetupLinkError.failed("The Phonepilot Keyboard isn't nearby. Keep it close and try again.")
                }
                self.log.notice("open: peripheral \(p.identifier.uuidString, privacy: .public) name=\(p.name ?? "nil", privacy: .public) keyboardName=\(ClickerBleName.isKeyboard(p.name)) state=\(p.state.rawValue)")
                self.peripheral = p
                p.delegate = self
                self.stage = "connect"
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    self.connected = c
                    central.connect(p)
                }
                self.stage = "service discovery"
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    self.discovered = c
                    p.discoverServices([Self.service])
                }
                // Subscribing needs the encrypted link: this is where iOS finishes pairing.
                for id in [Self.statusId, Self.networksId] {
                    guard let ch = self.chars[id] else {
                        self.log.error("open: characteristic \(id.uuidString, privacy: .public) missing")
                        throw SetupLinkError.failed("This isn't a Phonepilot Keyboard. Pick the Keyboard again.")
                    }
                    self.stage = "subscribe \(id == Self.statusId ? "status" : "networks") (pairing)"
                    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                        self.subscribed = c
                        p.setNotifyValue(true, for: ch)
                    }
                }
                self.stage = "open"
            }
            log.notice("open: setup link ready in \(String(describing: ContinuousClock.now - started), privacy: .public)")
        } catch {
            let e = Self.linkError(error)
            log.error("""
                open failed at \(self.stage, privacy: .public) after \(String(describing: ContinuousClock.now - started), privacy: .public): \
                \(String(describing: error), privacy: .public) → \(String(describing: e), privacy: .public)
                """)
            close()
            throw e
        }
    }

    func send(_ command: SetupCommand) async throws(SetupLinkError) {
        guard let p = peripheral, let ch = chars[Self.controlId] else {
            log.error("write \(command.op, privacy: .public): no link")
            throw .disconnected
        }
        do {
            try await withDeadline(.seconds(10)) {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    self.written = c
                    p.writeValue(command.json(), for: ch, type: .withResponse)
                }
            }
            log.notice("write \(command.op, privacy: .public): ok")
        } catch {
            log.error("write \(command.op, privacy: .public): \(String(describing: error), privacy: .public)")
            throw Self.linkError(error)
        }
    }

    func readStatus() async throws(SetupLinkError) -> SetupStatus {
        do { return try await withDeadline(.seconds(10)) { try await self.readStatusValue() } } catch {
            log.error("read status: \(String(describing: error), privacy: .public)")
            throw Self.linkError(error)
        }
    }

    private func readStatusValue() async throws -> SetupStatus {
        guard let p = peripheral, let ch = chars[Self.statusId] else { throw SetupLinkError.disconnected }
        return try await withCheckedThrowingContinuation { c in
            read = c
            p.readValue(for: ch)
        }
    }

    func scanWifi() async throws(SetupLinkError) -> [WifiNetwork] {
        latestNetworks = nil
        try await send(.scanWifi)
        do {
            return try await withDeadline(.seconds(15)) {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<[WifiNetwork], Error>) in
                    // The notification can land before this runs.
                    if let n = self.latestNetworks { c.resume(returning: n) } else { self.networks = c }
                }
            }
        } catch { throw Self.linkError(error) }
    }

    func waitStatus(timeout: Duration, until: @escaping (SetupStatus) -> Bool) async throws(SetupLinkError) -> SetupStatus {
        if let s = latest, until(s) { return s }
        let id = UUID()
        do {
            return try await withDeadline(timeout, onTimeout: { self.dropWatcher(id) }) {
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<SetupStatus, Error>) in
                    self.watchers.append((id, until, c))
                }
            }
        } catch { throw Self.linkError(error) }
    }

    func close() {
        guard !closed else { return }
        log.notice("close (stage \(self.stage, privacy: .public))")
        closed = true
        failAll(SetupLinkError.disconnected)
        if let p = peripheral { central?.cancelPeripheralConnection(p) }
        central?.delegate = nil
        peripheral?.delegate = nil
    }

    // MARK: Plumbing

    private func dropWatcher(_ id: UUID) {
        if let i = watchers.firstIndex(where: { $0.id == id }) {
            watchers.remove(at: i).c.resume(throwing: SetupLinkError.timeout)
        }
    }

    private func got(_ s: SetupStatus) {
        latest = s
        var keep: [(id: UUID, until: (SetupStatus) -> Bool, c: CheckedContinuation<SetupStatus, Error>)] = []
        for w in watchers { if w.until(s) { w.c.resume(returning: s) } else { keep.append(w) } }
        watchers = keep
    }

    private func failAll(_ e: Error) {
        for c in [powered, connected, discovered, subscribed, written] { c?.resume(throwing: e) }
        powered = nil; connected = nil; discovered = nil; subscribed = nil; written = nil
        read?.resume(throwing: e); read = nil
        networks?.resume(throwing: e); networks = nil
        for w in watchers { w.c.resume(throwing: e) }
        watchers = []
    }

    /// Runs `op`; after `d` the pending operation is failed with `.timeout` (its continuation resumed by `onTimeout`
    /// or by failing every pending one) so nothing waits forever.
    private func withDeadline<T>(_ d: Duration, onTimeout: (() -> Void)? = nil, _ op: @escaping () async throws -> T) async throws -> T {
        let timer = Task { [weak self] in
            try await Task.sleep(for: d)
            guard let self else { return }
            if let onTimeout { onTimeout() } else { self.timeOutPending() }
        }
        defer { timer.cancel() }
        return try await op()
    }

    private func timeOutPending() {
        log.error("timeout waiting for \(self.stage, privacy: .public)")
        let e = SetupLinkError.timeout
        for c in [powered, connected, discovered, subscribed, written] { c?.resume(throwing: e) }
        powered = nil; connected = nil; discovered = nil; subscribed = nil; written = nil
        read?.resume(throwing: e); read = nil
        networks?.resume(throwing: e); networks = nil
    }

    static func linkError(_ e: Error) -> SetupLinkError {
        if let e = e as? SetupLinkError { return e }
        let ns = e as NSError
        // ATT 0x13 "value not allowed": valid JSON, but a command this firmware doesn't know (claim on fw < 0.3.0).
        if ns.domain == CBATTErrorDomain && ns.code == 0x13 { return .rejected }
        if ns.domain == CBATTErrorDomain && (ns.code == CBATTError.insufficientAuthentication.rawValue
                                             || ns.code == CBATTError.insufficientEncryption.rawValue) {
            return .failed("Attaching over Bluetooth didn't finish. Keep the Phonepilot Keyboard close and try again.")
        }
        if ns.domain == CBErrorDomain { return .disconnected }
        return .failed("The Phonepilot Keyboard didn't answer. Keep it close to this iPhone and try again.")
    }
}

extension BluetoothSetupLink: CBCentralManagerDelegate, CBPeripheralDelegate {
    nonisolated func centralManagerDidUpdateState(_ central: CBCentralManager) {
        let state = central.state
        MainActor.assumeIsolated {
            log.notice("central state \(state.rawValue) (5 = poweredOn, 4 = off, 3 = unauthorized, 2 = unsupported)")
            switch state {
            case .poweredOn: powered?.resume(); powered = nil
            case .poweredOff:
                // Right after AccessorySetupKit adds the Clicker (its "Accessory Paired" sheet still on screen), a new
                // central reports off before it reports on. Only an off that lasts means Bluetooth really is off.
                guard powered != nil, !offGraceRunning else { break }
                offGraceRunning = true
                Task { [weak self] in
                    try? await Task.sleep(for: Self.offGrace)
                    guard let self else { return }
                    self.offGraceRunning = false
                    guard self.powered != nil, self.central?.state == .poweredOff else { return }
                    self.log.error("central stayed off for \(String(describing: Self.offGrace), privacy: .public)")
                    self.powered?.resume(throwing: SetupLinkError.failed("Bluetooth is off. Turn it on in Control Center, then try again."))
                    self.powered = nil
                }
            case .unauthorized: powered?.resume(throwing: SetupLinkError.failed("Bluetooth for Phonepilot is off. Turn it on in Settings → Phonepilot.")); powered = nil
            case .unsupported: powered?.resume(throwing: SetupLinkError.failed("This iPhone can't use Bluetooth here.")); powered = nil
            default: break
            }
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        MainActor.assumeIsolated {
            log.notice("didConnect \(peripheral.identifier.uuidString, privacy: .public)")
            connected?.resume(); connected = nil
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated {
            log.error("didFailToConnect: \(String(describing: error), privacy: .public)")
            connected?.resume(throwing: error ?? SetupLinkError.disconnected); connected = nil
        }
    }

    nonisolated func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        MainActor.assumeIsolated {
            if closed { log.notice("disconnected (closed by the app)") } else {
                log.error("disconnected at \(self.stage, privacy: .public): \(String(describing: error), privacy: .public)")
            }
            failAll(SetupLinkError.disconnected)
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        let service = peripheral.services?.first { $0.uuid == Self.service }
        let all = (peripheral.services ?? []).map(\.uuid.uuidString).joined(separator: ",")
        MainActor.assumeIsolated {
            log.notice("services: [\(all, privacy: .public)] error=\(String(describing: error), privacy: .public)")
            guard error == nil, let service else {
                discovered?.resume(throwing: error ?? SetupLinkError.failed("This isn't a Phonepilot Keyboard. Pick the Keyboard again."))
                discovered = nil
                return
            }
            peripheral.discoverCharacteristics([Self.statusId, Self.networksId, Self.controlId], for: service)
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        let found = service.characteristics ?? []
        MainActor.assumeIsolated {
            log.notice("characteristics: [\(found.map(\.uuid.uuidString).joined(separator: ","), privacy: .public)] error=\(String(describing: error), privacy: .public)")
            for ch in found { chars[ch.uuid] = ch }
            if let error { discovered?.resume(throwing: error) } else { discovered?.resume() }
            discovered = nil
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateNotificationStateFor characteristic: CBCharacteristic, error: Error?) {
        let uuid = characteristic.uuid.uuidString
        MainActor.assumeIsolated {
            if let error { log.error("subscribe \(uuid, privacy: .public): \(String(describing: error), privacy: .public)") }
            else { log.notice("subscribe \(uuid, privacy: .public): ok") }
            if let error { subscribed?.resume(throwing: error) } else { subscribed?.resume() }
            subscribed = nil
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        MainActor.assumeIsolated {
            if let error { written?.resume(throwing: error) } else { written?.resume() }
            written = nil
        }
    }

    nonisolated func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        let uuid = characteristic.uuid
        let value = characteristic.value ?? Data()
        MainActor.assumeIsolated {
            if uuid == Self.statusId {
                if let error {
                    log.error("status value: \(String(describing: error), privacy: .public)")
                    read?.resume(throwing: error); read = nil; return
                }
                guard let s = SetupStatus.decode(value) else {
                    log.debug("status value of \(value.count) bytes didn't decode; reading the whole value")
                    // A notification cut off at the MTU (F-30): read the whole value.
                    if let ch = chars[Self.statusId] { peripheral.readValue(for: ch) }
                    return
                }
                log.notice("status: \(s.logLine, privacy: .public)")
                read?.resume(returning: s); read = nil
                got(s)
            } else if uuid == Self.networksId {
                guard error == nil, let list = WifiNetworkList.decode(value) else {
                    if error == nil, let ch = chars[Self.networksId] { peripheral.readValue(for: ch) }
                    return
                }
                latestNetworks = list.networks
                networks?.resume(returning: list.networks); networks = nil
            }
        }
    }
}

// MARK: - This iPhone's Wi-Fi

enum PhoneWifi {
    /// The network this iPhone is on, when iOS tells the app (it needs the Wi-Fi information capability and location
    /// access; without them this is nil and the person picks from the Clicker's list).
    static func currentSSID() async -> String? {
        await withCheckedContinuation { c in
            NEHotspotNetwork.fetchCurrent { network in c.resume(returning: network?.ssid) }
        }
    }
}

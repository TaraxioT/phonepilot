// Bluetooth setup service (F6), device side: a GATT service on the HID peripheral with `status`, `networks` and
// `control` characteristics (contracts/src/setup.ts). Every characteristic needs an encrypted (bonded) link.
// `control` writes are parsed in the BLE host task (bad JSON → ATT error 0x80, schema mismatch → 0x13) and run in loop().
#pragma once
#include <cstdint>
#include <functional>

class NimBLEServer;
class Settings;
class BleHid;
class WsClient;

namespace blesetup {

constexpr const char* kServiceUuid = "7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f00";
constexpr const char* kStatusUuid = "7b1e0002-5a3c-4c8e-9f2a-3d6b8e1c4f00";
constexpr const char* kNetworksUuid = "7b1e0003-5a3c-4c8e-9f2a-3d6b8e1c4f00";
constexpr const char* kControlUuid = "7b1e0004-5a3c-4c8e-9f2a-3d6b8e1c4f00";

/** ATT errors for a rejected `control` write. */
constexpr int kAttBadJson = 0x80;        // application error: not JSON
constexpr int kAttInvalid = 0x13;        // Value Not Allowed: JSON that is not a SetupCommand
constexpr int kAttBusy = 0x81;           // application error: command queue full

struct Deps {
  Settings* settings = nullptr;
  BleHid* hid = nullptr;
  WsClient* ws = nullptr;
  /** Restarts the board after `delayMs` (so the write response and notifications go out first). */
  std::function<void(uint32_t delayMs)> restart;
};

/** Adds the service to the server; pass as BleHid::addServices (runs before the server starts). */
void attach(NimBLEServer* server);
/** Registers Wi-Fi event handlers. Call before provisioning::begin() so the first join is tracked. */
void begin(const Deps& deps);
/** Runs queued commands, finishes Wi-Fi scans, and notifies `status` when it changes. */
void loop(uint32_t nowMs);

}  // namespace blesetup

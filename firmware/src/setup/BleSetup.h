// Bluetooth setup service (F6), device side: a GATT service on the HID peripheral with `status`, `networks` and
// `control` characteristics (contracts/src/setup.ts). Every characteristic needs an encrypted (bonded) link.
// `control` writes are parsed in the BLE host task (bad JSON → ATT error 0x80, schema mismatch → 0x13) and run in loop().
// fw 0.3.4 (F-55): the same commands also arrive as `setup <json>` lines on the serial console (serialInput) and go
// through the same queue and handlers; the answers are printed as setup-ok / -err / -status / -networks lines.
#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include "bond/PhoneBonds.h"
#include "setup/SetupProto.h"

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
  /** fw 0.3.0 `claim`: the encrypted link with identity `peer` says it is phone `phoneId` (loop context). */
  std::function<void(const std::string& phoneId, const bonds::Addr& peer)> claim;
  /** fw 0.3.0: the phone id of the current link for SetupStatus.phoneId ("" when unknown). */
  std::function<std::string()> peerPhone;
  /** fw 0.3.4 serial setup: the hello name ("Phonepilot Keyboard F429"), whether pairing mode is on, and the serial `pair` op
   *  (pairing mode on as a single B click does; nothing when it is already on). All run in loop context. */
  std::function<std::string()> name;
  std::function<bool()> pairing;
  std::function<void()> pair;
  /** fw 0.3.5 (F-56): `forget` (Bluetooth or serial) also erases every stored unlock code. */
  std::function<void()> forgetSecrets;
};

/** Adds the service to the server; pass as BleHid::addServices (runs before the server starts). */
void attach(NimBLEServer* server);
/** Registers Wi-Fi event handlers. Call before provisioning::begin() so the first join is tracked. */
void begin(const Deps& deps);
/** Runs queued commands, finishes Wi-Fi scans, and notifies `status` when it changes. */
void loop(uint32_t nowMs);
/** A serial console line (loop context). Returns false when it is not a `setup` line (the caller handles it);
 *  otherwise queues the command and prints `setup-ok <op>` or `setup-err …`. `truncated`: the line was cut. */
bool serialInput(const std::string& line, bool truncated);
/** The Wi-Fi state SetupStatus reports (the screen shows the same). */
bridgesetup::WifiState wifiState();

}  // namespace blesetup

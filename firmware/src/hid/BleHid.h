// BLE HID device (NimBLE) in one of three pointer modes. Device only (not built for native tests).
#pragma once
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include "bond/Links.h"
#include "bond/PhoneBonds.h"
#include "hid/AdvPayload.h"
#include "hid/IHid.h"
#include "store/PointerMode.h"

class NimBLECharacteristic;
class NimBLEServer;

class BleHid : public IHid {
 public:
  /** Starts the HID service and advertising as `Phonepilot Keyboard XXXX-<M>` (fw 0.3.7; `Tappet Keyboard` 0.3.6, `Clicker-` before) with a per-mode static random address. */
  bool begin(PointerMode m);
  /** Call from the main loop: dispatches connection changes to onConnChange in loop context. */
  void loop();

  bool connected() override { return ready_.load(); }
  void key(uint8_t usage, uint8_t mods) override;
  void consumer(uint16_t usage) override;
  void touch(bool down, uint16_t x, uint16_t y) override;
  void absMouse(uint8_t buttons, uint16_t x, uint16_t y) override;
  void relMouse(uint8_t buttons, int8_t dx, int8_t dy) override;
  void releaseAll() override;

  PointerMode mode() const { return mode_; }
  const std::string& name() const { return name_; }
  /** Wi-Fi/BT base MAC as text, aa:bb:cc:dd:ee:ff. */
  const std::string& mac() const { return mac_; }
  /** Address the HID peer connected from ("" when none). A setup-only link is never the peer (F-47). */
  std::string peer() const;
  /** Identity address of the HID peer; empty mac when none. */
  bonds::Addr peerId() const;

  /**
   * Applies a link policy (fw 0.3.0 select_phone, fw 0.3.2 pairing mode). Loop context. Only → white list of the
   * allowed identities + connect-white-list-only advertising while no link is open (the controller resolves the
   * phones' private addresses with the bonded IRKs); Any / NewFor / pairing → open advertising. An HID peer the policy does not admit is
   * dropped and an admitted setup-only link takes its place; every new link meets bonds::gate once it is encrypted
   * (onAuthenticationComplete). F-36, F-47.
   */
  void setPolicy(const bonds::LinkPolicy& p);
  /** True when NimBLE still holds a bond for this identity. */
  bool isBonded(const bonds::Addr& a) const;
  /** Links dropped by the gate since boot (diagnostics). */
  uint32_t rejected() const { return rejected_.load(); }

  std::function<void(bool)> onConnChange;
  /** Set before begin(): adds more GATT services (the setup service) before the server starts. */
  std::function<void(NimBLEServer*)> addServices;
  /** Set before begin(): the setup service UUID: advert::build puts it in the scan response in every mode and state (the advert itself is full). */
  std::string scanResponseUuid;
  NimBLEServer* server() const { return server_; }

  // Called from NimBLE callbacks (host task).
  /** A connection came up. False when both slots are taken (the caller disconnects it). */
  bool linkUp(uint16_t handle, const std::string& peer);
  /** A connection went down. */
  void linkDown(uint16_t handle);
  /** A link encrypted: the gate (bonds::gate) decides HID peer, setup-only or drop; Drop is disconnected here. */
  bonds::Verdict linkEncrypted(uint16_t handle, const std::string& peer, const bonds::Addr& id);

 private:
  PointerMode mode_ = PointerMode::RelMouse;
  std::string name_, mac_;
  bonds::LinkPolicy policy_;
  bonds::LinkTable links_;
  mutable std::mutex mu_;  // links_, policy_ (NimBLE host task vs loop)
  bonds::FilterCycle cycle_;            // loop context
  std::atomic<bool> advFiltered_{false};  // what advertising uses now
  std::atomic<bool> filterWorked_{false}; // an allowed phone came in through the filter (host task → loop)
  std::atomic<uint16_t> hidHandle_{bonds::kNoHandle};  // the HID peer's connection: the only one that gets reports
  std::atomic<uint32_t> gen_{0};        // links_.generation(), for loop() without the lock
  uint32_t reportedGen_ = 0;
  uint32_t advRetryAt_ = 0;             // loop context: a failed advertising start is retried from then on
  bool advFailLogged_ = false;
  bool advLoggedOn_ = false;            // last "BLE adv on/off" logged (the live-test trail)
  /** Copies the HID peer out of links_ into the atomics (mu_ held). */
  void syncLocked();
  void disconnect(const std::vector<uint16_t>& handles, const char* why);
  /** Loop context: makes advertising match bonds::planAdvertising (on/off, filtered/open). */
  void updateAdvertising(bool force);
  advert::State advState() const;
  bool applyAdvData();
  std::atomic<uint32_t> rejected_{0};
  NimBLEServer* server_ = nullptr;
  NimBLECharacteristic* kbd_ = nullptr;
  NimBLECharacteristic* cons_ = nullptr;
  NimBLECharacteristic* ptr_ = nullptr;
  uint16_t lastX_ = 0, lastY_ = 0;
  std::atomic<bool> ready_{false};
  bool reported_ = false;
};

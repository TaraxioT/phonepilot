// BLE HID device (NimBLE) in one of three pointer modes. Device only (not built for native tests).
#pragma once
#include <atomic>
#include <functional>
#include <mutex>
#include <string>
#include "bond/PhoneBonds.h"
#include "hid/AdvPayload.h"
#include "hid/IHid.h"
#include "store/PointerMode.h"

class NimBLECharacteristic;
class NimBLEServer;

class BleHid : public IHid {
 public:
  /** Starts the HID service and advertising as `Clicker-XXXX-<M>` with a per-mode static random address. */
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
  /** Peer address of the current connection ("" when none). */
  std::string peer() const;
  /** Identity address of the current (encrypted) HID peer; empty mac when none. */
  bonds::Addr peerId() const;

  /**
   * Applies a link policy (fw 0.3.0, select_phone / attach mode). Loop context. Only → white list of the allowed
   * identities + connect-white-list-only advertising (the controller resolves the phones' private addresses with the
   * bonded IRKs); Any / NewFor → open advertising. Either way every connected peer the policy does not admit is
   * dropped, and the same gate runs on every new link once it is encrypted (onAuthenticationComplete).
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
  void setLink(bool up, const std::string& peer, const bonds::Addr& id = {});
  /** The gate: may this identity stay connected under the current policy? */
  bool admits(const bonds::Addr& id) const;
  /** An admitted link came up; notes whether the white list filter let it in. */
  void admitted() { if (advFiltered_.load()) filterWorked_.store(true); }
  void countRejected() { rejected_++; }

 private:
  PointerMode mode_ = PointerMode::RelMouse;
  std::string name_, mac_, peer_;
  bonds::Addr peerId_;
  bonds::LinkPolicy policy_;
  mutable std::mutex mu_;  // peer_, peerId_, policy_ (NimBLE host task vs loop)
  bonds::FilterCycle cycle_;            // loop context
  std::atomic<bool> advFiltered_{false};  // what advertising uses now
  std::atomic<bool> filterWorked_{false}; // an allowed phone came in through the filter (host task → loop)
  void setAdvFilter(bool on);
  advert::State advState() const;
  bool applyAdvData();
  std::atomic<uint32_t> rejected_{0};
  NimBLEServer* server_ = nullptr;
  NimBLECharacteristic* kbd_ = nullptr;
  NimBLECharacteristic* cons_ = nullptr;
  NimBLECharacteristic* ptr_ = nullptr;
  uint16_t lastX_ = 0, lastY_ = 0;
  std::atomic<bool> ready_{false};
  std::atomic<bool> changed_{false};
  bool reported_ = false;
};

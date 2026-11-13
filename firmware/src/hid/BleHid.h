// BLE HID device (NimBLE) in one of three pointer modes. Device only (not built for native tests).
#pragma once
#include <atomic>
#include <functional>
#include <string>
#include "hid/IHid.h"
#include "store/PointerMode.h"

class NimBLECharacteristic;
class NimBLEServer;

class BleHid : public IHid {
 public:
  /** Starts the HID service and advertising as `PhoneBridge-XXXX-<M>` with a per-mode static random address. */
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

  std::function<void(bool)> onConnChange;
  /** Set before begin(): adds more GATT services (the setup service) before the server starts. */
  std::function<void(NimBLEServer*)> addServices;
  /** Set before begin(): a 128-bit service UUID to put in the scan response (the advert itself is full). */
  std::string scanResponseUuid;
  NimBLEServer* server() const { return server_; }

  // Called from NimBLE callbacks (host task).
  void setLink(bool up, const std::string& peer);

 private:
  PointerMode mode_ = PointerMode::RelMouse;
  std::string name_, mac_, peer_;
  NimBLEServer* server_ = nullptr;
  NimBLECharacteristic* kbd_ = nullptr;
  NimBLECharacteristic* cons_ = nullptr;
  NimBLECharacteristic* ptr_ = nullptr;
  uint16_t lastX_ = 0, lastY_ = 0;
  std::atomic<bool> ready_{false};
  std::atomic<bool> changed_{false};
  bool reported_ = false;
};

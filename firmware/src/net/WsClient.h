// Outbound WebSocket to the Worker: wss://<srv>/ws/bridge?rig=<rig>, Authorization: Bearer <tok>.
// Sends BridgeHello on open and "ping" every 20 s, drops a silent link after 50 s, reconnects with Backoff.
// TLS verifies against the ESP-IDF CA bundle (never setInsecure). Device only.
#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include "net/Backoff.h"
#include "store/Settings.h"

class WsClient {
 public:
  static constexpr uint32_t kPingMs = 20000, kSilentMs = 50000;

  void begin(const Settings& settings);
  void loop(uint32_t nowMs);
  bool connected() const { return open_; }
  bool send(const std::string& text);
  /** Forces a reconnect (used when Wi-Fi drops so the link-down path runs at once). */
  void drop();
  uint32_t reconnects() const { return reconnects_; }

  std::function<std::string()> hello;
  std::function<void(const char*, size_t)> onText;
  std::function<void()> onOpen;
  std::function<void()> onClose;

  void handleEvent(int type, uint8_t* payload, size_t length);

 private:
  void closed();
  static double rand01();
  Backoff backoff_{rand01};
  LinkWatchdog watchdog_{kSilentMs};
  bool open_ = false, started_ = false;
  uint32_t lastPing_ = 0, reconnects_ = 0;
  std::string headers_;
};

// Outbound WebSocket to the Worker: wss://<srv>/ws/bridge?rig=<rig>, Authorization: Bearer <tok>.
// Sends BridgeHello on open and "ping" every 20 s, drops a silent link after 50 s, reconnects with Backoff.
// TLS verifies against the ESP-IDF CA bundle (never setInsecure). Tracks server state for the setup service:
// HTTP 401/403 on the upgrade → auth_failed; no open for 20 s → a dns / connect / tls check. Device only.
#pragma once
#include <cstdint>
#include <functional>
#include <string>
#include "net/Backoff.h"
#include "setup/SetupProto.h"
#include "store/Settings.h"

class WsClient {
 public:
  static constexpr uint32_t kPingMs = 20000, kSilentMs = 50000;

  void begin(const Settings& settings);
  /** New server settings: closes the current socket and connects with them (no-op until begin() ran). */
  void reconfigure(const Settings& settings);
  bool started() const { return started_; }
  void loop(uint32_t nowMs);
  bool connected() const { return open_; }
  bool send(const std::string& text);
  /** Forces a reconnect (used when Wi-Fi drops so the link-down path runs at once). */
  void drop();
  uint32_t reconnects() const { return reconnects_; }
  /** State and err code for SetupStatus.server. */
  const bridgesetup::ServerTracker& server() const { return tracker_; }

  std::function<std::string()> hello;
  std::function<void(const char*, size_t)> onText;
  std::function<void()> onOpen;
  std::function<void()> onClose;

  void handleEvent(int type, uint8_t* payload, size_t length);

 private:
  void closed(const char* reason = nullptr);
  void diagnose();
  static double rand01();
  Backoff backoff_{rand01};
  LinkWatchdog watchdog_{kSilentMs};
  bool open_ = false, started_ = false;
  uint32_t lastPing_ = 0, reconnects_ = 0;
  std::string headers_, host_;
  uint16_t port_ = 0;
  bool secure_ = true;
  bridgesetup::ServerTracker tracker_;
};

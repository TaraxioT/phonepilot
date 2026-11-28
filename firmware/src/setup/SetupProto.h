// Bluetooth setup service, host-testable part: SetupCommand parsing, SetupStatus / WifiNetworkList JSON, error codes
// and the bridge-socket state the status reports. Contract: contracts/src/setup.ts (values are JSON, ≤ 512 bytes).
// fw 0.3.4: setup over USB serial (SerialSetupCommand lines in, setup-ok / -err / -status / -networks lines out; F-55).
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "store/PointerMode.h"

namespace bridgesetup {

constexpr size_t kMaxValueBytes = 512;  // SETUP_MAX_VALUE_BYTES
constexpr size_t kMaxNetworks = 7;      // SETUP_MAX_NETWORKS

// Status and Pair come only from the serial port (SerialSetupCommand); Claim only from Bluetooth.
enum class Op { ScanWifi, SetWifi, SetServer, Reboot, Forget, Claim, Status, Pair };
/** The contract's op name ("scan_wifi", …, "status", "pair"). */
const char* opName(Op op);
struct Command {
  Op op = Op::ScanWifi;
  std::string ssid, password;               // set_wifi
  std::string origin, rigId, bridgeToken;   // set_server
  std::string phoneId;                      // claim (fw 0.3.0)
};
enum class Parse { Ok, BadJson, Invalid };
/** Parses and validates a SetupCommand exactly as the contract's zod schema does (unknown keys are ignored). */
Parse parseCommand(const char* json, size_t len, Command& out);
/** The same for a SerialSetupCommand: adds `status` and `pair`, refuses `claim`. Stricter than the Bluetooth parse
 *  about the text: anything but whitespace after the JSON value is BadJson (as JSON.parse would say). */
Parse parseSerialCommand(const char* json, size_t len, Command& out);

enum class WifiState { Unset, Connecting, Connected, Failed };
enum class ServerState { Unset, Connecting, Online, AuthFailed, Unreachable };
const char* wifiStateName(WifiState s);
const char* serverStateName(ServerState s);

struct Status {
  std::string fw;
  PointerMode mode = PointerMode::RelMouse;
  WifiState wifi = WifiState::Unset;
  std::string ssid, ip;  // omitted when empty; ssid also omitted when it is not valid UTF-8
  bool hasRssi = false;
  int rssi = 0;
  ServerState server = ServerState::Unset;
  std::string rigId, err;  // omitted when empty
  bool bleConnected = false;
  std::string phoneId;  // fw 0.3.0: the phone this link is claimed as; omitted when empty
};
/** SetupStatus JSON. `withRssi=false` leaves rssi out (used to notice changes without notifying on every dBm). */
std::string statusJson(const Status& s, bool withRssi = true);

struct RawNetwork {
  std::string ssid;
  int rssi;
  bool secure;
};
/** WifiNetworkList JSON: hidden (empty) and non-UTF-8 SSIDs dropped, one entry per SSID (strongest), strongest first,
 *  at most 7, trimmed further until the value fits in 512 bytes. */
std::string networksJson(std::vector<RawNetwork> scan);

// ── setup over USB serial (fw 0.3.4) ──────────────────────────────────────────────────────────────────────────────
/** Longest serial input line kept (characters, without the line ending). A longer line is cut and marked truncated. */
constexpr size_t kSerialLineMax = 2048;
enum class SerialLine { NotSetup, Ok, BadJson, Invalid };
/** One console line (line ending already removed; surrounding whitespace allowed). NotSetup = not a `setup` line,
 *  for the other console commands. A `setup` line that was cut at kSerialLineMax is BadJson whatever it holds. */
SerialLine parseSerialLine(const std::string& line, bool truncated, Command& out);
/** "setup-ok <op>" */
std::string serialOkLine(Op op);
/** "setup-err bad_json|invalid|busy" (busy = the command queue is full). */
std::string serialErrLine(SerialLine why);
std::string serialBusyLine();
/** SerialSetupStatus JSON = SetupStatus + name (omitted when empty or > 32 bytes) + pairing. */
std::string serialStatusJson(const Status& s, const std::string& name, bool pairing, bool withRssi = true);
/** "setup-status <SerialSetupStatus JSON>" */
std::string serialStatusLine(const Status& s, const std::string& name, bool pairing);
/** "setup-networks <WifiNetworkList JSON>" (the JSON from networksJson). */
std::string serialNetworksLine(const std::string& networksJson);

/** Short err code for an ESP-IDF wifi_err_reason_t (e.g. 15 → "wrong_password", 201 → "no_ap"). */
std::string wifiReasonErr(uint8_t reason);
/** Err code for a socket that closed before it opened, from the WebSockets library's reason text
 *  ("HTTP 401" → "auth_failed", "… HTTP 404" → "http_404"); "" when the reason has no HTTP status. */
std::string closeReasonErr(const char* reason);

bool validUtf8(const std::string& s);

/** Bridge-socket state for SetupStatus.server. Driven by WsClient; time in ms. */
class ServerTracker {
 public:
  static constexpr uint32_t kUnreachableAfterMs = 20000;

  void unset() { state_ = ServerState::Unset; err_.clear(); }
  /** A (re)connect began with new or existing settings. */
  void start(uint32_t now);
  void opened();
  /** The socket closed. `wasOpen` is false for a failed handshake; `reason` is the library's text (may be null). */
  void closed(bool wasOpen, const char* reason, uint32_t now);
  /** True once per failure streak when no open happened for kUnreachableAfterMs: the caller should diagnose
   *  (dns / connect / tls) and call unreachable(err). */
  bool needsDiagnosis(uint32_t now);
  void unreachable(const std::string& err);

  ServerState state() const { return state_; }
  const std::string& err() const { return err_; }

 private:
  ServerState state_ = ServerState::Unset;
  std::string err_;
  uint32_t since_ = 0;
  bool diagnosed_ = false;
};

}  // namespace bridgesetup

// Wire protocol with the Worker: parse CmdEnvelope, serialize DeviceAck / BridgeHello / BridgeEvent.
// Validation mirrors contracts/src/device.ts exactly; anything zod would reject is BadCommand.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "hw/HwConfig.h"
#include "store/PointerMode.h"

enum class Op : uint8_t {
  Tap, LongPress, Swipe, Type, Key, Consumer, ReleaseAll, SetMode, SetRelCalibration, Ota, Status,
  SelectPhone, Ui, SetHw,  // fw 0.3.0
};

/** `ui` run state (contract: idle | working | done | failed). */
enum class UiRun : uint8_t { Idle, Working, Done, Failed };

struct Command {
  Op op = Op::Status;
  float x = 0, y = 0, x2 = 0, y2 = 0;  // tap/long_press: x,y. swipe: x1→x, y1→y, x2, y2
  uint16_t holdMs = 0, durationMs = 0;
  uint8_t steps = 0, charDelayMs = 0;
  std::string text;
  uint8_t keyUsage = 0, keyMods = 0;   // key: resolved usage and modifier mask (char shift + mods)
  uint16_t consumer = 0;
  PointerMode mode = PointerMode::RelMouse;
  float cpuX = 0, cpuY = 0;
  std::string url, sha256;
  std::string phoneId;                 // select_phone; empty with phoneNull = null
  bool phoneNull = false;
  bool hasKeep = false;                // select_phone `keep` (proposed contract field, F-37): server's phone ids
  std::vector<std::string> keep;
  std::string uiPhone, uiTask;         // ui: printable ASCII (≤ 24 / ≤ 64)
  std::string uiPhoneId;               // ui: the phone `uiPhone` names (optional; fw 0.3.2, F-48)
  bool uiHasPhoneId = false;
  UiRun uiRun = UiRun::Idle;
  bool uiHasTask = false;
  int16_t uiStep = -1;                 // -1 = absent
  hw::Patch hw;                        // set_hw
};

enum class ParseResult : uint8_t {
  Ok,
  BadCommand,  // has a string id: ack ok:false err:bad_command with that id
  NoId,        // not JSON or no string id: cannot be acked, drop it
};

/** Parses one text frame. `id` is filled whenever the frame carries a string "id", valid or not. */
ParseResult parseEnvelope(const char* json, size_t len, Command& out, std::string& id);

struct Ack {
  std::string id;
  bool ok;
  const char* err;  // contract AckError; ignored when ok. ok:false with no err is sent as "internal".
  uint32_t durMs;
};

/** DeviceAck JSON. `err` is present only when ok is false (never null). */
std::string ackJson(const Ack& a);
std::string helloJson(const char* fw, const std::string& rigId, const std::string& mac, PointerMode mode, bool bleConnected,
                      uint32_t freeHeap);

/** BridgeHello with the fw 0.3.0 fields (name, hw, phones, activePhone, peerPhone). */
struct Hello {
  std::string fw, rigId, mac;
  PointerMode mode = PointerMode::RelMouse;
  bool bleConnected = false;
  uint32_t freeHeap = 0;
  std::string name;                 // BLE name without the mode suffix, e.g. "Clicker-F429"
  hw::Report hw;
  std::vector<std::string> phones;  // ≤ 16
  bool hasActivePhone = false;      // false → "activePhone": null
  std::string activePhone;
  std::string peerPhone;            // "" → omitted
};
std::string helloJson(const Hello& h);
/** BridgeEvent JSON; `detail` omitted when null. */
std::string eventJson(const char* kind, const char* detail);

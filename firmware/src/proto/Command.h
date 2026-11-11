// Wire protocol with the Worker: parse CmdEnvelope, serialize DeviceAck / BridgeHello / BridgeEvent.
// Validation mirrors contracts/src/device.ts exactly; anything zod would reject is BadCommand.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include "store/PointerMode.h"

enum class Op : uint8_t { Tap, LongPress, Swipe, Type, Key, Consumer, ReleaseAll, SetMode, SetRelCalibration, Ota, Status };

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
/** BridgeEvent JSON; `detail` omitted when null. */
std::string eventJson(const char* kind, const char* detail);

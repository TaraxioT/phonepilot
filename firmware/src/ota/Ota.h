// Verified OTA (device only): HTTPS download (CA bundle) → inactive app partition, SHA-256 checked before the
// boot partition is switched. Runs in the main loop; `pump` keeps the WebSocket serviced between chunks.
#pragma once
#include <functional>
#include <string>
#include "ota/OtaVerify.h"

namespace ota {
struct Callbacks {
  std::function<void(const char* kind, const char* detail)> event;  // BridgeEvent kind + detail
  std::function<void()> pump;
};
/** Returns Ok only after the new image is committed; the caller then reboots. */
OtaResult run(const std::string& url, const std::string& sha256, const Callbacks& cb);
}  // namespace ota

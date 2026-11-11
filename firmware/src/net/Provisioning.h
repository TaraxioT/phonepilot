// Wi-Fi provisioning through the WiFiManager captive portal "PhoneBridge-Setup" (non-blocking, BLE keeps running).
// Custom fields: server origin, rigId, bridge token (saved to Settings). BOOT (GPIO0) held 5 s erases Wi-Fi and
// server settings and restarts into the portal. Device only.
#pragma once
#include <cstdint>
#include "store/Settings.h"

namespace provisioning {
/** Connects with saved credentials; opens the portal if there are none, the join fails, or the server is unset. */
void begin(Settings& settings);
void loop(uint32_t nowMs);
bool portalActive();
}  // namespace provisioning

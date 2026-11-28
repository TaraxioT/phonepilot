// Wi-Fi provisioning through the WiFiManager captive portal "Phonepilot-Setup" (was "Tappet-Setup", and "PhoneBridge-Setup" before 2026-11-25) (non-blocking, BLE keeps running).
// Custom fields: server origin, rigId, bridge token (saved to Settings). The B button (BOOT, GPIO0) held 10 s erases
// Wi-Fi and server settings and restarts into the portal (main.cpp, ui::ButtonLogic; 5 s before fw 0.3.0, F-38).
// The Bluetooth setup service (src/setup) is the primary path; the portal is the fallback. Device only.
#pragma once
#include <cstdint>
#include "store/Settings.h"

namespace provisioning {
/** Connects with saved credentials; opens the portal if there are none, the join fails, or the server is unset. */
void begin(Settings& settings);
void loop(uint32_t nowMs);
bool portalActive();
/** Closes the captive portal if it is open (the Bluetooth setup service took over). */
void stopPortal();
/** Erases Wi-Fi credentials and server settings; Bluetooth bonds stay. The caller restarts. */
void forget();
}  // namespace provisioning

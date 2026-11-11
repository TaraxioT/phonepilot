// Pointer modes (contract PointerMode) and the BLE identity each one uses.
#pragma once
#include <cstdint>
#include <string>

enum class PointerMode : uint8_t { Touch = 0, AbsMouse = 1, RelMouse = 2 };

const char* modeName(PointerMode m);
bool parseMode(const char* s, PointerMode& out);
/** BLE name suffix: T (touch), A (abs_mouse), R (rel_mouse). */
char modeSuffix(PointerMode m);
/** `PhoneBridge-XXXX-<M>`; XXXX = last 4 hex digits of the MAC. `mac` is in display order (mac[0] = first octet). */
std::string bleName(const uint8_t mac[6], PointerMode m);
/**
 * Static random BLE address for a mode, derived from the MAC. Output is in NimBLE byte order (out[5] = most
 * significant). iOS caches the HID report map per device, so each mode must look like a different device.
 */
void modeAddress(const uint8_t mac[6], PointerMode m, uint8_t out[6]);

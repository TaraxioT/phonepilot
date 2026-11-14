// Pointer modes (contract PointerMode) and the BLE identity each one uses.
#pragma once
#include <cstdint>
#include <string>

enum class PointerMode : uint8_t { Touch = 0, AbsMouse = 1, RelMouse = 2 };

const char* modeName(PointerMode m);
bool parseMode(const char* s, PointerMode& out);
/** BLE name suffix: T (touch), A (abs_mouse), R (rel_mouse). */
char modeSuffix(PointerMode m);
/** `Clicker-XXXX` (fw ≥ 0.3.0; was PhoneBridge-XXXX); XXXX = last 4 hex digits of the MAC (display order, mac[0] first). */
std::string bleBaseName(const uint8_t mac[6]);
/** `Clicker-XXXX-<M>`: the advertised name, one per mode. */
std::string bleName(const uint8_t mac[6], PointerMode m);
/**
 * Static random BLE address for a mode, derived from the MAC. Output is in NimBLE byte order (out[5] = most
 * significant). iOS caches the HID report map per device, so each mode must look like a different device.
 */
void modeAddress(const uint8_t mac[6], PointerMode m, uint8_t out[6]);

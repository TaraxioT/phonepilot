// Pointer modes (contract PointerMode) and the BLE identity each one uses.
#pragma once
#include <cstdint>
#include <string>

enum class PointerMode : uint8_t { Touch = 0, AbsMouse = 1, RelMouse = 2 };

const char* modeName(PointerMode m);
bool parseMode(const char* s, PointerMode& out);
/** BLE name suffix: T (touch), A (abs_mouse), R (rel_mouse). */
char modeSuffix(PointerMode m);
/** fw 0.3.7 (F-59): the Keyboard's Bluetooth name starts with this (contract BLE_NAME_PREFIX). Too long for the
 *  advertisement, which carries only its first word, `Phonepilot` (contract BLE_ADV_NAME; hid/AdvPayload). Was
 *  `Tappet Keyboard` (0.3.6), `Clicker-` (0.3.0–0.3.5) and `PhoneBridge-` before. */
constexpr const char* kBleNamePrefix = "Phonepilot Keyboard";
/** `Phonepilot Keyboard XXXX` (the hello / serial status name); XXXX = last 4 hex digits of the MAC (display order). */
std::string bleBaseName(const uint8_t mac[6]);
/** `Phonepilot Keyboard XXXX-<M>`: the GAP device name, one per mode. */
std::string bleName(const uint8_t mac[6], PointerMode m);
/** The hello name: the Bluetooth name without its `-<M>` mode suffix ("Phonepilot Keyboard F429-A" → "Phonepilot Keyboard F429"). */
std::string bleHelloName(const std::string& name);
/** What the screen shows of the Keyboard's own name: the part after the prefix ("Phonepilot Keyboard 3B9D-T" → "3B9D-T";
 *  an older "Clicker-3B9D-T" → "3B9D-T"). */
std::string bleSelfName(const std::string& name);
/** The mDNS host (without ".local") for the status page: "Phonepilot Keyboard 3B9D-A" → "phonepilot-3b9d". Lowercase, no
 *  spaces (a host name cannot hold one); an older "Clicker-3B9D-A" → "clicker-3b9d". */
std::string bleHostName(const std::string& name);
/**
 * Static random BLE address for a mode, derived from the MAC. Output is in NimBLE byte order (out[5] = most
 * significant). iOS caches the HID report map per device, so each mode must look like a different device.
 */
void modeAddress(const uint8_t mac[6], PointerMode m, uint8_t out[6]);

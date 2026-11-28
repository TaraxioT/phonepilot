// Advertising payloads (pure, host-testable): the primary advert and the scan response for a mode and advertising state.
// The setup service UUID must be discoverable in every pointer mode and every state (iOS AccessorySetupKit matches it
// by service UUID; LEDGER F-46), so it is built here once and BleHid writes exactly these bytes.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "store/PointerMode.h"

namespace advert {

/** What the controller is doing; the payloads are identical in all of them (that is the invariant the tests pin). */
enum class State : uint8_t {
  Open,      // no filter (no selection, or the white list is in its open window)
  Filtered,  // connect-white-list-only (select_phone)
  Attach,    // B-button pairing mode / select_phone for a phone with no bond here (NewFor policy)
};

constexpr size_t kMaxAdvBytes = 31;
constexpr uint16_t kHidService = 0x1812;
constexpr uint16_t kAppearanceKeyboard = 0x03C1, kAppearanceMouse = 0x03C2;

struct Payload {
  std::vector<uint8_t> adv;   // flags, appearance, HID UUID 0x1812, name (shortened at a space only if it cannot fit)
  std::vector<uint8_t> scan;  // complete list of 128-bit service UUIDs holding the setup UUID (empty when none given)
};

/** "7b1e0001-…" → 16 bytes, little-endian (the on-air order). False when the text is not a UUID. */
bool uuid128LE(const char* text, uint8_t out[16]);
/** Appearance for a mode: keyboard (0x03C1) for touch, mouse (0x03C2) otherwise. */
uint16_t appearance(PointerMode m);
/** Builds both payloads. `setupUuid` empty → no scan response. Never longer than 31 bytes each. */
Payload build(PointerMode m, const std::string& name, const std::string& setupUuid, State s);

}  // namespace advert

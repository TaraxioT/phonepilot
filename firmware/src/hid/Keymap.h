// US-layout keyboard mapping and consumer usages. Pure logic, host-testable.
#pragma once
#include <cstddef>
#include <cstdint>

namespace keymap {
constexpr uint8_t MOD_CTRL = 0x01, MOD_SHIFT = 0x02, MOD_ALT = 0x04, MOD_GUI = 0x08;
constexpr uint8_t MODS_INVALID = 0xFF;

/** US layout. False outside 0x20–0x7E and '\n' (= ENTER). Uppercase and shifted symbols set MOD_SHIFT. */
bool asciiToHid(char c, uint8_t& usage, uint8_t& mods);
/** Contract NamedKey (exact upper-case names). */
bool namedKey(const char* name, uint8_t& usage);
/** Contract KeyName: a NamedKey or one printable ASCII char (uppercase = Shift + key). */
bool keyName(const char* name, uint8_t& usage, uint8_t& mods);
/** CTRL 0x01, SHIFT 0x02, ALT 0x04, GUI 0x08. Returns MODS_INVALID for an unknown name. */
uint8_t modsMask(const char* const* mods, size_t n);
/** Contract ConsumerUsage name → HID consumer usage id (matches CONSUMER_USAGE_IDS). */
bool consumerUsage(const char* name, uint16_t& usage);
}  // namespace keymap

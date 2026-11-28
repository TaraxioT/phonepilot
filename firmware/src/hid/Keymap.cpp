#include "hid/Keymap.h"
#include <cstring>

namespace keymap {
namespace {
struct Sym { char c; uint8_t usage; uint8_t mods; };
// Non-alphanumeric printable characters on a US keyboard (HID Usage Tables, Keyboard/Keypad page 0x07).
constexpr Sym kSymbols[] = {
  {' ', 0x2C, 0}, {'!', 0x1E, MOD_SHIFT}, {'@', 0x1F, MOD_SHIFT}, {'#', 0x20, MOD_SHIFT}, {'$', 0x21, MOD_SHIFT},
  {'%', 0x22, MOD_SHIFT}, {'^', 0x23, MOD_SHIFT}, {'&', 0x24, MOD_SHIFT}, {'*', 0x25, MOD_SHIFT}, {'(', 0x26, MOD_SHIFT},
  {')', 0x27, MOD_SHIFT}, {'-', 0x2D, 0}, {'_', 0x2D, MOD_SHIFT}, {'=', 0x2E, 0}, {'+', 0x2E, MOD_SHIFT},
  {'[', 0x2F, 0}, {'{', 0x2F, MOD_SHIFT}, {']', 0x30, 0}, {'}', 0x30, MOD_SHIFT}, {'\\', 0x31, 0}, {'|', 0x31, MOD_SHIFT},
  {';', 0x33, 0}, {':', 0x33, MOD_SHIFT}, {'\'', 0x34, 0}, {'"', 0x34, MOD_SHIFT}, {'`', 0x35, 0}, {'~', 0x35, MOD_SHIFT},
  {',', 0x36, 0}, {'<', 0x36, MOD_SHIFT}, {'.', 0x37, 0}, {'>', 0x37, MOD_SHIFT}, {'/', 0x38, 0}, {'?', 0x38, MOD_SHIFT},
};
struct Named { const char* name; uint8_t usage; };
constexpr Named kNamed[] = {
  {"ENTER", 0x28}, {"ESC", 0x29}, {"BACKSPACE", 0x2A}, {"TAB", 0x2B}, {"SPACE", 0x2C}, {"HOME", 0x4A},
  {"PAGE_UP", 0x4B}, {"DELETE", 0x4C}, {"END", 0x4D}, {"PAGE_DOWN", 0x4E}, {"RIGHT", 0x4F}, {"LEFT", 0x50},
  {"DOWN", 0x51}, {"UP", 0x52},
};
struct Consumer { const char* name; uint16_t usage; };
// HID Usage Tables, Consumer page 0x0C.
constexpr Consumer kConsumer[] = {
  {"HOME", 0x0223},       // AC Home
  {"BACK", 0x0224},       // AC Back
  {"SEARCH", 0x0221},     // AC Search
  {"VOL_UP", 0x00E9},     // Volume Increment
  {"VOL_DOWN", 0x00EA},   // Volume Decrement
  {"MUTE", 0x00E2},       // Mute
  {"PLAY_PAUSE", 0x00CD}, // Play/Pause
  {"NEXT", 0x00B5},       // Scan Next Track
  {"PREV", 0x00B6},       // Scan Previous Track
  {"EJECT", 0x00B8},      // Eject (iOS: toggles the on-screen keyboard)
  {"POWER", 0x0030},      // Power (fw 0.3.5): locks a phone whose screen is on, wakes one whose screen is off. Inside the
                          // consumer report's declared 0x000-0x3FF range, so the report map is unchanged (F-5, F-56).
};
}  // namespace

bool asciiToHid(char ch, uint8_t& usage, uint8_t& mods) {
  const unsigned char c = (unsigned char)ch;
  mods = 0;
  if (c == '\n') { usage = 0x28; return true; }
  if (c < 0x20 || c > 0x7E) return false;
  if (c >= 'a' && c <= 'z') { usage = 0x04 + (c - 'a'); return true; }
  if (c >= 'A' && c <= 'Z') { usage = 0x04 + (c - 'A'); mods = MOD_SHIFT; return true; }
  if (c >= '1' && c <= '9') { usage = 0x1E + (c - '1'); return true; }
  if (c == '0') { usage = 0x27; return true; }
  for (const auto& s : kSymbols) if (s.c == (char)c) { usage = s.usage; mods = s.mods; return true; }
  return false;
}

bool namedKey(const char* name, uint8_t& usage) {
  if (!name) return false;
  for (const auto& k : kNamed) if (strcmp(k.name, name) == 0) { usage = k.usage; return true; }
  return false;
}

bool keyName(const char* name, uint8_t& usage, uint8_t& mods) {
  if (!name || !name[0]) return false;
  if (!name[1]) {
    if (name[0] == '\n') return false;  // KeyName is printable ASCII only
    return asciiToHid(name[0], usage, mods);
  }
  mods = 0;
  return namedKey(name, usage);
}

uint8_t modsMask(const char* const* mods, size_t n) {
  uint8_t m = 0;
  for (size_t i = 0; i < n; i++) {
    const char* s = mods[i];
    if (!s) return MODS_INVALID;
    if (!strcmp(s, "CTRL")) m |= MOD_CTRL;
    else if (!strcmp(s, "SHIFT")) m |= MOD_SHIFT;
    else if (!strcmp(s, "ALT")) m |= MOD_ALT;
    else if (!strcmp(s, "GUI")) m |= MOD_GUI;
    else return MODS_INVALID;
  }
  return m;
}

bool consumerUsage(const char* name, uint16_t& usage) {
  if (!name) return false;
  for (const auto& k : kConsumer) if (strcmp(k.name, name) == 0) { usage = k.usage; return true; }
  return false;
}
}  // namespace keymap

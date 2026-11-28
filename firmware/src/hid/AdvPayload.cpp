#include "hid/AdvPayload.h"

namespace advert {

namespace {
constexpr uint8_t kFlagsType = 0x01, kUuid16Complete = 0x03, kUuid128Complete = 0x07, kNameShort = 0x08, kNameComplete = 0x09,
                  kAppearanceType = 0x19;
constexpr uint8_t kFlagsGeneralDiscoverable = 0x02;  // what NimBLE's advertising wrote before (F-27)

int hexVal(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

void field(std::vector<uint8_t>& out, uint8_t type, const uint8_t* data, size_t n) {
  out.push_back((uint8_t)(n + 1));
  out.push_back(type);
  out.insert(out.end(), data, data + n);
}
}  // namespace

bool uuid128LE(const char* text, uint8_t out[16]) {
  if (!text) return false;
  uint8_t be[16];
  int n = 0;
  for (const char* p = text; *p; p++) {
    if (*p == '-') continue;
    const int hi = hexVal(*p);
    if (hi < 0 || !p[1]) return false;
    const int lo = hexVal(*++p);
    if (lo < 0 || n >= 16) return false;
    be[n++] = (uint8_t)(hi << 4 | lo);
  }
  if (n != 16) return false;
  for (int i = 0; i < 16; i++) out[i] = be[15 - i];
  return true;
}

uint16_t appearance(PointerMode m) { return m == PointerMode::Touch ? kAppearanceKeyboard : kAppearanceMouse; }

Payload build(PointerMode m, const std::string& name, const std::string& setupUuid, State) {
  Payload p;
  const uint8_t flags = kFlagsGeneralDiscoverable;
  field(p.adv, kFlagsType, &flags, 1);
  const uint16_t a = appearance(m);
  const uint8_t ap[2] = {(uint8_t)(a & 0xFF), (uint8_t)(a >> 8)};
  field(p.adv, kAppearanceType, ap, 2);
  const uint8_t hid[2] = {(uint8_t)(kHidService & 0xFF), (uint8_t)(kHidService >> 8)};
  field(p.adv, kUuid16Complete, hid, 2);
  const size_t room = kMaxAdvBytes - p.adv.size() - 2;  // length + type bytes of the name field
  // A name that does not fit is shortened at its last space that fits, never cut mid-word. From fw 0.3.7 (F-59) the
  // 26-character "Phonepilot Keyboard F429-A" has 18 bytes of room; "Phonepilot Keyboard" (19) does not fit either, so
  // it goes on air as the shortened name "Phonepilot" (contract BLE_ADV_NAME). A name with no such space is cut at the
  // room left.
  size_t n = name.size();
  if (n > room) {
    const size_t sp = name.rfind(' ', room);
    n = sp != std::string::npos && sp > 0 ? sp : room;
  }
  if (n > 0) field(p.adv, n == name.size() ? kNameComplete : kNameShort, (const uint8_t*)name.data(), n);

  uint8_t u[16];
  if (!setupUuid.empty() && uuid128LE(setupUuid.c_str(), u)) field(p.scan, kUuid128Complete, u, 16);
  return p;
}

}  // namespace advert

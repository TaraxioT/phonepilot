// F-46: the setup service UUID is in the scan response in every pointer mode and advertising state; the primary advert
// keeps flags, appearance, HID UUID and the name (shortened to `Phonepilot` from 0.3.7, F-59). Pure payload construction (hid/AdvPayload).
#include <unity.h>
#include <cstring>
#include "hid/AdvPayload.h"
#include "setup/BleSetup.h"  // kServiceUuid is a constexpr, header-only use

namespace {
const PointerMode kModes[] = {PointerMode::Touch, PointerMode::AbsMouse, PointerMode::RelMouse};
const advert::State kStates[] = {advert::State::Open, advert::State::Filtered, advert::State::Attach};
const char* kSetup = "7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f00";

// First AD structure of `type` in `p` (data pointer + length), or false.
bool findAd(const std::vector<uint8_t>& p, uint8_t type, const uint8_t*& data, size_t& n) {
  for (size_t i = 0; i < p.size();) {
    const size_t len = p[i];
    if (len == 0 || i + 1 + len > p.size()) return false;  // malformed
    if (p[i + 1] == type) { data = &p[i + 2]; n = len - 1; return true; }
    i += 1 + len;
  }
  return false;
}
void expectWellFormed(const std::vector<uint8_t>& p) {
  size_t i = 0;
  while (i < p.size()) { TEST_ASSERT_TRUE(p[i] >= 1); i += 1 + p[i]; }
  TEST_ASSERT_EQUAL_UINT32(p.size(), i);
}
}  // namespace

static void test_adv_uuid_little_endian() {
  uint8_t u[16];
  TEST_ASSERT_TRUE(advert::uuid128LE(kSetup, u));
  // 7b 1e 00 01 | 5a 3c | 4c 8e | 9f 2a | 3d 6b 8e 1c 4f 00 reversed:
  const uint8_t le[16] = {0x00, 0x4f, 0x1c, 0x8e, 0x6b, 0x3d, 0x2a, 0x9f, 0x8e, 0x4c, 0x3c, 0x5a, 0x01, 0x00, 0x1e, 0x7b};
  TEST_ASSERT_EQUAL_UINT8_ARRAY(le, u, 16);
  TEST_ASSERT_FALSE(advert::uuid128LE("nope", u));
  TEST_ASSERT_FALSE(advert::uuid128LE("7b1e0001-5a3c-4c8e-9f2a-3d6b8e1c4f", u));
}

static void test_adv_matches_firmware_constant() { TEST_ASSERT_EQUAL_STRING(kSetup, blesetup::kServiceUuid); }

static void test_adv_every_mode_and_state() {
  const uint8_t mac[6] = {0xaa, 0xbb, 0xcc, 0xdd, 0xf4, 0x29};
  uint8_t le[16];
  advert::uuid128LE(blesetup::kServiceUuid, le);
  for (PointerMode m : kModes) {
    const std::string name = bleName(mac, m);
    for (advert::State s : kStates) {
      const advert::Payload p = advert::build(m, name, blesetup::kServiceUuid, s);
      TEST_ASSERT_TRUE(p.adv.size() <= 31);
      TEST_ASSERT_TRUE(p.scan.size() <= 31);
      expectWellFormed(p.adv);
      expectWellFormed(p.scan);

      const uint8_t* d; size_t n;
      TEST_ASSERT_TRUE(findAd(p.scan, 0x07, d, n));  // complete list of 128-bit UUIDs
      TEST_ASSERT_EQUAL_UINT32(16, n);
      TEST_ASSERT_EQUAL_UINT8_ARRAY(le, d, 16);

      TEST_ASSERT_TRUE(findAd(p.adv, 0x01, d, n));  // flags
      TEST_ASSERT_EQUAL_UINT32(1, n);
      TEST_ASSERT_TRUE(d[0] & 0x02);
      TEST_ASSERT_TRUE(findAd(p.adv, 0x19, d, n));  // appearance
      TEST_ASSERT_EQUAL_UINT32(2, n);
      const uint16_t want = m == PointerMode::Touch ? 0x03C1 : 0x03C2;
      TEST_ASSERT_EQUAL_HEX16(want, (uint16_t)(d[0] | d[1] << 8));
      TEST_ASSERT_TRUE(findAd(p.adv, 0x03, d, n));  // complete 16-bit UUIDs
      TEST_ASSERT_EQUAL_UINT32(2, n);
      TEST_ASSERT_EQUAL_HEX16(0x1812, (uint16_t)(d[0] | d[1] << 8));
      // fw 0.3.7 (F-59): "Phonepilot Keyboard F429-<M>" does not fit, nor does the prefix; the shortened name is its
      // first word.
      TEST_ASSERT_FALSE(findAd(p.adv, 0x09, d, n));
      TEST_ASSERT_TRUE(findAd(p.adv, 0x08, d, n));  // shortened local name
      TEST_ASSERT_EQUAL_UINT32(10, n);
      TEST_ASSERT_EQUAL_INT(0, memcmp("Phonepilot", d, n));
      TEST_ASSERT_EQUAL_CHAR(m == PointerMode::Touch ? 'T' : m == PointerMode::AbsMouse ? 'A' : 'R', name.back());
      TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429-", name.substr(0, name.size() - 1).c_str());
      TEST_ASSERT_FALSE(findAd(p.adv, 0x07, d, n));  // the setup UUID is not (and cannot fit) in the primary advert
    }
  }
}

static void test_adv_state_does_not_change_bytes() {
  const uint8_t mac[6] = {1, 2, 3, 4, 5, 6};
  for (PointerMode m : kModes) {
    const advert::Payload a = advert::build(m, bleName(mac, m), kSetup, advert::State::Open);
    for (advert::State s : kStates) {
      const advert::Payload b = advert::build(m, bleName(mac, m), kSetup, s);
      TEST_ASSERT_TRUE(a.adv == b.adv);
      TEST_ASSERT_TRUE(a.scan == b.scan);
    }
  }
}

static void test_adv_long_name_is_shortened_not_overflowed() {
  const advert::Payload p = advert::build(PointerMode::RelMouse, std::string(40, 'x'), kSetup, advert::State::Open);
  TEST_ASSERT_EQUAL_UINT32(31, p.adv.size());
  const uint8_t* d; size_t n;
  TEST_ASSERT_TRUE(findAd(p.adv, 0x08, d, n));  // shortened name
  TEST_ASSERT_FALSE(findAd(p.adv, 0x09, d, n));
}

static void test_adv_without_setup_uuid_has_no_scan_response() {
  const advert::Payload p = advert::build(PointerMode::Touch, "Clicker-0001-T", "", advert::State::Open);
  TEST_ASSERT_TRUE(p.scan.empty());
}

void run_adv_tests() {
  RUN_TEST(test_adv_uuid_little_endian);
  RUN_TEST(test_adv_matches_firmware_constant);
  RUN_TEST(test_adv_every_mode_and_state);
  RUN_TEST(test_adv_state_does_not_change_bytes);
  RUN_TEST(test_adv_long_name_is_shortened_not_overflowed);
  RUN_TEST(test_adv_without_setup_uuid_has_no_scan_response);
}

// F1: keymap, gestures, report maps (pure logic).
#include <unity.h>
#include <cstdlib>
#include <map>
#include "hid/Keymap.h"
#include "hid/Gestures.h"
#include "hid/ReportMap.h"

static void test_keymap_lowercase_a() { uint8_t u, m; TEST_ASSERT_TRUE(keymap::asciiToHid('a', u, m)); TEST_ASSERT_EQUAL_HEX8(0x04, u); TEST_ASSERT_EQUAL_HEX8(0, m); }
static void test_keymap_uppercase_needs_shift() { uint8_t u, m; keymap::asciiToHid('A', u, m); TEST_ASSERT_EQUAL_HEX8(0x04, u); TEST_ASSERT_EQUAL_HEX8(0x02, m); }
static void test_keymap_rejects_non_ascii() {
  uint8_t u, m;
  TEST_ASSERT_FALSE(keymap::asciiToHid((char)0xE9, u, m));
  TEST_ASSERT_FALSE(keymap::asciiToHid('\t', u, m));
  TEST_ASSERT_FALSE(keymap::asciiToHid(0x7F, u, m));
  TEST_ASSERT_FALSE(keymap::asciiToHid(0x1F, u, m));
}
static void test_newline_is_enter() { uint8_t u, m; keymap::asciiToHid('\n', u, m); TEST_ASSERT_EQUAL_HEX8(0x28, u); }
static void test_keymap_every_printable_maps() {
  for (int c = 0x20; c <= 0x7E; c++) {
    uint8_t u = 0, m = 0xFF;
    TEST_ASSERT_TRUE_MESSAGE(keymap::asciiToHid((char)c, u, m), "printable char must map");
    TEST_ASSERT_TRUE(u >= 0x04 && u <= 0x38);
    TEST_ASSERT_TRUE(m == 0 || m == 0x02);
  }
}
static void test_keymap_symbols() {
  struct { char c; uint8_t u, m; } cases[] = {
    {' ', 0x2C, 0}, {'1', 0x1E, 0}, {'0', 0x27, 0}, {'!', 0x1E, 2}, {')', 0x27, 2}, {'@', 0x1F, 2},
    {'-', 0x2D, 0}, {'_', 0x2D, 2}, {'=', 0x2E, 0}, {'+', 0x2E, 2}, {'[', 0x2F, 0}, {'{', 0x2F, 2},
    {']', 0x30, 0}, {'}', 0x30, 2}, {'\\', 0x31, 0}, {'|', 0x31, 2}, {';', 0x33, 0}, {':', 0x33, 2},
    {'\'', 0x34, 0}, {'"', 0x34, 2}, {'`', 0x35, 0}, {'~', 0x35, 2}, {',', 0x36, 0}, {'<', 0x36, 2},
    {'.', 0x37, 0}, {'>', 0x37, 2}, {'/', 0x38, 0}, {'?', 0x38, 2}, {'z', 0x1D, 0}, {'Z', 0x1D, 2},
  };
  for (auto& k : cases) {
    uint8_t u, m;
    TEST_ASSERT_TRUE(keymap::asciiToHid(k.c, u, m));
    TEST_ASSERT_EQUAL_HEX8(k.u, u);
    TEST_ASSERT_EQUAL_HEX8(k.m, m);
  }
}
static void test_named_keys() {
  struct { const char* n; uint8_t u; } cases[] = {
    {"ENTER", 0x28}, {"TAB", 0x2B}, {"ESC", 0x29}, {"BACKSPACE", 0x2A}, {"DELETE", 0x4C}, {"SPACE", 0x2C},
    {"UP", 0x52}, {"DOWN", 0x51}, {"LEFT", 0x50}, {"RIGHT", 0x4F}, {"HOME", 0x4A}, {"END", 0x4D},
    {"PAGE_UP", 0x4B}, {"PAGE_DOWN", 0x4E},
  };
  for (auto& k : cases) { uint8_t u = 0; TEST_ASSERT_TRUE_MESSAGE(keymap::namedKey(k.n, u), k.n); TEST_ASSERT_EQUAL_HEX8(k.u, u); }
  uint8_t u;
  TEST_ASSERT_FALSE(keymap::namedKey("enter", u));
  TEST_ASSERT_FALSE(keymap::namedKey("F1", u));
}
static void test_key_name_resolves_char_or_named() {
  uint8_t u, m;
  TEST_ASSERT_TRUE(keymap::keyName("h", u, m)); TEST_ASSERT_EQUAL_HEX8(0x0B, u); TEST_ASSERT_EQUAL_HEX8(0, m);
  TEST_ASSERT_TRUE(keymap::keyName("H", u, m)); TEST_ASSERT_EQUAL_HEX8(0x0B, u); TEST_ASSERT_EQUAL_HEX8(2, m);
  TEST_ASSERT_TRUE(keymap::keyName(" ", u, m)); TEST_ASSERT_EQUAL_HEX8(0x2C, u);
  TEST_ASSERT_TRUE(keymap::keyName("SPACE", u, m)); TEST_ASSERT_EQUAL_HEX8(0x2C, u);
  TEST_ASSERT_TRUE(keymap::keyName("TAB", u, m)); TEST_ASSERT_EQUAL_HEX8(0x2B, u);
  TEST_ASSERT_FALSE(keymap::keyName("", u, m));
  TEST_ASSERT_FALSE(keymap::keyName("ab", u, m));
  TEST_ASSERT_FALSE(keymap::keyName("\xC3\xA9", u, m));
}
static void test_mods_mask() {
  const char* all[] = {"CTRL", "SHIFT", "ALT", "GUI"};
  TEST_ASSERT_EQUAL_HEX8(0x0F, keymap::modsMask(all, 4));
  const char* gui[] = {"GUI"};
  TEST_ASSERT_EQUAL_HEX8(0x08, keymap::modsMask(gui, 1));
  TEST_ASSERT_EQUAL_HEX8(0x00, keymap::modsMask(nullptr, 0));
  const char* bad[] = {"CTRL", "META"};
  TEST_ASSERT_EQUAL_HEX8(0xFF, keymap::modsMask(bad, 2));  // unknown modifier → 0xFF (invalid)
}
static void test_consumer_usages() {
  struct { const char* n; uint16_t u; } cases[] = {
    {"HOME", 0x0223}, {"BACK", 0x0224}, {"SEARCH", 0x0221}, {"VOL_UP", 0x00E9}, {"VOL_DOWN", 0x00EA},
    {"MUTE", 0x00E2}, {"PLAY_PAUSE", 0x00CD}, {"NEXT", 0x00B5}, {"PREV", 0x00B6}, {"EJECT", 0x00B8},
    {"POWER", 0x0030},  // fw 0.3.5 (F-56)
  };
  for (auto& k : cases) { uint16_t u = 0; TEST_ASSERT_TRUE(keymap::consumerUsage(k.n, u)); TEST_ASSERT_EQUAL_HEX16(k.u, u); }
  uint16_t u;
  TEST_ASSERT_FALSE(keymap::consumerUsage("SLEEP", u));
  TEST_ASSERT_FALSE(keymap::consumerUsage("power", u));
}

static void test_logical_bounds() {
  TEST_ASSERT_EQUAL(0, gestures::toLogical(0));
  TEST_ASSERT_EQUAL(32767, gestures::toLogical(1));
  TEST_ASSERT_EQUAL(32767, gestures::toLogical(1.2f));
  TEST_ASSERT_EQUAL(0, gestures::toLogical(-0.5f));
  TEST_ASSERT_EQUAL(16384, gestures::toLogical(0.5f));
}
static void test_swipe_path_endpoints() {
  auto p = gestures::swipePath(.1f, .9f, .1f, .2f, 20);
  TEST_ASSERT_EQUAL(20, p.size());
  TEST_ASSERT_FLOAT_WITHIN(1e-4, .9f, p.front().y);
  TEST_ASSERT_FLOAT_WITHIN(1e-4, .2f, p.back().y);
  TEST_ASSERT_FLOAT_WITHIN(1e-4, .1f, p[10].x);
  for (size_t i = 1; i < p.size(); i++) TEST_ASSERT_TRUE(p[i].y < p[i - 1].y);  // monotonic
}
static void test_swipe_path_two_steps() {
  auto p = gestures::swipePath(0, 0, 1, 1, 2);
  TEST_ASSERT_EQUAL(2, p.size());
  TEST_ASSERT_FLOAT_WITHIN(1e-6, 1.f, p[1].x);
}
static void test_rel_path_sums_to_target() {
  auto s = gestures::relPath(0, 0, .5f, .25f, 1000, 2000);
  int sx = 0, sy = 0;
  for (auto& r : s) { sx += r.dx; sy += r.dy; TEST_ASSERT_TRUE(abs(r.dx) <= 20 && abs(r.dy) <= 20); }
  TEST_ASSERT_EQUAL(500, sx);
  TEST_ASSERT_EQUAL(500, sy);
}
static void test_rel_path_negative_and_zero() {
  auto s = gestures::relPath(.9f, .5f, .1f, .5f, 1532.5f, 3310);
  int sx = 0, sy = 0;
  for (auto& r : s) { sx += r.dx; sy += r.dy; TEST_ASSERT_TRUE(abs(r.dx) <= 20 && abs(r.dy) <= 20); }
  TEST_ASSERT_EQUAL(-1226, sx);  // round(-0.8 * 1532.5)
  TEST_ASSERT_EQUAL(0, sy);
  TEST_ASSERT_EQUAL(0, gestures::relPath(.3f, .3f, .3f, .3f, 1000, 1000).size());
}
static void test_home_top_left() {
  auto h = gestures::homeTopLeft();
  TEST_ASSERT_EQUAL(60, h.size());
  for (auto& r : h) { TEST_ASSERT_EQUAL(-127, r.dx); TEST_ASSERT_EQUAL(-127, r.dy); }
}

// --- Report maps: walk each descriptor and check input report sizes against the builders. ---
struct DescInfo { std::map<uint8_t, int> inputBits, outputBits; bool balanced; };
static DescInfo walk(const uint8_t* d, size_t n) {
  DescInfo info{{}, {}, true};
  int reportSize = 0, reportCount = 0, depth = 0; uint8_t id = 0;
  for (size_t i = 0; i < n;) {
    uint8_t b = d[i];
    int sz = b & 3; if (sz == 3) sz = 4;
    uint32_t v = 0;
    for (int k = 0; k < sz; k++) v |= (uint32_t)d[i + 1 + k] << (8 * k);
    switch (b & 0xFC) {
      case 0x74: reportSize = (int)v; break;           // Report Size
      case 0x94: reportCount = (int)v; break;          // Report Count
      case 0x84: id = (uint8_t)v; break;               // Report ID
      case 0x80: info.inputBits[id] += reportSize * reportCount; break;   // Input
      case 0x90: info.outputBits[id] += reportSize * reportCount; break;  // Output
      case 0xA0: depth++; break;                       // Collection
      case 0xC0: depth--; if (depth < 0) info.balanced = false; break;  // End Collection
    }
    i += 1 + sz;
  }
  if (depth != 0) info.balanced = false;
  return info;
}
static void check_common(const DescInfo& d) {
  TEST_ASSERT_TRUE(d.balanced);
  TEST_ASSERT_EQUAL(8 * 8, d.inputBits.at(hid::kReportKeyboard));
  TEST_ASSERT_EQUAL(8, d.outputBits.at(hid::kReportKeyboard));  // LED byte
  TEST_ASSERT_EQUAL(16, d.inputBits.at(hid::kReportConsumer));
}
static void test_touch_map_sizes() {
  auto d = walk(hid::kTouchMap, sizeof(hid::kTouchMap));
  check_common(d);
  TEST_ASSERT_EQUAL(hid::kTouchReportLen * 8, d.inputBits.at(hid::kReportPointerAbs));
  TEST_ASSERT_EQUAL(3, d.inputBits.size());
}
static void test_abs_mouse_map_sizes() {
  auto d = walk(hid::kAbsMouseMap, sizeof(hid::kAbsMouseMap));
  check_common(d);
  TEST_ASSERT_EQUAL(hid::kAbsMouseReportLen * 8, d.inputBits.at(hid::kReportPointerAbs));
  TEST_ASSERT_EQUAL(3, d.inputBits.size());
}
static void test_rel_mouse_map_sizes() {
  auto d = walk(hid::kRelMouseMap, sizeof(hid::kRelMouseMap));
  check_common(d);
  TEST_ASSERT_EQUAL(hid::kRelMouseReportLen * 8, d.inputBits.at(hid::kReportPointerRel));
  TEST_ASSERT_EQUAL(3, d.inputBits.size());
}
static void test_report_builders() {
  uint8_t t[hid::kTouchReportLen];
  hid::buildTouch(true, 0x1234, 0x7FFF, t);
  uint8_t et[] = {0x03, 0x00, 0x34, 0x12, 0xFF, 0x7F, 0x01};  // tip+in-range, contact 0, X, Y, count 1
  TEST_ASSERT_EQUAL_HEX8_ARRAY(et, t, sizeof et);
  hid::buildTouch(false, 5, 6, t);
  uint8_t et2[] = {0x00, 0x00, 0x05, 0x00, 0x06, 0x00, 0x01};  // release keeps contact count 1
  TEST_ASSERT_EQUAL_HEX8_ARRAY(et2, t, sizeof et2);

  uint8_t a[hid::kAbsMouseReportLen];
  hid::buildAbsMouse(0x01, 32767, 0, a);
  uint8_t ea[] = {0x01, 0xFF, 0x7F, 0x00, 0x00};
  TEST_ASSERT_EQUAL_HEX8_ARRAY(ea, a, sizeof ea);

  uint8_t r[hid::kRelMouseReportLen];
  hid::buildRelMouse(0x00, -127, 20, r);
  uint8_t er[] = {0x00, 0x81, 0x14, 0x00};
  TEST_ASSERT_EQUAL_HEX8_ARRAY(er, r, sizeof er);

  uint8_t k[8];
  hid::buildKeyboard(0x08, 0x0B, k);
  uint8_t ek[] = {0x08, 0x00, 0x0B, 0, 0, 0, 0, 0};
  TEST_ASSERT_EQUAL_HEX8_ARRAY(ek, k, sizeof ek);

  uint8_t c[2];
  hid::buildConsumer(0x0223, c);
  uint8_t ec[] = {0x23, 0x02};
  TEST_ASSERT_EQUAL_HEX8_ARRAY(ec, c, sizeof ec);
}

void run_hid_tests() {
  RUN_TEST(test_keymap_lowercase_a);
  RUN_TEST(test_keymap_uppercase_needs_shift);
  RUN_TEST(test_keymap_rejects_non_ascii);
  RUN_TEST(test_newline_is_enter);
  RUN_TEST(test_keymap_every_printable_maps);
  RUN_TEST(test_keymap_symbols);
  RUN_TEST(test_named_keys);
  RUN_TEST(test_key_name_resolves_char_or_named);
  RUN_TEST(test_mods_mask);
  RUN_TEST(test_consumer_usages);
  RUN_TEST(test_logical_bounds);
  RUN_TEST(test_swipe_path_endpoints);
  RUN_TEST(test_swipe_path_two_steps);
  RUN_TEST(test_rel_path_sums_to_target);
  RUN_TEST(test_rel_path_negative_and_zero);
  RUN_TEST(test_home_top_left);
  RUN_TEST(test_touch_map_sizes);
  RUN_TEST(test_abs_mouse_map_sizes);
  RUN_TEST(test_rel_mouse_map_sizes);
  RUN_TEST(test_report_builders);
}

// F2: Settings over an in-memory key-value backend.
#include <unity.h>
#include <cstring>
#include <map>
#include <string>
#include "store/Settings.h"

namespace {
struct MemKv : IKv {
  std::map<std::string, std::string> m;
  bool get(const char* key, std::string& out) override { auto it = m.find(key); if (it == m.end()) return false; out = it->second; return true; }
  bool put(const char* key, const std::string& v) override { m[key] = v; return true; }
  void erase(const char* key) override { m.erase(key); }
};
}  // namespace

static void test_settings_default_mode_rel() {
  MemKv kv; Settings s(kv); s.load();
  TEST_ASSERT_TRUE(s.mode() == PointerMode::RelMouse);
  TEST_ASSERT_FALSE(s.provisioned());
}
static void test_settings_roundtrip_mode() {
  MemKv kv;
  { Settings s(kv); s.load(); TEST_ASSERT_TRUE(s.setMode(PointerMode::AbsMouse)); }
  TEST_ASSERT_EQUAL_STRING("abs_mouse", kv.m["mode"].c_str());
  Settings s2(kv); s2.load();
  TEST_ASSERT_TRUE(s2.mode() == PointerMode::AbsMouse);
}
static void test_settings_garbage_mode_falls_back_to_rel() {
  MemKv kv; kv.m["mode"] = "laser";
  Settings s(kv); s.load();
  TEST_ASSERT_TRUE(s.mode() == PointerMode::RelMouse);
}
static void test_settings_calibration_roundtrip() {
  MemKv kv;
  { Settings s(kv); s.load(); TEST_ASSERT_TRUE(s.setRelCalibration(1532.5f, 3310.f)); }
  Settings s2(kv); s2.load();
  TEST_ASSERT_FLOAT_WITHIN(1e-3, 1532.5f, s2.cpuX());
  TEST_ASSERT_FLOAT_WITHIN(1e-3, 3310.f, s2.cpuY());
  TEST_ASSERT_FALSE(s2.setRelCalibration(0, 5));
  TEST_ASSERT_FALSE(s2.setRelCalibration(5, -1));
}
static void test_settings_server_roundtrip_and_clear() {
  MemKv kv;
  { Settings s(kv); s.load(); TEST_ASSERT_TRUE(s.setServer("esp-auto.mathew.workers.dev", "rig_01", "tok123")); }
  Settings s2(kv); s2.load();
  TEST_ASSERT_TRUE(s2.provisioned());
  TEST_ASSERT_EQUAL_STRING("esp-auto.mathew.workers.dev", s2.srv().c_str());
  TEST_ASSERT_EQUAL_STRING("rig_01", s2.rig().c_str());
  TEST_ASSERT_EQUAL_STRING("tok123", s2.tok().c_str());
  s2.clearServer();
  Settings s3(kv); s3.load();
  TEST_ASSERT_FALSE(s3.provisioned());
}
static void test_settings_server_origin_normalized() {
  MemKv kv; Settings s(kv); s.load();
  s.setServer("https://esp-auto.mathew.workers.dev/", "r", "t");
  TEST_ASSERT_EQUAL_STRING("esp-auto.mathew.workers.dev", s.srv().c_str());
  TEST_ASSERT_TRUE(s.secure());
  s.setServer("ws://192.168.1.5:8787", "r", "t");
  TEST_ASSERT_EQUAL_STRING("192.168.1.5:8787", s.srv().c_str());
  TEST_ASSERT_FALSE(s.secure());
  TEST_ASSERT_FALSE(s.setServer("", "r", "t"));
}
static void test_pointer_mode_names() {
  PointerMode m;
  TEST_ASSERT_TRUE(parseMode("touch", m)); TEST_ASSERT_TRUE(m == PointerMode::Touch);
  TEST_ASSERT_TRUE(parseMode("abs_mouse", m)); TEST_ASSERT_TRUE(m == PointerMode::AbsMouse);
  TEST_ASSERT_TRUE(parseMode("rel_mouse", m)); TEST_ASSERT_TRUE(m == PointerMode::RelMouse);
  TEST_ASSERT_FALSE(parseMode("Touch", m));
  TEST_ASSERT_EQUAL('T', modeSuffix(PointerMode::Touch));
  TEST_ASSERT_EQUAL('A', modeSuffix(PointerMode::AbsMouse));
  TEST_ASSERT_EQUAL('R', modeSuffix(PointerMode::RelMouse));
  TEST_ASSERT_EQUAL_STRING("rel_mouse", modeName(PointerMode::RelMouse));
}
static void test_ble_name_and_mode_address() {
  const uint8_t mac[6] = {0x80, 0x65, 0x99, 0xa7, 0xf4, 0x2a};
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F42A-T", bleName(mac, PointerMode::Touch).c_str());
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F42A-R", bleName(mac, PointerMode::RelMouse).c_str());
  uint8_t a[6], b[6];
  modeAddress(mac, PointerMode::Touch, a);
  modeAddress(mac, PointerMode::AbsMouse, b);
  TEST_ASSERT_EQUAL_HEX8(0xC0, a[5] & 0xC0);  // static random: two top bits set (MSB byte is index 5, NimBLE order)
  TEST_ASSERT_FALSE(memcmp(a, b, 6) == 0);    // each mode looks like a different device to the phone
  uint8_t a2[6]; modeAddress(mac, PointerMode::Touch, a2);
  TEST_ASSERT_EQUAL_HEX8_ARRAY(a, a2, 6);     // stable across boots
}

void run_settings_tests() {
  RUN_TEST(test_settings_default_mode_rel);
  RUN_TEST(test_settings_roundtrip_mode);
  RUN_TEST(test_settings_garbage_mode_falls_back_to_rel);
  RUN_TEST(test_settings_calibration_roundtrip);
  RUN_TEST(test_settings_server_roundtrip_and_clear);
  RUN_TEST(test_settings_server_origin_normalized);
  RUN_TEST(test_pointer_mode_names);
  RUN_TEST(test_ble_name_and_mode_address);
}

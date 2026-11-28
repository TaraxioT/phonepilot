// The local status page's JSON (F-54).
#include <ArduinoJson.h>
#include <unity.h>
#include "net/StatusJson.h"

using statuspage::Snapshot;

static void test_status_json_fields() {
  Snapshot s;
  s.name = "Clicker-F429-A"; s.fw = "0.3.3"; s.mode = "abs_mouse";
  s.wifi = true; s.ssid = "Home"; s.ip = "192.168.0.12"; s.rssi = -48; s.host = "clicker-f429";
  s.server = "online"; s.serverHost = "phonepilot.example.dev"; s.rig = "01RIG"; s.reconnects = 2;
  s.ble = true; s.peer = "51:01:4e:9e:6d:be"; s.peerPhone = "ph_1"; s.activePhone = "ph_1";
  s.pairing = true; s.pairingLeftS = 90;
  s.hwJson = R"({"screen":null,"led":"ws2812","ledPin":48})";
  s.upS = 61; s.heap = 120000; s.minHeap = 110000; s.psram = 8388608;
  JsonDocument d;
  TEST_ASSERT_TRUE(deserializeJson(d, statuspage::json(s)) == DeserializationError::Ok);
  TEST_ASSERT_EQUAL_STRING("Clicker-F429-A", d["name"]);
  TEST_ASSERT_EQUAL_STRING("0.3.3", d["fw"]);
  TEST_ASSERT_TRUE(d["wifi"]["connected"].as<bool>());
  TEST_ASSERT_EQUAL_STRING("clicker-f429.local", d["wifi"]["host"]);
  TEST_ASSERT_EQUAL(-48, d["wifi"]["rssi"].as<int>());
  TEST_ASSERT_EQUAL_STRING("online", d["server"]["state"]);
  TEST_ASSERT_EQUAL(2, d["server"]["reconnects"].as<int>());
  TEST_ASSERT_EQUAL_STRING("ph_1", d["bluetooth"]["phone"]);
  TEST_ASSERT_EQUAL(90, d["bluetooth"]["pairingLeftS"].as<int>());
  TEST_ASSERT_EQUAL_STRING("ws2812", d["hw"]["led"]);  // embedded as an object, not a string
  TEST_ASSERT_EQUAL(48, d["hw"]["ledPin"].as<int>());
  TEST_ASSERT_EQUAL(61, d["system"]["upS"].as<int>());
}

// Nothing secret is in the snapshot type, and bad hw text becomes null instead of breaking the JSON.
static void test_status_json_offline_and_bad_hw() {
  Snapshot s;
  s.server = "unset";
  s.hwJson = "not json";
  JsonDocument d;
  TEST_ASSERT_TRUE(deserializeJson(d, statuspage::json(s)) == DeserializationError::Ok);
  TEST_ASSERT_FALSE(d["wifi"]["connected"].as<bool>());
  TEST_ASSERT_EQUAL_STRING("", d["wifi"]["host"]);
  TEST_ASSERT_TRUE(d["hw"].isNull());
  TEST_ASSERT_FALSE(d["bluetooth"]["connected"].as<bool>());
}

void run_status_tests() {
  RUN_TEST(test_status_json_fields);
  RUN_TEST(test_status_json_offline_and_bad_hw);
}

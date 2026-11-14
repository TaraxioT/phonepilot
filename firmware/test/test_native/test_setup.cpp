// F6: Bluetooth setup service — SetupCommand parsing, SetupStatus / WifiNetworkList JSON against the contract fixtures.
#include <ArduinoJson.h>
#include <unity.h>
#include "fixtures.h"
#include "setup/SetupProto.h"

using namespace bridgesetup;

// Order-insensitive JSON equality (fixtures don't follow schema key order).
static bool sameJson(JsonVariantConst a, JsonVariantConst b) {
  if (a.is<JsonObjectConst>() || b.is<JsonObjectConst>()) {
    if (!a.is<JsonObjectConst>() || !b.is<JsonObjectConst>()) return false;
    JsonObjectConst oa = a.as<JsonObjectConst>(), ob = b.as<JsonObjectConst>();
    if (oa.size() != ob.size()) return false;
    for (JsonPairConst kv : oa)
      if (!ob[kv.key()].is<JsonVariantConst>() || !sameJson(kv.value(), ob[kv.key()])) return false;
    return true;
  }
  if (a.is<JsonArrayConst>() || b.is<JsonArrayConst>()) {
    if (!a.is<JsonArrayConst>() || !b.is<JsonArrayConst>()) return false;
    JsonArrayConst xa = a.as<JsonArrayConst>(), xb = b.as<JsonArrayConst>();
    if (xa.size() != xb.size()) return false;
    for (size_t i = 0; i < xa.size(); i++)
      if (!sameJson(xa[i], xb[i])) return false;
    return true;
  }
  return a == b;
}
static void assertSameJson(const std::string& expected, const std::string& actual) {
  JsonDocument de, da;
  TEST_ASSERT_FALSE_MESSAGE(deserializeJson(de, expected), "expected parses");
  TEST_ASSERT_FALSE_MESSAGE(deserializeJson(da, actual), actual.c_str());
  TEST_ASSERT_TRUE_MESSAGE(sameJson(de.as<JsonVariantConst>(), da.as<JsonVariantConst>()), actual.c_str());
}
static Parse parse(const std::string& json, Command* out = nullptr) {
  Command c;
  const Parse p = parseCommand(json.data(), json.size(), c);
  if (out) *out = c;
  return p;
}

// ── SetupCommand ────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_setup_valid_fixtures_parse() {
  const auto files = listFixtures("", "SetupCommand.");
  TEST_ASSERT_TRUE(files.size() >= 3);
  for (const auto& f : files) TEST_ASSERT_EQUAL_MESSAGE((int)Parse::Ok, (int)parse(readFixture(f)), f.c_str());

  Command c;
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse(readFixture("SetupCommand.set_wifi.json"), &c));
  TEST_ASSERT_EQUAL((int)Op::SetWifi, (int)c.op);
  TEST_ASSERT_EQUAL_STRING("HomeNet", c.ssid.c_str());
  TEST_ASSERT_EQUAL_STRING("correct horse battery", c.password.c_str());
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse(readFixture("SetupCommand.set_server.json"), &c));
  TEST_ASSERT_EQUAL((int)Op::SetServer, (int)c.op);
  TEST_ASSERT_EQUAL_STRING("https://esp-auto.example.workers.dev", c.origin.c_str());
  TEST_ASSERT_EQUAL_STRING("rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8", c.rigId.c_str());
  TEST_ASSERT_EQUAL_STRING("bt_9f8e7d6c5b4a39281706f5e4d3c2b1a0ffeeddccbbaa", c.bridgeToken.c_str());
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse(readFixture("SetupCommand.scan_wifi.json"), &c));
  TEST_ASSERT_EQUAL((int)Op::ScanWifi, (int)c.op);
}
static void test_setup_invalid_fixtures_rejected() {
  const auto files = listFixtures("invalid", "SetupCommand.");
  TEST_ASSERT_TRUE(files.size() >= 2);
  for (const auto& f : files) TEST_ASSERT_EQUAL_MESSAGE((int)Parse::Invalid, (int)parse(readFixture(f)), f.c_str());
}
static void test_setup_bad_json_vs_invalid() {
  TEST_ASSERT_EQUAL((int)Parse::BadJson, (int)parse("{\"op\":"));
  TEST_ASSERT_EQUAL((int)Parse::BadJson, (int)parse(""));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("[]"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("\"scan_wifi\""));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"format\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":3}"));
}
static void test_setup_simple_ops() {
  Command c;
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse("{\"op\":\"reboot\"}", &c));
  TEST_ASSERT_EQUAL((int)Op::Reboot, (int)c.op);
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse("{\"op\":\"forget\",\"extra\":1}", &c));  // unknown keys ignored
  TEST_ASSERT_EQUAL((int)Op::Forget, (int)c.op);
}
static void test_setup_set_wifi_limits() {
  Command c;
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse("{\"op\":\"set_wifi\",\"ssid\":\"Cafe Guest\"}", &c));
  TEST_ASSERT_EQUAL_STRING("", c.password.c_str());  // default "" = open network
  const std::string s32(32, 'a'), s33(33, 'a'), p63(63, 'p'), p64(64, 'p');
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse("{\"op\":\"set_wifi\",\"ssid\":\"" + s32 + "\",\"password\":\"" + p63 + "\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"set_wifi\",\"ssid\":\"" + s33 + "\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"set_wifi\",\"ssid\":\"x\",\"password\":\"" + p64 + "\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"set_wifi\",\"ssid\":\"x\",\"password\":7}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"set_wifi\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"set_wifi\",\"ssid\":null}"));
}
static void test_setup_set_server_limits() {
  auto srv = [](const std::string& o, const std::string& r, const std::string& t) {
    return parse("{\"op\":\"set_server\",\"origin\":\"" + o + "\",\"rigId\":\"" + r + "\",\"bridgeToken\":\"" + t + "\"}");
  };
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)srv("https://h.example", "r", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)srv("https://h.example:8443", "r", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("http://h.example", "r", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://", "r", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://h ex", "r", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://" + std::string(113, 'h'), "r", "t"));  // 121 chars
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)srv("https://" + std::string(112, 'h'), "r", "t"));       // 120 chars
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://h.example", "", "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://h.example", std::string(65, 'r'), "t"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://h.example", "r", ""));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)srv("https://h.example", "r", std::string(129, 't')));
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)srv("https://h.example", std::string(64, 'r'), std::string(128, 't')));
}

// ── SetupStatus ─────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_setup_status_matches_fixtures() {
  Status s;
  s.fw = "0.2.0";
  s.mode = PointerMode::Touch;
  s.wifi = WifiState::Connected;
  s.ssid = "HomeNet";
  s.ip = "192.168.0.40";
  s.hasRssi = true;
  s.rssi = -52;
  s.server = ServerState::Online;
  s.rigId = "rig_01J9Z3F2K8Q4W6E8R0T2Y4U6I8";
  s.bleConnected = true;
  assertSameJson(readFixture("SetupStatus.online.json"), statusJson(s));

  Status f;
  f.fw = "0.2.0";
  f.mode = PointerMode::Touch;
  f.wifi = WifiState::Failed;
  f.err = "wrong_password";
  f.server = ServerState::Unset;
  f.bleConnected = true;
  assertSameJson(readFixture("SetupStatus.wifi_failed.json"), statusJson(f));
}
static void test_setup_status_enums_and_omissions() {
  TEST_ASSERT_EQUAL_STRING("connecting", wifiStateName(WifiState::Connecting));
  TEST_ASSERT_EQUAL_STRING("auth_failed", serverStateName(ServerState::AuthFailed));
  TEST_ASSERT_EQUAL_STRING("unreachable", serverStateName(ServerState::Unreachable));
  Status s;
  s.fw = "0.2.0";
  s.wifi = WifiState::Connected;
  s.ssid = std::string("bad\xff", 4);  // not UTF-8: left out rather than sending invalid JSON text
  s.hasRssi = true;
  s.rssi = -60;
  const std::string j = statusJson(s, false);
  TEST_ASSERT_TRUE(j.find("ssid") == std::string::npos);
  TEST_ASSERT_TRUE(j.find("rssi") == std::string::npos);
  TEST_ASSERT_TRUE(statusJson(s).find("\"rssi\":-60") != std::string::npos);
  TEST_ASSERT_TRUE(j.find("\"mode\":\"rel_mouse\"") != std::string::npos);
}
static void test_setup_status_worst_case_fits() {
  Status s;
  s.fw = "0.2.0-dirty+abcdef";
  s.wifi = WifiState::Connected;
  s.ssid = std::string(32, '\x01');  // every byte escapes to \u0001
  s.ip = "fe80:0000:0000:0000:0000:0000:0000:0001";
  s.hasRssi = true;
  s.rssi = -127;
  s.server = ServerState::Unreachable;
  s.rigId = std::string(64, 'r');
  s.err = std::string(64, 'e');
  s.bleConnected = true;
  s.phoneId = std::string(40, 'p');
  TEST_ASSERT_TRUE_MESSAGE(statusJson(s).size() <= kMaxValueBytes, std::to_string(statusJson(s).size()).c_str());
}

// ── WifiNetworkList ─────────────────────────────────────────────────────────────────────────────────────────────────
static void test_setup_networks_match_fixture() {
  std::vector<RawNetwork> scan = {
      {"Cafe Guest", -80, false}, {"HomeNet", -55, true}, {"", -40, true},  // hidden
      {"HomeNet-5G", -61, true},  {"HomeNet", -48, true}, {"Cafe Guest", -85, false}};
  assertSameJson(readFixture("WifiNetworkList.default.json"), networksJson(scan));
}
static void test_setup_networks_top7_sorted_clamped() {
  std::vector<RawNetwork> scan;
  for (int i = 0; i < 12; i++) scan.push_back({"net" + std::to_string(i), -90 + i * 5, i % 2 == 0});
  scan.push_back({"hot", 5, true});      // bogus positive rssi clamps to 0
  scan.push_back({"far", -200, true});   // clamps to -127, and is too weak for the top 7 anyway
  scan.push_back({std::string("x\xc3", 2), -1, true});  // truncated UTF-8: dropped
  JsonDocument d;
  TEST_ASSERT_FALSE(deserializeJson(d, networksJson(scan)));
  JsonArray a = d["networks"];
  TEST_ASSERT_EQUAL(7, a.size());
  TEST_ASSERT_EQUAL_STRING("hot", a[0]["ssid"]);
  TEST_ASSERT_EQUAL(0, a[0]["rssi"].as<int>());
  TEST_ASSERT_EQUAL_STRING("net11", a[1]["ssid"]);
  for (size_t i = 1; i < a.size(); i++) TEST_ASSERT_TRUE(a[i - 1]["rssi"].as<int>() >= a[i]["rssi"].as<int>());
  TEST_ASSERT_TRUE(a[1]["secure"].is<bool>());
}
static void test_setup_networks_fit_512() {
  std::vector<RawNetwork> scan;
  for (int i = 0; i < 9; i++) scan.push_back({std::string(30, '"') + std::to_string(i) + "\\", -40 - i, true});
  const std::string j = networksJson(scan);
  TEST_ASSERT_TRUE(j.size() <= kMaxValueBytes);
  JsonDocument d;
  TEST_ASSERT_FALSE(deserializeJson(d, j));
  JsonArray a = d["networks"];
  TEST_ASSERT_TRUE(a.size() >= 1 && a.size() < 7);
  TEST_ASSERT_EQUAL(-40, a[0]["rssi"].as<int>());  // the strongest are the ones kept
  TEST_ASSERT_EQUAL_STRING("{\"networks\":[]}", networksJson({}).c_str());
}

// ── err codes ───────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_setup_err_codes() {
  for (uint8_t r : {2, 15, 202, 204}) TEST_ASSERT_EQUAL_STRING("wrong_password", wifiReasonErr(r).c_str());
  for (uint8_t r : {201, 210, 211, 212}) TEST_ASSERT_EQUAL_STRING("no_ap", wifiReasonErr(r).c_str());
  TEST_ASSERT_EQUAL_STRING("lost", wifiReasonErr(200).c_str());
  TEST_ASSERT_EQUAL_STRING("wifi_23", wifiReasonErr(23).c_str());
  TEST_ASSERT_EQUAL_STRING("auth_failed", closeReasonErr("HTTP 401").c_str());
  TEST_ASSERT_EQUAL_STRING("auth_failed", closeReasonErr("WebSocket handshake failed - HTTP 403").c_str());
  TEST_ASSERT_EQUAL_STRING("http_404", closeReasonErr("WebSocket handshake failed - HTTP 404").c_str());
  TEST_ASSERT_EQUAL_STRING("", closeReasonErr("Connection lost").c_str());
  TEST_ASSERT_EQUAL_STRING("", closeReasonErr(nullptr).c_str());
}

// ── server state ────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_setup_server_tracker() {
  ServerTracker t;
  TEST_ASSERT_EQUAL((int)ServerState::Unset, (int)t.state());
  t.start(1000);
  TEST_ASSERT_EQUAL((int)ServerState::Connecting, (int)t.state());
  TEST_ASSERT_FALSE(t.needsDiagnosis(20000));
  t.closed(false, "HTTP 401", 3000);  // the hub refused the token
  TEST_ASSERT_EQUAL((int)ServerState::AuthFailed, (int)t.state());
  TEST_ASSERT_EQUAL_STRING("auth_failed", t.err().c_str());
  TEST_ASSERT_FALSE(t.needsDiagnosis(60000));  // the cause is known
  t.opened();
  TEST_ASSERT_EQUAL((int)ServerState::Online, (int)t.state());
  TEST_ASSERT_EQUAL_STRING("", t.err().c_str());
  t.closed(true, "Connection lost", 70000);  // a drop after online: reconnecting, not a failure
  TEST_ASSERT_EQUAL((int)ServerState::Connecting, (int)t.state());
  TEST_ASSERT_FALSE(t.needsDiagnosis(89000));
  TEST_ASSERT_TRUE(t.needsDiagnosis(90001));  // 20 s without an open: diagnose once
  TEST_ASSERT_FALSE(t.needsDiagnosis(95000));
  t.unreachable("dns");
  TEST_ASSERT_EQUAL((int)ServerState::Unreachable, (int)t.state());
  TEST_ASSERT_EQUAL_STRING("dns", t.err().c_str());
  t.closed(false, "WebSocket handshake failed - HTTP 502", 96000);
  TEST_ASSERT_EQUAL((int)ServerState::Unreachable, (int)t.state());
  TEST_ASSERT_EQUAL_STRING("http_502", t.err().c_str());
  t.start(100000);  // new settings: back to connecting, diagnosis re-armed
  TEST_ASSERT_EQUAL((int)ServerState::Connecting, (int)t.state());
  TEST_ASSERT_EQUAL_STRING("", t.err().c_str());
  TEST_ASSERT_TRUE(t.needsDiagnosis(120001));
  t.unset();
  TEST_ASSERT_EQUAL((int)ServerState::Unset, (int)t.state());
}

static void test_setup_claim_and_status_phone() {
  Command c;
  TEST_ASSERT_EQUAL((int)Parse::Ok, (int)parse(readFixture("SetupCommand.claim.json"), &c));
  TEST_ASSERT_EQUAL((int)Op::Claim, (int)c.op);
  TEST_ASSERT_EQUAL_STRING("ph_01", c.phoneId.c_str());
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"claim\"}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"claim\",\"phoneId\":7}"));
  TEST_ASSERT_EQUAL((int)Parse::Invalid, (int)parse("{\"op\":\"claim\",\"phoneId\":\"" + std::string(41, 'p') + "\"}"));
  Status s;
  s.fw = "0.3.0"; s.mode = PointerMode::Touch; s.wifi = WifiState::Connected; s.ssid = "Home"; s.ip = "192.168.1.40";
  s.hasRssi = true; s.rssi = -52; s.server = ServerState::Online; s.rigId = "rig_01"; s.bleConnected = true;
  s.phoneId = "ph_01";
  assertSameJson(readFixture("SetupStatus.claimed.json"), statusJson(s));
  s.phoneId.clear();
  TEST_ASSERT_TRUE(statusJson(s).find("phoneId") == std::string::npos);
}

void run_setup_tests() {
  RUN_TEST(test_setup_claim_and_status_phone);
  RUN_TEST(test_setup_valid_fixtures_parse);
  RUN_TEST(test_setup_invalid_fixtures_rejected);
  RUN_TEST(test_setup_bad_json_vs_invalid);
  RUN_TEST(test_setup_simple_ops);
  RUN_TEST(test_setup_set_wifi_limits);
  RUN_TEST(test_setup_set_server_limits);
  RUN_TEST(test_setup_status_matches_fixtures);
  RUN_TEST(test_setup_status_enums_and_omissions);
  RUN_TEST(test_setup_status_worst_case_fits);
  RUN_TEST(test_setup_networks_match_fixture);
  RUN_TEST(test_setup_networks_top7_sorted_clamped);
  RUN_TEST(test_setup_networks_fit_512);
  RUN_TEST(test_setup_err_codes);
  RUN_TEST(test_setup_server_tracker);
}

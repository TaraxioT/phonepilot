// F3: CmdEnvelope parsing and DeviceAck / BridgeHello / BridgeEvent serialization against the contract fixtures.
#include <unity.h>
#include <ArduinoJson.h>
#include "fixtures.h"
#include "proto/Command.h"

static bool sameJson(const std::string& a, const std::string& b) {
  JsonDocument da, db;
  if (deserializeJson(da, a) || deserializeJson(db, b)) return false;
  return da.as<JsonVariantConst>() == db.as<JsonVariantConst>();
}
static ParseResult parse(const std::string& s, Command& c, std::string& id) { return parseEnvelope(s.c_str(), s.size(), c, id); }

static void test_every_valid_cmd_fixture_parses() {
  auto files = listFixtures("", "CmdEnvelope.");
  TEST_ASSERT_TRUE(files.size() >= 11);
  for (auto& f : files) {
    Command c; std::string id;
    TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::Ok, (int)parse(readFixture(f), c, id), f.c_str());
    TEST_ASSERT_EQUAL_MESSAGE(26, id.size(), f.c_str());
  }
}
static void test_every_invalid_cmd_fixture_rejected_with_id() {
  auto files = listFixtures("invalid", "CmdEnvelope.");
  TEST_ASSERT_TRUE(files.size() >= 8);
  for (auto& f : files) {
    Command c; std::string id;
    TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(readFixture(f), c, id), f.c_str());
    TEST_ASSERT_FALSE_MESSAGE(id.empty(), f.c_str());  // still acked, with the id it carried
  }
}
static void test_tap_fixture_fields() {
  Command c; std::string id;
  parse(readFixture("CmdEnvelope.tap.json"), c, id);
  TEST_ASSERT_TRUE(c.op == Op::Tap);
  TEST_ASSERT_FLOAT_WITHIN(1e-6, 0.5f, c.x);
  TEST_ASSERT_FLOAT_WITHIN(1e-6, 0.82f, c.y);
  TEST_ASSERT_EQUAL(60, c.holdMs);
}
static void test_swipe_type_key_fixture_fields() {
  Command c; std::string id;
  parse(readFixture("CmdEnvelope.swipe.json"), c, id);
  TEST_ASSERT_TRUE(c.op == Op::Swipe);
  TEST_ASSERT_FLOAT_WITHIN(1e-6, 0.8f, c.y); TEST_ASSERT_FLOAT_WITHIN(1e-6, 0.2f, c.y2);
  TEST_ASSERT_EQUAL(300, c.durationMs); TEST_ASSERT_EQUAL(20, c.steps);
  parse(readFixture("CmdEnvelope.type.json"), c, id);
  TEST_ASSERT_TRUE(c.op == Op::Type);
  TEST_ASSERT_EQUAL_STRING("Hello, world!\n", c.text.c_str());
  TEST_ASSERT_EQUAL(25, c.charDelayMs);
  parse(readFixture("CmdEnvelope.key.json"), c, id);
  TEST_ASSERT_TRUE(c.op == Op::Key);
  TEST_ASSERT_EQUAL_HEX8(0x2C, c.keyUsage); TEST_ASSERT_EQUAL_HEX8(0x08, c.keyMods);
  parse(readFixture("CmdEnvelope.consumer.json"), c, id);
  TEST_ASSERT_EQUAL_HEX16(0x0223, c.consumer);
  parse(readFixture("CmdEnvelope.set_mode.json"), c, id);
  TEST_ASSERT_TRUE(c.mode == PointerMode::AbsMouse);
  parse(readFixture("CmdEnvelope.set_rel_calibration.json"), c, id);
  TEST_ASSERT_FLOAT_WITHIN(1e-3, 1532.5f, c.cpuX); TEST_ASSERT_FLOAT_WITHIN(1e-3, 3310.f, c.cpuY);
  parse(readFixture("CmdEnvelope.ota.json"), c, id);
  TEST_ASSERT_EQUAL_STRING("https://example.r2.dev/fw/1.2.0.bin", c.url.c_str());
  TEST_ASSERT_EQUAL(64, c.sha256.size());
}
static void test_defaults_applied_when_missing() {
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":0,"y":1}})", c, id));
  TEST_ASSERT_EQUAL(60, c.holdMs);
  parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"long_press","x":0,"y":1}})", c, id);
  TEST_ASSERT_EQUAL(800, c.holdMs);
  parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1,"y2":1}})", c, id);
  TEST_ASSERT_EQUAL(300, c.durationMs); TEST_ASSERT_EQUAL(20, c.steps);
  parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"type","text":"a"}})", c, id);
  TEST_ASSERT_EQUAL(25, c.charDelayMs);
  parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"key","key":"H"}})", c, id);
  TEST_ASSERT_EQUAL_HEX8(0x0B, c.keyUsage); TEST_ASSERT_EQUAL_HEX8(0x02, c.keyMods);
}
static void test_missing_required_or_wrong_type_rejected() {
  const char* bad[] = {
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":0.5}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":"0.5","y":0.5}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":0.5,"y":0.5,"holdMs":60.5}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":0.5,"y":0.5,"holdMs":2001}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"long_press","x":0.5,"y":0.5,"holdMs":299}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1,"y2":1,"steps":1}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1,"y2":1,"durationMs":3001}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"type","text":""}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"type","text":"tab\there"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"type","text":"a","charDelayMs":4}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"key","key":"a","mods":["META"]}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"key","key":"a","mods":"GUI"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"key"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"consumer","usage":"SLEEP"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_mode","mode":"pen"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_rel_calibration","countsPerUnitX":0,"countsPerUnitY":1}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ota","url":"https://x/fw.bin","sha256":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ota","url":"https://","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW"})",
    R"({"t":"evt","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"status"}})",
  };
  for (auto* s : bad) {
    Command c; std::string id;
    TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(s, c, id), s);
    TEST_ASSERT_EQUAL_STRING("01JCF8Z5Q7H3K9M2N4P6R8T0VW", id.c_str());
  }
}
static void test_unparseable_has_no_id() {
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::NoId, (int)parse("not json", c, id));
  TEST_ASSERT_EQUAL((int)ParseResult::NoId, (int)parse(R"({"t":"cmd","cmd":{"op":"status"}})", c, id));
  TEST_ASSERT_EQUAL((int)ParseResult::NoId, (int)parse(R"({"t":"cmd","id":7,"cmd":{"op":"status"}})", c, id));
}
static void test_extra_fields_ignored() {
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"status","x":1},"runId":"r"})", c, id));
}
static void test_ack_json_matches_fixtures() {
  TEST_ASSERT_TRUE(sameJson(readFixture("DeviceAck.ok.json"), ackJson({"01JCF8Z5Q7H3K9M2N4P6R8T0VW", true, nullptr, 74})));
  TEST_ASSERT_TRUE(sameJson(readFixture("DeviceAck.error.json"), ackJson({"01JCF8Z5Q7H3K9M2N4P6R8T0VW", false, "ble_disconnected", 0})));
  // ok:false always carries err (never null, never missing)
  const std::string s = ackJson({"x", false, nullptr, 3});
  TEST_ASSERT_TRUE(s.find("\"err\":\"internal\"") != std::string::npos);
  TEST_ASSERT_TRUE(ackJson({"x", true, "busy", 1}).find("err") == std::string::npos);
}
static void test_hello_and_event_json_match_fixtures() {
  TEST_ASSERT_TRUE(sameJson(readFixture("BridgeHello.default.json"),
                            helloJson("0.1.0", "rig_01", "80:65:99:a7:f4:28", PointerMode::Touch, true, 182344)));
  TEST_ASSERT_TRUE(sameJson(readFixture("BridgeEvent.ble_connected.json"), eventJson("ble_connected", "peer 4c:...")));
  TEST_ASSERT_TRUE(sameJson(R"({"t":"evt","kind":"mode_changed"})", eventJson("mode_changed", nullptr)));
}

// ── fw 0.3.0 ops ──
static void test_new_ops_fixture_fields() {
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.select_phone.json"), c, id));
  TEST_ASSERT_TRUE(c.op == Op::SelectPhone);
  TEST_ASSERT_FALSE(c.phoneNull);
  TEST_ASSERT_EQUAL_STRING("ph_01JCF8Z5Q7H3K9M2N4P6R8T0VW", c.phoneId.c_str());
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.select_phone_any.json"), c, id));
  TEST_ASSERT_TRUE(c.phoneNull);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.ui.json"), c, id));
  TEST_ASSERT_TRUE(c.op == Op::Ui);
  TEST_ASSERT_EQUAL_STRING("iQOO", c.uiPhone.c_str());
  TEST_ASSERT_TRUE(c.uiRun == UiRun::Working);
  TEST_ASSERT_TRUE(c.uiHasTask);
  TEST_ASSERT_EQUAL_STRING("Send the photo to Mum", c.uiTask.c_str());
  TEST_ASSERT_EQUAL(4, c.uiStep);
  TEST_ASSERT_TRUE(c.uiHasPhoneId);  // fw 0.3.2 (F-48): the phone the name belongs to
  TEST_ASSERT_EQUAL_STRING("ph_01JCF8Z5Q7H3K9M2N4P6R8T0VW", c.uiPhoneId.c_str());
  c = Command{};
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.ui_idle.json"), c, id));
  TEST_ASSERT_TRUE(c.uiRun == UiRun::Idle);
  TEST_ASSERT_FALSE(c.uiHasPhoneId);  // optional: older hubs send no phoneId
  TEST_ASSERT_FALSE(c.uiHasTask);
  TEST_ASSERT_EQUAL(-1, c.uiStep);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.set_hw.json"), c, id));
  TEST_ASSERT_TRUE(c.op == Op::SetHw);
  TEST_ASSERT_TRUE(*c.hw.screen);
  TEST_ASSERT_EQUAL(8, *c.hw.sda); TEST_ASSERT_EQUAL(9, *c.hw.scl); TEST_ASSERT_EQUAL(0x3C, *c.hw.addr);
  TEST_ASSERT_TRUE(*c.hw.ws2812); TEST_ASSERT_EQUAL(16, *c.hw.ledPin);
}
static void test_new_ops_limits() {
  const char* ok[] = {
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"","run":"done"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"123456789012345678901234","run":"failed","step":999}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","screen":false,"led":"none"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","i2cAddr":61,"sda":0,"scl":48}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":"x"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","phoneId":"1234567890123456789012345678901234567890","run":"idle"}})",
  };
  for (auto* s : ok) { Command c; std::string id; TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::Ok, (int)parse(s, c, id), s); }
  const char* bad[] = {
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"1234567890123456789012345","run":"idle"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","run":"idle"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","phoneId":"","run":"idle"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","phoneId":"12345678901234567890123456789012345678901","run":"idle"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","phoneId":7,"run":"idle"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","task":"tab	here"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","task":"12345678901234567890123456789012345678901234567890123456789012345"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","step":1000}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","step":1.5}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","step":-1}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","sda":49}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","scl":-1}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","ledPin":4.5}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","led":"neopixel"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","screen":"yes"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":""}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":"12345678901234567890123456789012345678901"}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":7}})",
  };
  for (auto* s : bad) { Command c; std::string id; TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(s, c, id), s); }
}
static void test_select_phone_keep_extension() {
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":"ph_2","keep":["ph_1","ph_2"]}})", c, id));
  TEST_ASSERT_TRUE(c.hasKeep);
  TEST_ASSERT_EQUAL(2, c.keep.size());
  // keep is optional in the contract (D-12); a malformed keep is ignored (lenient), the command still runs.
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":"ph_2","keep":[7]}})", c, id));
  TEST_ASSERT_FALSE(c.hasKeep);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.select_phone.json"), c, id));
  TEST_ASSERT_TRUE(c.hasKeep);
  TEST_ASSERT_EQUAL(2, c.keep.size());
  TEST_ASSERT_EQUAL_STRING("ph_01JCF8Z5Q7H3K9M2N4P6R8T0VW", c.keep[0].c_str());
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.select_phone_any.json"), c, id));
  TEST_ASSERT_FALSE(c.hasKeep);
  TEST_ASSERT_TRUE(c.phoneNull);
}
// An explicit null for an optional field is rejected, as zod does (.optional()/.default() accept only absence);
// select_phone's phoneId is .nullable() and stays accepted.
static void test_null_optional_fields_rejected() {
  const char* bad[] = {
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"tap","x":0.5,"y":0.5,"holdMs":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"long_press","x":0.5,"y":0.5,"holdMs":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1,"y2":1,"durationMs":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"swipe","x1":0,"y1":0,"x2":1,"y2":1,"steps":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"type","text":"a","charDelayMs":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"key","key":"a","mods":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":"x","keep":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","phoneId":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","task":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"ui","phone":"a","run":"idle","step":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","screen":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","sda":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","scl":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","i2cAddr":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","led":null}})",
    R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","ledPin":null}})",
  };
  for (auto* s : bad) {
    Command c; std::string id;
    TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(s, c, id), s);
    TEST_ASSERT_EQUAL_STRING("01JCF8Z5Q7H3K9M2N4P6R8T0VW", id.c_str());
  }
  Command c; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"select_phone","phoneId":null}})", c, id));
  TEST_ASSERT_TRUE(c.phoneNull);
}
static void test_hello_v030_matches_fixtures() {
  Hello h;
  h.fw = "0.3.0"; h.rigId = "rig_01"; h.mac = "80:65:99:a7:f4:28"; h.mode = PointerMode::AbsMouse; h.bleConnected = true;
  h.freeHeap = 171000; h.name = "Clicker-F429";
  h.hw.screen = true; h.hw.sda = 8; h.hw.scl = 9; h.hw.addr = 60;
  h.phones = {"ph_01", "ph_02"};
  h.hasActivePhone = true; h.activePhone = "ph_02"; h.peerPhone = "ph_02";
  TEST_ASSERT_TRUE_MESSAGE(sameJson(readFixture("BridgeHello.v030.json"), helloJson(h)), helloJson(h).c_str());
  Hello n;
  n.fw = "0.3.0"; n.rigId = "rig_01"; n.mac = "80:65:99:a7:f4:28"; n.mode = PointerMode::Touch; n.freeHeap = 171000;
  n.name = "Clicker-F429"; n.hw.ws2812 = true; n.hw.ledPin = 16;
  TEST_ASSERT_TRUE_MESSAGE(sameJson(readFixture("BridgeHello.v030_no_screen.json"), helloJson(n)), helloJson(n).c_str());
  TEST_ASSERT_TRUE(sameJson(readFixture("BridgeEvent.phone_claimed.json"), eventJson("phone_claimed", "ph_01")));
  TEST_ASSERT_TRUE(sameJson(readFixture("BridgeEvent.button.json"), eventJson("button", "long")));
  // fw 0.3.2 button details (detail is a free string in the contract): pair_on / pair_off / status.
  for (const char* d : {"pair_on", "pair_off", "status"})
    TEST_ASSERT_TRUE_MESSAGE(sameJson(std::string(R"({"t":"evt","kind":"button","detail":")") + d + "\"}",
                                      eventJson("button", d)), d);
}

void run_command_tests() {
  RUN_TEST(test_new_ops_fixture_fields);
  RUN_TEST(test_new_ops_limits);
  RUN_TEST(test_hello_v030_matches_fixtures);
  RUN_TEST(test_select_phone_keep_extension);
  RUN_TEST(test_null_optional_fields_rejected);
  RUN_TEST(test_every_valid_cmd_fixture_parses);
  RUN_TEST(test_every_invalid_cmd_fixture_rejected_with_id);
  RUN_TEST(test_tap_fixture_fields);
  RUN_TEST(test_swipe_type_key_fixture_fields);
  RUN_TEST(test_defaults_applied_when_missing);
  RUN_TEST(test_missing_required_or_wrong_type_rejected);
  RUN_TEST(test_unparseable_has_no_id);
  RUN_TEST(test_extra_fields_ignored);
  RUN_TEST(test_ack_json_matches_fixtures);
  RUN_TEST(test_hello_and_event_json_match_fixtures);
}

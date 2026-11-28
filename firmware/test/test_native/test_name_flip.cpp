// The Bluetooth name `Phonepilot Keyboard XXXX-<M>` (fw 0.3.7, LEDGER F-59; `Tappet Keyboard XXXX-<M>` on 0.3.6, F-57)
// and what is derived from it (hello name, screen suffix, mDNS host, the shortened advertised name), and the stored
// screen flip (fw 0.3.6, F-57: set_hw flip, hello hw.screen.flip, default flipped).
#include <ArduinoJson.h>
#include <unity.h>
#include <cstring>
#include "fixtures.h"
#include "hid/AdvPayload.h"
#include "hw/HwConfig.h"
#include "proto/Command.h"
#include "setup/BleSetup.h"
#include "setup/SetupProto.h"
#include "store/PointerMode.h"

namespace {
const PointerMode kModes[] = {PointerMode::Touch, PointerMode::AbsMouse, PointerMode::RelMouse};
const advert::State kStates[] = {advert::State::Open, advert::State::Filtered, advert::State::Attach};

bool sameJson(const std::string& a, const std::string& b) {
  JsonDocument da, db;
  if (deserializeJson(da, a) || deserializeJson(db, b)) return false;
  return da.as<JsonVariantConst>() == db.as<JsonVariantConst>();
}
bool findAd(const std::vector<uint8_t>& p, uint8_t type, const uint8_t*& data, size_t& n) {
  for (size_t i = 0; i < p.size();) {
    const size_t len = p[i];
    if (len == 0 || i + 1 + len > p.size()) return false;
    if (p[i + 1] == type) { data = &p[i + 2]; n = len - 1; return true; }
    i += 1 + len;
  }
  return false;
}
ParseResult parse(const std::string& s, Command& c, std::string& id) { return parseEnvelope(s.c_str(), s.size(), c, id); }
/** The advert without its name field (every byte before it: flags, appearance, HID UUID). */
std::vector<uint8_t> withoutName(const std::vector<uint8_t>& p) {
  std::vector<uint8_t> out;
  for (size_t i = 0; i < p.size();) {
    const size_t len = p[i];
    if (p[i + 1] != 0x08 && p[i + 1] != 0x09) out.insert(out.end(), p.begin() + i, p.begin() + i + 1 + len);
    i += 1 + len;
  }
  return out;
}
}  // namespace

// ── the name ──────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_f57_names() {
  const uint8_t mac[6] = {0x80, 0x65, 0x99, 0xa7, 0xf4, 0x29};
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard", kBleNamePrefix);  // contract BLE_NAME_PREFIX
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429", bleBaseName(mac).c_str());
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429-T", bleName(mac, PointerMode::Touch).c_str());
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429-A", bleName(mac, PointerMode::AbsMouse).c_str());
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429-R", bleName(mac, PointerMode::RelMouse).c_str());
  for (PointerMode m : kModes) {
    const std::string n = bleName(mac, m);
    TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429", bleHelloName(n).c_str());
    TEST_ASSERT_EQUAL_STRING("phonepilot-f429", bleHostName(n).c_str());
    const std::string self = bleSelfName(n);
    TEST_ASSERT_EQUAL_STRING((std::string("F429-") + modeSuffix(m)).c_str(), self.c_str());
    TEST_ASSERT_TRUE(self.size() <= 8);  // one line of the 72 px screen
  }
  // Older names still derive the same way (a hello name without a suffix stays as it is).
  TEST_ASSERT_EQUAL_STRING("3B9D-T", bleSelfName("Clicker-3B9D-T").c_str());
  TEST_ASSERT_EQUAL_STRING("Clicker-3B9D", bleHelloName("Clicker-3B9D-T").c_str());
  TEST_ASSERT_EQUAL_STRING("clicker-3b9d", bleHostName("Clicker-3B9D-A").c_str());
  TEST_ASSERT_EQUAL_STRING("Phonepilot Keyboard F429", bleHelloName("Phonepilot Keyboard F429").c_str());
  TEST_ASSERT_EQUAL_STRING("Tappet Keyboard 3B9D", bleHelloName("Tappet Keyboard 3B9D-T").c_str());
}

// The advertisement: the full name cannot fit next to flags, appearance and the HID UUID (18 bytes are left), and
// neither can the 19-character prefix, so it is the shortened name (AD type 0x08) cut at the last space that fits:
// exactly "Phonepilot" (contract BLE_ADV_NAME, F-59). Every other byte is what 0.3.5 sent, in every mode and state (F-46).
static void test_f57_advert_shortened_name() {
  const uint8_t mac[6] = {0xdc, 0x54, 0x75, 0xdf, 0x3b, 0x9d};
  for (PointerMode m : kModes) {
    const std::string oldName = std::string("Clicker-3B9D-") + modeSuffix(m);  // what 0.3.5 advertised
    const advert::Payload before = advert::build(m, oldName, blesetup::kServiceUuid, advert::State::Open);
    for (advert::State s : kStates) {
      const advert::Payload p = advert::build(m, bleName(mac, m), blesetup::kServiceUuid, s);
      TEST_ASSERT_TRUE(p.adv.size() <= 31);
      const uint8_t* d; size_t n;
      TEST_ASSERT_FALSE(findAd(p.adv, 0x09, d, n));
      TEST_ASSERT_TRUE(findAd(p.adv, 0x08, d, n));
      TEST_ASSERT_EQUAL_UINT32(10, n);
      TEST_ASSERT_EQUAL_INT(0, memcmp("Phonepilot", d, n));
      TEST_ASSERT_TRUE(withoutName(p.adv) == withoutName(before.adv));  // flags, appearance, HID UUID unchanged
      TEST_ASSERT_TRUE(p.scan == before.scan);                          // setup UUID in the scan response unchanged
      TEST_ASSERT_EQUAL_UINT32(18, p.scan.size());
    }
  }
  // The exact bytes in abs_mouse (the Keyboard's mode on the owner's board).
  const advert::Payload p = advert::build(PointerMode::AbsMouse, bleName(mac, PointerMode::AbsMouse), blesetup::kServiceUuid,
                                          advert::State::Open);
  const uint8_t want[] = {0x02, 0x01, 0x02, 0x03, 0x19, 0xC2, 0x03, 0x03, 0x03, 0x12, 0x18, 0x0B, 0x08,
                          'P', 'h', 'o', 'n', 'e', 'p', 'i', 'l', 'o', 't'};
  TEST_ASSERT_EQUAL_UINT32(sizeof want, p.adv.size());
  TEST_ASSERT_EQUAL_HEX8_ARRAY(want, p.adv.data(), sizeof want);
  // The same rule gave 0.3.6's "Tappet Keyboard" (15 B fit), which phones still see from Keyboards not updated yet.
  const advert::Payload v036 = advert::build(PointerMode::AbsMouse, "Tappet Keyboard 3B9D-A", blesetup::kServiceUuid,
                                             advert::State::Open);
  {
    const uint8_t* d; size_t n;
    TEST_ASSERT_TRUE(findAd(v036.adv, 0x08, d, n));
    TEST_ASSERT_EQUAL_UINT32(15, n);
    TEST_ASSERT_EQUAL_INT(0, memcmp("Tappet Keyboard", d, n));
  }
  // A name that fits is still sent complete; a name with no space that does not fit is cut at the room left.
  const advert::Payload old = advert::build(PointerMode::Touch, "Clicker-3B9D-T", "", advert::State::Open);
  const uint8_t* d; size_t n;
  TEST_ASSERT_TRUE(findAd(old.adv, 0x09, d, n));
  TEST_ASSERT_EQUAL_UINT32(14, n);
  const advert::Payload longName = advert::build(PointerMode::Touch, std::string(25, 'x'), "", advert::State::Open);
  TEST_ASSERT_TRUE(findAd(longName.adv, 0x08, d, n));
  TEST_ASSERT_EQUAL_UINT32(18, n);
}

// The hello and the serial setup status carry the name without the mode suffix (contract fixtures v037).
static void test_f57_hello_and_serial_status_fixtures() {
  Hello h;
  h.fw = "0.3.7"; h.rigId = "rig_01"; h.mac = "80:65:99:a7:f4:28"; h.mode = PointerMode::AbsMouse; h.bleConnected = true;
  h.freeHeap = 171000;
  const uint8_t mac[6] = {0x80, 0x65, 0x99, 0xa7, 0xf4, 0x29};
  h.name = bleHelloName(bleName(mac, PointerMode::AbsMouse));
  h.hw.screen = true; h.hw.sda = 8; h.hw.scl = 9; h.hw.addr = 60; h.hw.flip = true;
  h.phones = {"ph_01", "ph_02"};
  h.hasActivePhone = true; h.activePhone = "ph_02"; h.peerPhone = "ph_02";
  h.hasSecrets = true; h.secrets = {"ph_01JPHONE00000000000000000"};
  TEST_ASSERT_TRUE_MESSAGE(sameJson(readFixture("BridgeHello.v037.json"), helloJson(h)), helloJson(h).c_str());

  bridgesetup::Status s;
  s.fw = "0.3.7"; s.mode = PointerMode::Touch; s.wifi = bridgesetup::WifiState::Connected; s.ssid = "Home 2.4";
  s.ip = "192.168.1.42"; s.hasRssi = true; s.rssi = -51; s.server = bridgesetup::ServerState::Online;
  s.rigId = "01JCLICKER0000000000000000"; s.bleConnected = false;
  const std::string line = bridgesetup::serialStatusLine(s, bleHelloName(bleName(mac, PointerMode::Touch)), true);
  TEST_ASSERT_EQUAL_STRING("setup-status ", line.substr(0, 13).c_str());
  TEST_ASSERT_TRUE_MESSAGE(sameJson(readFixture("SerialSetupStatus.v037.json"), line.substr(13)), line.c_str());
}

// ── the flip ──────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_f57_flip_parses_persists_reports_defaults() {
  // Default: flipped, with nothing stored, with garbage, and with a value stored by older firmware (no "f").
  TEST_ASSERT_TRUE(hw::Config{}.flip);
  TEST_ASSERT_TRUE(hw::parse("").flip);
  TEST_ASSERT_TRUE(hw::parse("garbage").flip);
  TEST_ASSERT_TRUE(hw::parse(R"({"s":"auto","det":[41,40,60],"l":"auto"})").flip);
  TEST_ASSERT_TRUE(hw::parse(R"({"s":"auto","f":"no"})").flip);  // not a boolean → default
  // Persists both ways, next to the other fields.
  hw::Config c;
  c.detected = true; c.detSda = 41; c.detScl = 40; c.detAddr = 0x3C;
  c.flip = false;
  hw::Config r = hw::parse(hw::serialize(c));
  TEST_ASSERT_FALSE(r.flip);
  TEST_ASSERT_TRUE(r.detected);
  TEST_ASSERT_EQUAL(41, r.detSda);
  c.flip = true;
  TEST_ASSERT_TRUE(hw::parse(hw::serialize(c)).flip);

  // set_hw {flip}: the fixture parses; flip alone changes only the flip; other fields keep it.
  Command cmd; std::string id;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.set_hw_flip.json"), cmd, id));
  TEST_ASSERT_TRUE(cmd.op == Op::SetHw);
  TEST_ASSERT_TRUE(cmd.hw.flip.has_value() && *cmd.hw.flip);
  TEST_ASSERT_FALSE(cmd.hw.screen.has_value());
  TEST_ASSERT_FALSE(cmd.hw.sda.has_value());
  const std::string env = R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","flip":false}})";
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(env, cmd, id));
  TEST_ASSERT_TRUE(cmd.hw.flip.has_value() && !*cmd.hw.flip);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok,
                    (int)parse(R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","led":"none"}})", cmd, id));
  TEST_ASSERT_FALSE(cmd.hw.flip.has_value());
  for (const char* bad : {R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","flip":null}})",
                          R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","flip":1}})",
                          R"({"t":"cmd","id":"01JCF8Z5Q7H3K9M2N4P6R8T0VW","cmd":{"op":"set_hw","flip":"true"}})"})
    TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(bad, cmd, id), bad);

  hw::Config cur;  // detected screen on the board's pins, flipped by default
  cur.detected = true; cur.detSda = 41; cur.detScl = 40; cur.detAddr = 0x3C;
  hw::Patch off; off.flip = false;
  hw::Config out;
  TEST_ASSERT_NULL(hw::apply(cur, off, false, out));
  TEST_ASSERT_FALSE(out.flip);
  TEST_ASSERT_EQUAL((int)hw::ScreenMode::Auto, (int)out.screen);
  TEST_ASSERT_TRUE(out.detected);  // a flip alone does not send the screen back to detection
  TEST_ASSERT_EQUAL((int)hw::LedMode::Auto, (int)out.led);
  hw::Patch led; led.ws2812 = false;
  hw::Config out2;
  TEST_ASSERT_NULL(hw::apply(out, led, false, out2));
  TEST_ASSERT_FALSE(out2.flip);  // unchanged by a patch without flip
  hw::Patch on; on.flip = true;
  TEST_ASSERT_NULL(hw::apply(out2, on, false, out));
  TEST_ASSERT_TRUE(out.flip);
  TEST_ASSERT_FALSE(hw::parse(hw::serialize(out2)).flip);

  // Reported in hello hw.screen.flip when a screen is in use; never without a screen.
  hw::Report rep; rep.screen = true; rep.sda = 41; rep.scl = 40; rep.addr = 60; rep.flip = true;
  JsonDocument d;
  deserializeJson(d, hw::reportJson(rep));
  TEST_ASSERT_TRUE(d["screen"]["flip"].is<bool>() && d["screen"]["flip"].as<bool>());
  rep.flip = false;
  deserializeJson(d, hw::reportJson(rep));
  TEST_ASSERT_TRUE(d["screen"]["flip"].is<bool>() && !d["screen"]["flip"].as<bool>());
  hw::Report none; none.flip = true;
  deserializeJson(d, hw::reportJson(none));
  TEST_ASSERT_TRUE(d["screen"].isNull());
}

void run_name_flip_tests() {
  RUN_TEST(test_f57_names);
  RUN_TEST(test_f57_advert_shortened_name);
  RUN_TEST(test_f57_hello_and_serial_status_fixtures);
  RUN_TEST(test_f57_flip_parses_persists_reports_defaults);
}

// fw 0.3.5 (LEDGER F-56): unlock codes. set_secret / type_secret parsing against the contract fixtures, the NVS
// store (secrets::Store over a fake IKv), the executor with a fake HID, the peer rule, the hello's `secrets` list, and
// that no ack, hello or screen action carries a code.
#include <unity.h>
#include <ArduinoJson.h>
#include <map>
#include <string>
#include <vector>
#include "exec/Executor.h"
#include "fixtures.h"
#include "hid/Keymap.h"
#include "proto/Command.h"
#include "store/Secrets.h"
#include "ui/Model.h"

namespace {
const char* CODE = "482913";
const char* PHONE = "ph_01JPHONE00000000000000000";  // the fixtures' phone id
const char* ID1 = "01JCF8Z5Q7H3K9M2N4P6R8T0V1";
const char* ID2 = "01JCF8Z5Q7H3K9M2N4P6R8T0V2";

struct Kv : IKv {
  std::map<std::string, std::string> m;
  bool failPut = false, failErase = false;
  bool get(const char* k, std::string& o) override { auto it = m.find(k); if (it == m.end()) return false; o = it->second; return true; }
  bool put(const char* k, const std::string& v) override { if (failPut) return false; m[k] = v; return true; }
  void erase(const char* k) override { if (!failErase) m.erase(k); }
};

uint32_t gNow = 0;
struct Ev { uint32_t t; char kind; int a, b; };
struct Hid : IHid {
  bool up = true;
  std::vector<Ev> evs;
  bool connected() override { return up; }
  void key(uint8_t u, uint8_t m) override { evs.push_back({gNow, 'k', u, m}); }
  void consumer(uint16_t u) override { evs.push_back({gNow, 'c', u, 0}); }
  void touch(bool, uint16_t, uint16_t) override { evs.push_back({gNow, 'T', 0, 0}); }
  void absMouse(uint8_t, uint16_t, uint16_t) override { evs.push_back({gNow, 'A', 0, 0}); }
  void relMouse(uint8_t, int8_t, int8_t) override { evs.push_back({gNow, 'R', 0, 0}); }
  void releaseAll() override { evs.push_back({gNow, 'X', 0, 0}); }
};

/** The board's wiring (main.cpp) around an Executor, with a fake peer / selection for the peer rule. */
struct Rig {
  Kv kv;
  Settings settings{kv};
  secrets::Store store{kv};
  Hid hid;
  std::string peer;                   // phone id of the HID peer ("" = unknown)
  std::optional<std::string> active;  // select_phone
  int hellos = 0;
  std::vector<std::string> acks;      // serialized DeviceAck JSON
  std::vector<std::string> sent;      // every hello the board would send
  std::vector<Command> actions;
  Executor* ex = nullptr;
  Rig() {
    gNow = 1000;
    settings.load();
    settings.setMode(PointerMode::Touch);
    store.load();
    ExecHooks h;
    h.status = [this] { hellos++; sent.push_back(hello()); };
    h.selectPhone = [this](const Command& c) {
      if (c.hasKeep && store.keepOnly(c.keep)) { hellos++; sent.push_back(hello()); }
      active = c.phoneNull ? std::nullopt : std::optional<std::string>(c.phoneId);
      return true;
    };
    h.action = [this](const Command& c) { actions.push_back(c); };
    h.setSecret = [this](const std::string& p, const std::string& code) {
      const secrets::SetResult r = store.set(p, code);
      if (r == secrets::SetResult::Ok) { hellos++; sent.push_back(hello()); }
      return r;
    };
    h.secret = [this](const std::string& p, std::string& code) { return store.get(p, code); };
    h.secretPeer = [this](const std::string& p) { return secrets::mayType(p, peer, active); };
    ex = new Executor(hid, settings, h);
  }
  ~Rig() { delete ex; }
  std::string hello() const {
    Hello h;
    h.fw = "0.3.5"; h.rigId = "rig_01"; h.mac = "80:65:99:a7:f4:28"; h.name = "Clicker-F429";
    h.peerPhone = peer;
    h.hasSecrets = true;
    h.secrets = store.phones();
    return helloJson(h);
  }
  void submit(const std::string& s) { ex->submit(s.c_str(), s.size(), [this](const Ack& a) { acks.push_back(ackJson(a)); }); }
  void run() { for (int i = 0; i < 30000 && !ex->idle(); i++) { ex->loop(gNow); gNow++; } ex->loop(gNow); }
  std::string lastAck() const { return acks.empty() ? "" : acks.back(); }
  std::vector<Ev> keyDowns() const {
    std::vector<Ev> out;
    for (const Ev& e : hid.evs) if (e.kind == 'k' && e.a != 0) out.push_back(e);
    return out;
  }
};

std::string env(const char* id, const std::string& cmd) { return std::string("{\"t\":\"cmd\",\"id\":\"") + id + "\",\"cmd\":" + cmd + "}"; }
std::string setCmd(const char* id, const std::string& phone, const std::string& text) {
  return env(id, "{\"op\":\"set_secret\",\"phoneId\":\"" + phone + "\",\"text\":\"" + text + "\"}");
}
std::string typeCmd(const char* id, const std::string& phone, const std::string& extra = "") {
  return env(id, "{\"op\":\"type_secret\",\"phoneId\":\"" + phone + "\"" + extra + "}");
}
bool ackOk(const std::string& json) { JsonDocument d; deserializeJson(d, json); return d["ok"].as<bool>(); }
std::string ackErr(const std::string& json) { JsonDocument d; deserializeJson(d, json); return d["err"].is<const char*>() ? d["err"].as<const char*>() : ""; }
bool sameJson(const std::string& a, const std::string& b) {
  JsonDocument da, db;
  if (deserializeJson(da, a) || deserializeJson(db, b)) return false;
  return da.as<JsonVariantConst>() == db.as<JsonVariantConst>();
}
ParseResult parse(const std::string& s, Command& c) { std::string id; return parseEnvelope(s.c_str(), s.size(), c, id); }
}  // namespace

// ── parsing (F-10 rules, contracts/src/device.ts) ─────────────────────────────────────────────────────────────────
static void test_secret_fixtures_parse() {
  Command c;
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.set_secret.json"), c));
  TEST_ASSERT_TRUE(c.op == Op::SetSecret);
  TEST_ASSERT_EQUAL_STRING(PHONE, c.phoneId.c_str());
  TEST_ASSERT_EQUAL_STRING(CODE, c.text.c_str());
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.set_secret_forget.json"), c));
  TEST_ASSERT_TRUE(c.op == Op::SetSecret);
  TEST_ASSERT_TRUE(c.text.empty());
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.type_secret.json"), c));
  TEST_ASSERT_TRUE(c.op == Op::TypeSecret);
  TEST_ASSERT_EQUAL_STRING(PHONE, c.phoneId.c_str());
  TEST_ASSERT_TRUE(c.enter);
  TEST_ASSERT_EQUAL(60, c.charDelayMs);
  TEST_ASSERT_TRUE(c.text.empty());  // type_secret never carries characters
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(readFixture("CmdEnvelope.consumer_power.json"), c));
  TEST_ASSERT_TRUE(c.op == Op::Consumer);
  TEST_ASSERT_EQUAL_HEX16(0x0030, c.consumer);
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(readFixture("invalid/CmdEnvelope.set_secret_non_ascii.json"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(readFixture("invalid/CmdEnvelope.type_secret_no_phone.json"), c));
}

static void test_secret_parse_bounds_and_defaults() {
  Command c;
  // type_secret defaults: enter true, charDelayMs 60.
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(typeCmd(ID1, "ph_1"), c));
  TEST_ASSERT_TRUE(c.enter);
  TEST_ASSERT_EQUAL(60, c.charDelayMs);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(typeCmd(ID1, "ph_1", R"(,"enter":false,"charDelayMs":5)"), c));
  TEST_ASSERT_FALSE(c.enter);
  TEST_ASSERT_EQUAL(5, c.charDelayMs);
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(typeCmd(ID1, "ph_1", R"(,"charDelayMs":200)"), c));
  const char* badType[] = {R"(,"charDelayMs":4)", R"(,"charDelayMs":201)", R"(,"charDelayMs":60.5)", R"(,"charDelayMs":null)",
                           R"(,"enter":null)", R"(,"enter":"yes")", R"(,"enter":1)"};
  for (const char* x : badType) TEST_ASSERT_EQUAL_MESSAGE((int)ParseResult::BadCommand, (int)parse(typeCmd(ID1, "ph_1", x), c), x);
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(typeCmd(ID1, ""), c));                    // phoneId min 1
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(typeCmd(ID1, std::string(40, 'p')), c));          // max 40
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(typeCmd(ID1, std::string(41, 'p')), c));
  // set_secret: text 0..64 printable ASCII, required; phoneId required.
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(setCmd(ID1, "ph_1", std::string(64, '9')), c));
  TEST_ASSERT_EQUAL((int)ParseResult::Ok, (int)parse(setCmd(ID1, "ph_1", " ~!pass word"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(setCmd(ID1, "ph_1", std::string(65, '9')), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(setCmd(ID1, "ph_1", "12\\n34"), c));      // newline
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(setCmd(ID1, "ph_1", "12\\t34"), c));      // tab
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(setCmd(ID1, "", "1234"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(env(ID1, R"({"op":"set_secret","phoneId":"ph_1"})"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(env(ID1, R"({"op":"set_secret","text":"1234"})"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(env(ID1, R"({"op":"set_secret","phoneId":"ph_1","text":null})"), c));
  TEST_ASSERT_EQUAL((int)ParseResult::BadCommand, (int)parse(env(ID1, R"({"op":"set_secret","phoneId":"ph_1","text":1234})"), c));
}

// ── the hello ─────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_hello_v035_matches_fixture() {
  Hello h;
  h.fw = "0.3.5"; h.rigId = "rig_01"; h.mac = "80:65:99:a7:f4:28"; h.mode = PointerMode::AbsMouse; h.bleConnected = true;
  h.freeHeap = 171000; h.name = "Clicker-F429";
  h.hw.screen = true; h.hw.sda = 8; h.hw.scl = 9; h.hw.addr = 60;
  h.phones = {"ph_01", "ph_02"};
  h.hasActivePhone = true; h.activePhone = "ph_02"; h.peerPhone = "ph_02";
  h.hasSecrets = true; h.secrets = {PHONE};
  TEST_ASSERT_TRUE_MESSAGE(sameJson(readFixture("BridgeHello.v035.json"), helloJson(h)), helloJson(h).c_str());
  // Always present from 0.3.5 on, also when empty.
  Hello e; e.hasSecrets = true;
  JsonDocument d; deserializeJson(d, helloJson(e));
  TEST_ASSERT_TRUE(d["secrets"].is<JsonArrayConst>());
  TEST_ASSERT_EQUAL(0, d["secrets"].size());
}

static void test_set_secret_then_hello_lists_phone_never_the_code() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, CODE)); r.run();
  TEST_ASSERT_EQUAL(1, (int)r.acks.size());
  TEST_ASSERT_TRUE(ackOk(r.lastAck()));
  TEST_ASSERT_EQUAL(1, r.hellos);  // a fresh hello after the change
  JsonDocument d; deserializeJson(d, r.sent.back());
  TEST_ASSERT_EQUAL(1, d["secrets"].size());
  TEST_ASSERT_EQUAL_STRING(PHONE, d["secrets"][0].as<const char*>());
  for (const std::string& s : r.sent) TEST_ASSERT_TRUE(s.find(CODE) == std::string::npos);
  for (const std::string& s : r.acks) TEST_ASSERT_TRUE(s.find(CODE) == std::string::npos);
  TEST_ASSERT_TRUE(r.hid.evs.empty());  // storing types nothing
  TEST_ASSERT_TRUE(r.actions.empty());
}

// ── typing ─────────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_type_secret_types_exactly_the_code_then_enter() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, "aZ9 ?")); r.run();
  r.submit(typeCmd(ID2, PHONE)); r.run();
  TEST_ASSERT_TRUE_MESSAGE(ackOk(r.lastAck()), r.lastAck().c_str());
  const std::string want = "aZ9 ?";
  const auto downs = r.keyDowns();
  TEST_ASSERT_EQUAL((int)want.size() + 1, (int)downs.size());
  for (size_t i = 0; i < want.size(); i++) {
    uint8_t u, m;
    keymap::asciiToHid(want[i], u, m);
    TEST_ASSERT_EQUAL(u, downs[i].a);
    TEST_ASSERT_EQUAL(m, downs[i].b);
  }
  TEST_ASSERT_EQUAL(0x28, downs.back().a);  // ENTER
  TEST_ASSERT_EQUAL(0, downs.back().b);
  // Same timing floor as `type` (F-16): every key down ≥ charDelayMs (60) after the previous one.
  for (size_t i = 1; i < downs.size(); i++) TEST_ASSERT_TRUE(downs[i].t - downs[i - 1].t >= 60);
  // Every key is released: down/up pairs, last report all-up.
  TEST_ASSERT_EQUAL('k', r.hid.evs.back().kind);
  TEST_ASSERT_EQUAL(0, r.hid.evs.back().a);
  for (const std::string& s : r.acks) TEST_ASSERT_TRUE(s.find("aZ9") == std::string::npos);
}

static void test_type_secret_without_enter() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, CODE)); r.run();
  r.submit(typeCmd(ID2, PHONE, R"(,"enter":false,"charDelayMs":5)")); r.run();
  TEST_ASSERT_TRUE(ackOk(r.lastAck()));
  const auto downs = r.keyDowns();
  TEST_ASSERT_EQUAL(6, (int)downs.size());
  for (const Ev& e : downs) TEST_ASSERT_NOT_EQUAL(0x28, e.a);
  // charDelayMs 5 is below the floor: a character still takes ≥ 30 ms (down/up, 15 ms apart each).
  for (size_t i = 1; i < downs.size(); i++) TEST_ASSERT_TRUE(downs[i].t - downs[i - 1].t >= 30);
}

static void test_type_secret_no_code_is_bad_command() {
  Rig r;
  r.submit(typeCmd(ID1, PHONE)); r.run();
  TEST_ASSERT_FALSE(ackOk(r.lastAck()));
  TEST_ASSERT_EQUAL_STRING("bad_command", ackErr(r.lastAck()).c_str());
  TEST_ASSERT_TRUE(r.keyDowns().empty());
  TEST_ASSERT_TRUE(r.actions.empty());
  // Also with no Bluetooth link: "no code" is answered first, it does not depend on the phone.
  Rig n;
  n.hid.up = false;
  n.submit(typeCmd(ID1, PHONE)); n.run();
  TEST_ASSERT_EQUAL_STRING("bad_command", ackErr(n.lastAck()).c_str());
}

static void test_type_secret_needs_the_link() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, CODE)); r.run();
  r.hid.up = false;
  r.submit(typeCmd(ID2, PHONE)); r.run();
  TEST_ASSERT_EQUAL_STRING("ble_disconnected", ackErr(r.lastAck()).c_str());
  TEST_ASSERT_TRUE(r.keyDowns().empty());
  // A drop mid-code fails it like `type` and releases every key.
  Rig m;
  m.submit(setCmd(ID1, PHONE, CODE)); m.run();
  m.submit(typeCmd(ID2, PHONE));
  for (int i = 0; i < 100; i++) { m.ex->loop(gNow); gNow++; }
  TEST_ASSERT_TRUE(m.keyDowns().size() >= 1 && m.keyDowns().size() < 7);
  m.hid.up = false;
  m.ex->onBleChange(false);
  TEST_ASSERT_EQUAL_STRING("ble_disconnected", ackErr(m.lastAck()).c_str());
  TEST_ASSERT_EQUAL('X', m.hid.evs.back().kind);
  const size_t n = m.hid.evs.size();
  m.run();
  for (int i = 0; i < 2000; i++) { m.ex->loop(gNow); gNow++; }
  TEST_ASSERT_EQUAL((int)n, (int)m.hid.evs.size());  // nothing more is typed
}

static void test_type_secret_refuses_another_phone() {
  Rig r;
  r.submit(setCmd(ID1, "ph_A", "1111")); r.run();
  r.peer = "ph_B";  // the connected phone is known to be another phone
  r.submit(typeCmd(ID2, "ph_A")); r.run();
  TEST_ASSERT_EQUAL_STRING("bad_command", ackErr(r.lastAck()).c_str());
  TEST_ASSERT_TRUE(r.keyDowns().empty());
  TEST_ASSERT_TRUE(r.actions.empty());
}

static void test_secret_peer_rule() {
  using secrets::mayType;
  const std::optional<std::string> none, a = std::string("ph_A"), b = std::string("ph_B");
  // Known peer: only its own code, whatever is selected.
  TEST_ASSERT_TRUE(mayType("ph_A", "ph_A", none));
  TEST_ASSERT_TRUE(mayType("ph_A", "ph_A", b));
  TEST_ASSERT_FALSE(mayType("ph_A", "ph_B", none));
  TEST_ASSERT_FALSE(mayType("ph_A", "ph_B", a));
  // Unknown peer: the selected phone, or anything when nothing is selected.
  TEST_ASSERT_TRUE(mayType("ph_A", "", none));
  TEST_ASSERT_TRUE(mayType("ph_A", "", a));
  TEST_ASSERT_FALSE(mayType("ph_A", "", b));
}

// ── lifetimes ─────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_forget_and_reboot() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, CODE)); r.run();
  {  // a reboot keeps it: a new store over the same NVS
    secrets::Store again(r.kv);
    again.load();
    std::string got;
    TEST_ASSERT_TRUE(again.get(PHONE, got));
    TEST_ASSERT_EQUAL_STRING(CODE, got.c_str());
  }
  r.submit(readFixture("CmdEnvelope.set_secret_forget.json")); r.run();
  TEST_ASSERT_TRUE(ackOk(r.lastAck()));
  TEST_ASSERT_EQUAL(2, r.hellos);
  TEST_ASSERT_EQUAL(0, (int)r.store.size());
  JsonDocument d; deserializeJson(d, r.sent.back());
  TEST_ASSERT_EQUAL(0, d["secrets"].size());
  for (const auto& kv : r.kv.m) TEST_ASSERT_TRUE(kv.first.rfind("sc", 0) != 0);  // the record is gone from NVS
  r.submit(typeCmd(ID2, PHONE)); r.run();
  TEST_ASSERT_EQUAL_STRING("bad_command", ackErr(r.lastAck()).c_str());
  // Forgetting a phone with no code is fine (idempotent).
  secrets::Store s(r.kv);
  TEST_ASSERT_TRUE(s.set("ph_none", "") == secrets::SetResult::Ok);
}

static void test_keep_prunes_codes() {
  Rig r;
  r.submit(setCmd(ID1, "ph_A", "1111")); r.run();
  r.submit(setCmd(ID2, "ph_B", "2222")); r.run();
  const int before = r.hellos;
  r.submit(env("01JCF8Z5Q7H3K9M2N4P6R8T0V3", R"({"op":"select_phone","phoneId":"ph_A","keep":["ph_A"]})")); r.run();
  TEST_ASSERT_TRUE(ackOk(r.lastAck()));
  TEST_ASSERT_TRUE(r.store.has("ph_A"));
  TEST_ASSERT_FALSE(r.store.has("ph_B"));
  TEST_ASSERT_EQUAL(before + 1, r.hellos);
  secrets::Store again(r.kv);
  again.load();
  TEST_ASSERT_EQUAL(1, (int)again.size());
  TEST_ASSERT_TRUE(again.has("ph_A"));
  // A keep that changes nothing sends no hello.
  r.submit(env("01JCF8Z5Q7H3K9M2N4P6R8T0V4", R"({"op":"select_phone","phoneId":"ph_A","keep":["ph_A"]})")); r.run();
  TEST_ASSERT_EQUAL(before + 1, r.hellos);
}

static void test_erase_all() {
  Kv kv;
  secrets::Store s(kv);
  for (int i = 0; i < 5; i++) TEST_ASSERT_TRUE(s.set("ph_" + std::to_string(i), "1234") == secrets::SetResult::Ok);
  kv.m["sc9"] = "not json";  // an unreadable record is erased too
  TEST_ASSERT_TRUE(s.eraseAll());
  TEST_ASSERT_EQUAL(0, (int)s.size());
  TEST_ASSERT_TRUE(kv.m.empty());
}

static void test_capacity_refuses_a_17th_phone() {
  Rig r;
  for (int i = 0; i < 16; i++) TEST_ASSERT_TRUE(r.store.set("ph_" + std::to_string(i), "1234") == secrets::SetResult::Ok);
  r.submit(setCmd(ID1, "ph_16", "9999")); r.run();
  TEST_ASSERT_FALSE(ackOk(r.lastAck()));
  TEST_ASSERT_EQUAL_STRING("internal", ackErr(r.lastAck()).c_str());
  TEST_ASSERT_EQUAL(16, (int)r.store.size());
  TEST_ASSERT_FALSE(r.store.has("ph_16"));
  TEST_ASSERT_TRUE(r.store.has("ph_0"));  // nothing evicted
  TEST_ASSERT_EQUAL(0, r.hellos);
  // Changing a stored phone's code still works when full; forgetting one makes room.
  r.submit(setCmd(ID2, "ph_3", "5555")); r.run();
  TEST_ASSERT_TRUE(ackOk(r.lastAck()));
  TEST_ASSERT_TRUE(r.store.set("ph_0", "") == secrets::SetResult::Ok);
  TEST_ASSERT_TRUE(r.store.set("ph_16", "9999") == secrets::SetResult::Ok);
  // The hello's list stays within the contract's 16.
  JsonDocument d; deserializeJson(d, r.hello());
  TEST_ASSERT_EQUAL(16, d["secrets"].size());
}

static void test_save_failure_acks_internal_and_changes_nothing() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, CODE)); r.run();
  r.kv.failPut = true;
  r.submit(setCmd(ID2, PHONE, "000000")); r.run();
  TEST_ASSERT_EQUAL_STRING("internal", ackErr(r.lastAck()).c_str());
  std::string got;
  TEST_ASSERT_TRUE(r.store.get(PHONE, got));
  TEST_ASSERT_EQUAL_STRING(CODE, got.c_str());
  r.kv.failErase = true;
  TEST_ASSERT_TRUE(r.store.set(PHONE, "") == secrets::SetResult::SaveFailed);
  TEST_ASSERT_TRUE(r.store.has(PHONE));  // still on flash, so still listed
}

static void test_store_load_ignores_bad_records() {
  Kv kv;
  kv.m["sc0"] = R"({"p":"ph_A","c":"1234"})";
  kv.m["sc1"] = R"({"p":"ph_A","c":"9999"})";   // duplicate phone
  kv.m["sc2"] = R"({"p":"ph_B","c":""})";       // empty code
  kv.m["sc3"] = "{";                             // not JSON
  kv.m["sc4"] = "{\"p\":\"ph_C\",\"c\":\"\\u00e4\"}";  // not printable ASCII
  kv.m["sc5"] = R"({"p":"ph_D","c":"5678"})";
  secrets::Store s(kv);
  s.load();
  TEST_ASSERT_EQUAL(2, (int)s.size());
  std::string got;
  TEST_ASSERT_TRUE(s.get("ph_A", got));
  TEST_ASSERT_EQUAL_STRING("1234", got.c_str());
  TEST_ASSERT_TRUE(s.has("ph_D"));
  // A bad slot is reused.
  TEST_ASSERT_TRUE(s.set("ph_E", "1") == secrets::SetResult::Ok);
  TEST_ASSERT_EQUAL_STRING(R"({"p":"ph_E","c":"1"})", kv.m["sc1"].c_str());
}

// ── what the Clicker shows ────────────────────────────────────────────────────────────────────────────────────────
static void test_type_secret_shows_nothing_of_the_code() {
  Rig r;
  r.submit(setCmd(ID1, PHONE, "1")); r.run();
  r.submit(typeCmd(ID2, PHONE)); r.run();
  r.submit(setCmd("01JCF8Z5Q7H3K9M2N4P6R8T0V3", PHONE, std::string(64, '7'))); r.run();
  r.submit(typeCmd("01JCF8Z5Q7H3K9M2N4P6R8T0V4", PHONE)); r.run();
  TEST_ASSERT_EQUAL(2, (int)r.actions.size());
  for (const Command& c : r.actions) {
    TEST_ASSERT_TRUE(c.op == Op::TypeSecret);
    TEST_ASSERT_TRUE(c.text.empty());  // the screen hook never receives the characters
  }
  // The same screen echo and the same single LED flash for a 1- and a 64-character code: not the per-character
  // `type` echo, so the length cannot be read off the screen or the LED.
  const ui::Action a1 = ui::actionFor(r.actions[0], 0), a2 = ui::actionFor(r.actions[1], 0);
  TEST_ASSERT_TRUE(a1.kind == ui::Act::Key);
  TEST_ASSERT_TRUE(a2.kind == ui::Act::Key);
  TEST_ASSERT_EQUAL(a1.durMs, a2.durMs);
  TEST_ASSERT_EQUAL(0, a1.stepMs);
}

void run_secret_tests() {
  RUN_TEST(test_secret_fixtures_parse);
  RUN_TEST(test_secret_parse_bounds_and_defaults);
  RUN_TEST(test_hello_v035_matches_fixture);
  RUN_TEST(test_set_secret_then_hello_lists_phone_never_the_code);
  RUN_TEST(test_type_secret_types_exactly_the_code_then_enter);
  RUN_TEST(test_type_secret_without_enter);
  RUN_TEST(test_type_secret_no_code_is_bad_command);
  RUN_TEST(test_type_secret_needs_the_link);
  RUN_TEST(test_type_secret_refuses_another_phone);
  RUN_TEST(test_secret_peer_rule);
  RUN_TEST(test_forget_and_reboot);
  RUN_TEST(test_keep_prunes_codes);
  RUN_TEST(test_erase_all);
  RUN_TEST(test_capacity_refuses_a_17th_phone);
  RUN_TEST(test_save_failure_acks_internal_and_changes_nothing);
  RUN_TEST(test_store_load_ignores_bad_records);
  RUN_TEST(test_type_secret_shows_nothing_of_the_code);
}

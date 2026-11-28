// F3: Executor with a fake HID and a fake clock.
#include <unity.h>
#include <map>
#include <string>
#include <vector>
#include "exec/Executor.h"
#include "hid/Gestures.h"
#include "fixtures.h"

namespace {
uint32_t gNow = 0;

struct Ev { uint32_t t; char kind; int a, b, c; };  // k=key, c=consumer, T=touch, A=abs, R=rel, X=releaseAll

struct FakeHid : IHid {
  bool isConnected = true;
  std::vector<Ev> evs;
  int taps = 0, releaseAllCalls = 0;
  bool fingerDown = false;
  uint32_t downAt = 0, lastDownMs = 0;
  bool connected() override { return isConnected; }
  void key(uint8_t u, uint8_t m) override { evs.push_back({gNow, 'k', u, m, 0}); }
  void consumer(uint16_t u) override { evs.push_back({gNow, 'c', u, 0, 0}); }
  void press(bool down) {
    if (down && !fingerDown) { downAt = gNow; }
    if (!down && fingerDown) { lastDownMs = gNow - downAt; taps++; }
    fingerDown = down;
  }
  void touch(bool d, uint16_t x, uint16_t y) override { evs.push_back({gNow, 'T', d, x, y}); press(d); }
  void absMouse(uint8_t b, uint16_t x, uint16_t y) override { evs.push_back({gNow, 'A', b, x, y}); press(b & 1); }
  void relMouse(uint8_t b, int8_t dx, int8_t dy) override { evs.push_back({gNow, 'R', b, dx, dy}); press(b & 1); }
  void releaseAll() override { evs.push_back({gNow, 'X', 0, 0, 0}); releaseAllCalls++; fingerDown = false; }
};

struct MemKv : IKv {
  std::map<std::string, std::string> m;
  bool get(const char* k, std::string& o) override { auto it = m.find(k); if (it == m.end()) return false; o = it->second; return true; }
  bool put(const char* k, const std::string& v) override { m[k] = v; return true; }
  void erase(const char* k) override { m.erase(k); }
};

struct Sink {
  int acks = 0;
  std::vector<std::string> ids;
  struct { bool ok; std::string err; uint32_t durMs; std::string id; } last{};
  std::map<std::string, std::string> errs;
  std::string lastErrFor(const std::string& id) { return errs[id]; }
  AckSink fn() {
    return [this](const Ack& a) { acks++; ids.push_back(a.id); last.ok = a.ok; last.err = a.err ? a.err : ""; last.durMs = a.durMs; last.id = a.id; errs[a.id] = last.err; };
  }
};

FakeHid hid;
MemKv kv;
Settings* settings = nullptr;
Executor* ex = nullptr;
Sink sink;
int restarts = 0, statusCalls = 0, otaCalls = 0, uiCalls = 0, selectCalls = 0, actionCalls = 0;
PointerMode restartMode;
std::string lastSelect, lastUiPhone;
bool lastSelectNull = false, selectResult = true;
hw::SetResult setHwResult = hw::SetResult::Ok;
hw::Patch lastHw;
Command lastAction;

void fresh(PointerMode mode) {
  gNow = 1000;
  hid = FakeHid();
  kv = MemKv();
  delete ex; delete settings;
  settings = new Settings(kv); settings->load(); settings->setMode(mode);
  restarts = statusCalls = otaCalls = 0;
  ExecHooks hooks;
  hooks.restart = [](PointerMode m) { restarts++; restartMode = m; };
  hooks.status = [] { statusCalls++; };
  hooks.ota = [](const std::string&, const std::string&) { otaCalls++; };
  uiCalls = selectCalls = actionCalls = 0;
  selectResult = true;
  setHwResult = hw::SetResult::Ok;
  hooks.selectPhone = [](const Command& c) { selectCalls++; lastSelect = c.phoneId; lastSelectNull = c.phoneNull; return selectResult; };
  hooks.ui = [](const Command& c) { uiCalls++; lastUiPhone = c.uiPhone; };
  hooks.setHw = [](const hw::Patch& p) { lastHw = p; return setHwResult; };
  hooks.action = [](const Command& c) { actionCalls++; lastAction = c; };
  ex = new Executor(hid, *settings, hooks);
  sink = Sink();
}
void runFor(uint32_t ms) { for (uint32_t i = 0; i < ms; i++) { ex->loop(gNow); gNow++; } }
void run() { for (int i = 0; i < 30000 && !ex->idle(); i++) { ex->loop(gNow); gNow++; } ex->loop(gNow); }

std::string env(const char* id, const char* cmd) { return std::string("{\"t\":\"cmd\",\"id\":\"") + id + "\",\"cmd\":" + cmd + "}"; }
const char* ID1 = "01JCF8Z5Q7H3K9M2N4P6R8T0V1";
const char* ID2 = "01JCF8Z5Q7H3K9M2N4P6R8T0V2";
const char* ID3 = "01JCF8Z5Q7H3K9M2N4P6R8T0V3";
std::string TAP_ID1 = env(ID1, R"({"op":"tap","x":0.5,"y":0.5,"holdMs":60})");
std::string TAP_ID2 = env(ID2, R"({"op":"tap","x":0.25,"y":0.75,"holdMs":60})");
std::string TAP_HOLD_60 = TAP_ID1;
std::string LONG_PRESS_2000 = env(ID1, R"({"op":"long_press","x":0.5,"y":0.5,"holdMs":2000})");
std::string TYPE_E_ACUTE = env(ID1, "{\"op\":\"type\",\"text\":\"caf\xC3\xA9\"}");
std::string SET_REL_CAL = env(ID1, R"({"op":"set_rel_calibration","countsPerUnitX":1500,"countsPerUnitY":3000})");

std::string readFixtureCmd(const char* name) { return readFixture(std::string("CmdEnvelope.") + name + ".json"); }
void submit(const std::string& s) { ex->submit(s.c_str(), s.size(), sink.fn()); }
size_t count(char k) { size_t n = 0; for (auto& e : hid.evs) n += e.kind == k; return n; }
}  // namespace

// --- Plan-named tests ---
static void test_duplicate_id_reacked_not_executed() {
  fresh(PointerMode::Touch);
  submit(TAP_ID1); run(); submit(TAP_ID1); run();
  TEST_ASSERT_EQUAL(1, hid.taps); TEST_ASSERT_EQUAL(2, sink.acks); TEST_ASSERT_TRUE(sink.last.ok);
}
static void test_disconnect_releases_all() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(100);
  TEST_ASSERT_TRUE(hid.fingerDown);
  ex->onLinkDown();
  TEST_ASSERT_EQUAL(1, hid.releaseAllCalls); TEST_ASSERT_FALSE(hid.fingerDown);
  runFor(3000);
  TEST_ASSERT_FALSE(hid.fingerDown);
  TEST_ASSERT_EQUAL(0, sink.acks);  // the socket is gone; nothing to ack on
  TEST_ASSERT_TRUE(ex->idle());
}
static void test_type_non_ascii_rejected_bad_command() {
  fresh(PointerMode::Touch);
  submit(TYPE_E_ACUTE); run();
  TEST_ASSERT_FALSE(sink.last.ok); TEST_ASSERT_EQUAL_STRING("bad_command", sink.last.err.c_str());
  TEST_ASSERT_EQUAL(0, count('k'));
}
static void test_set_rel_calibration_rejected_outside_rel_mode() {
  fresh(PointerMode::Touch);
  submit(SET_REL_CAL); run();
  TEST_ASSERT_EQUAL_STRING("unsupported_in_mode", sink.last.err.c_str());
  fresh(PointerMode::RelMouse);
  submit(SET_REL_CAL); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_FLOAT_WITHIN(1e-3, 1500.f, settings->cpuX());
}
static void test_ble_disconnected_ack() {
  fresh(PointerMode::Touch);
  hid.isConnected = false;
  submit(TAP_ID2); run();
  TEST_ASSERT_FALSE(sink.last.ok);
  TEST_ASSERT_EQUAL_STRING("ble_disconnected", sink.last.err.c_str());
  TEST_ASSERT_EQUAL(0, hid.taps);
}
static void test_tap_timing() {
  fresh(PointerMode::Touch);
  submit(TAP_HOLD_60); run();
  TEST_ASSERT_UINT32_WITHIN(20, 60, hid.lastDownMs);
  TEST_ASSERT_UINT32_WITHIN(20, 60, sink.last.durMs);
}

// --- More executor behavior ---
static void test_tap_touch_reports() {
  fresh(PointerMode::Touch);
  submit(TAP_ID2); run();
  TEST_ASSERT_EQUAL(2, hid.evs.size());
  TEST_ASSERT_EQUAL('T', hid.evs[0].kind); TEST_ASSERT_EQUAL(1, hid.evs[0].a);
  TEST_ASSERT_EQUAL(8192, hid.evs[0].b); TEST_ASSERT_EQUAL(24575, hid.evs[0].c);
  TEST_ASSERT_EQUAL(0, hid.evs[1].a); TEST_ASSERT_EQUAL(8192, hid.evs[1].b);
}
static void test_tap_abs_mouse_moves_then_clicks() {
  fresh(PointerMode::AbsMouse);
  submit(TAP_ID1); run();
  TEST_ASSERT_EQUAL(3, hid.evs.size());
  TEST_ASSERT_EQUAL(0, hid.evs[0].a); TEST_ASSERT_EQUAL(1, hid.evs[1].a); TEST_ASSERT_EQUAL(0, hid.evs[2].a);
  for (auto& e : hid.evs) { TEST_ASSERT_EQUAL('A', e.kind); TEST_ASSERT_EQUAL(16384, e.b); }
  TEST_ASSERT_UINT32_WITHIN(5, 60, hid.lastDownMs);
}
static void test_tap_rel_mouse_homes_then_moves() {
  fresh(PointerMode::RelMouse);
  settings->setRelCalibration(1000, 2000);
  submit(env(ID1, R"({"op":"tap","x":0.5,"y":0.25})")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  int homes = 0, sx = 0, sy = 0; bool clicked = false;
  for (auto& e : hid.evs) {
    TEST_ASSERT_EQUAL('R', e.kind);
    if (e.b == -127 && e.c == -127) { TEST_ASSERT_FALSE(clicked); homes++; continue; }
    if (e.a & 1) clicked = true; else if (!clicked) { sx += e.b; sy += e.c; }
  }
  TEST_ASSERT_EQUAL(60, homes); TEST_ASSERT_EQUAL(500, sx); TEST_ASSERT_EQUAL(500, sy);
  TEST_ASSERT_TRUE(clicked); TEST_ASSERT_FALSE(hid.fingerDown);
}
static void test_reports_spaced_at_least_15ms() {
  fresh(PointerMode::Touch);
  submit(env(ID1, R"({"op":"swipe","x1":0.5,"y1":0.9,"x2":0.5,"y2":0.1,"durationMs":50,"steps":100})")); run();
  submit(env(ID2, R"({"op":"type","text":"aA!\n","charDelayMs":5})")); run();
  submit(env(ID3, R"({"op":"key","key":"h","mods":["GUI"]})")); run();
  for (size_t i = 1; i < hid.evs.size(); i++) TEST_ASSERT_TRUE_MESSAGE(hid.evs[i].t - hid.evs[i - 1].t >= 15, "report spacing");
}
static void test_swipe_touch_path() {
  fresh(PointerMode::Touch);
  submit(readFixtureCmd("swipe")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL('T', hid.evs.front().kind);
  TEST_ASSERT_EQUAL(1, hid.evs.front().a);
  TEST_ASSERT_EQUAL(gestures::toLogical(0.8f), hid.evs.front().c);
  TEST_ASSERT_EQUAL(0, hid.evs.back().a);
  TEST_ASSERT_EQUAL(gestures::toLogical(0.2f), hid.evs.back().c);
  TEST_ASSERT_EQUAL(21, hid.evs.size());                 // 20 points down + release
  TEST_ASSERT_UINT32_WITHIN(40, 300, sink.last.durMs);   // ≈ durationMs
}
static void test_swipe_abs_holds_button() {
  fresh(PointerMode::AbsMouse);
  submit(readFixtureCmd("swipe")); run();
  TEST_ASSERT_EQUAL(0, hid.evs.front().a);   // move without button
  TEST_ASSERT_EQUAL(0, hid.evs.back().a);    // released at the end
  for (size_t i = 1; i + 1 < hid.evs.size(); i++) TEST_ASSERT_EQUAL(1, hid.evs[i].a);
}
static void test_type_sends_down_up_per_char() {
  fresh(PointerMode::Touch);
  submit(readFixtureCmd("type")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  const std::string text = "Hello, world!\n";
  TEST_ASSERT_EQUAL(text.size() * 2, count('k'));
  TEST_ASSERT_EQUAL(0x0B, hid.evs[0].a); TEST_ASSERT_EQUAL(0x02, hid.evs[0].b);  // 'H' = Shift+h
  TEST_ASSERT_EQUAL(0, hid.evs[1].a); TEST_ASSERT_EQUAL(0, hid.evs[1].b);
  TEST_ASSERT_EQUAL(0x28, hid.evs[hid.evs.size() - 2].a);                        // '\n' = ENTER
}
static void test_key_with_mods_presses_mods_first() {
  fresh(PointerMode::Touch);
  submit(readFixtureCmd("key")); run();
  TEST_ASSERT_EQUAL(3, hid.evs.size());
  TEST_ASSERT_EQUAL(0, hid.evs[0].a); TEST_ASSERT_EQUAL(0x08, hid.evs[0].b);
  TEST_ASSERT_EQUAL(0x2C, hid.evs[1].a); TEST_ASSERT_EQUAL(0x08, hid.evs[1].b);
  TEST_ASSERT_EQUAL(0, hid.evs[2].a); TEST_ASSERT_EQUAL(0, hid.evs[2].b);
}
static void test_consumer_press_release() {
  fresh(PointerMode::Touch);
  submit(readFixtureCmd("consumer")); run();
  TEST_ASSERT_EQUAL(2, hid.evs.size());
  TEST_ASSERT_EQUAL(0x0223, hid.evs[0].a); TEST_ASSERT_EQUAL(0, hid.evs[1].a);
}
static void test_queue_runs_in_order_and_busy_when_full() {
  fresh(PointerMode::Touch);
  char id[27];
  for (int i = 0; i < 10; i++) {  // 1 running + 8 queued + 1 rejected
    snprintf(id, sizeof id, "01JCF8Z5Q7H3K9M2N4P6R8T%03d", i);
    submit(env(id, R"({"op":"tap","x":0.5,"y":0.5})"));
    if (i == 0) ex->loop(gNow);  // first one starts running
  }
  TEST_ASSERT_EQUAL(1, sink.acks);
  TEST_ASSERT_EQUAL_STRING("busy", sink.last.err.c_str());
  TEST_ASSERT_EQUAL_STRING("01JCF8Z5Q7H3K9M2N4P6R8T009", sink.last.id.c_str());
  run();
  TEST_ASSERT_EQUAL(10, sink.acks);
  TEST_ASSERT_EQUAL(9, hid.taps);
  TEST_ASSERT_EQUAL_STRING("01JCF8Z5Q7H3K9M2N4P6R8T000", sink.ids[1].c_str());
  TEST_ASSERT_EQUAL_STRING("01JCF8Z5Q7H3K9M2N4P6R8T008", sink.ids[9].c_str());
}
static void test_duplicate_while_running_acked_once_done() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(100);
  submit(LONG_PRESS_2000);
  TEST_ASSERT_EQUAL(0, sink.acks);
  run();
  TEST_ASSERT_EQUAL(1, hid.taps);
  TEST_ASSERT_EQUAL(2, sink.acks);
  TEST_ASSERT_TRUE(sink.last.ok);
}
static void test_dedup_ring_holds_32_ids() {
  fresh(PointerMode::Touch);
  char id[27];
  for (int i = 0; i < 33; i++) {
    snprintf(id, sizeof id, "01JCF8Z5Q7H3K9M2N4P6R8T%03d", i);
    submit(env(id, R"({"op":"consumer","usage":"HOME"})")); run();
  }
  submit(env("01JCF8Z5Q7H3K9M2N4P6R8T001", R"({"op":"consumer","usage":"HOME"})")); run();  // still remembered
  TEST_ASSERT_EQUAL(33 * 2, count('c'));
  submit(env("01JCF8Z5Q7H3K9M2N4P6R8T000", R"({"op":"consumer","usage":"HOME"})")); run();  // evicted → runs again
  TEST_ASSERT_EQUAL(34 * 2, count('c'));
}
static void test_link_down_forgets_unfinished_ids() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(100);
  ex->onLinkDown();
  submit(LONG_PRESS_2000); run();   // retried after reconnect: executes again
  TEST_ASSERT_EQUAL(1, hid.taps);   // the aborted press never completed a tap; the retry did
  TEST_ASSERT_EQUAL(1, sink.acks);
  TEST_ASSERT_TRUE(sink.last.ok);
}
static void test_ble_drop_mid_gesture_acks_ble_disconnected() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(100);
  hid.isConnected = false;
  ex->onBleChange(false);
  run();
  TEST_ASSERT_EQUAL_STRING("ble_disconnected", sink.last.err.c_str());
  TEST_ASSERT_FALSE(hid.fingerDown);
  TEST_ASSERT_TRUE(hid.releaseAllCalls >= 1);
}
static void test_ble_reconnect_releases_all() {
  fresh(PointerMode::Touch);
  ex->onBleChange(true);
  TEST_ASSERT_EQUAL(1, hid.releaseAllCalls);
}
static void test_release_all_preempts_and_pauses_queue() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(100);
  submit(TAP_ID2);
  submit(readFixtureCmd("release_all"));
  TEST_ASSERT_FALSE(hid.fingerDown);
  TEST_ASSERT_TRUE(hid.releaseAllCalls >= 1);
  run();
  TEST_ASSERT_EQUAL(3, sink.acks);
  TEST_ASSERT_EQUAL_STRING("paused", sink.lastErrFor(ID1).c_str());
  TEST_ASSERT_EQUAL_STRING("paused", sink.lastErrFor(ID2).c_str());
  TEST_ASSERT_TRUE(sink.last.ok);   // release_all itself
  TEST_ASSERT_EQUAL(0, hid.taps);
}
static void test_release_all_works_without_ble() {
  fresh(PointerMode::Touch);
  hid.isConnected = false;
  submit(readFixtureCmd("release_all")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
}
static void test_set_mode_acks_persists_and_restarts() {
  fresh(PointerMode::RelMouse);
  submit(readFixtureCmd("set_mode")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL(1, restarts);
  TEST_ASSERT_TRUE(restartMode == PointerMode::AbsMouse);
  TEST_ASSERT_EQUAL_STRING("abs_mouse", kv.m["mode"].c_str());
  fresh(PointerMode::AbsMouse);
  submit(readFixtureCmd("set_mode")); run();   // same mode: ack, no restart
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL(0, restarts);
}
static void test_status_and_ota_hooks() {
  fresh(PointerMode::Touch);
  hid.isConnected = false;  // neither needs BLE
  submit(readFixtureCmd("status")); run();
  TEST_ASSERT_TRUE(sink.last.ok); TEST_ASSERT_EQUAL(1, statusCalls);
  submit(env(ID2, R"({"op":"ota","url":"https://example.r2.dev/fw/1.2.0.bin","sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"})"));
  run();
  TEST_ASSERT_TRUE(sink.last.ok); TEST_ASSERT_EQUAL(1, otaCalls);
}
static void test_unparseable_is_dropped_without_ack() {
  fresh(PointerMode::Touch);
  ex->submit("garbage", 7, sink.fn());
  TEST_ASSERT_EQUAL(0, sink.acks);
  submit(readFixture("invalid/CmdEnvelope.bad_id.json"));
  TEST_ASSERT_EQUAL(1, sink.acks);
  TEST_ASSERT_EQUAL_STRING("bad_command", sink.last.err.c_str());
  TEST_ASSERT_EQUAL_STRING("123", sink.last.id.c_str());
}

// ── fw 0.3.0 ──
static void test_ui_runs_at_once_even_behind_a_long_press_and_full_queue() {
  fresh(PointerMode::Touch);
  submit(LONG_PRESS_2000); runFor(50);
  for (int i = 0; i < 8; i++) {
    char id[27]; snprintf(id, sizeof id, "01JCF8Z5Q7H3K9M2N4P6R8T1%02d", i);
    submit(env(id, R"({"op":"key","key":"a"})"));
  }
  const int before = sink.acks;
  submit(readFixtureCmd("ui"));
  TEST_ASSERT_EQUAL(1, uiCalls);           // applied immediately
  TEST_ASSERT_EQUAL(before + 1, sink.acks);  // acked ok, not busy
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL_STRING("iQOO", lastUiPhone.c_str());
  TEST_ASSERT_TRUE(hid.fingerDown);        // the long press is untouched
  submit(readFixtureCmd("ui"));            // duplicate id: re-acked, not applied again
  TEST_ASSERT_EQUAL(1, uiCalls);
}
static void test_select_phone_and_set_hw_hooks() {
  fresh(PointerMode::Touch);
  hid.isConnected = false;  // neither needs BLE
  submit(readFixtureCmd("select_phone")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL(1, selectCalls);
  TEST_ASSERT_EQUAL_STRING("ph_01JCF8Z5Q7H3K9M2N4P6R8T0VW", lastSelect.c_str());
  submit(readFixtureCmd("select_phone_any")); run();
  TEST_ASSERT_TRUE(lastSelectNull);
  selectResult = false;  // e.g. NVS write failed
  submit(env(ID3, R"({"op":"select_phone","phoneId":"ph_x"})")); run();
  TEST_ASSERT_FALSE(sink.last.ok);
  TEST_ASSERT_EQUAL_STRING("internal", sink.last.err.c_str());
  submit(readFixtureCmd("set_hw")); run();
  TEST_ASSERT_TRUE(sink.last.ok);
  TEST_ASSERT_EQUAL(16, *lastHw.ledPin);
  setHwResult = hw::SetResult::Rejected;  // e.g. an LED on a USB pin
  submit(env(ID1, R"({"op":"set_hw","ledPin":20})")); run();
  TEST_ASSERT_FALSE(sink.last.ok);
  TEST_ASSERT_EQUAL_STRING("bad_command", sink.last.err.c_str());
  // a valid request the Clicker could not store (NVS write failed) is not the hub's fault: internal
  setHwResult = hw::SetResult::SaveFailed;
  submit(env(ID2, R"({"op":"set_hw","ledPin":16})")); run();
  TEST_ASSERT_FALSE(sink.last.ok);
  TEST_ASSERT_EQUAL_STRING("internal", sink.last.err.c_str());
}
static void test_action_hook_only_for_hid_commands_that_run() {
  fresh(PointerMode::Touch);
  submit(TAP_ID1); run();
  TEST_ASSERT_EQUAL(1, actionCalls);
  TEST_ASSERT_TRUE(lastAction.op == Op::Tap);
  TEST_ASSERT_FLOAT_WITHIN(1e-6, 0.5f, lastAction.x);
  submit(readFixtureCmd("status")); run();
  TEST_ASSERT_EQUAL(1, actionCalls);
  hid.isConnected = false;  // acked ble_disconnected: nothing to echo
  submit(TAP_ID2); run();
  TEST_ASSERT_EQUAL(1, actionCalls);
}

void run_exec_tests() {
  RUN_TEST(test_ui_runs_at_once_even_behind_a_long_press_and_full_queue);
  RUN_TEST(test_select_phone_and_set_hw_hooks);
  RUN_TEST(test_action_hook_only_for_hid_commands_that_run);
  RUN_TEST(test_duplicate_id_reacked_not_executed);
  RUN_TEST(test_disconnect_releases_all);
  RUN_TEST(test_type_non_ascii_rejected_bad_command);
  RUN_TEST(test_set_rel_calibration_rejected_outside_rel_mode);
  RUN_TEST(test_ble_disconnected_ack);
  RUN_TEST(test_tap_timing);
  RUN_TEST(test_tap_touch_reports);
  RUN_TEST(test_tap_abs_mouse_moves_then_clicks);
  RUN_TEST(test_tap_rel_mouse_homes_then_moves);
  RUN_TEST(test_reports_spaced_at_least_15ms);
  RUN_TEST(test_swipe_touch_path);
  RUN_TEST(test_swipe_abs_holds_button);
  RUN_TEST(test_type_sends_down_up_per_char);
  RUN_TEST(test_key_with_mods_presses_mods_first);
  RUN_TEST(test_consumer_press_release);
  RUN_TEST(test_queue_runs_in_order_and_busy_when_full);
  RUN_TEST(test_duplicate_while_running_acked_once_done);
  RUN_TEST(test_dedup_ring_holds_32_ids);
  RUN_TEST(test_link_down_forgets_unfinished_ids);
  RUN_TEST(test_ble_drop_mid_gesture_acks_ble_disconnected);
  RUN_TEST(test_ble_reconnect_releases_all);
  RUN_TEST(test_release_all_preempts_and_pauses_queue);
  RUN_TEST(test_release_all_works_without_ble);
  RUN_TEST(test_set_mode_acks_persists_and_restarts);
  RUN_TEST(test_status_and_ota_hooks);
  RUN_TEST(test_unparseable_is_dropped_without_ack);
}

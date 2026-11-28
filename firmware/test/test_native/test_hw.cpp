// fw 0.3.0: screen/LED hardware config (NVS value, set_hw patches, pin safety, hello `hw` JSON).
#include <ArduinoJson.h>
#include <unity.h>
#include "fixtures.h"
#include "hw/HwConfig.h"

using namespace hw;

static void test_hw_candidates_board_first() {
  const auto& c = candidatePins();
  TEST_ASSERT_EQUAL(6, c.size());
  TEST_ASSERT_EQUAL(41, c[0].sda);  // schematic / factory firmware
  TEST_ASSERT_EQUAL(40, c[0].scl);
  // The brief's list follows: 8/9, 48/47, 41/42, 5/6, 17/18 — all safe to probe on either env.
  for (const auto& p : c) {
    TEST_ASSERT_TRUE(pinUsable(p.sda, true));
    TEST_ASSERT_TRUE(pinUsable(p.scl, true));
  }
}
static void test_hw_pin_safety() {
  for (int bad : {-1, 0, 3, 19, 20, 22, 25, 26, 32, 43, 44, 45, 46, 49})
    TEST_ASSERT_FALSE_MESSAGE(pinUsable(bad, false), std::to_string(bad).c_str());
  for (int ok : {1, 2, 4, 8, 9, 16, 17, 18, 21, 33, 37, 38, 39, 40, 41, 42, 47, 48})
    TEST_ASSERT_TRUE_MESSAGE(pinUsable(ok, false), std::to_string(ok).c_str());
  TEST_ASSERT_FALSE(pinUsable(35, true));  // octal PSRAM (N16R8 env)
  TEST_ASSERT_TRUE(pinUsable(35, false));
}
static void test_hw_serialize_roundtrip() {
  Config c;
  TEST_ASSERT_EQUAL((int)ScreenMode::Auto, (int)parse("").screen);
  TEST_ASSERT_EQUAL((int)LedMode::Auto, (int)parse("garbage").led);
  c.detected = true; c.detSda = 41; c.detScl = 40; c.detAddr = 0x3C;
  Config r = parse(serialize(c));
  TEST_ASSERT_TRUE(r.detected);
  TEST_ASSERT_EQUAL(41, r.detSda);
  c.screen = ScreenMode::Pins; c.sda = 8; c.scl = 9; c.addr = 0x3D;
  c.led = LedMode::Ws2812; c.ledPin = 16;
  r = parse(serialize(c));
  TEST_ASSERT_EQUAL((int)ScreenMode::Pins, (int)r.screen);
  TEST_ASSERT_EQUAL(8, r.sda); TEST_ASSERT_EQUAL(9, r.scl); TEST_ASSERT_EQUAL(0x3D, r.addr);
  TEST_ASSERT_EQUAL((int)LedMode::Ws2812, (int)r.led);
  TEST_ASSERT_EQUAL(16, r.ledPin);
  c.screen = ScreenMode::Off; c.led = LedMode::None;
  r = parse(serialize(c));
  TEST_ASSERT_EQUAL((int)ScreenMode::Off, (int)r.screen);
  TEST_ASSERT_EQUAL((int)LedMode::None, (int)r.led);
  // A damaged pins entry falls back to detection rather than driving a bad pin.
  r = parse(R"({"s":"pins","sda":99,"scl":9,"a":60})");
  TEST_ASSERT_EQUAL((int)ScreenMode::Auto, (int)r.screen);
}
static void test_hw_apply_patches() {
  Config cur, out;
  Patch p;
  // The set_hw fixture: screen on 8/9 at 0x3C, external WS2812 on 16.
  p.screen = true; p.sda = 8; p.scl = 9; p.addr = 0x3C; p.ws2812 = true; p.ledPin = 16;
  TEST_ASSERT_NULL(apply(cur, p, false, out));
  TEST_ASSERT_EQUAL((int)ScreenMode::Pins, (int)out.screen);
  TEST_ASSERT_EQUAL(8, out.sda);
  TEST_ASSERT_EQUAL((int)LedMode::Ws2812, (int)out.led);
  TEST_ASSERT_EQUAL(16, out.ledPin);
  // Omitted fields keep their value: only the address changes.
  Patch a; a.addr = 0x3D;
  Config out2;
  TEST_ASSERT_NULL(apply(out, a, false, out2));
  TEST_ASSERT_EQUAL(8, out2.sda); TEST_ASSERT_EQUAL(0x3D, out2.addr); TEST_ASSERT_EQUAL(16, out2.ledPin);
  // Pins start from the detected screen when nothing is pinned.
  Config det; det.detected = true; det.detSda = 48; det.detScl = 47; det.detAddr = 0x3C;
  Patch s; s.scl = 18;
  TEST_ASSERT_NULL(apply(det, s, false, out2));
  TEST_ASSERT_EQUAL(48, out2.sda); TEST_ASSERT_EQUAL(18, out2.scl);
  // screen:false → off; screen:true alone → detect again.
  Patch off; off.screen = false;
  TEST_ASSERT_NULL(apply(out, off, false, out2));
  TEST_ASSERT_EQUAL((int)ScreenMode::Off, (int)out2.screen);
  Patch on; on.screen = true;
  TEST_ASSERT_NULL(apply(det, on, false, out2));
  TEST_ASSERT_EQUAL((int)ScreenMode::Auto, (int)out2.screen);
  TEST_ASSERT_FALSE(out2.detected);
  // led:none; ledPin alone turns the WS2812 on there; led:ws2812 alone uses the board's LED pin.
  Patch n; n.ws2812 = false;
  TEST_ASSERT_NULL(apply(out, n, false, out2));
  TEST_ASSERT_EQUAL((int)LedMode::None, (int)out2.led);
  Patch lp; lp.ledPin = 21;
  TEST_ASSERT_NULL(apply(cur, lp, false, out2));
  TEST_ASSERT_EQUAL((int)LedMode::Ws2812, (int)out2.led); TEST_ASSERT_EQUAL(21, out2.ledPin);
  Patch w; w.ws2812 = true;
  TEST_ASSERT_NULL(apply(cur, w, false, out2));
  TEST_ASSERT_EQUAL(kBoardLedPin, out2.ledPin);
  TEST_ASSERT_NULL(apply(cur, w, true, out2));  // octal PSRAM (N16R8 bench board): its LED on GPIO48
  TEST_ASSERT_EQUAL(kDevkitLedPin, out2.ledPin);
}
static void test_hw_apply_rejects() {
  Config cur, out;
  Patch p;
  p.sda = 27;  // SPI flash
  TEST_ASSERT_NOT_NULL(apply(cur, p, false, out));
  Patch q; q.sda = 9; q.scl = 9;
  TEST_ASSERT_NOT_NULL(apply(cur, q, false, out));
  Patch r; r.screen = false; r.sda = 8;
  TEST_ASSERT_NOT_NULL(apply(cur, r, false, out));
  Patch l; l.ledPin = 0;  // the B button
  TEST_ASSERT_NOT_NULL(apply(cur, l, false, out));
  Patch u; u.ledPin = 20;  // USB D+
  TEST_ASSERT_NOT_NULL(apply(cur, u, false, out));
  Patch o; o.ledPin = 36;
  TEST_ASSERT_NOT_NULL(apply(cur, o, true, out));  // octal PSRAM
  Patch c; c.sda = 16; c.scl = 17; c.ledPin = 16;
  TEST_ASSERT_NOT_NULL(apply(cur, c, false, out));  // LED on an I2C pin
  Patch nl; nl.ws2812 = false; nl.ledPin = 16;
  TEST_ASSERT_NOT_NULL(apply(cur, nl, false, out));
}
// The N16R8 bench board (octal PSRAM build) has no screen of its own: Auto drives its large WS2812 on GPIO48 (GRB),
// with or without a screen; led:none still turns it off; the 4 MB build without a screen has no LED.
static void test_hw_led_auto_on_bench_board() {
  Config c;
  Report headless;
  resolveLed(c, headless, true);
  TEST_ASSERT_TRUE(headless.ws2812);
  TEST_ASSERT_EQUAL(48, headless.ledPin);
  TEST_ASSERT_FALSE(headless.rgbOrder);
  Report scr; scr.screen = true; scr.sda = 8; scr.scl = 9; scr.addr = 0x3C;
  resolveLed(c, scr, true);
  TEST_ASSERT_TRUE(scr.ws2812);
  TEST_ASSERT_EQUAL(48, scr.ledPin);
  Report quad;
  resolveLed(c, quad, false);
  TEST_ASSERT_FALSE(quad.ws2812);
  TEST_ASSERT_EQUAL(48, autoLedPin(true));
  TEST_ASSERT_EQUAL(-1, autoLedPin(false));
  c.led = LedMode::None;
  Report off;
  resolveLed(c, off, true);
  TEST_ASSERT_FALSE(off.ws2812);
}
static void test_hw_led_resolution_and_report() {
  Config c;
  Report r;
  r.screen = true; r.sda = 41; r.scl = 40; r.addr = 0x3C;
  resolveLed(c, r, false);
  TEST_ASSERT_TRUE(r.ws2812);  // this board's screen wiring → its WS2812B on GPIO39
  TEST_ASSERT_EQUAL(39, r.ledPin);
  TEST_ASSERT_TRUE(r.rgbOrder);
  Report other; other.screen = true; other.sda = 8; other.scl = 9; other.addr = 0x3C;
  resolveLed(c, other, false);
  TEST_ASSERT_FALSE(other.ws2812);  // unknown board: no LED unless set_hw says so
  Report none;
  resolveLed(c, none, false);
  TEST_ASSERT_FALSE(none.ws2812);
  c.led = LedMode::Ws2812; c.ledPin = 16;
  resolveLed(c, none, false);
  TEST_ASSERT_TRUE(none.ws2812);
  TEST_ASSERT_FALSE(none.rgbOrder);  // external strips are GRB
  // JSON matches the hello fixtures' hw objects.
  JsonDocument fx, got;
  deserializeJson(fx, readFixture("BridgeHello.v030_no_screen.json"));
  deserializeJson(got, reportJson(none));
  TEST_ASSERT_TRUE(fx["hw"].as<JsonVariantConst>() == got.as<JsonVariantConst>());
  Report scr; scr.screen = true; scr.sda = 8; scr.scl = 9; scr.addr = 60;
  deserializeJson(fx, readFixture("BridgeHello.v030.json"));
  deserializeJson(got, reportJson(scr));
  TEST_ASSERT_TRUE(fx["hw"].as<JsonVariantConst>() == got.as<JsonVariantConst>());
}

void run_hw_tests() {
  RUN_TEST(test_hw_candidates_board_first);
  RUN_TEST(test_hw_pin_safety);
  RUN_TEST(test_hw_serialize_roundtrip);
  RUN_TEST(test_hw_apply_patches);
  RUN_TEST(test_hw_apply_rejects);
  RUN_TEST(test_hw_led_resolution_and_report);
  RUN_TEST(test_hw_led_auto_on_bench_board);
}

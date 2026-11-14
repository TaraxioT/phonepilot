// fw 0.3.0: the B button (debounce, short / long / forget, held through reset) and the LED language as timelines.
#include <unity.h>
#include <vector>
#include "ui/Button.h"
#include "ui/Led.h"

using namespace ui;

namespace {
/** Feeds the raw level every 5 ms from `from` to `to`; returns the events seen with their times. */
struct Ev { ButtonEvent e; uint32_t t; };
std::vector<Ev> feed(ButtonLogic& b, bool level, uint32_t from, uint32_t to) {
  std::vector<Ev> out;
  for (uint32_t t = from; t < to; t += 5) {
    const ButtonEvent e = b.update(level, t);
    if (e != ButtonEvent::None) out.push_back({e, t});
  }
  return out;
}
}  // namespace

static void test_button_short_press_and_debounce() {
  ButtonLogic b;
  feed(b, false, 0, 100);
  // A 15 ms glitch is not a press.
  auto ev = feed(b, true, 100, 115);
  auto ev2 = feed(b, false, 115, 300);
  TEST_ASSERT_EQUAL(0, ev.size() + ev2.size());
  TEST_ASSERT_FALSE(b.held());
  // Bouncy contact then a 200 ms press: one Short on release.
  feed(b, true, 300, 305); feed(b, false, 305, 310); feed(b, true, 310, 510);
  TEST_ASSERT_TRUE(b.held());
  ev = feed(b, false, 510, 700);
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Short, (int)ev[0].e);
  TEST_ASSERT_TRUE(ev[0].t >= 510 + ButtonLogic::kDebounceMs);
}
static void test_button_long_press_once_then_forget() {
  ButtonLogic b;
  feed(b, false, 0, 50);
  auto ev = feed(b, true, 50, 50 + 12000);
  TEST_ASSERT_EQUAL(2, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Long, (int)ev[0].e);
  // Long fires at 3 s of debounced hold (debounce counts from the first stable edge).
  TEST_ASSERT_TRUE(ev[0].t >= 50 + ButtonLogic::kLongMs && ev[0].t < 50 + ButtonLogic::kLongMs + 50);
  TEST_ASSERT_EQUAL((int)ButtonEvent::Forget, (int)ev[1].e);
  TEST_ASSERT_TRUE(ev[1].t >= 50 + ButtonLogic::kForgetMs);
  // No Short after a long press.
  ev = feed(b, false, 12050, 12300);
  TEST_ASSERT_EQUAL(0, ev.size());
  TEST_ASSERT_EQUAL(0, b.heldMs(12300));
}
static void test_button_held_through_reset_is_ignored() {
  ButtonLogic b;
  auto ev = feed(b, true, 0, 6000);  // held since boot (e.g. the user kept B down after reset)
  TEST_ASSERT_EQUAL(0, ev.size());
  TEST_ASSERT_FALSE(b.held());
  ev = feed(b, false, 6000, 6200);
  TEST_ASSERT_EQUAL(0, ev.size());  // releasing it is not a Short either
  feed(b, true, 6200, 6400);
  ev = feed(b, false, 6400, 6500);
  TEST_ASSERT_EQUAL(1, ev.size());  // the next real press works
}

static void test_led_base_patterns() {
  LedLogic l;
  TEST_ASSERT_TRUE(l.at(0) == Rgb{});  // off
  // Ready: dim green, steady, within the cap.
  l.setBase(LedBase::Ready, 0, 1000);
  const Rgb g = l.at(1000);
  TEST_ASSERT_TRUE(g == l.at(5000));
  TEST_ASSERT_TRUE(g.g > g.r && g.g > g.b);
  TEST_ASSERT_TRUE(g.g <= LedLogic::kCap * LedLogic::kReadyLevel + 1);
  // Waiting: slow blue breathing, dim at the start of each 3 s cycle, brightest half way.
  l.setBase(LedBase::Waiting, 0, 0);
  const Rgb lo = l.at(0), hi = l.at(LedLogic::kBreathMs / 2);
  TEST_ASSERT_TRUE(hi.b > lo.b);
  TEST_ASSERT_TRUE(hi.b <= LedLogic::kCap);
  TEST_ASSERT_TRUE(hi.b > hi.r && hi.b > hi.g);
  TEST_ASSERT_TRUE(l.at(LedLogic::kBreathMs) == lo);  // periodic
  // Connecting: amber pulse, fades within 400 ms, dark for the rest of the second.
  l.setBase(LedBase::Connecting, 0, 0);
  TEST_ASSERT_TRUE(l.at(0).r > l.at(200).r);
  TEST_ASSERT_TRUE(l.at(600) == Rgb{});
  TEST_ASSERT_TRUE(l.at(1000) == l.at(0));
  // Switching: purple sweep up and down every 600 ms.
  l.setBase(LedBase::Switching, 0, 0);
  TEST_ASSERT_TRUE(l.at(300).b > l.at(50).b);
  TEST_ASSERT_TRUE(l.at(300).r > 0 && l.at(300).b > l.at(300).g);
}
static void test_led_error_blink_codes() {
  LedLogic l;
  for (uint8_t n = 1; n <= 3; n++) {
    l.setBase(LedBase::Error, n, 0);
    // Count rising edges over one period.
    const uint32_t period = n * (LedLogic::kErrOnMs + LedLogic::kErrOffMs) + LedLogic::kErrPauseMs;
    int blinks = 0;
    bool was = false;
    for (uint32_t t = 0; t < period; t += 10) {
      const Rgb c = l.at(t);
      const bool on = c.r > 0;
      if (on && !was) blinks++;
      if (on) TEST_ASSERT_TRUE(c.r > c.g && c.r > c.b);
      was = on;
    }
    TEST_ASSERT_EQUAL(n, blinks);
    l.setBase(LedBase::Off, 0, 0);
  }
  l.setBase(LedBase::Error, 0, 0);
  TEST_ASSERT_TRUE(l.at(0) == l.at(777) && l.at(0).r > 0);  // solid red (reset hold)
  TEST_ASSERT_EQUAL(1, errorBlinks(ErrKind::Wifi));
  TEST_ASSERT_EQUAL(2, errorBlinks(ErrKind::Server));
  TEST_ASSERT_EQUAL(3, errorBlinks(ErrKind::Update));
}
static void test_led_overlays() {
  LedLogic l;
  l.setBase(LedBase::Ready, 0, 0);
  l.tap(1000);
  const Rgb c = l.at(1010);
  TEST_ASSERT_TRUE(c.b > c.r && c.g > c.r);  // cyan
  TEST_ASSERT_TRUE(l.at(1000 + LedLogic::kFlashMs) == l.at(0));  // back to dim green
  l.done(true, 5000);
  TEST_ASSERT_TRUE(l.at(5010).g > 0);                       // blink 1
  TEST_ASSERT_TRUE(l.at(5000 + LedLogic::kBlinkMs + 10) == Rgb{});
  TEST_ASSERT_TRUE(l.at(5000 + 2 * LedLogic::kBlinkMs + 10).g > l.at(0).g);  // blink 2, brighter than ready
  TEST_ASSERT_TRUE(l.at(5000 + 4 * LedLogic::kBlinkMs + 10) == l.at(0));
  l.typing(20000, 300, 30);  // 10 characters: 10 flashes
  int flashes = 0;
  bool was = false;
  for (uint32_t t = 20000; t < 20400; t++) {
    const bool on = l.at(t).b > l.at(0).b;
    if (on && !was) flashes++;
    was = on;
  }
  TEST_ASSERT_EQUAL(10, flashes);
  l.done(false, 9000);
  TEST_ASSERT_TRUE(l.at(9010).r > l.at(9010).g);  // failed: red double blink
  // Brightness cap holds for every colour at full level.
  for (Rgb col : {color::kBlue, color::kAmber, color::kGreen, color::kCyan, color::kPurple, color::kRed}) {
    const Rgb s = scaled(col, 1);
    TEST_ASSERT_TRUE(s.r <= LedLogic::kCap && s.g <= LedLogic::kCap && s.b <= LedLogic::kCap);
  }
}
static void test_led_base_for_scenes() {
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::Pair));
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::NotSetUp));
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::Attaching));
  TEST_ASSERT_EQUAL((int)LedBase::Connecting, (int)ledBaseFor(Scene::WifiConn));
  TEST_ASSERT_EQUAL((int)LedBase::Connecting, (int)ledBaseFor(Scene::Updating));
  TEST_ASSERT_EQUAL((int)LedBase::Ready, (int)ledBaseFor(Scene::Working));
  TEST_ASSERT_EQUAL((int)LedBase::Switching, (int)ledBaseFor(Scene::Switching));
  TEST_ASSERT_EQUAL((int)LedBase::Error, (int)ledBaseFor(Scene::Error));
}

void run_ui_tests() {
  RUN_TEST(test_button_short_press_and_debounce);
  RUN_TEST(test_button_long_press_once_then_forget);
  RUN_TEST(test_button_held_through_reset_is_ignored);
  RUN_TEST(test_led_base_patterns);
  RUN_TEST(test_led_error_blink_codes);
  RUN_TEST(test_led_overlays);
  RUN_TEST(test_led_base_for_scenes);
}

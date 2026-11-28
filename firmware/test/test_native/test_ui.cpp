// The B button (fw 0.3.2: debounce, single / double click, 10 s forget, no click at the start of a hold, held through
// reset) and the LED language as timelines.
#include <unity.h>
#include <initializer_list>
#include <utility>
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

/** All events from a fresh button: idle 100 ms, then the given (level, ms) segments, then 1 s idle. */
static std::vector<Ev> run(std::initializer_list<std::pair<bool, uint32_t>> segs) {
  ButtonLogic b;
  std::vector<Ev> all;
  uint32_t t = 0;
  auto add = [&](bool level, uint32_t ms) {
    auto ev = feed(b, level, t, t + ms);
    all.insert(all.end(), ev.begin(), ev.end());
    t += ms;
  };
  add(false, 100);
  for (auto& s : segs) add(s.first, s.second);
  add(false, 1000);
  return all;
}

static void test_button_single_click_and_debounce() {
  // A 15 ms glitch is not a press.
  TEST_ASSERT_EQUAL(0, run({{true, 15}}).size());
  // Bouncy contact then a 200 ms press: nothing on release; one Single once the double-click gap has passed.
  ButtonLogic b;
  feed(b, false, 0, 100);
  feed(b, true, 100, 105); feed(b, false, 105, 110); feed(b, true, 110, 310);
  TEST_ASSERT_TRUE(b.held());
  // The gap counts from the release edge (310), so the Single lands 350 ms after it.
  auto ev = feed(b, false, 310, 310 + ButtonLogic::kDoubleGapMs - 10);
  TEST_ASSERT_EQUAL(0, ev.size());  // still waiting: it may be the first click of a double
  TEST_ASSERT_TRUE(b.clickPending());
  ev = feed(b, false, 310 + ButtonLogic::kDoubleGapMs - 10, 1500);
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[0].e);
  TEST_ASSERT_TRUE(ev[0].t >= 310 + ButtonLogic::kDoubleGapMs);
  TEST_ASSERT_TRUE(ev[0].t <= 310 + ButtonLogic::kDoubleGapMs + 5);
  TEST_ASSERT_FALSE(b.clickPending());
  // Just inside / just outside the click limit.
  ev = run({{true, ButtonLogic::kClickMaxMs - 50}});
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[0].e);
  TEST_ASSERT_EQUAL(0, run({{true, ButtonLogic::kClickMaxMs + 50}}).size());
}
static void test_button_double_click() {
  auto ev = run({{true, 100}, {false, 150}, {true, 100}});
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Double, (int)ev[0].e);
  // A bouncy second press still makes one Double, never a Single first.
  ev = run({{true, 120}, {false, 200}, {true, 4}, {false, 4}, {true, 90}});
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Double, (int)ev[0].e);
  // Second press after the gap: two Singles.
  ev = run({{true, 100}, {false, 600}, {true, 100}});
  TEST_ASSERT_EQUAL(2, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[0].e);
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[1].e);
  // Three quick clicks: a Double, then the third is a Single of its own.
  ev = run({{true, 80}, {false, 120}, {true, 80}, {false, 120}, {true, 80}});
  TEST_ASSERT_EQUAL(2, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Double, (int)ev[0].e);
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[1].e);
}
static void test_button_hold_is_never_a_click() {
  // Held 12 s: Forget at 10 s, nothing else (no Single when it went down, none when it comes up).
  ButtonLogic b;
  feed(b, false, 0, 50);
  auto ev = feed(b, true, 50, 50 + 12000);
  TEST_ASSERT_EQUAL(1, ev.size());
  TEST_ASSERT_EQUAL((int)ButtonEvent::Forget, (int)ev[0].e);
  TEST_ASSERT_TRUE(ev[0].t >= 50 + ButtonLogic::kForgetMs && ev[0].t < 50 + ButtonLogic::kForgetMs + 50);
  ev = feed(b, false, 12050, 13500);
  TEST_ASSERT_EQUAL(0, ev.size());
  TEST_ASSERT_EQUAL(0, b.heldMs(13500));
  // Released at 3 s (where 0.3.1 opened attach mode) or 7 s (inside the RESET countdown): nothing at all.
  TEST_ASSERT_EQUAL(0, run({{true, 3000}}).size());
  TEST_ASSERT_EQUAL(0, run({{true, 7000}}).size());
  // A click and then a hold within the gap: the pending click is dropped with the hold.
  TEST_ASSERT_EQUAL(0, run({{true, 100}, {false, 150}, {true, 2000}}).size());
  // heldMs counts the debounced press (drives the RESET countdown from 5 s).
  ButtonLogic h;
  feed(h, false, 0, 50);
  feed(h, true, 50, 6050);
  TEST_ASSERT_TRUE(h.heldMs(6050) >= 5950 && h.heldMs(6050) <= 6000);
}
static void test_button_held_through_reset_is_ignored() {
  ButtonLogic b;
  auto ev = feed(b, true, 0, 12000);  // held since boot (e.g. the user kept B down after reset), even past 10 s
  TEST_ASSERT_EQUAL(0, ev.size());
  TEST_ASSERT_FALSE(b.held());
  ev = feed(b, false, 12000, 13000);
  TEST_ASSERT_EQUAL(0, ev.size());  // releasing it is not a click either
  feed(b, true, 13000, 13100);
  ev = feed(b, false, 13100, 14000);
  TEST_ASSERT_EQUAL(1, ev.size());  // the next real click works
  TEST_ASSERT_EQUAL((int)ButtonEvent::Single, (int)ev[0].e);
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
// Without a screen the LED is the only indicator: pairing mode and a running task each look different from waiting
// and ready.
static void test_led_pairing_and_working_are_distinct() {
  LedLogic l;
  // Pairing: blue breathing three times as fast as waiting (1 s period).
  l.setBase(LedBase::Pairing, 0, 0);
  const Rgb lo = l.at(0), hi = l.at(LedLogic::kPairBreathMs / 2);
  TEST_ASSERT_TRUE(hi.b > lo.b && hi.b > hi.r && hi.b > hi.g);
  TEST_ASSERT_TRUE(l.at(LedLogic::kPairBreathMs) == lo);
  LedLogic w;
  w.setBase(LedBase::Waiting, 0, 0);
  TEST_ASSERT_TRUE(w.at(LedLogic::kPairBreathMs / 2).b < hi.b);  // waiting is still dim at 500 ms
  // Working: green that breathes (2 s), unlike ready's steady green, and peaks brighter than ready.
  LedLogic r;
  r.setBase(LedBase::Ready, 0, 0);
  l.setBase(LedBase::Working, 0, 0);
  const Rgb wlo = l.at(0), whi = l.at(LedLogic::kWorkBreathMs / 2);
  TEST_ASSERT_TRUE(whi.g > wlo.g && whi.g > whi.r && whi.g > whi.b);
  TEST_ASSERT_TRUE(whi.g > r.at(0).g && wlo.g < r.at(0).g);
  TEST_ASSERT_TRUE(whi.g <= LedLogic::kCap);
  // A tap still flashes cyan over it.
  l.tap(5000);
  const Rgb c = l.at(5010);
  TEST_ASSERT_TRUE(c.b > c.r && c.g > c.r && c.b > 0);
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
/** `t` one millis() wrap (2^32 ms, ~49.7 days) later: the same uint32_t. */
static uint32_t wrapped(uint32_t t) { return (uint32_t)(t + 0x100000000ull); }
// A tap / done / typing stamp is cleared once it has run out, so it never flashes again when millis() wraps.
static void test_led_overlays_never_replay_after_millis_wrap() {
  LedLogic l;
  l.setBase(LedBase::Ready, 0, 0);
  const Rgb ready = l.at(0);
  l.tap(1000);
  TEST_ASSERT_TRUE(l.at(1010) != ready);
  TEST_ASSERT_TRUE(l.at(1000 + LedLogic::kFlashMs) == ready);
  TEST_ASSERT_TRUE(l.at(wrapped(1010)) == ready);
  l.done(true, 5000);
  TEST_ASSERT_TRUE(l.at(5010) != ready);
  TEST_ASSERT_TRUE(l.at(5000 + 4 * LedLogic::kBlinkMs) == ready);
  TEST_ASSERT_TRUE(l.at(wrapped(5010)) == ready);
  l.typing(8000, 300, 30);
  TEST_ASSERT_TRUE(l.at(8005) != ready);
  TEST_ASSERT_TRUE(l.at(8300) == ready);
  TEST_ASSERT_TRUE(l.at(wrapped(8005)) == ready);
}
static void test_led_base_for_scenes() {
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::Pair));
  TEST_ASSERT_EQUAL((int)LedBase::Pairing, (int)ledBaseFor(Scene::Pairing));  // pairing mode: fast breathing blue
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::NotSetUp));
  TEST_ASSERT_EQUAL((int)LedBase::Waiting, (int)ledBaseFor(Scene::Attaching));
  TEST_ASSERT_EQUAL((int)LedBase::Connecting, (int)ledBaseFor(Scene::WifiConn));
  TEST_ASSERT_EQUAL((int)LedBase::Connecting, (int)ledBaseFor(Scene::Updating));
  TEST_ASSERT_EQUAL((int)LedBase::Working, (int)ledBaseFor(Scene::Working));
  TEST_ASSERT_EQUAL((int)LedBase::Ready, (int)ledBaseFor(Scene::Ready));
  TEST_ASSERT_EQUAL((int)LedBase::Ready, (int)ledBaseFor(Scene::Done));
  TEST_ASSERT_EQUAL((int)LedBase::Switching, (int)ledBaseFor(Scene::Switching));
  TEST_ASSERT_EQUAL((int)LedBase::Error, (int)ledBaseFor(Scene::Error));
}

void run_ui_tests() {
  RUN_TEST(test_button_single_click_and_debounce);
  RUN_TEST(test_button_double_click);
  RUN_TEST(test_button_hold_is_never_a_click);
  RUN_TEST(test_button_held_through_reset_is_ignored);
  RUN_TEST(test_led_base_patterns);
  RUN_TEST(test_led_pairing_and_working_are_distinct);
  RUN_TEST(test_led_error_blink_codes);
  RUN_TEST(test_led_overlays);
  RUN_TEST(test_led_overlays_never_replay_after_millis_wrap);
  RUN_TEST(test_led_base_for_scenes);
}

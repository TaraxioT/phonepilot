// F4: reconnect backoff 1, 2, 4 … 30 s with ±20% jitter; reset after a successful open.
#include <unity.h>
#include "net/Backoff.h"

static void check_sequence(Backoff& b) {
  const double base[] = {1, 2, 4, 8, 16, 30, 30, 30};
  for (double s : base) {
    const uint32_t ms = b.next();
    TEST_ASSERT_TRUE_MESSAGE(ms >= (uint32_t)(s * 800) && ms <= (uint32_t)(s * 1200), "within ±20%");
  }
}
static void test_backoff_sequence_caps_at_30s() {
  for (double r : {0.0, 0.5, 0.999}) { Backoff b([r] { return r; }); check_sequence(b); }
  Backoff lo([] { return 0.0; }), hi([] { return 0.999999; });
  TEST_ASSERT_EQUAL_UINT32(800, lo.next());
  TEST_ASSERT_UINT32_WITHIN(1, 1200, hi.next());
  Backoff mid([] { return 0.5; });
  for (int i = 0; i < 5; i++) mid.next();
  TEST_ASSERT_EQUAL_UINT32(30000, mid.next());  // no jitter at r = 0.5: exactly the 30 s cap
}
static void test_backoff_resets_after_open() {
  Backoff b([] { return 0.5; });
  for (int i = 0; i < 7; i++) b.next();
  b.reset();
  TEST_ASSERT_EQUAL_UINT32(1000, b.next());
  TEST_ASSERT_EQUAL_UINT32(2000, b.next());
}
static void test_link_watchdog() {
  LinkWatchdog w(50000);
  w.onRx(1000);
  TEST_ASSERT_FALSE(w.expired(50999));
  TEST_ASSERT_TRUE(w.expired(51001));
  w.onRx(51001);
  TEST_ASSERT_FALSE(w.expired(60000));
}
// A frame stamped inside ws.loop() can be later than the loop's `now`; that must not read as 49 days of silence.
static void test_link_watchdog_rx_after_now() {
  LinkWatchdog w(50000);
  w.onRx(20005);
  TEST_ASSERT_FALSE(w.expired(20000));
  TEST_ASSERT_FALSE(w.expired(70005));
  TEST_ASSERT_TRUE(w.expired(70006));
  w.onRx(0xFFFFFFF0u);  // millis() wraps after 49.7 days
  TEST_ASSERT_FALSE(w.expired(100));
  TEST_ASSERT_TRUE(w.expired(50000));
}

void run_backoff_tests() {
  RUN_TEST(test_backoff_sequence_caps_at_30s);
  RUN_TEST(test_backoff_resets_after_open);
  RUN_TEST(test_link_watchdog);
  RUN_TEST(test_link_watchdog_rx_after_now);
}

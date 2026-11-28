// Clicker screen (fw 0.3.0; live names and pairing mode in 0.3.2): renders every scene and key animation frame with
// U8g2's full-buffer path into PNGs at 72×40 upscaled ×6 (docs/clicker-screens/, plus index.md), and checks scene
// selection, the live-name rule (F-48), pairing mode, burn-in and the marquee.
#include <clib/u8g2.h>
#include <unity.h>
#include <sys/stat.h>
#include <cstdio>
#include <string>
#include <vector>
#include "png.h"
#include "ui/Model.h"
#include "ui/Render.h"

#ifndef SCREENS_DIR
#error "SCREENS_DIR must point at docs/clicker-screens"
#endif

using namespace ui;

namespace {

uint8_t noopByte(u8x8_t*, uint8_t, uint8_t, void*) { return 1; }
uint8_t noopGpio(u8x8_t*, uint8_t, uint8_t, void*) { return 1; }

u8g2_t gU;
bool gInit = false;
u8g2_t* u8() {
  if (!gInit) {
    // Same controller and buffer layout as U8G2_SSD1306_72X40_ER_F_HW_I2C on the board; bytes go nowhere.
    u8g2_Setup_ssd1306_i2c_72x40_er_f(&gU, U8G2_R0, noopByte, noopGpio);
    u8g2_InitDisplay(&gU);
    gInit = true;
  }
  return &gU;
}

bool lit(u8g2_t* u, int x, int y) {
  // Full buffer, SSD1306 page layout: one byte = 8 vertical pixels, tile rows of width*8 bytes.
  const uint8_t* buf = u8g2_GetBufferPtr(u);
  const int w = u8g2_GetBufferTileWidth(u) * 8;
  return (buf[(y / 8) * w + x] >> (y % 8)) & 1;
}
int litCount(u8g2_t* u) {
  int n = 0;
  for (int y = 0; y < 40; y++)
    for (int x = 0; x < 72; x++) n += lit(u, x, y);
  return n;
}

struct Shot { std::string file, what; };
std::vector<Shot> gShots;

/** Writes the current buffer ×6 as an OLED-looking PNG (5×5 lit dots, 1 px gap); dim = the dimmed contrast. */
void savePng(const std::string& name, const std::string& what, bool dim = false) {
  constexpr int S = 6, W = 72 * S, H = 40 * S;
  std::vector<bool> on((size_t)W * H, false);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      const bool gap = (x % S) == S - 1 || (y % S) == S - 1;
      on[(size_t)y * W + x] = !gap && lit(u8(), x / S, y / S);
    }
  static const uint8_t kDark[3] = {12, 13, 18};
  static const uint8_t kLit[3] = {236, 242, 255}, kDimLit[3] = {96, 100, 110};
  const std::string file = name + ".png";
  TEST_ASSERT_TRUE_MESSAGE(png::write(std::string(SCREENS_DIR) + "/" + file, W, H, on, kDark, dim ? kDimLit : kLit), file.c_str());
  gShots.push_back({file, what});
}

/** Renders `f` at `now` and saves it; non-Off frames must light something. */
void shot(const std::string& name, const std::string& what, const Frame& f, uint32_t now) {
  render(u8(), f, now);
  if (f.cur.scene != Scene::Off) TEST_ASSERT_TRUE_MESSAGE(litCount(u8()) > 20, name.c_str());
  savePng(name, what, f.burn == Burn::Dim);
}

constexpr const char* kPh1 = "ph_1";  // the phone id the hub's `ui` names (and, by default, the connected peer's)
/** A `ui` from the hub; phoneId nullptr = an older hub that sends none. */
Command hub(const char* phone, UiRun run, int step = -1, const char* phoneId = kPh1) {
  Command c;
  c.op = Op::Ui;
  c.uiPhone = phone;
  c.uiRun = run;
  c.uiStep = (int16_t)step;
  if (phoneId) { c.uiPhoneId = phoneId; c.uiHasPhoneId = true; }
  return c;
}
/** Online; with `ble`, the HID peer is the phone `peer` (its bond's phone id; "" = a peer no phone id owns). */
Local online(bool ble = true, const char* peer = kPh1) {
  Local l;
  l.provisioned = true;
  l.wifi = Wifi::Up;
  l.server = Server::Online;
  l.ble = ble;
  l.peerPhone = ble ? peer : "";
  l.phoneSelected = true;
  l.selfName = "3B9D-T";
  return l;
}
constexpr uint32_t T0 = 10000;  // a moment well after boot

}  // namespace

// ── scene selection (pure) ───────────────────────────────────────────────────────────────────────────────────────
static void test_scene_priorities() {
  Model m(0);
  TEST_ASSERT_EQUAL((int)Scene::Starting, (int)m.frame(100).cur.scene);
  Local l;
  m.setLocal(l, 2000);
  TEST_ASSERT_EQUAL((int)Scene::NotSetUp, (int)m.frame(2000).cur.scene);
  TEST_ASSERT_EQUAL_STRING("PAIR", m.frame(2001).cur.text.c_str());
  l.ble = true;
  m.setLocal(l, 2100);
  TEST_ASSERT_EQUAL_STRING("SETUP", m.frame(2100).cur.text.c_str());
  l.wifi = Wifi::Connecting;
  m.setLocal(l, 2200);
  TEST_ASSERT_EQUAL((int)Scene::WifiConn, (int)m.frame(2200).cur.scene);
  l = online(false);
  l.server = Server::Connecting;
  m.setLocal(l, 2300);
  TEST_ASSERT_EQUAL((int)Scene::ServerConn, (int)m.frame(2300).cur.scene);
  l.server = Server::Online;
  m.setLocal(l, 2400);
  TEST_ASSERT_EQUAL((int)Scene::Attaching, (int)m.frame(2400).cur.scene);
  TEST_ASSERT_EQUAL_STRING("", m.frame(2401).cur.text.c_str());  // nothing connected: never a name
  l.phoneSelected = false;
  m.setLocal(l, 2450);
  TEST_ASSERT_EQUAL((int)Scene::Pair, (int)m.frame(2450).cur.scene);  // waiting to be attached
  l = online(true);
  m.setLocal(l, 2500);
  m.setHub(hub("iQOO", UiRun::Idle), 2500);
  Frame f = m.frame(2500);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("iQOO", f.cur.text.c_str());
  m.setHub(hub("iQOO", UiRun::Working, 3), 2600);
  f = m.frame(2600);
  TEST_ASSERT_EQUAL((int)Scene::Working, (int)f.cur.scene);
  TEST_ASSERT_EQUAL(3, f.cur.value);
  m.setHub(hub("iQOO", UiRun::Done), 3000);
  TEST_ASSERT_EQUAL((int)Scene::Done, (int)m.frame(3000).cur.scene);
  TEST_ASSERT_TRUE(m.frame(3050).invert);  // inverse flash as the stamp lands
  TEST_ASSERT_FALSE(m.frame(3180).invert);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(3000 + Model::kStampMs + 1).cur.scene);
  m.setHub(hub("iQOO", UiRun::Done), 8000);  // same state again: no new stamp
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(8000).cur.scene);
  m.setHub(hub("iPhone", UiRun::Idle, -1, "ph_2"), 9000);
  f = m.frame(9000);
  TEST_ASSERT_EQUAL((int)Scene::Switching, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());  // ph_2 is not the connected peer: arrow + glyph, no name
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(9000 + Model::kSwitchMs + 1).cur.scene);
  l.otaPct = 40;
  m.setLocal(l, 12000);
  f = m.frame(12000);
  TEST_ASSERT_EQUAL((int)Scene::Updating, (int)f.cur.scene);
  TEST_ASSERT_EQUAL(40, f.cur.value);
  l.otaPct = -1;
  m.setLocal(l, 12100);
  m.otaFailed(12100);
  f = m.frame(12100);
  TEST_ASSERT_EQUAL((int)Scene::Error, (int)f.cur.scene);
  TEST_ASSERT_EQUAL((int)ErrKind::Update, (int)f.cur.err);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(12100 + Model::kErrorHoldMs + 1).cur.scene);
}
static void test_scene_errors_status_reset_attach() {
  Model m(0);
  Local l = online(true);
  l.wifi = Wifi::Failed;
  m.setLocal(l, 5000);
  Frame f = m.frame(5000);
  TEST_ASSERT_EQUAL((int)Scene::Error, (int)f.cur.scene);
  TEST_ASSERT_EQUAL((int)ErrKind::Wifi, (int)f.cur.err);
  l = online(true);
  l.server = Server::Failed;
  m.setLocal(l, 5100);
  TEST_ASSERT_EQUAL((int)ErrKind::Server, (int)m.frame(5100).cur.err);
  l = online(true);
  m.setLocal(l, 5200);
  m.button(ButtonEvent::Double, 5200);
  f = m.frame(5200);
  TEST_ASSERT_EQUAL((int)Scene::Status, (int)f.cur.scene);
  TEST_ASSERT_TRUE(f.cur.wifiOk && f.cur.serverOk && f.cur.bleOk);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(5200 + Model::kStatusMs + 1).cur.scene);
  l.pairing = true;
  l.pairUntil = 20000 + Model::kPairMs;
  m.setLocal(l, 20000);
  f = m.frame(20000);
  TEST_ASSERT_EQUAL((int)Scene::Pairing, (int)f.cur.scene);
  m.holding(6000, 20100);
  f = m.frame(20100);
  TEST_ASSERT_EQUAL((int)Scene::Reset, (int)f.cur.scene);
  TEST_ASSERT_EQUAL(4, f.cur.value);  // 4 s to go before the 10 s forget
  m.holding(0, 20200);
  TEST_ASSERT_EQUAL((int)Scene::Pairing, (int)m.frame(20200).cur.scene);
}
/** `t` one millis() wrap (2^32 ms, ~49.7 days) later: the same uint32_t. */
static uint32_t wrapped(uint32_t t) { return (uint32_t)(t + 0x100000000ull); }
// The status card, done stamp, switching slide, update error and boot wipe are cleared once they have run out, so
// none of them comes back when millis() wraps. (f.awake: after the jump the screen may be asleep; the LED follows it.)
static void test_overlays_never_replay_after_millis_wrap() {
  Model m(0);
  m.setLocal(online(true), 2000);
  m.setHub(hub("iQOO", UiRun::Idle), 2000);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(2000).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(wrapped(100)).awake.scene);  // no second boot wipe

  m.button(ButtonEvent::Double, T0);
  TEST_ASSERT_EQUAL((int)Scene::Status, (int)m.frame(T0).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(T0 + Model::kStatusMs).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(wrapped(T0 + 10)).awake.scene);

  m.setHub(hub("iQOO", UiRun::Working, 1), 20000);
  m.setHub(hub("iQOO", UiRun::Done), 20100);
  TEST_ASSERT_EQUAL((int)Scene::Done, (int)m.frame(20100).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(20100 + Model::kStampMs).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(wrapped(20110)).awake.scene);

  m.setHub(hub("iPhone", UiRun::Idle, -1, "ph_2"), 30000);
  TEST_ASSERT_EQUAL((int)Scene::Switching, (int)m.frame(30000).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(30000 + Model::kSwitchMs).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(wrapped(30010)).awake.scene);

  m.otaFailed(40000);
  TEST_ASSERT_EQUAL((int)Scene::Error, (int)m.frame(40000).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(40000 + Model::kErrorHoldMs).awake.scene);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(wrapped(40010)).awake.scene);
}
static void test_scene_pairing_mode() {
  Model m(0);
  Local l = online(true);
  m.setLocal(l, 2000);
  m.setHub(hub("iQOO", UiRun::Idle), 2000);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)m.frame(2000).cur.scene);
  // Single click: pairing mode, even while a phone is connected. The Clicker's own live name suffix, a full bar.
  m.button(ButtonEvent::Single, 5000);
  l.pairing = true;
  l.pairUntil = 5000 + Model::kPairMs;
  m.setLocal(l, 5000);
  Frame f = m.frame(5000);
  TEST_ASSERT_EQUAL((int)Scene::Pairing, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("3B9D-T", f.cur.text.c_str());
  TEST_ASSERT_EQUAL(1000, f.cur.value);
  TEST_ASSERT_EQUAL(500, m.frame(5000 + Model::kPairMs / 2).cur.value);  // the bar empties over the 120 s
  TEST_ASSERT_EQUAL(0, m.frame(5000 + Model::kPairMs + 50).cur.value);
  TEST_ASSERT_EQUAL((int)Burn::Normal, (int)m.frame(5000 + Model::kPairMs - 1).burn);  // stays awake for the window
  // Whatever the board's name is, that is what shows (no constant).
  l.selfName = "F429-A";
  m.setLocal(l, 6000);
  TEST_ASSERT_EQUAL_STRING("F429-A", m.frame(6000).cur.text.c_str());
  // A double click shows the status card over it; pairing comes back when the card times out.
  m.button(ButtonEvent::Double, 7000);
  TEST_ASSERT_EQUAL((int)Scene::Status, (int)m.frame(7000).cur.scene);
  TEST_ASSERT_EQUAL((int)Scene::Pairing, (int)m.frame(7000 + Model::kStatusMs + 1).cur.scene);
  // A single click (off) drops the card at once; pairing mode off → back to the phone.
  m.button(ButtonEvent::Double, 20000);
  m.button(ButtonEvent::Single, 20500);
  l.pairing = false;
  l.pairUntil = 0;
  m.setLocal(l, 20500);
  f = m.frame(20500);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("iQOO", f.cur.text.c_str());
  // Not set up yet: pairing mode still shows (above PAIR / SETUP).
  Model n(0);
  Local u;
  u.pairing = true;
  u.pairUntil = 3000 + Model::kPairMs;
  u.selfName = "3B9D-T";
  n.setLocal(u, 3000);
  TEST_ASSERT_EQUAL((int)Scene::Pairing, (int)n.frame(3000).cur.scene);
}
static void test_live_name_rule() {
  // The name is drawn iff the connected HID peer's phone id == ui.phoneId (F-48).
  Model m(0);
  m.setLocal(online(true, "ph_1"), 2000);
  m.setHub(hub("iQOO 11", UiRun::Idle, -1, "ph_1"), 2000);
  TEST_ASSERT_EQUAL_STRING("iQOO 11", m.liveName().c_str());
  TEST_ASSERT_EQUAL_STRING("iQOO 11", m.frame(2000).cur.text.c_str());
  // The live bug: the iPhone connects (a different phone id) while the hub still names the iQOO → no name.
  m.setLocal(online(true, "ph_iphone"), 3000);
  TEST_ASSERT_EQUAL_STRING("", m.liveName().c_str());
  Frame f = m.frame(3000);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());
  // The hub then names the iPhone: shown.
  m.setHub(hub("iPhone", UiRun::Idle, -1, "ph_iphone"), 3100);
  TEST_ASSERT_EQUAL_STRING("iPhone", m.frame(3100 + Model::kSwitchMs + 1).cur.text.c_str());
  // The peer disconnects: gone at once (the status card has no name either).
  m.setLocal(online(false), 9000);
  TEST_ASSERT_EQUAL_STRING("", m.liveName().c_str());
  TEST_ASSERT_EQUAL_STRING("", m.frame(9000).cur.text.c_str());
  m.button(ButtonEvent::Double, 9100);
  f = m.frame(9100);
  TEST_ASSERT_EQUAL((int)Scene::Status, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());
  // The same phone reconnects: its name is live again (the hub's word for that phone id still holds; the hub does
  // not resend an unchanged ui).
  m.setLocal(online(true, "ph_iphone"), 20000);
  TEST_ASSERT_EQUAL_STRING("iPhone", m.liveName().c_str());
  // A peer no phone id owns (unknown bond) → no name.
  m.setLocal(online(true, ""), 21000);
  TEST_ASSERT_EQUAL_STRING("", m.liveName().c_str());
  // A setup-only link is never the HID peer: Local has ble=false, peerPhone="" → no name, even for the phone the hub
  // names.
  m.setLocal(online(false), 22000);
  TEST_ASSERT_EQUAL_STRING("", m.liveName().c_str());
  // A ui without phoneId (an older hub) never names anyone, whoever is connected.
  Model o(0);
  o.setLocal(online(true, "ph_1"), 2000);
  o.setHub(hub("iQOO 11", UiRun::Idle, -1, nullptr), 2000);
  TEST_ASSERT_EQUAL_STRING("", o.liveName().c_str());
  f = o.frame(2000);
  TEST_ASSERT_EQUAL((int)Scene::Ready, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());
  // A ui naming a phone that is not connected at all → Attaching, no name.
  Model q(0);
  q.setLocal(online(false), 2000);
  q.setHub(hub("iQOO 11", UiRun::Idle, -1, "ph_1"), 2000);
  f = q.frame(2000);
  TEST_ASSERT_EQUAL((int)Scene::Attaching, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());
  // Switching to the phone that is already the live peer shows its name.
  Model r(0);
  r.setLocal(online(true, "ph_b"), 2000);
  r.setHub(hub("Pixel", UiRun::Idle, -1, "ph_a"), 2000);
  r.frame(2000);
  r.setHub(hub("iPhone", UiRun::Idle, -1, "ph_b"), 5000);
  f = r.frame(5000);
  TEST_ASSERT_EQUAL((int)Scene::Switching, (int)f.cur.scene);
  TEST_ASSERT_EQUAL_STRING("iPhone", f.cur.text.c_str());
}
static void test_burn_in_timers() {
  Model m(0);
  m.setLocal(online(true), 2000);
  m.setHub(hub("iQOO", UiRun::Idle), 2000);
  TEST_ASSERT_EQUAL((int)Burn::Normal, (int)m.frame(2000).burn);
  TEST_ASSERT_EQUAL((int)Burn::Normal, (int)m.frame(2000 + Model::kDimMs - 1).burn);
  TEST_ASSERT_EQUAL((int)Burn::Dim, (int)m.frame(2000 + Model::kDimMs).burn);
  Frame f = m.frame(2000 + Model::kSleepMs);
  TEST_ASSERT_EQUAL((int)Burn::Sleep, (int)f.burn);
  TEST_ASSERT_EQUAL((int)Scene::Off, (int)f.cur.scene);
  // Any event wakes it: a tap.
  const uint32_t t = 2000 + Model::kSleepMs + 500;
  Command tap;
  tap.op = Op::Tap; tap.x = 0.5f; tap.y = 0.5f; tap.holdMs = 60;
  m.action(actionFor(tap, t), t);
  TEST_ASSERT_EQUAL((int)Burn::Normal, (int)m.frame(t).burn);
  // A working scene keeps the screen awake.
  m.setHub(hub("iQOO", UiRun::Working, 1), t);
  TEST_ASSERT_EQUAL((int)Burn::Normal, (int)m.frame(t + Model::kSleepMs * 2).burn);
  // The 1 px shift walks a square once a minute.
  int moves = 0;
  Frame a = m.frame(0), b{};
  for (uint32_t k = 1; k <= 4; k++) {
    b = m.frame(k * Model::kShiftMs);
    TEST_ASSERT_TRUE(b.dx >= 0 && b.dx <= 1 && b.dy >= 0 && b.dy <= 1);
    moves += (a.dx != b.dx || a.dy != b.dy);
    a = b;
  }
  TEST_ASSERT_EQUAL(4, moves);
}
static void test_marquee() {
  TEST_ASSERT_EQUAL(0, marqueeOffset(40, 48, 5000));
  TEST_ASSERT_EQUAL(0, marqueeOffset(100, 48, 0));
  TEST_ASSERT_EQUAL(0, marqueeOffset(100, 48, 1199));  // pause at the start
  TEST_ASSERT_TRUE(marqueeOffset(100, 48, 2200) > 20);
  // Wraps after text + gap.
  const int a = marqueeOffset(100, 48, 1300);
  TEST_ASSERT_TRUE(a >= 0 && a < 118);
  TEST_ASSERT_EQUAL(8, textWidth(u8(), "A"));
}
static void test_action_durations() {
  Command c;
  c.op = Op::Type; c.text = "hello"; c.charDelayMs = 25;
  TEST_ASSERT_EQUAL(150, actionFor(c, 0).durMs);  // 5 × max(25, 30)
  c.op = Op::Swipe; c.durationMs = 300;
  TEST_ASSERT_EQUAL((int)Act::Swipe, (int)actionFor(c, 0).kind);
  TEST_ASSERT_EQUAL(300, actionFor(c, 0).durMs);
  c.op = Op::LongPress; c.holdMs = 800;
  TEST_ASSERT_EQUAL((int)Act::Press, (int)actionFor(c, 0).kind);
}

// ── renders ──────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_render_all_scenes_to_png() {
  gShots.clear();
  mkdir(SCREENS_DIR, 0755);  // exists already after the first run
  {  // starting: the Clicker's own live name suffix, wiped in (no fixed wordmark)
    Model m(0);
    Local l; l.selfName = "3B9D-T"; m.setLocal(l, 0);
    for (uint32_t t : {0u, 350u, 700u, 1100u}) {
      char n[48]; snprintf(n, sizeof n, "01_starting_t%04u", t);
      shot(n, "Starting: own Bluetooth name wiped in (" + std::to_string(t) + " ms)", m.frame(t), t);
    }
    Model none(0);
    shot("01_starting_no_name", "Starting before the Bluetooth name is known: wipe and tap mark only", none.frame(1100), 1100);
  }
  {  // not set up
    Model m(0);
    m.setLocal(Local{}, 2000);
    shot("02_not_set_up_pair_beat_on", "Not set up: Bluetooth pulsing + PAIR (ring on)", m.frame(T0), T0);
    shot("02_not_set_up_pair_beat_off", "Not set up: Bluetooth pulsing + PAIR (ring off)", m.frame(T0 + 700), T0 + 700);
    Local l; l.ble = true;
    m.setLocal(l, T0 + 1000);
    TEST_ASSERT_EQUAL_STRING("SETUP", m.frame(T0 + 1000).cur.text.c_str());
    shot("03_not_set_up_phone_connected", "Not set up, a phone is connected over Bluetooth: SETUP", m.frame(T0 + 2000), T0 + 2000);
  }
  {  // connecting
    Model m(0);
    Local l; l.provisioned = true; l.wifi = Wifi::Connecting;
    m.setLocal(l, 2000);
    const uint32_t s = m.frame(2000).cur.since;
    for (int k = 0; k < 4; k++) {
      char n[48]; snprintf(n, sizeof n, "04_connecting_wifi_arcs%d", k);
      const uint32_t t = s + Model::kSlideMs + 400 * (4 + k) - Model::kSlideMs % 400;
      shot(n, "Connecting: Wi-Fi glyph, " + std::to_string(k) + " arcs filled", m.frame(t), t);
    }
    l.wifi = Wifi::Up; l.server = Server::Connecting;
    m.setLocal(l, 5000);
    m.frame(5000);
    shot("05_connecting_server", "Connecting: cloud glyph with filling dots", m.frame(5000 + 1100), 5000 + 1100);
  }
  {  // attaching: a phone is selected but nothing is connected (never a name: no live peer)
    Model m(0);
    m.setLocal(online(false), 2000);
    m.setHub(hub("iQOO", UiRun::Idle), 2000);  // the hub names a phone that is not connected: not drawn
    TEST_ASSERT_EQUAL_STRING("", m.frame(T0).cur.text.c_str());
    shot("06_attaching_dots", "Waiting for the selected phone to connect: phone glyph, link dots travelling, Bluetooth "
         "blinking (no name: nothing is connected)", m.frame(T0 + 600), T0 + 600);
    shot("06_attaching_blink_off", "Waiting for the selected phone: Bluetooth blink off", m.frame(T0 + 1700), T0 + 1700);
    Local l = online(false); l.phoneSelected = false;
    Model w(0);
    w.setLocal(l, 2000);
    shot("07_waiting_to_be_attached", "Online, no phone selected, nothing connected: PAIR", w.frame(T0), T0);
  }
  {  // ready
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Idle), 2000);
    TEST_ASSERT_EQUAL_STRING("iQOO", m.frame(T0).cur.text.c_str());
    shot("08_ready_live_name", "Ready: the connected phone's name (its phone id matches the hub's ui) + status dots "
         "(Wi-Fi, server, Bluetooth)", m.frame(T0), T0);
    Model m2(0);
    m2.setLocal(online(true, "ph_other"), 2000);
    m2.setHub(hub("iQOO", UiRun::Idle), 2000);
    TEST_ASSERT_EQUAL_STRING("", m2.frame(T0).cur.text.c_str());
    shot("08_ready_no_name", "Ready, connected phone is not the one the hub named (or no phone id came): phone glyph "
         "— Bluetooth + status dots, no name", m2.frame(T0), T0);
    Model m3(0);
    m3.setLocal(online(true), 2000);
    m3.setHub(hub("Pixel 8 Pro", UiRun::Idle), 2000);
    const uint32_t s = m3.frame(2000).cur.since;
    shot("08_ready_long_name_start", "Ready, long live name: marquee at rest", m3.frame(s + 500), s + 500);
    shot("08_ready_long_name_scrolling", "Ready, long live name: marquee scrolling", m3.frame(s + 2600), s + 2600);
    shot("08_ready_long_name_wrap", "Ready, long live name: marquee wrapping round", m3.frame(s + 5300), s + 5300);
  }
  {  // working: tap echo
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Working, 4), 2000);
    m.frame(2000);
    Command tap; tap.op = Op::Tap; tap.x = 0.7f; tap.y = 0.3f; tap.holdMs = 60;
    m.action(actionFor(tap, T0), T0);
    shot("09_working_tap_t0000", "AI working: tap echo, finger down at the tap spot; step 4", m.frame(T0 + 20), T0 + 20);
    shot("09_working_tap_t0250", "AI working: tap ripple growing", m.frame(T0 + 250), T0 + 250);
    shot("09_working_tap_t0500", "AI working: tap ripple, second ring", m.frame(T0 + 500), T0 + 500);
    Command sw; sw.op = Op::Swipe; sw.x = 0.5f; sw.y = 0.85f; sw.x2 = 0.5f; sw.y2 = 0.15f; sw.durationMs = 300;
    m.setHub(hub("iQOO", UiRun::Working, 5), T0 + 2000);
    m.action(actionFor(sw, T0 + 2000), T0 + 2000);
    shot("09_working_swipe_mid", "AI working: swipe up, streak half way; step 5", m.frame(T0 + 2150), T0 + 2150);
    shot("09_working_swipe_end", "AI working: swipe up, finished streak", m.frame(T0 + 2320), T0 + 2320);
    Command ty; ty.op = Op::Type; ty.text = "Hello Mum"; ty.charDelayMs = 25;
    m.setHub(hub("iQOO", UiRun::Working, 6), T0 + 4000);
    m.action(actionFor(ty, T0 + 4000), T0 + 4000);
    shot("09_working_typing_mid", "AI working: typing, caret filling the bar; step 6", m.frame(T0 + 4120), T0 + 4120);
    shot("09_working_typing_end", "AI working: typing done", m.frame(T0 + 4280), T0 + 4280);
    Command lp; lp.op = Op::LongPress; lp.x = 0.2f; lp.y = 0.7f; lp.holdMs = 800;
    m.setHub(hub("iQOO", UiRun::Working, 12), T0 + 6000);
    m.action(actionFor(lp, T0 + 6000), T0 + 6000);
    shot("09_working_long_press", "AI working: long press (finger held); step 12", m.frame(T0 + 6400), T0 + 6400);
    Model n(0);
    n.setLocal(online(true), 2000);
    n.setHub(hub("iQOO", UiRun::Working), 2000);
    shot("09_working_no_step", "AI working, no step yet: spinner", n.frame(T0), T0);
  }
  {  // done / failed stamps
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Working, 7), 2000);
    m.frame(2000);
    m.setHub(hub("iQOO", UiRun::Done), T0);
    m.frame(T0);
    for (uint32_t t : {0u, 60u, 150u, 300u, 1000u}) {
      char n[48]; snprintf(n, sizeof n, "10_done_t%04u", t);
      Frame f = m.frame(T0 + t);
      f.slide = 1;  // the stamp itself, without the slide in
      shot(n, "Done: check stamp" + std::string(f.invert ? " (inverse flash)" : "") + " at " + std::to_string(t) + " ms", f, T0 + t);
    }
    m.setHub(hub("iQOO", UiRun::Working, 1), T0 + 6000);
    m.frame(T0 + 6000);
    m.setHub(hub("iQOO", UiRun::Failed), T0 + 8000);
    m.frame(T0 + 8000);
    for (uint32_t t : {0u, 150u, 1000u}) {
      char n[48]; snprintf(n, sizeof n, "11_failed_t%04u", t);
      Frame f = m.frame(T0 + 8000 + t);
      f.slide = 1;
      shot(n, "Failed: cross stamp" + std::string(f.invert ? " (inverse flash)" : "") + " at " + std::to_string(t) + " ms", f, T0 + 8000 + t);
    }
  }
  {  // switching: the hub serves another phone; it is not connected yet, so arrow + phone glyph
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Idle), 2000);
    m.frame(2000);
    m.setHub(hub("iPhone", UiRun::Idle, -1, "ph_2"), T0);
    m.frame(T0);
    for (uint32_t t : {Model::kSlideMs, 120u + Model::kSlideMs, 400u + Model::kSlideMs}) {
      char n[48]; snprintf(n, sizeof n, "12_switching_t%04u", t - Model::kSlideMs);
      Frame f = m.frame(T0 + t);
      TEST_ASSERT_EQUAL_STRING("", f.cur.text.c_str());
      f.cur.since = T0 + Model::kSlideMs;
      shot(n, "Switching to a phone that is not connected yet: arrow + phone glyph sliding in, no name (" +
           std::to_string(t - Model::kSlideMs) + " ms)", f, T0 + t);
    }
    Model k(0);  // the phone switched to is already the live peer: its name
    k.setLocal(online(true, "ph_2"), 2000);
    k.setHub(hub("iQOO", UiRun::Idle), 2000);
    k.frame(2000);
    k.setHub(hub("iPhone", UiRun::Idle, -1, "ph_2"), T0);
    k.frame(T0);
    Frame f = k.frame(T0 + 400 + Model::kSlideMs);
    TEST_ASSERT_EQUAL_STRING("iPhone", f.cur.text.c_str());
    f.cur.since = T0 + Model::kSlideMs;
    shot("12_switching_live_name", "Switching to the phone that is the live peer: arrow + its name", f, T0 + 400 + Model::kSlideMs);
  }
  {  // updating
    Model m(0);
    Local l = online(true);
    for (int pct : {0, 42, 100}) {
      l.otaPct = (int8_t)pct;
      m.setLocal(l, T0 + pct);
      m.frame(T0 + pct);
      char n[48]; snprintf(n, sizeof n, "13_updating_%03d", pct);
      Frame f = m.frame(T0 + 1000 + pct);
      f.slide = 1;
      shot(n, "Updating: progress bar " + std::to_string(pct) + " %", f, T0 + 1000 + pct);
    }
  }
  {  // errors
    Model m(0);
    Local l = online(true);
    l.wifi = Wifi::Failed;
    m.setLocal(l, 2000);
    shot("14_error_wifi", "Error: Wi-Fi failed (wrong password / no network)", m.frame(T0), T0);
    l = online(true); l.server = Server::Failed;
    Model m2(0);
    m2.setLocal(l, 2000);
    shot("14_error_server", "Error: server unreachable or the Clicker's key was refused", m2.frame(T0), T0);
    Model m3(0);
    m3.setLocal(online(true), 2000);
    m3.otaFailed(T0 - 2000);
    shot("14_error_update", "Error: update failed (the running firmware stays)", m3.frame(T0), T0);
  }
  {  // status card, pairing mode, reset hold
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Idle), 2000);
    m.frame(2000);
    m.button(ButtonEvent::Double, T0);
    m.frame(T0);
    shot("15_status_all_ok", "B double click: status card, live phone name + Wi-Fi / server / Bluetooth all OK", m.frame(T0 + 500), T0 + 500);
    Model m2(0);
    Local l = online(false); l.server = Server::Connecting;
    m2.setLocal(l, 2000);
    m2.setHub(hub("iPhone", UiRun::Idle), 2000);
    m2.button(ButtonEvent::Double, T0);
    m2.frame(T0);
    TEST_ASSERT_EQUAL_STRING("", m2.frame(T0 + 500).cur.text.c_str());
    shot("15_status_no_phone_server_and_bluetooth_down", "Status card, nothing connected: no name; Wi-Fi OK, server "
         "and Bluetooth down", m2.frame(T0 + 500), T0 + 500);
    Model m3(0);
    m3.setLocal(online(true), 2000);
    Local a = online(true); a.pairing = true; a.pairUntil = T0 + Model::kPairMs;
    m3.setLocal(a, T0);
    m3.frame(T0);
    TEST_ASSERT_EQUAL_STRING("3B9D-T", m3.frame(T0 + 500).cur.text.c_str());
    shot("16_pairing_start", "B single click: pairing mode, PAIR + the Clicker's own live Bluetooth name suffix "
         "(here 3B9D-T) + a full countdown bar (120 s)", m3.frame(T0 + 500), T0 + 500);
    shot("16_pairing_half", "Pairing mode, 60 s left (ring of the Bluetooth disc off on this beat)",
         m3.frame(T0 + Model::kPairMs / 2 + 700), T0 + Model::kPairMs / 2 + 700);
    shot("16_pairing_ending", "Pairing mode, about 10 s left", m3.frame(T0 + Model::kPairMs - 10000), T0 + Model::kPairMs - 10000);
    Model m4(0);
    m4.setLocal(online(true), 2000);
    m4.frame(2000);
    m4.holding(6000, T0 + 3000);
    m4.frame(T0 + 3000);
    shot("17_reset_hold_6s", "B held 6 s: RESET countdown (forget Wi-Fi and server at 10 s)", m4.frame(T0 + 3500), T0 + 3500);
    m4.holding(9000, T0 + 6000);
    shot("17_reset_hold_9s", "B held 9 s: RESET nearly due", m4.frame(T0 + 6000), T0 + 6000);
  }
  {  // transition, burn-in
    Model m(0);
    m.setLocal(online(true), 2000);
    m.setHub(hub("iQOO", UiRun::Idle), 2000);
    m.frame(2000);
    m.setHub(hub("iQOO", UiRun::Working, 1), T0);
    m.frame(T0);
    shot("18_transition_slide_mid", "Transition: the next scene slides in from the right", m.frame(T0 + 100), T0 + 100);
    Model d(0);
    d.setLocal(online(true), 2000);
    d.setHub(hub("iQOO", UiRun::Idle), 2000);
    d.frame(2000);
    Frame f = d.frame(2000 + Model::kDimMs + 1000);
    shot("19_burn_in_dimmed_shifted", "Burn-in care: dimmed after 60 s idle, content shifted 1 px", f, 2000 + Model::kDimMs + 1000);
    f = d.frame(2000 + Model::kSleepMs + 1000);
    shot("19_burn_in_sleep", "Burn-in care: screen off after 5 min idle (wakes on any event)", f, 2000 + Model::kSleepMs + 1000);
  }

  // index.md for the review
  FILE* idx = fopen((std::string(SCREENS_DIR) + "/index.md").c_str(), "w");
  TEST_ASSERT_NOT_NULL(idx);
  fprintf(idx, "# Clicker screen renders (fw 0.3.2)\n\n");
  fprintf(idx, "Generated by `pio test -e native` (`firmware/test/test_native/test_screens.cpp`): every scene and key animation\n"
               "frame of the 72×40 OLED, rendered with U8g2's full-buffer path (same controller setup as the board) and\n"
               "upscaled ×6. Do not edit by hand; rerun the tests.\n\n"
               "Nothing on the screen is hardcoded (LEDGER F-48): a phone name appears only while that phone is the\n"
               "connected Bluetooth peer (its bond's phone id equals the hub's `ui.phoneId`); otherwise the scene is\n"
               "drawn glyph-only. Names in these renders are test data standing in for what the hub sends.\n\n");
  fprintf(idx, "| Screen | What it shows |\n|---|---|\n");
  for (const Shot& s : gShots) fprintf(idx, "| ![%s](%s) | %s |\n", s.file.c_str(), s.file.c_str(), s.what.c_str());
  fclose(idx);
  TEST_ASSERT_TRUE(gShots.size() >= 40);
}

void run_screen_tests() {
  RUN_TEST(test_scene_priorities);
  RUN_TEST(test_scene_errors_status_reset_attach);
  RUN_TEST(test_scene_pairing_mode);
  RUN_TEST(test_overlays_never_replay_after_millis_wrap);
  RUN_TEST(test_live_name_rule);
  RUN_TEST(test_burn_in_timers);
  RUN_TEST(test_marquee);
  RUN_TEST(test_action_durations);
  RUN_TEST(test_render_all_scenes_to_png);
}

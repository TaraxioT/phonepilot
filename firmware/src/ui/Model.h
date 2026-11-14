// The Clicker's screen as a pure state machine (fw 0.3.0): what the Clicker knows locally (Wi-Fi, server, Bluetooth,
// taps, button) plus what the hub pushes with `ui` → one scene at a time, transitions, burn-in care. Host-testable;
// Display.cpp feeds it on the board and Render.cpp draws its frames (also into PNGs in the native test).
#pragma once
#include <cstdint>
#include <deque>
#include <string>
#include "proto/Command.h"
#include "ui/Button.h"

namespace ui {

enum class Wifi : uint8_t { Unset, Connecting, Up, Failed };
enum class Server : uint8_t { Unset, Connecting, Online, Failed };

/** What the Clicker derives itself. */
struct Local {
  bool provisioned = false;  // server settings saved
  Wifi wifi = Wifi::Unset;
  Server server = Server::Unset;
  bool ble = false;            // HID link encrypted
  bool phoneSelected = false;  // select_phone picked a phone
  bool attachMode = false;     // B long press: advertising for a new phone
  int8_t otaPct = -1;          // 0..100 while updating
  bool operator==(const Local& o) const {
    return provisioned == o.provisioned && wifi == o.wifi && server == o.server && ble == o.ble &&
           phoneSelected == o.phoneSelected && attachMode == o.attachMode && otaPct == o.otaPct;
  }
  bool operator!=(const Local& o) const { return !(*this == o); }
};

/** One HID command, for the tap echo (normalized coordinates, like the contract). */
enum class Act : uint8_t { Tap, Press, Swipe, Type, Key };
struct Action {
  Act kind = Act::Tap;
  float x = 0, y = 0, x2 = 0, y2 = 0;
  uint32_t at = 0, durMs = 0;
  uint32_t stepMs = 0;  // Type: time per character
};
/** Action for a DeviceCommand that is starting (durations as the executor will run them). */
Action actionFor(const Command& c, uint32_t nowMs);

enum class Scene : uint8_t {
  Off,         // screen asleep
  Starting,    // logo wipe
  NotSetUp,    // no server yet: Bluetooth glyph pulsing + "PAIR" (or "SETUP" while a phone is connected)
  Pair,        // waiting to be attached / attach mode: Bluetooth glyph + "PAIR"
  WifiConn,    // Wi-Fi glyph with filling arcs
  ServerConn,  // cloud glyph with filling dots
  Attaching,   // phone glyph + the phone's name
  Ready,       // the phone's name + status dots
  Working,     // tap echo + step count
  Done,        // ✓ stamp
  Failed,      // ✗ stamp
  Switching,   // "→ name" slide
  Updating,    // progress bar
  Error,       // glyph + one short word
  Status,      // B short press: phone + Wi-Fi / server / Bluetooth
  Reset,       // B held past 5 s: "RESET" countdown (forget at 10 s)
};
const char* sceneName(Scene s);

enum class ErrKind : uint8_t { None, Wifi, Server, Update };

struct View {
  Scene scene = Scene::Off;
  uint32_t since = 0;  // when this scene started (its own animation clock)
  std::string text;    // phone name / word
  int value = -1;      // step, percent, seconds left
  ErrKind err = ErrKind::None;
  // Status card
  bool wifiOk = false, serverOk = false, bleOk = false;
  bool sameAs(const View& o) const { return scene == o.scene && text == o.text && err == o.err; }
};

enum class Burn : uint8_t { Normal, Dim, Sleep };

struct Frame {
  View cur, prev;
  View awake;            // what the screen would show if it were not asleep (the LED follows this)
  float slide = 1;       // 0..1 transition progress from prev to cur (1 = done)
  bool invert = false;   // inverse-video flash (done / failed)
  Burn burn = Burn::Normal;
  int8_t dx = 0, dy = 0;  // burn-in shift
  std::deque<Action> actions;
  bool animating = false;  // true when the next frame differs without new input
};

class Model {
 public:
  static constexpr uint32_t kStartMs = 1500, kSlideMs = 220, kStampMs = 4000, kSwitchMs = 1600, kStatusMs = 5000,
                            kErrorHoldMs = 10000, kDimMs = 60000, kSleepMs = 300000, kShiftMs = 60000,
                            kResetShowMs = 5000, kEchoMs = 1200;

  explicit Model(uint32_t bootMs = 0) : boot_(bootMs), lastActivity_(bootMs) {}

  void setLocal(const Local& l, uint32_t now);
  /** `ui` from the hub. */
  void setHub(const Command& ui, uint32_t now);
  void action(const Action& a, uint32_t now);
  /** Button events and the current hold time (for the reset countdown). */
  void button(ButtonEvent e, uint32_t now);
  void holding(uint32_t heldMs, uint32_t now);
  void otaFailed(uint32_t now);
  /** Any event that should wake the screen. */
  void wake(uint32_t now) { lastActivity_ = now; }

  Frame frame(uint32_t now);

  const Local& local() const { return local_; }
  const std::string& phone() const { return phone_; }
  UiRun run() const { return run_; }
  /** ms since the done/failed edge, or UINT32_MAX when none. */
  uint32_t stampAge(uint32_t now) const { return stampAt_ ? now - stampAt_ : UINT32_MAX; }

 private:
  View pick(uint32_t now) const;
  bool keepsAwake(Scene s) const;

  uint32_t boot_;
  Local local_;
  std::string phone_, task_;
  UiRun run_ = UiRun::Idle;
  int step_ = -1;
  uint32_t stampAt_ = 0;   // done/failed edge (0 = none)
  UiRun stampRun_ = UiRun::Idle;
  uint32_t switchAt_ = 0;  // phone name changed
  uint32_t statusAt_ = 0;  // B short press
  uint32_t holdMs_ = 0;
  uint32_t otaFailAt_ = 0;
  uint32_t lastActivity_;
  std::deque<Action> actions_;
  View cur_, prev_;
  uint32_t changedAt_ = 0;
  bool first_ = true;
};

}  // namespace ui

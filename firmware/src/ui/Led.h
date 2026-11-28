// The LED language (fw 0.3.0), host-testable as timelines: a base pattern per state plus short overlays.
//   slow breathing blue: waiting to be attached · fast breathing blue: pairing mode (B click) · amber pulse: connecting
//   / updating · dim green: ready · green breathing: a task is running · cyan flash: each tap, and each keystroke while
//   typing · purple sweep: switching phone · green double-blink: task done
//   red double-blink: task failed · red blinks, then a pause: error (1 = Wi-Fi, 2 = server, 3 = update; solid = reset hold)
// Colours are saturated LED tones of the app palette (action blue, gold, ok green, live cyan, danger red; purple for
// the switch): the palette's own pastel values wash out toward white on a WS2812 at this low drive (owner, F-53). Brightness is capped at kCap/255 per channel so the LED never glares. On a Clicker without a screen the LED
// is the only indicator, so every state the screen tells apart has its own base pattern (F-53).
#pragma once
#include <cstdint>
#include "ui/Model.h"

namespace ui {

struct Rgb {
  uint8_t r = 0, g = 0, b = 0;
  bool operator==(const Rgb& o) const { return r == o.r && g == o.g && b == o.b; }
  bool operator!=(const Rgb& o) const { return !(*this == o); }
};

namespace color {
constexpr Rgb kBlue{0x00, 0x18, 0xFF};    // action
constexpr Rgb kAmber{0xFF, 0x70, 0x00};   // gold
constexpr Rgb kGreen{0x10, 0xFF, 0x20};   // ok
constexpr Rgb kCyan{0x00, 0xD0, 0xFF};    // live
constexpr Rgb kPurple{0xA0, 0x00, 0xFF};  // switching
constexpr Rgb kRed{0xFF, 0x08, 0x08};     // danger
}  // namespace color

enum class LedBase : uint8_t { Off, Waiting, Pairing, Connecting, Ready, Working, Switching, Error };

class LedLogic {
 public:
  static constexpr uint8_t kCap = 40;  // max channel value
  static constexpr uint32_t kBreathMs = 3000, kPairBreathMs = 1000, kWorkBreathMs = 2000, kPulseMs = 1000, kSweepMs = 600, kFlashMs = 80, kBlinkMs = 120,
                            kErrOnMs = 200, kErrOffMs = 200, kErrPauseMs = 1200;
  static constexpr float kReadyLevel = 0.35f, kWorkLow = 0.15f, kWorkHigh = 0.8f;

  /** Base pattern; `blinks` for Error (0 = solid). Restarting the same base keeps its phase. */
  void setBase(LedBase b, uint8_t blinks, uint32_t now);
  void tap(uint32_t now) { tapAt_ = now ? now : 1; }
  /** Typing: one cyan flash per character, every `stepMs` for `durMs`. */
  void typing(uint32_t now, uint32_t durMs, uint32_t stepMs) { typeAt_ = now ? now : 1; typeMs_ = durMs; typeStep_ = stepMs; }
  void done(bool ok, uint32_t now) { doneAt_ = now ? now : 1; doneOk_ = ok; }

  /** The colour now. Zeroes the tap, typing and done stamps once they have run out, so a millis() wrap (~49.7 days)
   *  never replays them. */
  Rgb at(uint32_t now);
  LedBase base() const { return base_; }

 private:
  LedBase base_ = LedBase::Off;
  uint8_t blinks_ = 0;
  uint32_t baseAt_ = 0, tapAt_ = 0, doneAt_ = 0;
  uint32_t typeAt_ = 0, typeMs_ = 0, typeStep_ = 0;
  bool doneOk_ = true;
};

/** Scales a colour by level (0..1) and the brightness cap. */
Rgb scaled(Rgb c, float level);
/** The base pattern for what the screen shows (the LED keeps going while the screen sleeps). */
LedBase ledBaseFor(Scene s);
uint8_t errorBlinks(ErrKind e);

}  // namespace ui

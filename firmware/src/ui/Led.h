// The LED language (fw 0.3.0), host-testable as timelines: a base pattern per state plus short overlays.
//   slow breathing blue: waiting to be attached, pairing mode · amber pulse: connecting / updating · dim green: ready
//   cyan flash: each tap, and each keystroke while typing · purple sweep: switching phone · green double-blink: task done
//   red double-blink: task failed · red blinks, then a pause: error (1 = Wi-Fi, 2 = server, 3 = update; solid = reset hold)
// Colours follow the app palette (design tokens: action blue, gold, ok green, live cyan, danger red; purple for the
// switch). Brightness is capped at kCap/255 per channel so the LED never glares.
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
constexpr Rgb kBlue{0x25, 0x63, 0xEB};    // action
constexpr Rgb kAmber{0xF2, 0xB6, 0x32};   // gold
constexpr Rgb kGreen{0x2B, 0xD5, 0x76};   // ok
constexpr Rgb kCyan{0x22, 0xD3, 0xEE};    // live
constexpr Rgb kPurple{0xA8, 0x55, 0xF7};  // switching
constexpr Rgb kRed{0xFF, 0x5A, 0x5F};     // danger
}  // namespace color

enum class LedBase : uint8_t { Off, Waiting, Connecting, Ready, Switching, Error };

class LedLogic {
 public:
  static constexpr uint8_t kCap = 40;  // max channel value
  static constexpr uint32_t kBreathMs = 3000, kPulseMs = 1000, kSweepMs = 600, kFlashMs = 80, kBlinkMs = 120,
                            kErrOnMs = 200, kErrOffMs = 200, kErrPauseMs = 1200;
  static constexpr float kReadyLevel = 0.35f;

  /** Base pattern; `blinks` for Error (0 = solid). Restarting the same base keeps its phase. */
  void setBase(LedBase b, uint8_t blinks, uint32_t now);
  void tap(uint32_t now) { tapAt_ = now ? now : 1; }
  /** Typing: one cyan flash per character, every `stepMs` for `durMs`. */
  void typing(uint32_t now, uint32_t durMs, uint32_t stepMs) { typeAt_ = now ? now : 1; typeMs_ = durMs; typeStep_ = stepMs; }
  void done(bool ok, uint32_t now) { doneAt_ = now ? now : 1; doneOk_ = ok; }

  Rgb at(uint32_t now) const;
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

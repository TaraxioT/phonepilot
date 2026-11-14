// The B button (GPIO0, BOOT) at runtime, host-testable (fw 0.3.2, LEDGER F-49): debounce, then
//   single click  → toggles pairing mode (120 s),
//   double click  → the status card,
//   held 10 s     → forget Wi-Fi and server (the RESET countdown shows from 5 s).
// A click is a debounced press released within kClickMaxMs. A single click is only reported once kDoubleGapMs have
// passed after its release with no second press, so the first click of a double never toggles pairing. A press held
// longer than kClickMaxMs is a hold: releasing it reports nothing (unless it reached 10 s), so the start of a hold is
// never taken for a click. There is no 3 s attach hold any more (pairing mode replaced it).
// GPIO0 is only a strapping pin at reset; reading it with the pull-up at runtime cannot enter download mode, and the
// pin is never driven. A press already held when begin() runs (held through reset) is ignored until it is released.
#pragma once
#include <cstdint>

namespace ui {

enum class ButtonEvent : uint8_t { None, Single, Double, Forget };

class ButtonLogic {
 public:
  static constexpr uint32_t kDebounceMs = 30;
  static constexpr uint32_t kClickMaxMs = 600;   // a longer press is a hold, never a click
  static constexpr uint32_t kDoubleGapMs = 350;  // the second click must start within this after the first release
  static constexpr uint32_t kForgetMs = 10000;

  /** `pressed` is the raw level read now (true = held). Call at least every ~10 ms. */
  ButtonEvent update(bool pressed, uint32_t nowMs);
  /** Debounced state. */
  bool held() const { return stable_ && armed_; }
  /** How long the debounced press has lasted (0 when not held). */
  uint32_t heldMs(uint32_t nowMs) const { return held() ? nowMs - since_ : 0; }
  /** A click is waiting to see whether a second one follows. */
  bool clickPending() const { return clicks_ > 0; }

 private:
  bool started_ = false;
  bool raw_ = false, stable_ = false;
  bool armed_ = true;  // false while a press that began before begin() is still held
  bool forgetSent_ = false;
  uint8_t clicks_ = 0;
  uint32_t rawSince_ = 0, since_ = 0, releasedAt_ = 0;
};

}  // namespace ui

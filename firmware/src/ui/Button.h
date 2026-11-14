// The B button (GPIO0, BOOT) at runtime, host-testable: debounce, short press, long press (3 s = attach mode) and a
// very long hold (10 s = forget Wi-Fi and server, what BOOT-held-5 s did before fw 0.3.0; F-38).
// GPIO0 is only a strapping pin at reset; reading it with the pull-up at runtime cannot enter download mode, and the
// pin is never driven. A press already held when begin() runs (held through reset) is ignored until it is released.
#pragma once
#include <cstdint>

namespace ui {

enum class ButtonEvent : uint8_t { None, Short, Long, Forget };

class ButtonLogic {
 public:
  static constexpr uint32_t kDebounceMs = 30;
  static constexpr uint32_t kLongMs = 3000;
  static constexpr uint32_t kForgetMs = 10000;

  /** `pressed` is the raw level read now (true = held). Call at least every ~10 ms. */
  ButtonEvent update(bool pressed, uint32_t nowMs);
  /** Debounced state. */
  bool held() const { return stable_ && armed_; }
  /** How long the debounced press has lasted (0 when not held). */
  uint32_t heldMs(uint32_t nowMs) const { return held() ? nowMs - since_ : 0; }

 private:
  bool started_ = false;
  bool raw_ = false, stable_ = false;
  bool armed_ = true;  // false while a press that began before begin() is still held
  bool longSent_ = false, forgetSent_ = false;
  uint32_t rawSince_ = 0, since_ = 0;
};

}  // namespace ui

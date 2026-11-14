#include "ui/Button.h"

namespace ui {

ButtonEvent ButtonLogic::update(bool pressed, uint32_t now) {
  if (!started_) {
    started_ = true;
    raw_ = stable_ = pressed;
    rawSince_ = since_ = now;
    armed_ = !pressed;  // held through reset: wait for a release first
    return ButtonEvent::None;
  }
  if (pressed != raw_) {
    raw_ = pressed;
    rawSince_ = now;
  }
  if (raw_ != stable_ && now - rawSince_ >= kDebounceMs) {
    stable_ = raw_;
    since_ = rawSince_;
    if (stable_) {
      longSent_ = forgetSent_ = false;
      return ButtonEvent::None;
    }
    // Released.
    const bool wasArmed = armed_;
    armed_ = true;
    if (wasArmed && !longSent_) return ButtonEvent::Short;
    return ButtonEvent::None;
  }
  if (stable_ && armed_) {
    const uint32_t held = now - since_;
    if (!longSent_ && held >= kLongMs) { longSent_ = true; return ButtonEvent::Long; }
    if (!forgetSent_ && held >= kForgetMs) { forgetSent_ = true; return ButtonEvent::Forget; }
  }
  return ButtonEvent::None;
}

}  // namespace ui

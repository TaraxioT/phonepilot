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
    const uint32_t lasted = rawSince_ - since_;  // the debounced state that is ending, edge to edge
    stable_ = raw_;
    since_ = rawSince_;
    if (stable_) {
      forgetSent_ = false;
      return ButtonEvent::None;
    }
    // Released.
    const bool wasArmed = armed_;
    armed_ = true;
    if (!wasArmed || forgetSent_ || lasted > kClickMaxMs) {  // held through reset, a forget, or a hold: nothing
      clicks_ = 0;
      return ButtonEvent::None;
    }
    if (++clicks_ >= 2) {
      clicks_ = 0;
      return ButtonEvent::Double;
    }
    releasedAt_ = since_;
    return ButtonEvent::None;
  }
  // One click and no second press (not even one still debouncing) within the gap: a single click.
  if (clicks_ == 1 && !stable_ && !raw_ && now - releasedAt_ >= kDoubleGapMs) {
    clicks_ = 0;
    return ButtonEvent::Single;
  }
  if (stable_ && armed_ && !forgetSent_ && now - since_ >= kForgetMs) {
    forgetSent_ = true;
    clicks_ = 0;
    return ButtonEvent::Forget;
  }
  return ButtonEvent::None;
}

}  // namespace ui

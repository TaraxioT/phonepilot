#include "ui/Led.h"
#include <algorithm>
#include <cmath>

namespace ui {

Rgb scaled(Rgb c, float level) {
  if (level < 0) level = 0;
  if (level > 1) level = 1;
  const float k = level * (float)LedLogic::kCap / 255.f;
  auto ch = [&](uint8_t v) { return (uint8_t)std::lround((float)v * k); };
  return Rgb{ch(c.r), ch(c.g), ch(c.b)};
}

LedBase ledBaseFor(Scene s) {
  switch (s) {
    case Scene::NotSetUp: case Scene::Pair: case Scene::Attaching: return LedBase::Waiting;
    case Scene::Pairing: return LedBase::Pairing;
    case Scene::WifiConn: case Scene::ServerConn: case Scene::Updating: return LedBase::Connecting;
    case Scene::Ready: case Scene::Status: case Scene::Done: case Scene::Failed: return LedBase::Ready;
    case Scene::Working: return LedBase::Working;
    case Scene::Switching: return LedBase::Switching;
    case Scene::Error: case Scene::Reset: return LedBase::Error;
    case Scene::Starting: case Scene::Off: return LedBase::Off;
  }
  return LedBase::Off;
}

uint8_t errorBlinks(ErrKind e) {
  switch (e) {
    case ErrKind::Wifi: return 1;
    case ErrKind::Server: return 2;
    case ErrKind::Update: return 3;
    default: return 0;
  }
}

void LedLogic::setBase(LedBase b, uint8_t blinks, uint32_t now) {
  if (b == base_ && blinks == blinks_) return;
  base_ = b;
  blinks_ = blinks;
  baseAt_ = now;
}

Rgb LedLogic::at(uint32_t now) {
  // Signed age: a stamp a few ms ahead of `now` (set from another task) is not expired.
  auto over = [&](uint32_t& at, uint32_t ms) { if (at && (int32_t)(now - at) >= (int32_t)ms) at = 0; };
  over(doneAt_, 4 * kBlinkMs);
  over(tapAt_, kFlashMs);
  over(typeAt_, typeMs_);
  // Overlays first: the done/failed double blink, then the per-tap flash.
  if (doneAt_) {
    const uint32_t t = now - doneAt_;
    if (t < 4 * kBlinkMs) return ((t / kBlinkMs) % 2 == 0) ? scaled(doneOk_ ? color::kGreen : color::kRed, 1) : Rgb{};
  }
  if (tapAt_ && now - tapAt_ < kFlashMs) return scaled(color::kCyan, 1);
  if (typeAt_ && typeStep_ && now - typeAt_ < typeMs_ && (now - typeAt_) % typeStep_ < std::min(kFlashMs, typeStep_ / 2))
    return scaled(color::kCyan, 1);
  const uint32_t t = now - baseAt_;
  constexpr float kPi = 3.14159265f;
  auto breath = [&](uint32_t periodMs) {  // 0 at the start of each period, 1 half way
    return 0.5f - 0.5f * std::cos(2 * kPi * (float)(t % periodMs) / (float)periodMs);
  };
  switch (base_) {
    case LedBase::Off: return Rgb{};
    case LedBase::Waiting: return scaled(color::kBlue, 0.08f + 0.92f * breath(kBreathMs));
    case LedBase::Pairing: return scaled(color::kBlue, 0.08f + 0.92f * breath(kPairBreathMs));
    case LedBase::Connecting: {
      const float ph = (float)(t % kPulseMs) / 400.f;  // a 400 ms fade each second
      return scaled(color::kAmber, ph < 1 ? 1 - ph : 0);
    }
    case LedBase::Ready: return scaled(color::kGreen, kReadyLevel);
    case LedBase::Working: return scaled(color::kGreen, kWorkLow + (kWorkHigh - kWorkLow) * breath(kWorkBreathMs));
    case LedBase::Switching: {
      const float ph = (float)(t % kSweepMs) / (float)kSweepMs;
      return scaled(color::kPurple, ph < 0.5f ? ph * 2 : (1 - ph) * 2);
    }
    case LedBase::Error: {
      if (blinks_ == 0) return scaled(color::kRed, 1);
      const uint32_t period = blinks_ * (kErrOnMs + kErrOffMs) + kErrPauseMs;
      const uint32_t p = t % period;
      if (p >= blinks_ * (kErrOnMs + kErrOffMs)) return Rgb{};
      return (p % (kErrOnMs + kErrOffMs)) < kErrOnMs ? scaled(color::kRed, 1) : Rgb{};
    }
  }
  return Rgb{};
}

}  // namespace ui

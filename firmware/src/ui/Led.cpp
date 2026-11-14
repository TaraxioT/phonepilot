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
    case Scene::NotSetUp: case Scene::Pair: case Scene::Pairing: case Scene::Attaching: return LedBase::Waiting;
    case Scene::WifiConn: case Scene::ServerConn: case Scene::Updating: return LedBase::Connecting;
    case Scene::Ready: case Scene::Working: case Scene::Status: case Scene::Done: case Scene::Failed: return LedBase::Ready;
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

Rgb LedLogic::at(uint32_t now) const {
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
  switch (base_) {
    case LedBase::Off: return Rgb{};
    case LedBase::Waiting: {
      const float ph = (float)(t % kBreathMs) / (float)kBreathMs;
      return scaled(color::kBlue, 0.08f + 0.92f * (0.5f - 0.5f * std::cos(2 * kPi * ph)));
    }
    case LedBase::Connecting: {
      const float ph = (float)(t % kPulseMs) / 400.f;  // a 400 ms fade each second
      return scaled(color::kAmber, ph < 1 ? 1 - ph : 0);
    }
    case LedBase::Ready: return scaled(color::kGreen, kReadyLevel);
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

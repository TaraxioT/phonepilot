// OTA rollback (F-24). An image installed by OTA boots in the "pending verify" state; it is kept only once it has
// reached the server (the first WebSocket open). No open within kDeadlineMs of boot: roll back to the previous image.
// Images flashed over USB are never pending, so the guard does nothing for them. Host-testable; the esp_ota calls
// live in main.cpp.
#pragma once
#include <cstdint>

namespace ota {

enum class RollbackStep : uint8_t { None, MarkValid, RollBack };

class RollbackGuard {
 public:
  static constexpr uint32_t kDeadlineMs = 5u * 60u * 1000u;

  /** `pending`: the running image is ESP_OTA_IMG_PENDING_VERIFY. */
  void begin(bool pending) { pending_ = pending; }
  bool pending() const { return pending_; }
  /** Call every loop pass with millis() since boot. Returns MarkValid or RollBack once, then None forever. */
  RollbackStep step(bool wsOpen, uint32_t nowMs) {
    if (!pending_) return RollbackStep::None;
    if (wsOpen) { pending_ = false; return RollbackStep::MarkValid; }
    if (nowMs >= kDeadlineMs) { pending_ = false; return RollbackStep::RollBack; }
    return RollbackStep::None;
  }

 private:
  bool pending_ = false;
};

}  // namespace ota

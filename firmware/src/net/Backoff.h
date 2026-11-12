// Reconnect backoff (1, 2, 4 … 30 s, ±20% jitter) and a receive watchdog for half-open sockets. Host-testable.
#pragma once
#include <cstdint>
#include <functional>

class Backoff {
 public:
  static constexpr uint32_t kBaseMs = 1000, kCapMs = 30000;
  /** `rand01` returns a uniform value in [0, 1). */
  explicit Backoff(std::function<double()> rand01) : rand_(std::move(rand01)) {}
  /** Delay before the next attempt; doubles each call up to the cap. */
  uint32_t next();
  /** Call after a successful open. */
  void reset() { attempt_ = 0; }
 private:
  std::function<double()> rand_;
  uint32_t attempt_ = 0;
};

/** Expires when nothing (not even "pong") arrived for `timeoutMs`. */
class LinkWatchdog {
 public:
  explicit LinkWatchdog(uint32_t timeoutMs) : timeout_(timeoutMs) {}
  void onRx(uint32_t nowMs) { last_ = nowMs; }
  // Signed difference: an rx stamped after `nowMs` (inside the same loop pass) counts as fresh, and millis() may wrap.
  bool expired(uint32_t nowMs) const { return (int32_t)(nowMs - last_) > (int32_t)timeout_; }
 private:
  uint32_t timeout_, last_ = 0;
};

#include "net/Backoff.h"
#include <cmath>

uint32_t Backoff::next() {
  uint32_t base = kBaseMs;
  for (uint32_t i = 0; i < attempt_ && base < kCapMs; i++) base *= 2;
  if (base > kCapMs) base = kCapMs;
  if (attempt_ < 16) attempt_++;
  const double jitter = 0.8 + 0.4 * rand_();  // [0.8, 1.2)
  return (uint32_t)std::lround(base * jitter);
}

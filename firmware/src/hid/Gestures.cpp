#include "hid/Gestures.h"
#include <algorithm>
#include <cmath>
#include <cstdlib>

namespace gestures {
uint16_t toLogical(float norm) {
  if (!(norm > 0)) return 0;  // also catches NaN
  if (norm >= 1) return kLogicalMax;
  return (uint16_t)std::lround(norm * kLogicalMax);
}

std::vector<Point> swipePath(float x1, float y1, float x2, float y2, uint8_t steps) {
  if (steps < 2) steps = 2;
  std::vector<Point> p;
  p.reserve(steps);
  for (int i = 0; i < steps; i++) {
    const float t = (float)i / (float)(steps - 1);
    p.push_back({x1 + (x2 - x1) * t, y1 + (y2 - y1) * t});
  }
  p.back() = {x2, y2};
  return p;
}

std::vector<RelStep> relPath(float fromX, float fromY, float toX, float toY, float cpuX, float cpuY) {
  const long DX = std::lround((toX - fromX) * cpuX), DY = std::lround((toY - fromY) * cpuY);
  const long n = std::max((std::labs(DX) + kRelMaxStep - 1) / kRelMaxStep, (std::labs(DY) + kRelMaxStep - 1) / kRelMaxStep);
  std::vector<RelStep> out;
  out.reserve(n);
  long px = 0, py = 0;
  for (long i = 1; i <= n; i++) {
    // Integer division rounds the cumulative target; each step differs by at most ceil(|D|/n) ≤ 20.
    const long cx = DX * i / n, cy = DY * i / n;
    out.push_back({(int8_t)(cx - px), (int8_t)(cy - py)});
    px = cx; py = cy;
  }
  return out;
}

std::vector<RelStep> homeTopLeft() { return std::vector<RelStep>(kHomeSteps, RelStep{-127, -127}); }
}  // namespace gestures

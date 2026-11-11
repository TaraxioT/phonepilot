// Coordinate conversion and pointer paths. Pure logic, host-testable.
#pragma once
#include <cstdint>
#include <vector>

namespace gestures {
constexpr uint16_t kLogicalMax = 32767;
constexpr int kRelMaxStep = 20;   // small steps keep iOS pointer acceleration out of the way
constexpr int kHomeSteps = 60;

struct Point { float x, y; };
struct RelStep { int8_t dx, dy; };

/** round(norm * 32767), clamped to 0..32767. */
uint16_t toLogical(float norm);
/** Linear path of `steps` points (≥ 2) including both endpoints. */
std::vector<Point> swipePath(float x1, float y1, float x2, float y2, uint8_t steps);
/** Relative moves from one normalized point to another; |dx|,|dy| ≤ 20, sums equal round(delta × countsPerUnit). */
std::vector<RelStep> relPath(float fromX, float fromY, float toX, float toY, float cpuX, float cpuY);
/** 60 × (-127,-127): pins the pointer in the top-left corner from anywhere. */
std::vector<RelStep> homeTopLeft();
}  // namespace gestures

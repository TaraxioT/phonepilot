// Draws a ui::Frame into a U8g2 full buffer (72×40, SSD1306/SSD1315). Pure drawing on the U8g2 C API, so the same
// code runs on the board (U8G2_SSD1306_72X40_ER_F_HW_I2C::getU8g2()) and in the native PNG test.
// Icon-first, one idea per screen: 16 px bold text (t0_16b, 8 px per character) in a single line that scrolls as a
// marquee when it is too long; big 2-px-stroke glyphs (Bluetooth, Wi-Fi, cloud, phone, ✓, ✗, →).
#pragma once
#include <cstdint>
#include <string>
#include "ui/Model.h"

struct u8g2_struct;
typedef struct u8g2_struct u8g2_t;

namespace ui {

/** Clears the buffer and draws the frame at time `now` (does not send it). */
void render(u8g2_t* u, const Frame& f, uint32_t now);

/** Pixel width of `text` in the scene font. */
int textWidth(u8g2_t* u, const std::string& text);
/** Marquee offset in px for a text `textW` wide in a box `boxW` wide, `t` ms into the scene (0 when it fits). */
int marqueeOffset(int textW, int boxW, uint32_t t);

}  // namespace ui

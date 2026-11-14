// The Clicker's screen and LED on the board (fw 0.3.0). Device only.
// A low-priority FreeRTOS task (core 0, priority 1) owns the I2C bus, the OLED and the LED: it detects the hardware,
// runs ui::Model, renders with U8g2 at 400 kHz and drives the WS2812. The main loop only posts small state updates
// under a mutex, so HID timing and the executor never wait on the screen. With no screen and no LED the task still
// runs (cheaply) so set_hw can bring them up later; everything else works unchanged.
#pragma once
#include <cstdint>
#include "hw/HwConfig.h"
#include "proto/Command.h"
#include "ui/Button.h"
#include "ui/Model.h"

namespace display {

/** Starts the task. Hardware is detected inside it (stored config first, then the I2C probe), not here. */
void begin();

// ── posted from the main loop (cheap, thread-safe) ──
void setLocal(const ui::Local& l);
void hub(const Command& ui);
void action(const Command& c);
void button(ui::ButtonEvent e);
void holding(uint32_t heldMs);
void otaFailed();

/** set_hw: validates, stores and re-detects in the task. nullptr = ok, else the reason (acked bad_command). */
const char* setHw(const hw::Patch& p);
/** The hardware in use (BridgeHello.hw). Before detection finishes: no screen, LED per the stored config. */
hw::Report report();

}  // namespace display

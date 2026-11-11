// What the executor needs from the HID transport. BleHid implements it on the device; tests use a fake.
#pragma once
#include <cstdint>

struct IHid {
  virtual ~IHid() = default;
  /** True when a phone is connected with an encrypted link (reports will be delivered). */
  virtual bool connected() = 0;
  /** One keyboard report: modifier mask + one key usage. key(0, 0) releases everything on the keyboard. */
  virtual void key(uint8_t usage, uint8_t mods) = 0;
  /** One consumer report; consumer(0) releases. */
  virtual void consumer(uint16_t usage) = 0;
  virtual void touch(bool down, uint16_t x, uint16_t y) = 0;
  virtual void absMouse(uint8_t buttons, uint16_t x, uint16_t y) = 0;
  virtual void relMouse(uint8_t buttons, int8_t dx, int8_t dy) = 0;
  /** Keyboard, consumer and pointer released (finger up / buttons up at the last position). */
  virtual void releaseAll() = 0;
};

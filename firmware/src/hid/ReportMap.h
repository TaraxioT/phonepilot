// HID report maps for the three pointer modes, plus the report builders that fill them.
// Every map carries keyboard report 1 (8-byte boot layout + LED output) and consumer report 2 (one 16-bit usage).
// Pointer: touch → report 3 (Digitizer Touch Screen), abs_mouse → report 3 (absolute mouse), rel_mouse → report 4.
// Usages are from the USB HID Usage Tables 1.5. Layout is checked by test_hid.cpp's descriptor walker.
#pragma once
#include <cstdint>
#include <cstring>

namespace hid {
constexpr uint8_t kReportKeyboard = 1, kReportConsumer = 2, kReportPointerAbs = 3, kReportPointerRel = 4;
constexpr size_t kKeyboardReportLen = 8, kConsumerReportLen = 2;
constexpr size_t kTouchReportLen = 7, kAbsMouseReportLen = 5, kRelMouseReportLen = 4;

#define PB_KEYBOARD_AND_CONSUMER                                                             \
  0x05, 0x01,       /* Usage Page (Generic Desktop) */                                       \
  0x09, 0x06,       /* Usage (Keyboard) */                                                   \
  0xA1, 0x01,       /* Collection (Application) */                                           \
  0x85, 0x01,       /*   Report ID (1) */                                                    \
  0x05, 0x07,       /*   Usage Page (Keyboard/Keypad) */                                     \
  0x19, 0xE0,       /*   Usage Minimum (Left Control) */                                     \
  0x29, 0xE7,       /*   Usage Maximum (Right GUI) */                                        \
  0x15, 0x00,       /*   Logical Minimum (0) */                                              \
  0x25, 0x01,       /*   Logical Maximum (1) */                                              \
  0x75, 0x01,       /*   Report Size (1) */                                                  \
  0x95, 0x08,       /*   Report Count (8) */                                                 \
  0x81, 0x02,       /*   Input (Data, Var, Abs): modifier bits */                            \
  0x95, 0x01,       /*   Report Count (1) */                                                 \
  0x75, 0x08,       /*   Report Size (8) */                                                  \
  0x81, 0x01,       /*   Input (Const): reserved byte */                                     \
  0x95, 0x05,       /*   Report Count (5) */                                                 \
  0x75, 0x01,       /*   Report Size (1) */                                                  \
  0x05, 0x08,       /*   Usage Page (LEDs) */                                                \
  0x19, 0x01,       /*   Usage Minimum (Num Lock) */                                         \
  0x29, 0x05,       /*   Usage Maximum (Kana) */                                             \
  0x91, 0x02,       /*   Output (Data, Var, Abs): LEDs */                                    \
  0x95, 0x01,       /*   Report Count (1) */                                                 \
  0x75, 0x03,       /*   Report Size (3) */                                                  \
  0x91, 0x01,       /*   Output (Const): LED padding */                                      \
  0x95, 0x06,       /*   Report Count (6) */                                                 \
  0x75, 0x08,       /*   Report Size (8) */                                                  \
  0x15, 0x00,       /*   Logical Minimum (0) */                                              \
  0x25, 0x65,       /*   Logical Maximum (101) */                                            \
  0x05, 0x07,       /*   Usage Page (Keyboard/Keypad) */                                     \
  0x19, 0x00,       /*   Usage Minimum (0) */                                                \
  0x29, 0x65,       /*   Usage Maximum (Keyboard Application) */                             \
  0x81, 0x00,       /*   Input (Data, Array): 6 key slots */                                 \
  0xC0,             /* End Collection */                                                     \
  0x05, 0x0C,       /* Usage Page (Consumer) */                                              \
  0x09, 0x01,       /* Usage (Consumer Control) */                                           \
  0xA1, 0x01,       /* Collection (Application) */                                           \
  0x85, 0x02,       /*   Report ID (2) */                                                    \
  0x15, 0x00,       /*   Logical Minimum (0) */                                              \
  0x26, 0xFF, 0x03, /*   Logical Maximum (0x3FF) */                                          \
  0x19, 0x00,       /*   Usage Minimum (0) */                                                \
  0x2A, 0xFF, 0x03, /*   Usage Maximum (0x3FF) */                                            \
  0x75, 0x10,       /*   Report Size (16) */                                                 \
  0x95, 0x01,       /*   Report Count (1) */                                                 \
  0x81, 0x00,       /*   Input (Data, Array): one consumer usage */                          \
  0xC0              /* End Collection */

/** touch: single-contact Digitizer Touch Screen (Android). Report 3: flags, contact id, X, Y, contact count. */
constexpr uint8_t kTouchMap[] = {
  PB_KEYBOARD_AND_CONSUMER,
  0x05, 0x0D,             // Usage Page (Digitizer)
  0x09, 0x04,             // Usage (Touch Screen)
  0xA1, 0x01,             // Collection (Application)
  0x85, 0x03,             //   Report ID (3)
  0x09, 0x22,             //   Usage (Finger)
  0xA1, 0x02,             //   Collection (Logical)
  0x09, 0x42,             //     Usage (Tip Switch)
  0x09, 0x32,             //     Usage (In Range)
  0x15, 0x00,             //     Logical Minimum (0)
  0x25, 0x01,             //     Logical Maximum (1)
  0x75, 0x01,             //     Report Size (1)
  0x95, 0x02,             //     Report Count (2)
  0x81, 0x02,             //     Input (Data, Var, Abs): tip, in range
  0x95, 0x06,             //     Report Count (6)
  0x81, 0x03,             //     Input (Const, Var): padding
  0x09, 0x51,             //     Usage (Contact Identifier)
  0x25, 0x7F,             //     Logical Maximum (127)
  0x75, 0x08,             //     Report Size (8)
  0x95, 0x01,             //     Report Count (1)
  0x81, 0x02,             //     Input (Data, Var, Abs)
  0x05, 0x01,             //     Usage Page (Generic Desktop)
  0x09, 0x30,             //     Usage (X)
  0x09, 0x31,             //     Usage (Y)
  0x16, 0x00, 0x00,       //     Logical Minimum (0)
  0x26, 0xFF, 0x7F,       //     Logical Maximum (32767)
  0x75, 0x10,             //     Report Size (16)
  0x95, 0x02,             //     Report Count (2)
  0x81, 0x02,             //     Input (Data, Var, Abs)
  0xC0,                   //   End Collection
  0x05, 0x0D,             //   Usage Page (Digitizer)
  0x09, 0x54,             //   Usage (Contact Count)
  0x15, 0x00,             //   Logical Minimum (0)
  0x25, 0x01,             //   Logical Maximum (1)
  0x75, 0x08,             //   Report Size (8)
  0x95, 0x01,             //   Report Count (1)
  0x81, 0x02,             //   Input (Data, Var, Abs)
  0xC0,                   // End Collection
};

/** abs_mouse: 3-button mouse with absolute X/Y (iOS 18+ AssistiveTouch, pending S1). Report 3: buttons, X, Y. */
constexpr uint8_t kAbsMouseMap[] = {
  PB_KEYBOARD_AND_CONSUMER,
  0x05, 0x01,             // Usage Page (Generic Desktop)
  0x09, 0x02,             // Usage (Mouse)
  0xA1, 0x01,             // Collection (Application)
  0x85, 0x03,             //   Report ID (3)
  0x09, 0x01,             //   Usage (Pointer)
  0xA1, 0x00,             //   Collection (Physical)
  0x05, 0x09,             //     Usage Page (Button)
  0x19, 0x01,             //     Usage Minimum (1)
  0x29, 0x03,             //     Usage Maximum (3)
  0x15, 0x00,             //     Logical Minimum (0)
  0x25, 0x01,             //     Logical Maximum (1)
  0x75, 0x01,             //     Report Size (1)
  0x95, 0x03,             //     Report Count (3)
  0x81, 0x02,             //     Input (Data, Var, Abs): buttons
  0x75, 0x05,             //     Report Size (5)
  0x95, 0x01,             //     Report Count (1)
  0x81, 0x03,             //     Input (Const): padding
  0x05, 0x01,             //     Usage Page (Generic Desktop)
  0x09, 0x30,             //     Usage (X)
  0x09, 0x31,             //     Usage (Y)
  0x16, 0x00, 0x00,       //     Logical Minimum (0)
  0x26, 0xFF, 0x7F,       //     Logical Maximum (32767)
  0x75, 0x10,             //     Report Size (16)
  0x95, 0x02,             //     Report Count (2)
  0x81, 0x02,             //     Input (Data, Var, Abs)
  0xC0,                   //   End Collection
  0xC0,                   // End Collection
};

/** rel_mouse: 3-button mouse with relative X/Y and wheel (fallback). Report 4: buttons, dx, dy, wheel. */
constexpr uint8_t kRelMouseMap[] = {
  PB_KEYBOARD_AND_CONSUMER,
  0x05, 0x01,             // Usage Page (Generic Desktop)
  0x09, 0x02,             // Usage (Mouse)
  0xA1, 0x01,             // Collection (Application)
  0x85, 0x04,             //   Report ID (4)
  0x09, 0x01,             //   Usage (Pointer)
  0xA1, 0x00,             //   Collection (Physical)
  0x05, 0x09,             //     Usage Page (Button)
  0x19, 0x01,             //     Usage Minimum (1)
  0x29, 0x03,             //     Usage Maximum (3)
  0x15, 0x00,             //     Logical Minimum (0)
  0x25, 0x01,             //     Logical Maximum (1)
  0x75, 0x01,             //     Report Size (1)
  0x95, 0x03,             //     Report Count (3)
  0x81, 0x02,             //     Input (Data, Var, Abs): buttons
  0x75, 0x05,             //     Report Size (5)
  0x95, 0x01,             //     Report Count (1)
  0x81, 0x03,             //     Input (Const): padding
  0x05, 0x01,             //     Usage Page (Generic Desktop)
  0x09, 0x30,             //     Usage (X)
  0x09, 0x31,             //     Usage (Y)
  0x09, 0x38,             //     Usage (Wheel)
  0x15, 0x81,             //     Logical Minimum (-127)
  0x25, 0x7F,             //     Logical Maximum (127)
  0x75, 0x08,             //     Report Size (8)
  0x95, 0x03,             //     Report Count (3)
  0x81, 0x06,             //     Input (Data, Var, Rel)
  0xC0,                   //   End Collection
  0xC0,                   // End Collection
};
#undef PB_KEYBOARD_AND_CONSUMER

inline void put16(uint8_t* p, uint16_t v) { p[0] = (uint8_t)(v & 0xFF); p[1] = (uint8_t)(v >> 8); }

/** Contact count is always 1: the release report carries the same contact with tip/in-range cleared. */
inline void buildTouch(bool down, uint16_t x, uint16_t y, uint8_t out[kTouchReportLen]) {
  out[0] = down ? 0x03 : 0x00;
  out[1] = 0;
  put16(out + 2, x);
  put16(out + 4, y);
  out[6] = 1;
}
inline void buildAbsMouse(uint8_t buttons, uint16_t x, uint16_t y, uint8_t out[kAbsMouseReportLen]) {
  out[0] = buttons & 0x07;
  put16(out + 1, x);
  put16(out + 3, y);
}
inline void buildRelMouse(uint8_t buttons, int8_t dx, int8_t dy, uint8_t out[kRelMouseReportLen]) {
  out[0] = buttons & 0x07;
  out[1] = (uint8_t)dx;
  out[2] = (uint8_t)dy;
  out[3] = 0;
}
inline void buildKeyboard(uint8_t mods, uint8_t usage, uint8_t out[kKeyboardReportLen]) {
  memset(out, 0, kKeyboardReportLen);
  out[0] = mods;
  out[2] = usage;
}
inline void buildConsumer(uint16_t usage, uint8_t out[kConsumerReportLen]) { put16(out, usage); }
}  // namespace hid

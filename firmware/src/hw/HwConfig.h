// The Clicker's screen and LED hardware (fw 0.3.0): what is stored in NVS (key "hw"), how set_hw changes it, which
// pins are safe to drive, and the ClickerHw JSON for the bridge hello. Host-testable; Display.cpp does the probing.
//
// Board (01Space ESP32-S3-0.42OLED, schematic in github.com/01Space/ESP32-S3-0.42OLED): SSD1315 0.42" 72×40 OLED on
// I2C SDA 41 / SCL 40 at 0x3C (factory sketch; the schematic's OLED net labels SDA/SCL go to MTDI/MTDO), a WS2812B-1515
// RGB LED on GPIO39 (net "RGB", MTCK), BOOT button on GPIO0. F-35.
#pragma once
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

namespace hw {

constexpr uint8_t kScreenW = 72, kScreenH = 40;
constexpr uint8_t kAddrA = 0x3C, kAddrB = 0x3D;
constexpr uint8_t kBoardSda = 41, kBoardScl = 40;  // schematic + factory firmware
constexpr uint8_t kBoardLedPin = 39;              // WS2812B-1515 on the board
// N16R8 bench boards (DevKitC-1 class, octal PSRAM, `s3` env; no screen of their own): the large WS2812 RGB LED is
// on GPIO48, GRB order. Confirmed on the headless N16R8 board by driving GPIO48 (F-53).
constexpr uint8_t kDevkitLedPin = 48;
constexpr uint8_t kButtonPin = 0;                 // B (BOOT)

struct I2cPins {
  uint8_t sda, scl;
};
/** Probe order: the board's own pins first, then the pairs other sellers/forums report. */
const std::vector<I2cPins>& candidatePins();

enum class ScreenMode : uint8_t { Auto, Off, Pins };
enum class LedMode : uint8_t { Auto, None, Ws2812 };

/** What is stored (NVS "hw"). Auto = detect at boot; Off/None/Pins/Ws2812 = set by set_hw. */
struct Config {
  ScreenMode screen = ScreenMode::Auto;
  uint8_t sda = kBoardSda, scl = kBoardScl, addr = kAddrA;  // Pins
  bool detected = false;                                     // Auto: last detection result (probed first next boot)
  uint8_t detSda = 0, detScl = 0, detAddr = 0;
  LedMode led = LedMode::Auto;
  uint8_t ledPin = kBoardLedPin;  // Ws2812
  // fw 0.3.6 (F-57): draw the screen turned 180°. A Keyboard that was never told otherwise is flipped (the owner's
  // boards are mounted that way): a stored value without the field, or no stored value, reads as true.
  bool flip = true;
};
std::string serialize(const Config& c);
/** Unknown or damaged text → defaults (Auto / Auto, flipped). */
Config parse(const std::string& s);

/** set_hw outcome: Rejected = a patch apply() refuses (acked bad_command); SaveFailed = the NVS write failed (acked
 *  internal: the request was fine, the Clicker could not store it). */
enum class SetResult : uint8_t { Ok, Rejected, SaveFailed };

/** set_hw fields (contract DeviceCommand set_hw); absent = keep. */
struct Patch {
  std::optional<bool> screen;
  std::optional<uint8_t> sda, scl, addr;
  std::optional<bool> ws2812;  // led: "ws2812" → true, "none" → false (ws2812 without ledPin: the board's LED pin)
  std::optional<uint8_t> ledPin;
  std::optional<bool> flip;  // fw 0.3.6: true = screen upside down
};
/**
 * Applies a set_hw patch to the stored config, given the screen in use now (for pins the patch leaves out).
 * Returns nullptr and fills `out`, or an error text (the command is acked bad_command). Rejects pins that are not safe
 * to drive on an ESP32-S3 (see pinUsable), SDA = SCL, and an LED on an I2C pin.
 */
const char* apply(const Config& cur, const Patch& p, bool octalPsram, Config& out);

/**
 * GPIOs this firmware will drive for a screen or an LED: not 0 (B button), 3/45/46 (strapping), 19/20 (USB),
 * 22–25 (absent on the S3), 26–32 (SPI flash/PSRAM), 33–37 with octal PSRAM, 43/44 (UART0 console), > 48.
 */
bool pinUsable(int pin, bool octalPsram);

/** The hardware in use (hello `hw`). */
struct Report {
  bool screen = false;
  uint8_t sda = 0, scl = 0, addr = 0;
  bool ws2812 = false;
  uint8_t ledPin = 0;
  bool rgbOrder = false;  // the board's LED takes RGB byte order (factory sketch: NEO_RGB); external ones GRB
  std::optional<bool> flip;  // fw 0.3.6: the screen is drawn upside down (reported in screen.flip when a screen is in use)
};
/** The LED pin Auto uses without a screen: the bench board's GPIO48 on an octal-PSRAM build, else -1 (none). The
 *  screen probe skips I2C pairs on this pin, so the LED's data line is never driven as I2C. */
int autoLedPin(bool octalPsram);
/** LED for a config once the screen probe is done. Auto = the 01Space board's LED (GPIO39) when its own screen was
 *  found, else the bench board's LED (autoLedPin) on an octal-PSRAM build, else none. */
void resolveLed(const Config& c, Report& r, bool octalPsram);
/** ClickerHw JSON object text: {"screen":{sda,scl,addr,w,h,flip?}|null,"led":"none"|"ws2812","ledPin"?}. */
std::string reportJson(const Report& r);

}  // namespace hw

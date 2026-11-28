#include "hw/HwConfig.h"
#include <ArduinoJson.h>
#include <cstdio>
#include <cstring>

namespace hw {

const std::vector<I2cPins>& candidatePins() {
  static const std::vector<I2cPins> k = {{41, 40}, {8, 9}, {48, 47}, {41, 42}, {5, 6}, {17, 18}};
  return k;
}

bool pinUsable(int pin, bool octalPsram) {
  if (pin < 0 || pin > 48) return false;
  switch (pin) {
    case 0: case 3: case 19: case 20: case 43: case 44: case 45: case 46: return false;
    default: break;
  }
  if (pin >= 22 && pin <= 32) return false;
  if (octalPsram && pin >= 33 && pin <= 37) return false;
  return true;
}

std::string serialize(const Config& c) {
  JsonDocument d;
  d["s"] = c.screen == ScreenMode::Off ? "off" : c.screen == ScreenMode::Pins ? "pins" : "auto";
  if (c.screen == ScreenMode::Pins) { d["sda"] = c.sda; d["scl"] = c.scl; d["a"] = c.addr; }
  if (c.detected) { JsonArray a = d["det"].to<JsonArray>(); a.add(c.detSda); a.add(c.detScl); a.add(c.detAddr); }
  d["l"] = c.led == LedMode::None ? "none" : c.led == LedMode::Ws2812 ? "ws2812" : "auto";
  if (c.led == LedMode::Ws2812) d["lp"] = c.ledPin;
  d["f"] = c.flip;  // fw 0.3.6; absent (older firmware's value) reads as flipped
  std::string out;
  serializeJson(d, out);
  return out;
}

static bool pinField(JsonVariantConst v, uint8_t& out) {
  if (!v.is<int>()) return false;
  const int n = v.as<int>();
  if (n < 0 || n > 48) return false;
  out = (uint8_t)n;
  return true;
}
static bool addrField(JsonVariantConst v, uint8_t& out) {
  if (!v.is<int>() || (v.as<int>() != kAddrA && v.as<int>() != kAddrB)) return false;
  out = (uint8_t)v.as<int>();
  return true;
}

Config parse(const std::string& s) {
  Config c;
  JsonDocument d;
  if (s.empty() || deserializeJson(d, s) || !d.is<JsonObjectConst>()) return c;
  const char* sm = d["s"] | "auto";
  if (!strcmp(sm, "off")) c.screen = ScreenMode::Off;
  else if (!strcmp(sm, "pins")) {
    Config p;
    if (pinField(d["sda"], p.sda) && pinField(d["scl"], p.scl) && addrField(d["a"], p.addr)) {
      c.screen = ScreenMode::Pins; c.sda = p.sda; c.scl = p.scl; c.addr = p.addr;
    }
  }
  if (d["det"].is<JsonArrayConst>() && d["det"].size() == 3) {
    uint8_t a, b, ad;
    if (pinField(d["det"][0], a) && pinField(d["det"][1], b) && addrField(d["det"][2], ad)) {
      c.detected = true; c.detSda = a; c.detScl = b; c.detAddr = ad;
    }
  }
  const char* lm = d["l"] | "auto";
  if (!strcmp(lm, "none")) c.led = LedMode::None;
  else if (!strcmp(lm, "ws2812")) {
    uint8_t p;
    if (pinField(d["lp"], p)) { c.led = LedMode::Ws2812; c.ledPin = p; }
  }
  if (d["f"].is<bool>()) c.flip = d["f"].as<bool>();
  return c;
}

const char* apply(const Config& cur, const Patch& p, bool octalPsram, Config& out) {
  Config c = cur;
  // Screen: screen:false turns it off; pins or an address pin it down; screen:true alone goes back to detection.
  const bool pinsGiven = p.sda || p.scl || p.addr;
  if (p.screen && !*p.screen) {
    if (pinsGiven) return "set_hw: pins with screen:false";
    c.screen = ScreenMode::Off;
  } else if (pinsGiven) {
    // Start from the screen in use: pinned pins, else the detected ones, else the board's.
    uint8_t sda = kBoardSda, scl = kBoardScl, addr = kAddrA;
    if (cur.screen == ScreenMode::Pins) { sda = cur.sda; scl = cur.scl; addr = cur.addr; }
    else if (cur.detected) { sda = cur.detSda; scl = cur.detScl; addr = cur.detAddr; }
    c.screen = ScreenMode::Pins;
    c.sda = p.sda.value_or(sda);
    c.scl = p.scl.value_or(scl);
    c.addr = p.addr.value_or(addr);
  } else if (p.screen && *p.screen) {
    c.screen = ScreenMode::Auto;
    c.detected = false;  // detect again
  }
  if (c.addr != kAddrA && c.addr != kAddrB) return "set_hw: i2cAddr";
  if (c.screen == ScreenMode::Pins) {
    if (!pinUsable(c.sda, octalPsram) || !pinUsable(c.scl, octalPsram)) return "set_hw: screen pin not usable";
    if (c.sda == c.scl) return "set_hw: sda = scl";
  }
  // LED: led:"none" turns it off; led:"ws2812" or a pin turns it on (pin: given, else the current one, else the board's).
  if (p.ws2812 && !*p.ws2812) {
    if (p.ledPin) return "set_hw: ledPin with led:none";
    c.led = LedMode::None;
  } else if ((p.ws2812 && *p.ws2812) || p.ledPin) {
    c.ledPin = p.ledPin.value_or(cur.led == LedMode::Ws2812 ? cur.ledPin : octalPsram ? kDevkitLedPin : kBoardLedPin);
    c.led = LedMode::Ws2812;
  }
  if (c.led == LedMode::Ws2812) {
    if (!pinUsable(c.ledPin, octalPsram)) return "set_hw: led pin not usable";
    if (c.screen == ScreenMode::Pins && (c.ledPin == c.sda || c.ledPin == c.scl)) return "set_hw: led pin is an I2C pin";
  }
  if (p.flip) c.flip = *p.flip;
  out = c;
  return nullptr;
}

int autoLedPin(bool octalPsram) { return octalPsram ? kDevkitLedPin : -1; }

void resolveLed(const Config& c, Report& r, bool octalPsram) {
  r.ws2812 = false;
  r.ledPin = 0;
  r.rgbOrder = false;
  if (c.led == LedMode::Ws2812) {
    r.ws2812 = true;
    r.ledPin = c.ledPin;
  } else if (c.led == LedMode::Auto && r.screen && r.sda == kBoardSda && r.scl == kBoardScl) {
    r.ws2812 = true;  // the board identified by its screen wiring carries its RGB LED on GPIO39
    r.ledPin = kBoardLedPin;
  } else if (c.led == LedMode::Auto && autoLedPin(octalPsram) >= 0) {
    r.ws2812 = true;  // N16R8 bench board: its large RGB LED, with or without a screen
    r.ledPin = (uint8_t)autoLedPin(octalPsram);
  }
  if (r.ws2812 && r.screen && (r.ledPin == r.sda || r.ledPin == r.scl)) { r.ws2812 = false; r.ledPin = 0; }
  r.rgbOrder = r.ws2812 && r.ledPin == kBoardLedPin;
}

std::string reportJson(const Report& r) {
  JsonDocument d;
  if (r.screen) {
    JsonObject s = d["screen"].to<JsonObject>();
    s["sda"] = r.sda; s["scl"] = r.scl; s["addr"] = r.addr; s["w"] = kScreenW; s["h"] = kScreenH;
    if (r.flip) s["flip"] = *r.flip;
  } else {
    d["screen"] = nullptr;
  }
  d["led"] = r.ws2812 ? "ws2812" : "none";
  if (r.ws2812) d["ledPin"] = r.ledPin;
  std::string out;
  serializeJson(d, out);
  return out;
}

}  // namespace hw

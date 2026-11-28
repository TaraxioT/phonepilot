#include "ui/Display.h"
#include <Arduino.h>
#include <U8g2lib.h>
#include <Wire.h>
#include <cstring>
#include <deque>
#include <mutex>
#include "store/NvsKv.h"
#include "ui/Led.h"
#include "ui/Render.h"

namespace display {
namespace {

constexpr uint32_t kTickAnimMs = 33, kTickAwakeMs = 50, kTickSleepMs = 200;
constexpr uint8_t kContrastNormal = 0xAF, kContrastDim = 0x06;
constexpr uint32_t kI2cHz = 400000;
constexpr uint16_t kProbeTimeoutMs = 20;
constexpr size_t kMaxHub = 4, kMaxActions = 3, kMaxButtons = 4;
#if defined(CONFIG_SPIRAM_MODE_OCT)
constexpr bool kOctalPsram = true;  // N16R8 bench board: GPIO33–37 belong to the PSRAM
#else
constexpr bool kOctalPsram = false;
#endif

struct Pending {
  bool hasLocal = false;
  ui::Local local;
  std::deque<Command> hubs;
  std::deque<ui::Action> actions;
  std::deque<ui::ButtonEvent> buttons;
  bool hasHold = false;
  uint32_t holdMs = 0;
  bool otaFail = false;
  bool reinit = false;
};

std::mutex mu;          // pending, config, current, kv
Pending pending;
hw::Config config;
hw::Report current;
NvsKv kv;               // its own handle on the "pb" namespace (NVS itself is thread-safe)
bool started = false;

bool probe(uint8_t sda, uint8_t scl, uint8_t addr) {
  if (!Wire.begin(sda, scl, kI2cHz)) return false;
  Wire.setTimeOut(kProbeTimeoutMs);
  Wire.beginTransmission(addr);
  const bool ok = Wire.endTransmission() == 0;
  Wire.end();
  return ok;
}

/** Finds the screen for `cfg` (updating its detection cache) and resolves the LED. Task context. */
hw::Report detect(hw::Config& cfg) {
  hw::Report r;
  auto found = [&](uint8_t sda, uint8_t scl, uint8_t addr) { r.screen = true; r.sda = sda; r.scl = scl; r.addr = addr; };
  switch (cfg.screen) {
    case hw::ScreenMode::Off:
      break;
    case hw::ScreenMode::Pins:
      if (probe(cfg.sda, cfg.scl, cfg.addr)) found(cfg.sda, cfg.scl, cfg.addr);
      break;
    case hw::ScreenMode::Auto: {
      if (cfg.detected && probe(cfg.detSda, cfg.detScl, cfg.detAddr)) { found(cfg.detSda, cfg.detScl, cfg.detAddr); break; }
      const int ledPin = cfg.led == hw::LedMode::Ws2812 ? cfg.ledPin
                         : cfg.led == hw::LedMode::Auto ? hw::autoLedPin(kOctalPsram) : -1;
      for (const hw::I2cPins& p : hw::candidatePins()) {
        if (p.sda == ledPin || p.scl == ledPin) continue;  // never drive the LED's data pin as I2C
        for (uint8_t addr : {hw::kAddrA, hw::kAddrB})
          if (probe(p.sda, p.scl, addr)) { found(p.sda, p.scl, addr); break; }
        if (r.screen) break;
      }
      cfg.detected = r.screen;
      cfg.detSda = r.sda; cfg.detScl = r.scl; cfg.detAddr = r.addr;
      break;
    }
  }
  if (r.screen) r.flip = cfg.flip;
  hw::resolveLed(cfg, r, kOctalPsram);
  return r;
}

void writeLed(const hw::Report& r, ui::Rgb c) {
  rgbLedWriteOrdered(r.ledPin, r.rgbOrder ? LED_COLOR_ORDER_RGB : LED_COLOR_ORDER_GRB, c.r, c.g, c.b);
}

void task(void*) {
  U8G2* oled = nullptr;
  hw::Report hwr;
  ui::Model model(millis());
  ui::LedLogic led;
  ui::Rgb lastRgb{1, 1, 1};
  uint8_t sent[hw::kScreenW * hw::kScreenH / 8];
  bool haveSent = false, asleep = false;
  ui::Burn lastBurn = ui::Burn::Normal;

  auto init = [&] {
    hw::Config cfg;
    {
      std::lock_guard<std::mutex> l(mu);
      cfg = config;
    }
    const std::string before = hw::serialize(cfg);
    if (oled) { oled->setPowerSave(1); delete oled; oled = nullptr; }
    Wire.end();
    if (hwr.ws2812) writeLed(hwr, ui::Rgb{});  // the old LED goes dark (its pin may change)
    const hw::Report r = detect(cfg);
    if (r.screen) {
      // F-57: the flip is U8g2's software 180° rotation (U8G2_R2), applied while drawing into the frame buffer. The
      // controller is set up exactly as for R0 (same 72×40 window at column 28, same COM scan), so the rotated
      // picture lands on the same visible area; the hardware flip (setFlipMode) would re-map segments/COMs and is
      // where these small panels end up shifted. Scenes still draw upright in their own coordinates (ui/Render).
      oled = new U8G2_SSD1306_72X40_ER_F_HW_I2C(r.flip.value_or(false) ? U8G2_R2 : U8G2_R0, U8X8_PIN_NONE, r.scl, r.sda);
      oled->setI2CAddress(r.addr * 2);
      oled->setBusClock(kI2cHz);
      oled->begin();
      oled->setContrast(kContrastNormal);
      haveSent = asleep = false;
      lastBurn = ui::Burn::Normal;
    }
    hwr = r;
    lastRgb = ui::Rgb{1, 1, 1};
    {
      std::lock_guard<std::mutex> l(mu);
      current = r;
      config = cfg;
      const std::string after = hw::serialize(cfg);
      if (after != before) kv.put("hw", after);
    }
    log_i("hw: screen=%d sda=%d scl=%d addr=0x%02x flip=%d led=%s pin=%d", r.screen, r.sda, r.scl, r.addr,
          r.flip.value_or(false), r.ws2812 ? "ws2812" : "none", r.ledPin);
  };
  init();

  for (;;) {
    Pending p;
    {
      std::lock_guard<std::mutex> l(mu);
      p = std::move(pending);
      pending = Pending{};
    }
    if (p.reinit) init();
    const uint32_t now = millis();
    if (p.hasLocal) model.setLocal(p.local, now);
    for (const Command& c : p.hubs) {
      const UiRun before = model.run();
      model.setHub(c, now);
      if (c.uiRun != before && (c.uiRun == UiRun::Done || c.uiRun == UiRun::Failed)) led.done(c.uiRun == UiRun::Done, now);
    }
    for (const ui::Action& a : p.actions) {
      model.action(a, a.at);
      if (a.kind == ui::Act::Type) led.typing(a.at, a.durMs, a.stepMs); else led.tap(a.at);
    }
    for (ui::ButtonEvent e : p.buttons) model.button(e, now);
    if (p.hasHold) model.holding(p.holdMs, now);
    if (p.otaFail) model.otaFailed(now);

    const ui::Frame f = model.frame(now);
    led.setBase(ui::ledBaseFor(f.awake.scene), ui::errorBlinks(f.awake.err), now);
    if (hwr.ws2812) {
      const ui::Rgb c = led.at(now);
      if (c != lastRgb) { writeLed(hwr, c); lastRgb = c; }
    }
    if (oled) {
      if (f.burn == ui::Burn::Sleep) {
        if (!asleep) { oled->setPowerSave(1); asleep = true; }
      } else {
        if (asleep) { oled->setPowerSave(0); asleep = false; haveSent = false; }
        if (f.burn != lastBurn) oled->setContrast(f.burn == ui::Burn::Dim ? kContrastDim : kContrastNormal);
        ui::render(oled->getU8g2(), f, now);
        const uint8_t* buf = oled->getBufferPtr();
        if (!haveSent || memcmp(buf, sent, sizeof sent) != 0) {  // I2C only when a pixel changed
          oled->sendBuffer();
          memcpy(sent, buf, sizeof sent);
          haveSent = true;
        }
      }
      lastBurn = f.burn;
    }
    const uint32_t tick = f.burn == ui::Burn::Sleep ? kTickSleepMs : f.animating ? kTickAnimMs : kTickAwakeMs;
    vTaskDelay(pdMS_TO_TICKS(tick));
  }
}

}  // namespace

void begin() {
  if (started) return;
  started = true;
  kv.begin();
  std::string stored;
  kv.get("hw", stored);
  config = hw::parse(stored);
  // Core 0 (Arduino's loop runs on core 1), priority 1: below the NimBLE host and Wi-Fi tasks.
  xTaskCreatePinnedToCore(task, "clicker_ui", 8192, nullptr, 1, nullptr, 0);
}

void setLocal(const ui::Local& l) {
  std::lock_guard<std::mutex> g(mu);
  pending.hasLocal = true;
  pending.local = l;
}

void hub(const Command& c) {
  std::lock_guard<std::mutex> g(mu);
  pending.hubs.push_back(c);
  while (pending.hubs.size() > kMaxHub) pending.hubs.pop_front();
}

void action(const Command& c) {
  const ui::Action a = ui::actionFor(c, millis());
  std::lock_guard<std::mutex> g(mu);
  pending.actions.push_back(a);
  while (pending.actions.size() > kMaxActions) pending.actions.pop_front();
}

void button(ui::ButtonEvent e) {
  std::lock_guard<std::mutex> g(mu);
  pending.buttons.push_back(e);
  while (pending.buttons.size() > kMaxButtons) pending.buttons.pop_front();
}

void holding(uint32_t heldMs) {
  std::lock_guard<std::mutex> g(mu);
  pending.hasHold = true;
  pending.holdMs = heldMs;
}

void otaFailed() {
  std::lock_guard<std::mutex> g(mu);
  pending.otaFail = true;
}

hw::SetResult setHw(const hw::Patch& p) {
  std::lock_guard<std::mutex> g(mu);
  hw::Config next;
  if (const char* err = hw::apply(config, p, kOctalPsram, next)) {
    log_w("%s", err);
    return hw::SetResult::Rejected;
  }
  if (!kv.put("hw", hw::serialize(next))) {
    log_e("set_hw: could not save");
    return hw::SetResult::SaveFailed;
  }
  config = next;
  pending.reinit = true;
  return hw::SetResult::Ok;
}

hw::Report report() {
  std::lock_guard<std::mutex> g(mu);
  return current;
}

}  // namespace display

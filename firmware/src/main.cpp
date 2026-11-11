// Bridge firmware entry point (F2 bring-up: BLE HID in the stored mode + a serial console for manual checks).
#include <Arduino.h>
#include "hid/BleHid.h"
#include "hid/Gestures.h"
#include "store/NvsKv.h"

static NvsKv kv;
static Settings settings(kv);
static BleHid hid;

static void handleLine(String line) {
  line.trim();
  if (line.startsWith("mode ")) {
    PointerMode m;
    if (parseMode(line.substring(5).c_str(), m)) { settings.setMode(m); Serial.println("ok, restarting"); delay(200); ESP.restart(); }
    else Serial.println("err mode");
  } else if (line.startsWith("tap ")) {
    float x, y;
    if (sscanf(line.c_str() + 4, "%f %f", &x, &y) != 2) { Serial.println("err tap"); return; }
    const uint16_t lx = gestures::toLogical(x), ly = gestures::toLogical(y);
    if (hid.mode() == PointerMode::Touch) { hid.touch(true, lx, ly); delay(60); hid.touch(false, lx, ly); }
    else if (hid.mode() == PointerMode::AbsMouse) { hid.absMouse(0, lx, ly); delay(15); hid.absMouse(1, lx, ly); delay(60); hid.absMouse(0, lx, ly); }
    Serial.println("ok");
  } else if (line == "info") {
    Serial.printf("name=%s mac=%s mode=%s connected=%d peer=%s heap=%u\n", hid.name().c_str(), hid.mac().c_str(),
                  modeName(hid.mode()), hid.connected(), hid.peer().c_str(), (unsigned)ESP.getFreeHeap());
  }
}

void setup() {
  Serial.begin(115200);
  kv.begin();
  settings.load();
  hid.onConnChange = [](bool up) { Serial.printf("ble %s\n", up ? "connected" : "disconnected"); if (up) hid.releaseAll(); };
  hid.begin(settings.mode());
  Serial.printf("PhoneBridge fw %s %s\n", FW_VERSION, hid.name().c_str());
}

void loop() {
  hid.loop();
  static String buf;
  while (Serial.available()) {
    const char c = (char)Serial.read();
    if (c == '\n') { handleLine(buf); buf = ""; } else if (c != '\r') buf += c;
  }
  delay(1);
}

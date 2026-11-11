// Bridge firmware entry point: BLE HID + executor. Commands arrive over the WebSocket (F4) or, for bench work,
// as CmdEnvelope JSON lines on the serial console (acks are printed back as DeviceAck JSON).
#include <Arduino.h>
#include "exec/Executor.h"
#include "hid/BleHid.h"
#include "proto/Command.h"
#include "store/NvsKv.h"

static NvsKv kv;
static Settings settings(kv);
static BleHid hid;
static uint32_t restartAt = 0;

static ExecHooks hooks() {
  ExecHooks h;
  h.restart = [](PointerMode) { restartAt = millis() + 200; };
  h.status = [] {
    Serial.println(helloJson(FW_VERSION, settings.rig(), hid.mac(), hid.mode(), hid.connected(), ESP.getFreeHeap()).c_str());
  };
  return h;
}
static Executor exec(hid, settings, hooks());

static void serialLine(String& line) {
  line.trim();
  if (line.startsWith("{")) {
    exec.submit(line.c_str(), line.length(), [](const Ack& a) { Serial.println(ackJson(a).c_str()); });
  } else if (line == "info") {
    Serial.printf("name=%s mac=%s mode=%s connected=%d peer=%s heap=%u up=%lu\n", hid.name().c_str(), hid.mac().c_str(),
                  modeName(hid.mode()), hid.connected(), hid.peer().c_str(), (unsigned)ESP.getFreeHeap(), millis() / 1000);
  }
}

void setup() {
  Serial.begin(115200);
  kv.begin();
  settings.load();
  hid.onConnChange = [](bool up) {
    exec.onBleChange(up);
    Serial.println(eventJson(up ? "ble_connected" : "ble_disconnected", up ? ("peer " + hid.peer()).c_str() : nullptr).c_str());
  };
  hid.begin(settings.mode());
  Serial.printf("PhoneBridge fw %s %s\n", FW_VERSION, hid.name().c_str());
}

void loop() {
  hid.loop();
  exec.loop(millis());
  static String buf;
  while (Serial.available()) {
    const char c = (char)Serial.read();
    if (c == '\n') { serialLine(buf); buf = ""; } else if (c != '\r' && buf.length() < 2048) buf += c;
  }
  if (restartAt && (int32_t)(millis() - restartAt) >= 0) ESP.restart();
  delay(1);
}

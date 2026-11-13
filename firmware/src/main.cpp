// Bridge firmware: BLE HID (hands) + executor, driven over WSS by the Worker's DeviceHub. The Bluetooth setup
// service (src/setup) lets the PhoneBridge app set Wi-Fi and the server; the captive portal is the fallback.
// Bench: CmdEnvelope JSON lines on the serial console are executed too (acks printed back); `info` prints state;
// `srv <origin> <rig> <token>` stores the server without the portal; `reboot`.
#include <Arduino.h>
#include <WiFi.h>
#include "exec/Executor.h"
#include "hid/BleHid.h"
#include "net/Provisioning.h"
#include "net/WsClient.h"
#include "ota/Ota.h"
#include "proto/Command.h"
#include "setup/BleSetup.h"
#include "store/NvsKv.h"

static NvsKv kv;
static Settings settings(kv);
static BleHid hid;
static WsClient ws;
static uint32_t restartAt = 0;
static std::string otaUrl, otaSha;

static std::string hello() {
  return helloJson(FW_VERSION, settings.rig(), hid.mac(), hid.mode(), hid.connected(), ESP.getFreeHeap());
}
static void toServer(const std::string& msg) {
  if (!ws.send(msg)) Serial.println(msg.c_str());
}

static ExecHooks hooks() {
  ExecHooks h;
  h.restart = [](PointerMode m) {
    toServer(eventJson("mode_changed", modeName(m)));
    restartAt = millis() + 200;
  };
  h.status = [] { toServer(hello()); };
  h.ota = [](const std::string& url, const std::string& sha) { otaUrl = url; otaSha = sha; };
  return h;
}
static Executor exec(hid, settings, hooks());
static const AckSink wsSink = [](const Ack& a) { toServer(ackJson(a)); };
static const AckSink serialSink = [](const Ack& a) { Serial.println(ackJson(a).c_str()); };

static void serialLine(String& line) {
  line.trim();
  if (line.startsWith("{")) {
    exec.submit(line.c_str(), line.length(), serialSink);
  } else if (line.startsWith("srv ")) {  // srv <origin> <rigId> <bridgeToken>: bench provisioning without the portal
    char o[128], r[65], t[129];
    if (sscanf(line.c_str() + 4, "%127s %64s %128s", o, r, t) == 3 && settings.setServer(o, r, t)) {
      Serial.println("srv ok, restarting");
      restartAt = millis() + 200;
    } else {
      Serial.println("srv: usage srv <origin> <rigId> <token>");
    }
  } else if (line == "reboot") {
    restartAt = millis() + 50;
  } else if (line == "info") {
    Serial.printf("name=%s mac=%s mode=%s ble=%d peer=%s wifi=%d ip=%s ws=%d reconnects=%u portal=%d srv=%s rig=%s heap=%u "
                  "minheap=%u psram=%u up=%lu\n",
                  hid.name().c_str(), hid.mac().c_str(), modeName(hid.mode()), hid.connected(), hid.peer().c_str(),
                  WiFi.status() == WL_CONNECTED, WiFi.localIP().toString().c_str(), ws.connected(), (unsigned)ws.reconnects(),
                  provisioning::portalActive(), settings.srv().c_str(), settings.rig().c_str(), (unsigned)ESP.getFreeHeap(),
                  (unsigned)ESP.getMinFreeHeap(), (unsigned)ESP.getPsramSize(), millis() / 1000);
  }
}

static void runOta() {
  const std::string url = otaUrl, sha = otaSha;
  otaUrl.clear();
  hid.releaseAll();
  ota::Callbacks cb;
  cb.event = [](const char* kind, const char* detail) { toServer(eventJson(kind, detail)); };
  cb.pump = [] { ws.loop(millis()); hid.loop(); };
  if (ota::run(url, sha, cb) == OtaResult::Ok) restartAt = millis() + 500;
}

void setup() {
  Serial.begin(115200);
  kv.begin();
  settings.load();
  hid.onConnChange = [](bool up) {
    exec.onBleChange(up);
    toServer(eventJson(up ? "ble_connected" : "ble_disconnected", up ? ("peer " + hid.peer()).c_str() : nullptr));
  };
  hid.addServices = blesetup::attach;
  hid.scanResponseUuid = blesetup::kServiceUuid;
  hid.begin(settings.mode());
  Serial.printf("PhoneBridge fw %s %s\n", FW_VERSION, hid.name().c_str());
  ws.hello = hello;
  ws.onText = [](const char* text, size_t len) { exec.submit(text, len, wsSink); };
  ws.onClose = [] { exec.onLinkDown(); };
  blesetup::Deps sd;
  sd.settings = &settings;
  sd.hid = &hid;
  sd.ws = &ws;
  sd.restart = [](uint32_t ms) { restartAt = (millis() + ms) | 1; };
  blesetup::begin(sd);
  provisioning::begin(settings);
}

void loop() {
  const uint32_t now = millis();
  hid.loop();
  exec.loop(now);
  provisioning::loop(now);
  if (!ws.started() && settings.provisioned() && WiFi.status() == WL_CONNECTED) ws.begin(settings);
  ws.loop(now);
  blesetup::loop(millis());
  static String buf;
  while (Serial.available()) {
    const char c = (char)Serial.read();
    if (c == '\n') { serialLine(buf); buf = ""; } else if (c != '\r' && buf.length() < 2048) buf += c;
  }
  if (!otaUrl.empty()) runOta();
  if (restartAt && (int32_t)(millis() - restartAt) >= 0) ESP.restart();
  delay(1);
}

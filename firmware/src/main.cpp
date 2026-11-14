// Clicker firmware: BLE HID (hands) + executor, driven over WSS by the Worker's DeviceHub. The Bluetooth setup
// service (src/setup) lets the PhoneBridge app set Wi-Fi and the server; the captive portal is the fallback.
// fw 0.3.0: bond ↔ phone mapping (setup `claim`, `select_phone`), the OLED + LED (src/ui, own task) and the B button.
// Bench: CmdEnvelope JSON lines on the serial console are executed too (acks printed back); `info` prints state;
// `srv <origin> <rig> <token>` stores the server without the portal; `reboot`.
#include <Arduino.h>
#include <WiFi.h>
#include <algorithm>
#include <optional>
#include "bond/PhoneBonds.h"
#include "exec/Executor.h"
#include "hid/BleHid.h"
#include "net/Provisioning.h"
#include "net/WsClient.h"
#include "ota/Ota.h"
#include "proto/Command.h"
#include "setup/BleSetup.h"
#include "store/NvsKv.h"
#include "ui/Button.h"
#include "ui/Display.h"

static NvsKv kv;
static Settings settings(kv);
static BleHid hid;
static WsClient ws;
static uint32_t restartAt = 0;
static std::string otaUrl, otaSha;
static int8_t otaPct = -1;

// ── phones (fix 5 (a)(b)) ────────────────────────────────────────────────────────────────────────────────────────
static bonds::PhoneBonds phoneBonds;
static bool attachMode = false;            // B long press: advertising for a new phone
static uint32_t attachUntil = 0;
static bonds::Addr attachPeer;             // a new phone that came in during attach mode (keeps it open while up)
static constexpr uint32_t kAttachMs = 120000;
static ui::ButtonLogic button;
static uint32_t lastHoldShown = 0;

static void toServer(const std::string& msg) {
  if (!ws.send(msg)) Serial.println(msg.c_str());
}
static char modeChar() { return modeSuffix(hid.mode()); }
static std::string peerPhone() {
  if (!hid.connected()) return "";
  const bonds::Addr id = hid.peerId();
  return id.mac.empty() ? "" : phoneBonds.phoneFor(modeChar(), id);
}
static void saveBonds() {
  if (!kv.put("bonds", phoneBonds.save())) log_w("bonds: NVS write failed");
}
static void applyPolicy() {
  bonds::LinkPolicy p = phoneBonds.policy(modeChar(), attachMode);
  // The new phone that came in during attach mode stays while it claims itself and the hub decides.
  if (attachMode && !attachPeer.mac.empty()) p.deny.erase(std::remove(p.deny.begin(), p.deny.end(), attachPeer), p.deny.end());
  hid.setPolicy(p);
}

static void recordClaim(const std::string& phone, const bonds::Addr& peer) {
  if (phoneBonds.claim(phone, modeChar(), peer)) saveBonds();
  log_i("bonds: %s/%u is %s", peer.mac.c_str(), peer.type, phone.c_str());
  toServer(eventJson("phone_claimed", phone.c_str()));
  applyPolicy();
}

static void endAttachMode() {
  if (!attachMode) return;
  attachMode = false;
  attachPeer = bonds::Addr{};
  applyPolicy();
}

static std::string hello() {
  Hello h;
  h.fw = FW_VERSION;
  h.rigId = settings.rig();
  h.mac = hid.mac();
  h.mode = hid.mode();
  h.bleConnected = hid.connected();
  h.freeHeap = ESP.getFreeHeap();
  const std::string& n = hid.name();
  h.name = n.size() > 2 ? n.substr(0, n.size() - 2) : n;  // "Clicker-F429-A" → "Clicker-F429"
  h.hw = display::report();
  h.phones = phoneBonds.phones();
  h.hasActivePhone = phoneBonds.active().has_value();
  if (h.hasActivePhone) h.activePhone = *phoneBonds.active();
  h.peerPhone = peerPhone();
  return helloJson(h);
}

static ui::Local localState();

static ExecHooks hooks() {
  ExecHooks h;
  h.restart = [](PointerMode m) {
    toServer(eventJson("mode_changed", modeName(m)));
    restartAt = millis() + 200;  // the selection is reapplied in the new mode after the restart
  };
  h.status = [] { toServer(hello()); };
  h.ota = [](const std::string& url, const std::string& sha) { otaUrl = url; otaSha = sha; };
  h.selectPhone = [](const Command& c) {
    if (c.hasKeep && phoneBonds.keepOnly(c.keep)) log_i("bonds: forgot phones the server no longer has");
    phoneBonds.select(c.phoneNull ? std::nullopt : std::optional<std::string>(c.phoneId));
    attachMode = false;
    attachPeer = bonds::Addr{};
    applyPolicy();
    return kv.put("bonds", phoneBonds.save());  // false → ack internal: applied now, but lost on the next restart
  };
  h.ui = [](const Command& c) { display::hub(c); };
  h.setHw = [](const hw::Patch& p) { return display::setHw(p); };
  h.action = [](const Command& c) { display::action(c); };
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
    const bonds::Addr id = hid.peerId();
    Serial.printf("name=%s mac=%s mode=%s ble=%d peer=%s id=%s phone=%s active=%s attach=%d rejected=%u wifi=%d ip=%s "
                  "ws=%d reconnects=%u portal=%d srv=%s rig=%s hw=%s heap=%u minheap=%u psram=%u up=%lu\n",
                  hid.name().c_str(), hid.mac().c_str(), modeName(hid.mode()), hid.connected(), hid.peer().c_str(),
                  id.mac.c_str(), peerPhone().c_str(), phoneBonds.active() ? phoneBonds.active()->c_str() : "-",
                  attachMode, (unsigned)hid.rejected(), WiFi.status() == WL_CONNECTED, WiFi.localIP().toString().c_str(),
                  ws.connected(), (unsigned)ws.reconnects(), provisioning::portalActive(), settings.srv().c_str(),
                  settings.rig().c_str(), hw::reportJson(display::report()).c_str(), (unsigned)ESP.getFreeHeap(),
                  (unsigned)ESP.getMinFreeHeap(), (unsigned)ESP.getPsramSize(), millis() / 1000);
  }
}

static void runOta() {
  const std::string url = otaUrl, sha = otaSha;
  otaUrl.clear();
  hid.releaseAll();
  ota::Callbacks cb;
  cb.event = [](const char* kind, const char* detail) {
    toServer(eventJson(kind, detail));
    if (!strcmp(kind, "ota_progress") && detail && isdigit((unsigned char)detail[0])) otaPct = (int8_t)atoi(detail);
    if (!strcmp(kind, "error")) { otaPct = -1; display::otaFailed(); }
    display::setLocal(localState());  // loop() is blocked while the image streams; the screen still follows
  };
  cb.pump = [] { ws.loop(millis()); hid.loop(); };
  if (ota::run(url, sha, cb) == OtaResult::Ok) restartAt = millis() + 500;
  else otaPct = -1;
}

/** What the screen derives locally, posted to the display task every 100 ms. */
static ui::Local localState() {
  ui::Local l;
  l.provisioned = settings.provisioned();
  switch (blesetup::wifiState()) {
    case bridgesetup::WifiState::Connecting: l.wifi = ui::Wifi::Connecting; break;
    case bridgesetup::WifiState::Connected: l.wifi = ui::Wifi::Up; break;
    case bridgesetup::WifiState::Failed: l.wifi = ui::Wifi::Failed; break;
    default: l.wifi = WiFi.status() == WL_CONNECTED ? ui::Wifi::Up : ui::Wifi::Unset; break;
  }
  if (!l.provisioned) l.server = ui::Server::Unset;
  else if (!ws.started()) l.server = ui::Server::Connecting;
  else switch (ws.server().state()) {
    case bridgesetup::ServerState::Online: l.server = ui::Server::Online; break;
    case bridgesetup::ServerState::AuthFailed:
    case bridgesetup::ServerState::Unreachable: l.server = ui::Server::Failed; break;
    default: l.server = ui::Server::Connecting; break;
  }
  l.ble = hid.connected();
  l.phoneSelected = phoneBonds.active().has_value();
  l.attachMode = attachMode;
  l.otaPct = otaPct;
  return l;
}

static void onBleChange(bool up) {
  exec.onBleChange(up);
  if (up) {
    const bonds::Addr id = hid.peerId();
    const bonds::LinkPolicy pol = phoneBonds.policy(modeChar(), attachMode);
    const std::string owner = phoneBonds.phoneFor(modeChar(), id);
    if (owner.empty() && pol.kind == bonds::Filter::NewFor && !pol.target.empty()) {
      // select_phone named a phone with no bond here: this new bond is that phone (also without a setup claim,
      // e.g. an iPhone pairing in Settings).
      recordClaim(pol.target, id);
    } else if (owner.empty() && attachMode) {
      attachPeer = id;  // keep attach mode open while the new phone finishes (claim) and the hub decides
    } else if (!owner.empty() && phoneBonds.touch(modeChar(), id)) {
      saveBonds();
    }
  }
  toServer(eventJson(up ? "ble_connected" : "ble_disconnected", up ? ("peer " + hid.peer()).c_str() : nullptr));
}

static void pollButton(uint32_t now) {
  const ui::ButtonEvent e = button.update(digitalRead(hw::kButtonPin) == LOW, now);
  const uint32_t held = button.heldMs(now);
  if (held / 100 != lastHoldShown / 100) {  // the reset countdown, 10 updates a second at most
    display::holding(held);
    lastHoldShown = held;
  }
  switch (e) {
    case ui::ButtonEvent::Short:
      display::button(e);
      toServer(eventJson("button", "short"));
      break;
    case ui::ButtonEvent::Long:
      log_i("B held 3 s: attach mode for %u s", (unsigned)(kAttachMs / 1000));
      attachMode = true;
      attachUntil = now + kAttachMs;
      attachPeer = bonds::Addr{};
      applyPolicy();
      display::button(e);
      toServer(eventJson("button", "long"));
      break;
    case ui::ButtonEvent::Forget:
      log_w("B held %u s: erasing Wi-Fi and server settings", (unsigned)(ui::ButtonLogic::kForgetMs / 1000));
      provisioning::forget();
      restartAt = (millis() + 300) | 1;
      break;
    default:
      break;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(hw::kButtonPin, INPUT_PULLUP);  // B (BOOT) is read only; it is a strapping pin at reset, never driven
  kv.begin();
  settings.load();
  {
    std::string b;
    kv.get("bonds", b);
    phoneBonds.load(b);
  }
  display::begin();
  hid.onConnChange = onBleChange;
  hid.addServices = blesetup::attach;
  hid.scanResponseUuid = blesetup::kServiceUuid;  // every mode: AccessorySetupKit and the Android scan find it
  hid.begin(settings.mode());
  if (phoneBonds.retain([](const bonds::Addr& a) { return hid.isBonded(a); })) saveBonds();
  applyPolicy();  // the stored select_phone, in this mode
  Serial.printf("Clicker fw %s %s\n", FW_VERSION, hid.name().c_str());
  ws.hello = hello;
  ws.onText = [](const char* text, size_t len) { exec.submit(text, len, wsSink); };
  ws.onClose = [] { exec.onLinkDown(); };
  blesetup::Deps sd;
  sd.settings = &settings;
  sd.hid = &hid;
  sd.ws = &ws;
  sd.restart = [](uint32_t ms) { restartAt = (millis() + ms) | 1; };
  sd.claim = recordClaim;
  sd.peerPhone = peerPhone;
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
  pollButton(now);
  if (attachMode) {
    const bool newPhoneUp = !attachPeer.mac.empty() && hid.connected() && hid.peerId() == attachPeer;
    if (!newPhoneUp && (int32_t)(now - attachUntil) >= 0) endAttachMode();
  }
  static uint32_t lastUi = 0;
  if ((int32_t)(now - lastUi) >= 100) {
    lastUi = now;
    display::setLocal(localState());
    // The hello carries the detected hardware: send a fresh one when detection (or set_hw) changes it.
    static std::string lastHw;
    const std::string hwNow = hw::reportJson(display::report());
    if (hwNow != lastHw) {
      if (!lastHw.empty() && ws.connected()) toServer(hello());
      lastHw = hwNow;
    }
  }
  static String buf;
  while (Serial.available()) {
    const char c = (char)Serial.read();
    if (c == '\n') { serialLine(buf); buf = ""; } else if (c != '\r' && buf.length() < 2048) buf += c;
  }
  if (!otaUrl.empty()) runOta();
  if (restartAt && (int32_t)(millis() - restartAt) >= 0) ESP.restart();
  delay(1);
}

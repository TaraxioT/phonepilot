// Clicker firmware: BLE HID (hands) + executor, driven over WSS by the Worker's DeviceHub. The Bluetooth setup
// service (src/setup) lets the PhoneBridge app set Wi-Fi and the server; the captive portal is the fallback.
// fw 0.3.0: bond ↔ phone mapping (setup `claim`, `select_phone`), the OLED + LED (src/ui, own task) and the B button.
// fw 0.3.2: B single click = pairing mode (F-49, F-50); the screen names a phone only while it is the live peer (F-48).
// Bench: CmdEnvelope JSON lines on the serial console are executed too (acks printed back); `info` prints state;
// `srv <origin> <rig> <token>` stores the server without the portal; `reboot`.
// Local status page (F-54): http://phonepilot-xxxx.local/ on the home network (net/StatusPage; tappet-xxxx on 0.3.6,
// clicker-xxxx before).
// fw 0.3.6 (F-57): the screen drawn upside down unless set_hw flip:false.
// fw 0.3.7 (F-59): Bluetooth name `Phonepilot Keyboard XXXX-<M>` (`Tappet Keyboard XXXX-<M>` on 0.3.6).
// fw 0.3.4: setup over USB (F-55): `setup <SerialSetupCommand JSON>` lines run like Bluetooth setup writes
// (src/setup/BleSetup serialInput); answers are setup-ok / setup-err / setup-status / setup-networks lines.
// fw 0.3.5: unlock codes (F-56): `set_secret` stores a phone's code in NVS (store/Secrets), `type_secret` types it;
// the hello lists the phone ids with a code (`secrets`), never a code. Nothing here logs or prints a code.
#include <Arduino.h>
#include <WiFi.h>
#include <esp_ota_ops.h>
#include <algorithm>
#include <optional>
#include "bond/Links.h"
#include "bond/PhoneBonds.h"
#include "exec/Executor.h"
#include "hid/BleHid.h"
#include "net/Provisioning.h"
#include "net/StatusJson.h"
#include "net/StatusPage.h"
#include "net/WsClient.h"
#include "ota/Ota.h"
#include "ota/Rollback.h"
#include "proto/Command.h"
#include "setup/BleSetup.h"
#include "store/NvsKv.h"
#include "store/Secrets.h"
#include "ui/Button.h"
#include "ui/Display.h"
#include "ui/Model.h"

static NvsKv kv;
static Settings settings(kv);
static BleHid hid;
static WsClient ws;
static uint32_t restartAt = 0;
static std::string otaUrl, otaSha;
static int8_t otaPct = -1;
static ota::RollbackGuard rollback;
static secrets::Store secretStore(kv);  // unlock codes, one NVS record per phone (F-56)
static bool helloDue = false;           // send a fresh hello from loop() (after the command's ack)

// F-24: the Arduino core would mark a new OTA image valid at boot. Keep it pending: rollback.step() marks it valid on
// the first WebSocket open, or rolls back to the previous image when that has not happened within 5 minutes.
extern "C" bool verifyRollbackLater() { return true; }

/** The running image is an OTA install on its first boot (ESP_OTA_IMG_PENDING_VERIFY). USB images never are. */
static bool imagePendingVerify() {
  esp_ota_img_states_t state;
  return esp_ota_get_state_partition(esp_ota_get_running_partition(), &state) == ESP_OK &&
         state == ESP_OTA_IMG_PENDING_VERIFY;
}
static void checkRollback() {
  switch (rollback.step(ws.connected(), millis())) {
    case ota::RollbackStep::MarkValid:
      log_i("ota: new image reached the server; marked valid");
      esp_ota_mark_app_valid_cancel_rollback();
      break;
    case ota::RollbackStep::RollBack:
      log_e("ota: new image never reached the server in %u s; rolling back",
            (unsigned)(ota::RollbackGuard::kDeadlineMs / 1000));
      esp_ota_mark_app_invalid_rollback_and_reboot();
      break;
    default:
      break;
  }
}

// ── phones (fix 5 (a)(b)) ────────────────────────────────────────────────────────────────────────────────────────
static bonds::PhoneBonds phoneBonds;
static bonds::PairingWindow pairing;       // B single click: any phone may pair now (F-50)
static_assert(bonds::PairingWindow::kMs == ui::Model::kPairMs, "the screen's countdown bar spans the pairing window");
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
static void applyPolicy() { hid.setPolicy(phoneBonds.policy(modeChar(), pairing.on())); }

/** Pairing mode on (B single click): open advertising, the gate keeps every new link as setup-only (F-50). */
static void startPairing(uint32_t now) {
  pairing.start(now);
  log_i("pairing mode on for %u s (%s)", (unsigned)(bonds::PairingWindow::kMs / 1000), hid.name().c_str());
  applyPolicy();
  toServer(eventJson("button", "pair_on"));
}
/** Pairing mode has ended (the window is already off): restore the policy and report it. */
static void pairingOff(const char* why) {
  log_i("pairing mode off (%s)", why);
  applyPolicy();
  toServer(eventJson("button", "pair_off"));
}
/** Pairing mode off early: a second click, or a phone claimed. (The 120 s timeout comes from pairing.expired().) */
static void endPairing(const char* why) {
  if (!pairing.on()) return;
  pairing.end();
  pairingOff(why);
}

static void recordClaim(const std::string& phone, const bonds::Addr& peer) {
  if (phoneBonds.claim(phone, modeChar(), peer)) saveBonds();
  log_i("bonds: %s/%u is %s", peer.mac.c_str(), peer.type, phone.c_str());
  toServer(eventJson("phone_claimed", phone.c_str()));
  if (pairing.on()) endPairing("phone claimed");  // reapplies the policy
  else applyPolicy();
}

/** The hello name: the Bluetooth name without its mode suffix ("Phonepilot Keyboard F429-A" → "Phonepilot Keyboard F429"). */
static std::string helloName() { return bleHelloName(hid.name()); }

static std::string hello() {
  Hello h;
  h.fw = FW_VERSION;
  h.rigId = settings.rig();
  h.mac = hid.mac();
  h.mode = hid.mode();
  h.bleConnected = hid.connected();
  h.freeHeap = ESP.getFreeHeap();
  h.name = helloName();
  h.hw = display::report();
  h.phones = phoneBonds.phones();
  h.hasActivePhone = phoneBonds.active().has_value();
  if (h.hasActivePhone) h.activePhone = *phoneBonds.active();
  h.peerPhone = peerPhone();
  h.hasSecrets = true;  // always sent from 0.3.5 on: the ids only
  h.secrets = secretStore.phones();
  return helloJson(h);
}

static ui::Local localState();
/** The mDNS name: "Phonepilot Keyboard F429-A" → "phonepilot-f429" (F-57; a host name cannot hold a space). */
static std::string statusHost() { return bleHostName(hid.name()); }

static ExecHooks hooks() {
  ExecHooks h;
  h.restart = [](PointerMode m) {
    toServer(eventJson("mode_changed", modeName(m)));
    restartAt = (millis() + 200) | 1;  // the selection is reapplied in the new mode after the restart
  };
  h.status = [] { toServer(hello()); };
  h.ota = [](const std::string& url, const std::string& sha) { otaUrl = url; otaSha = sha; };
  h.selectPhone = [](const Command& c) {
    if (c.hasKeep && phoneBonds.keepOnly(c.keep)) log_i("bonds: forgot phones the server no longer has");
    if (c.hasKeep && secretStore.keepOnly(c.keep)) {
      log_i("secrets: forgot the codes of phones the server no longer has");
      helloDue = true;
    }
    phoneBonds.select(c.phoneNull ? std::nullopt : std::optional<std::string>(c.phoneId));
    applyPolicy();  // pairing mode, if on, stays on: only a click, its timeout or a claim end it
    return kv.put("bonds", phoneBonds.save());  // false → ack internal: applied now, but lost on the next restart
  };
  h.ui = [](const Command& c) { display::hub(c); };
  h.setHw = [](const hw::Patch& p) { return display::setHw(p); };
  h.action = [](const Command& c) { display::action(c); };
  // F-56. Logs name the phone id only, never the code or its length.
  h.setSecret = [](const std::string& phone, const std::string& code) {
    const secrets::SetResult r = secretStore.set(phone, code);
    if (r == secrets::SetResult::Ok) {
      log_i("secrets: %s for %s", code.empty() ? "forgot the code" : "stored a code", phone.c_str());
      helloDue = true;
    } else {
      log_w("secrets: %s for %s", r == secrets::SetResult::Full ? "no room (16 phones)" : "NVS write failed", phone.c_str());
    }
    return r;
  };
  h.secret = [](const std::string& phone, std::string& code) { return secretStore.get(phone, code); };
  h.secretPeer = [](const std::string& phone) {
    const bool ok = secrets::mayType(phone, peerPhone(), phoneBonds.active());
    if (!ok) log_w("secrets: not typing %s's code: the connected phone is %s", phone.c_str(),
                   peerPhone().empty() ? "unknown and another phone is selected" : peerPhone().c_str());
    return ok;
  };
  return h;
}
static Executor exec(hid, settings, hooks());
static const AckSink wsSink = [](const Ack& a) { toServer(ackJson(a)); };
static const AckSink serialSink = [](const Ack& a) { Serial.println(ackJson(a).c_str()); };

/** Forgets every unlock code (setup `forget`, B held 10 s). */
static void forgetSecrets() {
  if (!secretStore.eraseAll()) log_w("secrets: some codes could not be erased");
  else log_i("secrets: every code forgotten");
  helloDue = true;
}

// A `{…}` CmdEnvelope line runs like a hub command; the line itself is never echoed (it may be a set_secret).
static void serialLine(String& line, bool truncated) {
  line.trim();
  if (blesetup::serialInput(std::string(line.c_str(), line.length()), truncated)) return;  // `setup …` (F-55)
  if (truncated) {
    log_w("serial: line longer than %u characters dropped", (unsigned)bridgesetup::kSerialLineMax);
    return;
  }
  if (line.startsWith("{")) {
    exec.submit(line.c_str(), line.length(), serialSink);
  } else if (line.startsWith("srv ")) {  // srv <origin> <rigId> <bridgeToken>: bench provisioning without the portal
    char o[128], r[65], t[129];
    if (sscanf(line.c_str() + 4, "%127s %64s %128s", o, r, t) == 3 && settings.setServer(o, r, t)) {
      Serial.println("srv ok, restarting");
      restartAt = (millis() + 200) | 1;
    } else {
      Serial.println("srv: usage srv <origin> <rigId> <token>");
    }
  } else if (line == "reboot") {
    restartAt = (millis() + 50) | 1;
  } else if (line == "info") {
    const bonds::Addr id = hid.peerId();
    Serial.printf("name=%s mac=%s mode=%s ble=%d peer=%s id=%s phone=%s active=%s pairing=%d codes=%u rejected=%u wifi=%d "
                  "ip=%s ws=%d reconnects=%u portal=%d srv=%s rig=%s hw=%s heap=%u minheap=%u psram=%u up=%lu\n",
                  hid.name().c_str(), hid.mac().c_str(), modeName(hid.mode()), hid.connected(), hid.peer().c_str(),
                  id.mac.c_str(), peerPhone().c_str(), phoneBonds.active() ? phoneBonds.active()->c_str() : "-",
                  pairing.on(), (unsigned)secretStore.size(), (unsigned)hid.rejected(), WiFi.status() == WL_CONNECTED, WiFi.localIP().toString().c_str(),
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
  if (ota::run(url, sha, cb) == OtaResult::Ok) restartAt = (millis() + 500) | 1;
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
  l.peerPhone = peerPhone();  // the HID peer only; a setup-only link is never the peer (F-47)
  l.phoneSelected = phoneBonds.active().has_value();
  l.pairing = pairing.on();
  l.pairUntil = pairing.until();
  l.selfName = bleSelfName(hid.name());  // the Keyboard's own live name after "Phonepilot Keyboard ", e.g. "3B9D-T"
  l.otaPct = otaPct;
  return l;
}

/** /status.json for the local status page (F-54). */
static std::string statusJson() {
  const ui::Local l = localState();
  statuspage::Snapshot s;
  s.name = hid.name();
  s.fw = FW_VERSION;
  s.mode = modeName(hid.mode());
  s.wifi = WiFi.status() == WL_CONNECTED;
  if (s.wifi) {
    s.ssid = WiFi.SSID().c_str();
    s.ip = WiFi.localIP().toString().c_str();
    s.rssi = WiFi.RSSI();
  }
  s.host = statusHost();
  switch (l.server) {
    case ui::Server::Online: s.server = "online"; break;
    case ui::Server::Failed: s.server = "failed"; break;
    case ui::Server::Unset: s.server = "unset"; break;
    default: s.server = "connecting"; break;
  }
  s.serverHost = settings.srv();
  s.rig = settings.rig();
  s.reconnects = ws.reconnects();
  s.ble = hid.connected();
  if (s.ble) s.peer = hid.peer();
  s.peerPhone = peerPhone();
  if (phoneBonds.active()) s.activePhone = *phoneBonds.active();
  s.pairing = pairing.on();
  s.pairingLeftS = pairing.leftMs(millis()) / 1000;
  s.hwJson = hw::reportJson(display::report());
  s.upS = millis() / 1000;
  s.heap = ESP.getFreeHeap();
  s.minHeap = ESP.getMinFreeHeap();
  s.psram = ESP.getPsramSize();
  return statuspage::json(s);
}

static void onBleChange(bool up) {
  exec.onBleChange(up);
  if (up) {
    const bonds::Addr id = hid.peerId();
    const bonds::LinkPolicy pol = phoneBonds.policy(modeChar(), pairing.on());
    const std::string owner = phoneBonds.phoneFor(modeChar(), id);
    if (owner.empty() && pol.kind == bonds::Filter::NewFor && !pol.target.empty()) {
      // select_phone named a phone with no bond here: this new bond is that phone (also without a setup claim,
      // e.g. an iPhone pairing in Settings).
      recordClaim(pol.target, id);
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
    case ui::ButtonEvent::Single:  // toggles pairing mode (F-49)
      display::button(e);
      if (pairing.on()) endPairing("button"); else startPairing(now);
      break;
    case ui::ButtonEvent::Double:  // the status card
      display::button(e);
      toServer(eventJson("button", "status"));
      break;
    case ui::ButtonEvent::Forget:
      log_w("B held %u s: erasing Wi-Fi, server settings and unlock codes", (unsigned)(ui::ButtonLogic::kForgetMs / 1000));
      provisioning::forget();
      forgetSecrets();
      restartAt = (millis() + 300) | 1;
      break;
    default:
      break;
  }
}

void setup() {
  // A setup line over USB (set_server) can be ~400 bytes and arrives while loop() may be busy in a TLS handshake: the
  // default 256-byte receive buffer would drop its tail (F-55).
  Serial.setRxBufferSize(1024);
  Serial.begin(115200);
  rollback.begin(imagePendingVerify());
  if (rollback.pending()) log_w("ota: new image pending verification");
  pinMode(hw::kButtonPin, INPUT_PULLUP);  // B (BOOT) is read only; it is a strapping pin at reset, never driven
  kv.begin();
  settings.load();
  secretStore.load();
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
  sd.name = helloName;
  sd.pairing = [] { return pairing.on(); };
  sd.forgetSecrets = forgetSecrets;
  sd.pair = [] {  // serial `pair`: what a single B click does when pairing mode is off; nothing when it is on
    if (pairing.on()) return;
    display::button(ui::ButtonEvent::Single);
    startPairing(millis());
  };
  blesetup::begin(sd);
  provisioning::begin(settings);
  statuspage::begin(statusHost(), statusJson);
}

void loop() {
  const uint32_t now = millis();
  hid.loop();
  exec.loop(now);
  if (helloDue) {  // set_secret / keep / forget changed the code list (F-56); after the command's ack
    helloDue = false;
    if (ws.connected()) toServer(hello());
  }
  provisioning::loop(now);
  if (!ws.started() && settings.provisioned() && WiFi.status() == WL_CONNECTED) ws.begin(settings);
  ws.loop(now);
  checkRollback();
  blesetup::loop(millis());
  statuspage::loop(WiFi.status() == WL_CONNECTED, provisioning::portalActive());
  pollButton(now);
  if (pairing.expired(now)) pairingOff("timeout");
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
  static bool bufCut = false;  // the line ran past kSerialLineMax: the rest is dropped and the line refused
  while (Serial.available()) {
    const char c = (char)Serial.read();
    if (c == '\n') {
      serialLine(buf, bufCut);
      buf = "";
      bufCut = false;
    } else if (c != '\r') {
      if (buf.length() < bridgesetup::kSerialLineMax) buf += c; else bufCut = true;
    }
  }
  if (!otaUrl.empty()) runOta();
  if (restartAt && (int32_t)(millis() - restartAt) >= 0) ESP.restart();
  delay(1);
}

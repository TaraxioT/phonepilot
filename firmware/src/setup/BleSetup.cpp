#include "setup/BleSetup.h"
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <algorithm>
#include <deque>
#include <map>
#include <mutex>
#include "hid/BleHid.h"
#include "net/Provisioning.h"
#include "net/WsClient.h"
#include "setup/SetupProto.h"
#include "store/Settings.h"

using bridgesetup::ServerState;
using bridgesetup::WifiState;

namespace blesetup {
namespace {

constexpr uint32_t kStatusPollMs = 200;      // status is rebuilt this often; notified only when it changes
constexpr uint32_t kRssiRefreshMs = 5000;    // the readable value gets a fresh rssi this often (no notify)
constexpr uint32_t kJoinTimeoutMs = 30000;   // set_wifi without an IP by then → failed / "timeout"
constexpr uint32_t kScanTimeoutMs = 15000;
constexpr size_t kMaxQueued = 4;
constexpr uint8_t kReasonAssocLeave = 8;     // we left the network ourselves (WiFi.begin to a new one, disconnect)

Deps deps;
NimBLEServer* server = nullptr;
NimBLECharacteristic* statusChr = nullptr;
NimBLECharacteristic* networksChr = nullptr;
NimBLECharacteristic* controlChr = nullptr;

std::mutex mu;                       // guards everything below that the BLE host / Wi-Fi event tasks touch
struct Queued {
  bridgesetup::Command cmd;
  bonds::Addr peer;      // identity address of the link that wrote it (claim)
  bool serial = false;   // came in as a `setup` line on the serial console (F-55)
};
std::deque<Queued> queue;
struct Sub { std::string peer; bool on; };
std::map<const NimBLECharacteristic*, std::map<uint16_t, Sub>> subs;
struct {
  WifiState state = WifiState::Unset;
  std::string ssid, err;
} wifi;

int pendingRc = 0;  // BLE host task only: the ATT result of the control write being handled

uint32_t joinDeadline = 0, scanStarted = 0, lastPoll = 0, lastRefresh = 0;
bool scanning = false;
bool serialScan = false;  // a scan_wifi from the serial console is waiting for this scan's result (loop only)
std::string lastKey, lastSerialKey;

/** One whole line on the serial console, in a single write (loop context only). */
void printLine(const std::string& line) {
  std::string out = line;
  out += '\n';
  Serial.write(reinterpret_cast<const uint8_t*>(out.data()), out.size());
}

// ── GATT ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
class ControlCallbacks : public NimBLECharacteristicCallbacks {
  void onWrite(NimBLECharacteristic* c, NimBLEConnInfo& info) override {
    const NimBLEAttValue v = c->getValue();
    bridgesetup::Command cmd;
    const bridgesetup::Parse p = bridgesetup::parseCommand(reinterpret_cast<const char*>(v.data()), v.size(), cmd);
    c->setValue(reinterpret_cast<const uint8_t*>(""), 0);  // write-only, but don't keep passwords or tokens around
    if (p == bridgesetup::Parse::BadJson) { pendingRc = kAttBadJson; return; }
    if (p == bridgesetup::Parse::Invalid) { pendingRc = kAttInvalid; return; }
    std::lock_guard<std::mutex> l(mu);
    if (queue.size() >= kMaxQueued) { pendingRc = kAttBusy; return; }
    std::string id = info.getIdAddress().toString();
    std::transform(id.begin(), id.end(), id.begin(), [](unsigned char ch) { return (char)std::tolower(ch); });
    queue.push_back(Queued{cmd, bonds::Addr{id, (uint8_t)(info.getIdAddress().getType() & 1)}, false});
    log_i("setup command %d from %s", (int)cmd.op, info.getAddress().toString().c_str());
  }
};

class NotifyCallbacks : public NimBLECharacteristicCallbacks {
  void onSubscribe(NimBLECharacteristic* c, NimBLEConnInfo& info, uint16_t subValue) override {
    std::lock_guard<std::mutex> l(mu);
    subs[c][info.getConnHandle()] = Sub{info.getAddress().toString(), (subValue & 1) != 0};
  }
};

ControlCallbacks controlCallbacks;
NotifyCallbacks notifyCallbacks;

/** Sets the readable value and notifies subscribers whose link is still the same peer and encrypted. */
void publish(NimBLECharacteristic* c, const std::string& v, bool notify) {
  c->setValue(reinterpret_cast<const uint8_t*>(v.data()), v.size());
  if (!notify || !server) return;
  std::vector<uint16_t> to;
  {
    std::lock_guard<std::mutex> l(mu);
    for (auto& [handle, sub] : subs[c]) {
      if (!sub.on) continue;
      const NimBLEConnInfo info = server->getPeerInfoByHandle(handle);
      if (info.getConnHandle() != handle || info.getAddress().toString() != sub.peer) { sub.on = false; continue; }
      if (info.isEncrypted()) to.push_back(handle);
    }
  }
  for (uint16_t h : to) c->notify(reinterpret_cast<const uint8_t*>(v.data()), v.size(), h);
}

// ── Wi-Fi state ──────────────────────────────────────────────────────────────────────────────────────────────────────
std::string storedSsid() {
  wifi_config_t conf{};
  if (esp_wifi_get_config(WIFI_IF_STA, &conf) != ESP_OK) return "";
  return std::string(reinterpret_cast<const char*>(conf.sta.ssid), strnlen(reinterpret_cast<const char*>(conf.sta.ssid), 32));
}

void onWifiEvent(arduino_event_id_t e, arduino_event_info_t info) {
  switch (e) {
    case ARDUINO_EVENT_WIFI_STA_START: {
      const std::string ssid = storedSsid();
      std::lock_guard<std::mutex> l(mu);
      if (wifi.state == WifiState::Unset && !ssid.empty()) { wifi.state = WifiState::Connecting; wifi.ssid = ssid; }
      break;
    }
    case ARDUINO_EVENT_WIFI_STA_GOT_IP: {
      std::lock_guard<std::mutex> l(mu);
      wifi.state = WifiState::Connected;
      wifi.err.clear();
      joinDeadline = 0;
      break;
    }
    case ARDUINO_EVENT_WIFI_STA_LOST_IP: {
      std::lock_guard<std::mutex> l(mu);
      if (wifi.state == WifiState::Connected) wifi.state = WifiState::Connecting;
      break;
    }
    case ARDUINO_EVENT_WIFI_STA_DISCONNECTED: {
      const uint8_t reason = info.wifi_sta_disconnected.reason;
      if (reason == kReasonAssocLeave) break;
      std::lock_guard<std::mutex> l(mu);
      if (wifi.state == WifiState::Unset) break;
      // A drop from a working network is retried by the driver ("connecting"); a join that never worked failed.
      wifi.state = wifi.state == WifiState::Connected ? WifiState::Connecting : WifiState::Failed;
      wifi.err = bridgesetup::wifiReasonErr(reason);
      if (wifi.state == WifiState::Failed) joinDeadline = 0;
      break;
    }
    default:
      break;
  }
}

// ── commands ─────────────────────────────────────────────────────────────────────────────────────────────────────────
void finishScan(int n) {
  std::vector<bridgesetup::RawNetwork> nets;
  for (int i = 0; i < n; i++)
    nets.push_back({WiFi.SSID(i).c_str(), (int)WiFi.RSSI(i), WiFi.encryptionType(i) != WIFI_AUTH_OPEN});
  if (n >= 0) WiFi.scanDelete();
  scanning = false;
  const std::string json = bridgesetup::networksJson(std::move(nets));
  log_i("scan: %d found, %u bytes", n, (unsigned)json.size());
  publish(networksChr, json, true);
  if (serialScan) printLine(bridgesetup::serialNetworksLine(json));
  serialScan = false;
}

bridgesetup::Status status();
std::string serialName() { return deps.name ? deps.name() : ""; }
bool serialPairing() { return deps.pairing && deps.pairing(); }

void run(const bridgesetup::Command& c, const bonds::Addr& peer, bool fromSerial, uint32_t now) {
  switch (c.op) {
    case bridgesetup::Op::ScanWifi: {
      if (fromSerial) serialScan = true;
      if (scanning) break;  // the running scan answers this one too
      const int16_t r = WiFi.scanNetworks(true /* async */, false /* no hidden */);
      if (r == WIFI_SCAN_RUNNING) { scanning = true; scanStarted = now; }
      else finishScan(r >= 0 ? r : 0);
      break;
    }
    case bridgesetup::Op::SetWifi: {
      log_i("setup: join %s", c.ssid.c_str());
      provisioning::stopPortal();
      if (scanning) { esp_wifi_scan_stop(); WiFi.scanDelete(); scanning = false; serialScan = false; }
      {
        std::lock_guard<std::mutex> l(mu);
        wifi.state = WifiState::Connecting;
        wifi.ssid = c.ssid;
        wifi.err.clear();
        joinDeadline = (now + kJoinTimeoutMs) | 1;
      }
      WiFi.persistent(true);  // the driver keeps the network in NVS; WiFiManager reads the same entry at boot
      WiFi.mode(WIFI_STA);
      WiFi.begin(c.ssid.c_str(), c.password.empty() ? nullptr : c.password.c_str());
      break;
    }
    case bridgesetup::Op::SetServer: {
      if (!deps.settings->setServer(c.origin, c.rigId, c.bridgeToken)) { log_w("setup: server rejected"); break; }
      log_i("setup: server %s rig %s", deps.settings->srv().c_str(), c.rigId.c_str());
      if (WiFi.status() == WL_CONNECTED) provisioning::stopPortal();  // the portal was only waiting for these fields
      deps.ws->reconfigure(*deps.settings);  // not started yet: main starts it once Wi-Fi is up
      break;
    }
    case bridgesetup::Op::Reboot:
      log_i("setup: reboot");
      deps.restart(300);
      break;
    case bridgesetup::Op::Forget:
      log_w("setup: forget Wi-Fi, server and unlock codes (bonds kept)");
      provisioning::forget();
      if (deps.forgetSecrets) deps.forgetSecrets();
      deps.restart(300);
      break;
    case bridgesetup::Op::Claim:
      log_i("setup: %s claims to be %s", peer.mac.c_str(), c.phoneId.c_str());
      if (deps.claim) deps.claim(c.phoneId, peer);
      break;
    case bridgesetup::Op::Status: {  // serial only
      const bridgesetup::Status s = status();
      const std::string name = serialName();
      const bool pairing = serialPairing();
      lastSerialKey = bridgesetup::serialStatusJson(s, name, pairing, false);
      printLine(bridgesetup::serialStatusLine(s, name, pairing));
      break;
    }
    case bridgesetup::Op::Pair:  // serial only; the next status poll prints the new pairing state
      log_i("setup: pairing mode from the serial console");
      if (deps.pair) deps.pair();
      break;
  }
}

bridgesetup::Status status() {
  bridgesetup::Status s;
  s.fw = FW_VERSION;
  s.mode = deps.hid->mode();
  std::string wifiErr;
  {
    std::lock_guard<std::mutex> l(mu);
    s.wifi = wifi.state;
    s.ssid = wifi.ssid;
    wifiErr = wifi.err;
  }
  if (s.wifi == WifiState::Connected) {
    s.ssid = WiFi.SSID().c_str();
    s.ip = WiFi.localIP().toString().c_str();
    s.hasRssi = true;
    s.rssi = WiFi.RSSI();
  }
  const bridgesetup::ServerTracker& t = deps.ws->server();
  if (!deps.settings->provisioned()) s.server = ServerState::Unset;
  else if (!deps.ws->started() || t.state() == ServerState::Unset) s.server = ServerState::Connecting;
  else s.server = t.state();
  s.rigId = deps.settings->rig();
  if (s.wifi != WifiState::Connected && !wifiErr.empty()) s.err = wifiErr;
  else if (s.server == ServerState::AuthFailed || s.server == ServerState::Unreachable) s.err = t.err();
  s.bleConnected = deps.hid->connected();
  if (deps.peerPhone) s.phoneId = deps.peerPhone();
  return s;
}

}  // namespace

void attach(NimBLEServer* srv) {
  server = srv;
  NimBLEService* svc = srv->createService(kServiceUuid);
  statusChr = svc->createCharacteristic(kStatusUuid, NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC | NIMBLE_PROPERTY::NOTIFY,
                                        bridgesetup::kMaxValueBytes);
  networksChr = svc->createCharacteristic(kNetworksUuid,
                                          NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC | NIMBLE_PROPERTY::NOTIFY,
                                          bridgesetup::kMaxValueBytes);
  controlChr = svc->createCharacteristic(kControlUuid, NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC,
                                         bridgesetup::kMaxValueBytes);
  statusChr->setCallbacks(&notifyCallbacks);
  networksChr->setCallbacks(&notifyCallbacks);
  controlChr->setCallbacks(&controlCallbacks);
  networksChr->setValue(std::string("{\"networks\":[]}"));  // the server registers the service when it starts
}

void begin(const Deps& d) {
  deps = d;
  WiFi.onEvent(onWifiEvent);
  if (statusChr) {
    const bridgesetup::Status s = status();
    lastKey = bridgesetup::statusJson(s, false);
    lastSerialKey = bridgesetup::serialStatusJson(s, serialName(), serialPairing(), false);
    publish(statusChr, bridgesetup::statusJson(s), false);
  }
}

void loop(uint32_t now) {
  if (!statusChr) return;
  for (;;) {
    Queued q;
    {
      std::lock_guard<std::mutex> l(mu);
      if (queue.empty()) break;
      q = queue.front();
      queue.pop_front();
    }
    run(q.cmd, q.peer, q.serial, now);
  }
  if (scanning) {
    const int16_t n = WiFi.scanComplete();
    if (n >= 0) finishScan(n);
    else if (n == WIFI_SCAN_FAILED || (int32_t)(now - scanStarted) > (int32_t)kScanTimeoutMs) finishScan(0);
  }
  {
    std::lock_guard<std::mutex> l(mu);
    if (joinDeadline && wifi.state == WifiState::Connecting && (int32_t)(now - joinDeadline) > 0) {
      wifi.state = WifiState::Failed;
      wifi.err = "timeout";
      joinDeadline = 0;
    }
  }
  if ((int32_t)(now - lastPoll) < (int32_t)kStatusPollMs) return;
  lastPoll = now;
  const bridgesetup::Status s = status();
  const std::string key = bridgesetup::statusJson(s, false);
  const bool changed = key != lastKey;
  if (changed || (int32_t)(now - lastRefresh) >= (int32_t)kRssiRefreshMs) {
    lastKey = key;
    lastRefresh = now;
    publish(statusChr, bridgesetup::statusJson(s), changed);
  }
  // Serial: the same change detection (no rssi) plus name and pairing; the line doubles as the status log.
  const std::string name = serialName();
  const bool pairing = serialPairing();
  const std::string serialKey = bridgesetup::serialStatusJson(s, name, pairing, false);
  if (serialKey != lastSerialKey) {
    lastSerialKey = serialKey;
    printLine(bridgesetup::serialStatusLine(s, name, pairing));
  }
}

bool serialInput(const std::string& line, bool truncated) {
  bridgesetup::Command cmd;
  const bridgesetup::SerialLine p = bridgesetup::parseSerialLine(line, truncated, cmd);
  if (p == bridgesetup::SerialLine::NotSetup) return false;
  if (p != bridgesetup::SerialLine::Ok) { printLine(bridgesetup::serialErrLine(p)); return true; }
  bool busy;
  {
    std::lock_guard<std::mutex> l(mu);
    busy = queue.size() >= kMaxQueued;
    if (!busy) queue.push_back(Queued{cmd, bonds::Addr{}, true});
  }
  if (busy) { printLine(bridgesetup::serialBusyLine()); return true; }
  log_i("setup command %s from serial", bridgesetup::opName(cmd.op));
  printLine(bridgesetup::serialOkLine(cmd.op));
  return true;
}

WifiState wifiState() {
  std::lock_guard<std::mutex> l(mu);
  return wifi.state;
}

}  // namespace blesetup

// Called by the patched NimBLEServer::handleGattEvent right after a characteristic write (scripts/patch_nimble.py).
extern "C" int nimble_arduino_write_status(void* att) {
  if (!blesetup::controlChr || att != static_cast<NimBLELocalValueAttribute*>(blesetup::controlChr)) return 0;
  const int rc = blesetup::pendingRc;
  blesetup::pendingRc = 0;
  return rc;
}

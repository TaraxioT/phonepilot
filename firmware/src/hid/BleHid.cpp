#include "hid/BleHid.h"
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>
#include <esp_mac.h>
#include "hid/ReportMap.h"
#include "hid/AdvPayload.h"
#include <algorithm>

static bonds::Addr toAddr(const NimBLEAddress& a) {
  // Identity addresses come back as public (0) / random static (1), or the *_ID variants (2/3) in some paths.
  std::string s = a.toString();  // "aa:bb:…" (NimBLE's default format; lower-cased in case it was built uppercase)
  std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return (char)std::tolower(c); });
  return bonds::Addr{s, (uint8_t)(a.getType() & 1)};
}

namespace {
constexpr uint16_t kVendorEspressifBt = 0x02E5;  // Bluetooth SIG company id (PnP vendor source 0x01)

class ServerCallbacks : public NimBLEServerCallbacks {
 public:
  explicit ServerCallbacks(BleHid& h) : hid_(h) {}
  void onConnect(NimBLEServer* s, NimBLEConnInfo& info) override {
    log_i("BLE connect %s", info.getAddress().toString().c_str());
    // HID hosts usually pick 15–30 ms; ask for 7.5–15 ms so 15 ms report spacing is not throttled.
    s->updateConnParams(info.getConnHandle(), 6, 12, 0, 400);
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo& info, int reason) override {
    log_i("BLE disconnect %s reason 0x%x", info.getAddress().toString().c_str(), reason);
    hid_.setLink(false, "");
    NimBLEDevice::startAdvertising();
  }
  void onAuthenticationComplete(NimBLEConnInfo& info) override {
    log_i("BLE auth encrypted=%d bonded=%d id=%s", info.isEncrypted(), info.isBonded(), info.getIdAddress().toString().c_str());
    if (!info.isEncrypted()) return;
    const bonds::Addr id = toAddr(info.getIdAddress());
    if (!hid_.admits(id)) {
      // select_phone picked another phone (or attach mode wants a new one): this bond may not stay.
      log_i("BLE gate: dropping %s/%u", id.mac.c_str(), id.type);
      hid_.countRejected();
      if (NimBLEServer* s = hid_.server()) s->disconnect(info.getConnHandle());
      return;
    }
    hid_.admitted();
    hid_.setLink(true, info.getAddress().toString(), id);
  }
 private:
  BleHid& hid_;
};
}  // namespace

bool BleHid::begin(PointerMode m) {
  mode_ = m;
  uint8_t mac[6];
  esp_read_mac(mac, ESP_MAC_BT);
  name_ = bleName(mac, m);
  uint8_t base[6];
  esp_read_mac(base, ESP_MAC_WIFI_STA);
  char buf[18];
  snprintf(buf, sizeof buf, "%02x:%02x:%02x:%02x:%02x:%02x", base[0], base[1], base[2], base[3], base[4], base[5]);
  mac_ = buf;

  if (!NimBLEDevice::init(name_)) return false;
  uint8_t addr[6];
  modeAddress(mac, m, addr);
  NimBLEDevice::setOwnAddrType(BLE_OWN_ADDR_RANDOM);
  NimBLEDevice::setOwnAddr(addr);
  NimBLEDevice::setSecurityAuth(true, false, true);  // bonding, no MITM (Just Works), secure connections
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);
  NimBLEDevice::setPower(9);
  NimBLEDevice::setMTU(517);  // setup values are JSON up to 512 bytes (contracts/src/setup.ts)

  server_ = NimBLEDevice::createServer();
  server_->setCallbacks(new ServerCallbacks(*this), true);
  server_->advertiseOnDisconnect(false);  // ServerCallbacks restarts advertising

  auto* dev = new NimBLEHIDDevice(server_);
  dev->setManufacturer("esp-auto");
  dev->setPnp(0x01, kVendorEspressifBt, 0x0100 + (uint16_t)m, 0x0100);
  dev->setHidInfo(0x00, 0x02);  // country 0, normally connectable
  const uint8_t* map;
  size_t len;
  uint8_t ptrId;
  switch (m) {
    case PointerMode::Touch: map = hid::kTouchMap; len = sizeof hid::kTouchMap; ptrId = hid::kReportPointerAbs; break;
    case PointerMode::AbsMouse: map = hid::kAbsMouseMap; len = sizeof hid::kAbsMouseMap; ptrId = hid::kReportPointerAbs; break;
    default: map = hid::kRelMouseMap; len = sizeof hid::kRelMouseMap; ptrId = hid::kReportPointerRel; break;
  }
  dev->setReportMap(const_cast<uint8_t*>(map), (uint16_t)len);
  kbd_ = dev->getInputReport(hid::kReportKeyboard);
  dev->getOutputReport(hid::kReportKeyboard);  // LED output, ignored
  cons_ = dev->getInputReport(hid::kReportConsumer);
  ptr_ = dev->getInputReport(ptrId);
  dev->setBatteryLevel(100);
  if (addServices) addServices(server_);
  server_->start();

  auto* adv = NimBLEDevice::getAdvertising();
  adv->enableScanResponse(!scanResponseUuid.empty());
  applyAdvData();
  const bool ok = adv->start();
  log_i("BLE HID %s mode=%s adv=%d", name_.c_str(), modeName(m), ok);
  return ok;
}

advert::State BleHid::advState() const {
  if (advFiltered_.load()) return advert::State::Filtered;
  std::lock_guard<std::mutex> l(mu_);
  return policy_.kind == bonds::Filter::NewFor ? advert::State::Attach : advert::State::Open;
}

// Writes the advert and scan response from advert::build (the one place that decides what goes on air). Must run while
// not advertising; every path that stops advertising calls it again before restarting, so the setup UUID in the scan
// response cannot be lost to a filter change, an attach window or a policy swap.
bool BleHid::applyAdvData() {
  const advert::Payload pl = advert::build(mode_, name_, scanResponseUuid, advState());
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  NimBLEAdvertisementData ad;
  ad.addData(pl.adv);
  bool ok = adv->setAdvertisementData(ad);
  if (!pl.scan.empty()) {
    NimBLEAdvertisementData sr;
    sr.addData(pl.scan);
    ok = adv->setScanResponseData(sr) && ok;
  }
  if (!ok) log_w("BLE advertising data not applied");
  return ok;
}

void BleHid::setLink(bool up, const std::string& peer, const bonds::Addr& id) {
  {
    std::lock_guard<std::mutex> l(mu_);
    peer_ = peer;
    peerId_ = up ? id : bonds::Addr{};
  }
  ready_.store(up);
  changed_.store(true);
}

std::string BleHid::peer() const {
  std::lock_guard<std::mutex> l(mu_);
  return peer_;
}

bonds::Addr BleHid::peerId() const {
  std::lock_guard<std::mutex> l(mu_);
  return peerId_;
}

bool BleHid::admits(const bonds::Addr& id) const {
  std::lock_guard<std::mutex> l(mu_);
  return bonds::admit(policy_, id);
}

bool BleHid::isBonded(const bonds::Addr& a) const { return NimBLEDevice::isBonded(NimBLEAddress(a.mac, a.type)); }

void BleHid::setPolicy(const bonds::LinkPolicy& p) {
  {
    std::lock_guard<std::mutex> l(mu_);
    policy_ = p;
  }
  if (!server_) return;
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  const bool wasAdvertising = adv->isAdvertising();
  if (wasAdvertising) adv->stop();  // the white list cannot change while advertising
  bool filtered = false;
  if (p.kind == bonds::Filter::Only && !p.allow.empty()) {
    filtered = true;
    // Add the allowed identities first, then remove the rest, so the list is never empty on the way.
    for (const bonds::Addr& a : p.allow)
      if (!NimBLEDevice::whiteListAdd(NimBLEAddress(a.mac, a.type))) filtered = false;
    for (int i = (int)NimBLEDevice::getWhiteListCount() - 1; i >= 0; i--) {
      const NimBLEAddress w = NimBLEDevice::getWhiteListAddress((size_t)i);
      if (std::find(p.allow.begin(), p.allow.end(), toAddr(w)) == p.allow.end()) NimBLEDevice::whiteListRemove(w);
    }
    if (!filtered) log_w("BLE white list update failed; the gate alone filters links");
  }
  cycle_.start(millis(), filtered);
  adv->setScanFilter(false, filtered);  // scan requests stay open: the setup service UUID is in the scan response
  advFiltered_.store(filtered);
  if (!adv->isAdvertising()) applyAdvData();
  // Drop every encrypted link the new policy does not admit (unencrypted ones meet the gate when they encrypt).
  for (uint16_t h : server_->getPeerDevices()) {
    const NimBLEConnInfo info = server_->getPeerInfoByHandle(h);
    if (info.isEncrypted() && !bonds::admit(p, toAddr(info.getIdAddress()))) {
      log_i("BLE policy: dropping %s", info.getIdAddress().toString().c_str());
      server_->disconnect(h);
    }
  }
  // Advertise again unless a link is up (onDisconnect restarts it for the ones just dropped).
  if (wasAdvertising || server_->getConnectedCount() == 0) NimBLEDevice::startAdvertising();
  log_i("BLE policy kind=%d allow=%u deny=%u filtered=%d", (int)p.kind, (unsigned)p.allow.size(), (unsigned)p.deny.size(), filtered);
}

void BleHid::setAdvFilter(bool on) {
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  const bool was = adv->isAdvertising();
  if (was) adv->stop();
  adv->setScanFilter(false, on);  // scan requests stay open: the setup service UUID is in the scan response
  advFiltered_.store(on);
  if (!adv->isAdvertising()) applyAdvData();
  if (was || (server_ && server_->getConnectedCount() == 0)) NimBLEDevice::startAdvertising();
}

void BleHid::loop() {
  if (filterWorked_.exchange(false)) cycle_.verified();
  // Open/filtered advertising windows until the white list is seen to work (F-36); only while nobody is connected.
  if (server_ && server_->getConnectedCount() == 0) {
    const bool want = cycle_.filtered(millis());
    if (want != advFiltered_.load()) setAdvFilter(want);
  }
  if (!changed_.exchange(false)) return;
  const bool up = ready_.load();
  if (up == reported_) return;
  reported_ = up;
  if (onConnChange) onConnChange(up);
}

void BleHid::key(uint8_t usage, uint8_t mods) {
  uint8_t r[hid::kKeyboardReportLen];
  hid::buildKeyboard(mods, usage, r);
  if (kbd_ && connected()) kbd_->notify(r, sizeof r);
}

void BleHid::consumer(uint16_t usage) {
  uint8_t r[hid::kConsumerReportLen];
  hid::buildConsumer(usage, r);
  if (cons_ && connected()) cons_->notify(r, sizeof r);
}

void BleHid::touch(bool down, uint16_t x, uint16_t y) {
  lastX_ = x; lastY_ = y;
  uint8_t r[hid::kTouchReportLen];
  hid::buildTouch(down, x, y, r);
  if (ptr_ && connected()) ptr_->notify(r, sizeof r);
}

void BleHid::absMouse(uint8_t buttons, uint16_t x, uint16_t y) {
  lastX_ = x; lastY_ = y;
  uint8_t r[hid::kAbsMouseReportLen];
  hid::buildAbsMouse(buttons, x, y, r);
  if (ptr_ && connected()) ptr_->notify(r, sizeof r);
}

void BleHid::relMouse(uint8_t buttons, int8_t dx, int8_t dy) {
  uint8_t r[hid::kRelMouseReportLen];
  hid::buildRelMouse(buttons, dx, dy, r);
  if (ptr_ && connected()) ptr_->notify(r, sizeof r);
}

void BleHid::releaseAll() {
  key(0, 0);
  consumer(0);
  switch (mode_) {
    case PointerMode::Touch: touch(false, lastX_, lastY_); break;
    case PointerMode::AbsMouse: absMouse(0, lastX_, lastY_); break;
    default: relMouse(0, 0, 0); break;
  }
}

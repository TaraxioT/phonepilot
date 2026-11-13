#include "hid/BleHid.h"
#include <Arduino.h>
#include <NimBLEDevice.h>
#include <NimBLEHIDDevice.h>
#include <esp_mac.h>
#include "hid/ReportMap.h"

namespace {
constexpr uint16_t kAppearanceKeyboard = 0x03C1, kAppearanceMouse = 0x03C2;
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
    log_i("BLE auth encrypted=%d bonded=%d", info.isEncrypted(), info.isBonded());
    if (info.isEncrypted()) hid_.setLink(true, info.getAddress().toString());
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
  adv->setAppearance(m == PointerMode::Touch ? kAppearanceKeyboard : kAppearanceMouse);
  adv->addServiceUUID(dev->getHidService()->getUUID());
  adv->setName(name_);
  // flags + appearance + HID UUID + name fill the 31-byte advert; the setup UUID goes in the scan response.
  if (!scanResponseUuid.empty()) {
    NimBLEAdvertisementData sr;  // after setName(): with scan responses on, setName would write the name here instead
    sr.setCompleteServices(NimBLEUUID(scanResponseUuid));
    adv->enableScanResponse(true);
    adv->setScanResponseData(sr);
  } else {
    adv->enableScanResponse(false);
  }
  const bool ok = adv->start();
  log_i("BLE HID %s mode=%s adv=%d", name_.c_str(), modeName(m), ok);
  return ok;
}

void BleHid::setLink(bool up, const std::string& peer) {
  peer_ = peer;
  ready_.store(up);
  changed_.store(true);
}

std::string BleHid::peer() const { return peer_; }

void BleHid::loop() {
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

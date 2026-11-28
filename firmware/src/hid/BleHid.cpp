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
    log_i("BLE connect %s handle=%u interval=%u latency=%u timeout=%u", info.getAddress().toString().c_str(),
          info.getConnHandle(), info.getConnInterval(), info.getConnLatency(), info.getConnTimeout());
    if (!hid_.linkUp(info.getConnHandle(), info.getAddress().toString())) {
      log_i("BLE connect: both slots taken, dropping handle=%u", info.getConnHandle());
      s->disconnect(info.getConnHandle());
      return;
    }
    // No connection parameter request (F-58): the phone (central) picks them. Asking here, before encryption, collided
    // with the iPhone's own update and asserted the closed BT controller (lld_con.c 3275, core 0 interrupt WDT).
  }
  void onConnParamsUpdate(NimBLEConnInfo& info) override {
    log_i("BLE conn params handle=%u interval=%u (x1.25 ms) latency=%u timeout=%u (x10 ms)", info.getConnHandle(),
          info.getConnInterval(), info.getConnLatency(), info.getConnTimeout());
  }
  void onDisconnect(NimBLEServer*, NimBLEConnInfo& info, int reason) override {
    log_i("BLE disconnect %s handle=%u reason 0x%x", info.getAddress().toString().c_str(), info.getConnHandle(), reason);
    hid_.linkDown(info.getConnHandle());  // loop() restarts advertising (bonds::planAdvertising)
  }
  void onAuthenticationComplete(NimBLEConnInfo& info) override {
    log_i("BLE auth encrypted=%d bonded=%d id=%s interval=%u latency=%u timeout=%u", info.isEncrypted(), info.isBonded(),
          info.getIdAddress().toString().c_str(), info.getConnInterval(), info.getConnLatency(), info.getConnTimeout());
    if (!info.isEncrypted()) {
      // Usually a phone that still holds a bond this Clicker no longer has (key missing): the phone has to forget
      // the Clicker and pair again. The opposite case (the Clicker holds a bond the phone lost) re-pairs by itself:
      // NimBLE-Arduino's BLE_GAP_EVENT_REPEAT_PAIRING handler deletes the old bond and retries (F-50).
      log_w("BLE auth failed for %s: if the phone says it is paired, forget the Clicker on the phone and pair again",
            info.getAddress().toString().c_str());
      return;
    }
    hid_.linkEncrypted(info.getConnHandle(), info.getAddress().toString(), toAddr(info.getIdAddress()));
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
  dev->setManufacturer("Phonepilot");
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
  updateAdvertising(true);
  const bool ok = adv->isAdvertising();
  log_i("BLE HID %s mode=%s adv=%d", name_.c_str(), modeName(m), ok);
  return ok;
}

advert::State BleHid::advState() const {
  if (advFiltered_.load()) return advert::State::Filtered;
  std::lock_guard<std::mutex> l(mu_);
  return policy_.kind == bonds::Filter::NewFor || policy_.pairing ? advert::State::Attach : advert::State::Open;
}

// Writes the advert and scan response from advert::build (the one place that decides what goes on air). Must run while
// not advertising; every path that stops advertising calls it again before restarting, so the setup UUID in the scan
// response cannot be lost to a filter change, pairing mode or a policy swap.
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

void BleHid::syncLocked() {
  const bonds::Link* l = links_.hid();
  hidHandle_.store(l ? l->handle : bonds::kNoHandle);
  ready_.store(l != nullptr);
  gen_.store(links_.generation());
}

void BleHid::disconnect(const std::vector<uint16_t>& handles, const char* why) {
  if (!server_) return;
  for (uint16_t h : handles) {
    log_i("BLE dropping handle=%u (%s)", h, why);
    server_->disconnect(h);
  }
}

bool BleHid::linkUp(uint16_t handle, const std::string& peer) {
  std::lock_guard<std::mutex> l(mu_);
  return links_.connected(handle, peer, advFiltered_.load());
}

void BleHid::linkDown(uint16_t handle) {
  bonds::Reconciled r;
  {
    std::lock_guard<std::mutex> l(mu_);
    links_.disconnected(handle);
    r = links_.reconcile(policy_);  // the HID slot may be free now: an admitted setup link takes it
    for (uint16_t h : r.promoted)
      if (const bonds::Link* k = links_.find(h)) log_i("BLE setup-only %s promoted to HID peer", k->id.mac.c_str());
    syncLocked();
  }
  disconnect(r.drop, "policy");
}

bonds::Verdict BleHid::linkEncrypted(uint16_t handle, const std::string& peer, const bonds::Addr& id) {
  bonds::Verdict v;
  bool viaFilter, pairing;
  {
    std::lock_guard<std::mutex> l(mu_);
    const bonds::Link* k = links_.find(handle);
    viaFilter = k && k->viaFilter;
    pairing = policy_.pairing;
    v = links_.encrypted(handle, peer, id, policy_, millis());
    syncLocked();
  }
  switch (v) {
    case bonds::Verdict::Hid:
      log_i("BLE gate: HID peer %s/%u", id.mac.c_str(), id.type);
      if (viaFilter) filterWorked_.store(true);  // an allowed phone came in through the white list (F-36)
      break;
    case bonds::Verdict::Setup:
      log_i("BLE gate: setup-only %s/%u (%u s to be selected)%s", id.mac.c_str(), id.type,
            (unsigned)(bonds::kSetupLinkMs / 1000), pairing ? " [pairing mode]" : "");
      break;
    case bonds::Verdict::Drop:
      // A known phone that is not selected, outside pairing mode: this bond may not stay.
      log_i("BLE gate: dropping %s/%u", id.mac.c_str(), id.type);
      rejected_++;
      if (server_) server_->disconnect(handle);
      break;
  }
  return v;
}

std::string BleHid::peer() const {
  std::lock_guard<std::mutex> l(mu_);
  const bonds::Link* k = links_.hid();
  return k ? k->peer : "";
}

bonds::Addr BleHid::peerId() const {
  std::lock_guard<std::mutex> l(mu_);
  const bonds::Link* k = links_.hid();
  return k ? k->id : bonds::Addr{};
}

bool BleHid::isBonded(const bonds::Addr& a) const { return NimBLEDevice::isBonded(NimBLEAddress(a.mac, a.type)); }

void BleHid::setPolicy(const bonds::LinkPolicy& p) {
  bonds::Reconciled r;
  {
    std::lock_guard<std::mutex> l(mu_);
    policy_ = p;
    // An HID peer the new policy does not admit is dropped; an admitted setup-only link takes the free HID slot
    // (select_phone for the phone that just claimed over a setup link). Setup links otherwise wait for their timeout.
    r = links_.reconcile(p);
    for (uint16_t h : r.promoted)
      if (const bonds::Link* k = links_.find(h)) log_i("BLE setup-only %s promoted to HID peer", k->id.mac.c_str());
    syncLocked();
  }
  if (!server_) return;
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  if (adv->isAdvertising()) adv->stop();  // the white list cannot change while advertising
  bool filtered = false;
  if (bonds::wantsFilter(p)) {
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
  disconnect(r.drop, "policy");
  // Advertising follows bonds::planAdvertising: filtered only while no link is open (F-36, F-47).
  updateAdvertising(true);
  log_i("BLE policy kind=%d allow=%u deny=%u owned=%u filter=%d pairing=%d", (int)p.kind, (unsigned)p.allow.size(),
        (unsigned)p.deny.size(), (unsigned)p.owned.size(), filtered, p.pairing);
}

void BleHid::updateAdvertising(bool force) {
  if (!server_) return;
  const uint32_t now = millis();
  size_t n;
  {
    std::lock_guard<std::mutex> l(mu_);
    n = links_.count();
  }
  const bonds::AdvPlan want = bonds::planAdvertising(n, cycle_, now);
  NimBLEAdvertising* adv = NimBLEDevice::getAdvertising();
  const bool on = adv->isAdvertising();
  if (!force && on == want.advertise && (!on || want.filtered == advFiltered_.load())) {
    if (!on && advLoggedOn_) log_i("BLE adv off links=%u", (unsigned)n);  // a connection stopped it (both slots used)
    advLoggedOn_ = on;
    return;
  }
  // A start that failed (e.g. right as a connection lands) is retried once a second, not every loop.
  if (!force && want.advertise && !on && advRetryAt_ && (int32_t)(now - advRetryAt_) < 0) return;
  if (on) adv->stop();
  if (!want.advertise) {
    advRetryAt_ = 0;
    if (advLoggedOn_ || force) log_i("BLE adv off links=%u", (unsigned)n);
    advLoggedOn_ = false;
    return;
  }
  adv->setScanFilter(false, want.filtered);  // scan requests stay open: the setup service UUID is in the scan response
  advFiltered_.store(want.filtered);
  applyAdvData();
  if (NimBLEDevice::startAdvertising()) {
    advRetryAt_ = 0;
    advFailLogged_ = false;
    advLoggedOn_ = true;
    log_i("BLE adv on links=%u filtered=%d", (unsigned)n, want.filtered);
  } else {
    advRetryAt_ = (now + 1000) | 1;
    advLoggedOn_ = false;
    if (!advFailLogged_) log_w("BLE adv start failed links=%u filtered=%d; retrying", (unsigned)n, want.filtered);
    advFailLogged_ = true;
  }
}

void BleHid::loop() {
  if (filterWorked_.exchange(false)) cycle_.verified();
  std::vector<uint16_t> expired;
  {
    std::lock_guard<std::mutex> l(mu_);
    expired = links_.expire(millis());
    for (uint16_t h : expired)
      if (const bonds::Link* k = links_.find(h))
        log_i("BLE setup-only %s timed out after %u s", k->id.mac.c_str(), (unsigned)(bonds::kSetupLinkMs / 1000));
    if (!expired.empty()) syncLocked();
  }
  disconnect(expired, "setup-only timeout");
  // On/off by link count, and the F-36 open/filtered windows while no link is open.
  updateAdvertising(false);
  // Report HID peer changes in loop context; a swap (select_phone promoting a setup link) reports down, then up.
  const uint32_t g = gen_.load();
  if (g == reportedGen_) return;
  reportedGen_ = g;
  const bool up = ready_.load();
  if (reported_) {
    reported_ = false;
    if (onConnChange) onConnChange(false);
  }
  if (up) {
    reported_ = true;
    if (onConnChange) onConnChange(true);
  }
}

void BleHid::key(uint8_t usage, uint8_t mods) {
  uint8_t r[hid::kKeyboardReportLen];
  hid::buildKeyboard(mods, usage, r);
  if (const uint16_t h = hidHandle_.load(); kbd_ && h != bonds::kNoHandle) kbd_->notify(r, sizeof r, h);
}

void BleHid::consumer(uint16_t usage) {
  uint8_t r[hid::kConsumerReportLen];
  hid::buildConsumer(usage, r);
  if (const uint16_t h = hidHandle_.load(); cons_ && h != bonds::kNoHandle) cons_->notify(r, sizeof r, h);
}

void BleHid::touch(bool down, uint16_t x, uint16_t y) {
  lastX_ = x; lastY_ = y;
  uint8_t r[hid::kTouchReportLen];
  hid::buildTouch(down, x, y, r);
  if (const uint16_t h = hidHandle_.load(); ptr_ && h != bonds::kNoHandle) ptr_->notify(r, sizeof r, h);
}

void BleHid::absMouse(uint8_t buttons, uint16_t x, uint16_t y) {
  lastX_ = x; lastY_ = y;
  uint8_t r[hid::kAbsMouseReportLen];
  hid::buildAbsMouse(buttons, x, y, r);
  if (const uint16_t h = hidHandle_.load(); ptr_ && h != bonds::kNoHandle) ptr_->notify(r, sizeof r, h);
}

void BleHid::relMouse(uint8_t buttons, int8_t dx, int8_t dy) {
  uint8_t r[hid::kRelMouseReportLen];
  hid::buildRelMouse(buttons, dx, dy, r);
  if (const uint16_t h = hidHandle_.load(); ptr_ && h != bonds::kNoHandle) ptr_->notify(r, sizeof r, h);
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

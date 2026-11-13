#include "net/Provisioning.h"
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiManager.h>

namespace provisioning {
namespace {
constexpr int kBootPin = 0;
constexpr uint32_t kResetHoldMs = 5000;
constexpr const char* kApName = "PhoneBridge-Setup";

WiFiManager wm;
Settings* settings = nullptr;
WiFiManagerParameter* pSrv = nullptr;
WiFiManagerParameter* pRig = nullptr;
WiFiManagerParameter* pTok = nullptr;
uint32_t pressedAt = 0;
bool active = false;

void saveParams() {
  std::string srv = pSrv->getValue(), rig = pRig->getValue(), tok = pTok->getValue();
  if (tok.empty()) tok = settings->tok();  // the token field is never pre-filled; empty keeps the old one
  if (settings->setServer(srv, rig, tok)) log_i("provisioned server=%s rig=%s", settings->srv().c_str(), rig.c_str());
  else log_w("server settings incomplete; portal stays available");
}

void openPortal() {
  if (active) return;
  log_i("opening portal %s", kApName);
  wm.startConfigPortal(kApName);
  active = true;
}
}  // namespace

void begin(Settings& s) {
  settings = &s;
  pinMode(kBootPin, INPUT_PULLUP);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);  // modem sleep adds latency to every command; S4 measures with it off
  const std::string origin = s.srv().empty() ? "" : std::string(s.secure() ? "https://" : "http://") + s.srv();
  pSrv = new WiFiManagerParameter("srv", "Server origin (https://…)", origin.c_str(), 120);
  pRig = new WiFiManagerParameter("rig", "Rig ID", s.rig().c_str(), 64);
  pTok = new WiFiManagerParameter("tok", "Bridge token (leave empty to keep)", "", 128, "type='password'");
  wm.addParameter(pSrv);
  wm.addParameter(pRig);
  wm.addParameter(pTok);
  wm.setSaveParamsCallback(saveParams);
  wm.setConfigPortalBlocking(false);
  wm.setConnectTimeout(20);
  wm.setConfigPortalTimeout(0);
  wm.setBreakAfterConfig(true);
  const bool joined = wm.autoConnect(kApName);  // non-blocking: opens the portal itself when it cannot join
  active = !joined;
  if (joined && !s.provisioned()) openPortal();
}

void loop(uint32_t now) {
  if (active) {
    if (wm.process()) {  // true once Wi-Fi credentials were saved and the join worked
      active = false;
      if (!settings->provisioned()) openPortal();
    }
  }
  if (digitalRead(kBootPin) == LOW) {
    if (!pressedAt) pressedAt = now ? now : 1;
    else if (now - pressedAt >= kResetHoldMs) {
      log_w("BOOT held %u ms: erasing Wi-Fi and server settings", (unsigned)kResetHoldMs);
      forget();
      delay(200);
      ESP.restart();
    }
  } else {
    pressedAt = 0;
  }
}

bool portalActive() { return active; }

void stopPortal() {
  if (!active) return;
  log_i("closing portal %s", kApName);
  wm.stopConfigPortal();
  WiFi.mode(WIFI_STA);
  active = false;
}

void forget() {
  settings->clearServer();
  wm.resetSettings();  // WiFi.disconnect(true, true): erases the driver's saved network; NimBLE bonds are elsewhere
}
}  // namespace provisioning

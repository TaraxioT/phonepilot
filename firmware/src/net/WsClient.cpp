#include "net/WsClient.h"
#include <Arduino.h>
#include <WebSocketsClient.h>
#include <WiFi.h>
#include <esp_random.h>

// The ESP-IDF x509 certificate bundle that is linked into the Arduino core (CONFIG_MBEDTLS_CERTIFICATE_BUNDLE).
extern const uint8_t x509_crt_bundle_start[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t x509_crt_bundle_end[] asm("_binary_x509_crt_bundle_end");

static WebSocketsClient ws;
static WsClient* self = nullptr;

double WsClient::rand01() { return (double)esp_random() / 4294967296.0; }

void WsClient::begin(const Settings& s) {
  self = this;
  const std::string host = s.srv();
  std::string hostname = host;
  uint16_t port = s.secure() ? 443 : 80;
  const size_t colon = host.rfind(':');
  if (colon != std::string::npos && host.find(']') == std::string::npos) {
    hostname = host.substr(0, colon);
    port = (uint16_t)atoi(host.substr(colon + 1).c_str());
  }
  host_ = hostname;
  port_ = port;
  secure_ = s.secure();
  const std::string path = "/ws/bridge?rig=" + s.rig();
  headers_ = "Authorization: Bearer " + s.tok();
  ws.setExtraHeaders(headers_.c_str());
  ws.onEvent([](WStype_t type, uint8_t* payload, size_t length) { if (self) self->handleEvent((int)type, payload, length); });
  ws.setReconnectInterval(backoff_.next());
  if (s.secure())
    ws.beginSslWithBundle(hostname.c_str(), port, path.c_str(), x509_crt_bundle_start,
                          (size_t)(x509_crt_bundle_end - x509_crt_bundle_start), "");
  else
    ws.begin(hostname.c_str(), port, path.c_str(), "");
  started_ = true;
  tracker_.start(millis());
  log_i("ws %s://%s:%u%s", s.secure() ? "wss" : "ws", hostname.c_str(), port, path.c_str());
}

void WsClient::handleEvent(int type, uint8_t* payload, size_t length) {
  const uint32_t now = millis();
  switch ((WStype_t)type) {
    case WStype_CONNECTED:
      log_i("ws open");
      open_ = true;
      tracker_.opened();
      backoff_.reset();
      watchdog_.onRx(now);
      lastPing_ = now;
      if (hello) ws.sendTXT(hello().c_str());
      break;
    case WStype_DISCONNECTED: {
      const std::string reason = payload && length ? std::string((const char*)payload, length) : std::string();
      closed(reason.c_str());
      break;
    }
    case WStype_TEXT:
      watchdog_.onRx(now);
      if (length == 4 && memcmp(payload, "pong", 4) == 0) break;
      if (onText) onText((const char*)payload, length);
      break;
    case WStype_PING:
    case WStype_PONG:
      watchdog_.onRx(now);
      break;
    default:
      break;
  }
}

void WsClient::closed(const char* reason) {
  const uint32_t wait = backoff_.next();
  ws.setReconnectInterval(wait);
  tracker_.closed(open_, reason, millis());
  if (open_) {
    open_ = false;
    reconnects_++;
    log_w("ws closed; retry in %u ms", (unsigned)wait);
    if (onClose) onClose();
  }
}

void WsClient::reconfigure(const Settings& s) {
  if (!started_) return;
  if (open_) ws.disconnect();  // fires WStype_DISCONNECTED → closed(): link-down runs once
  if (open_) closed();
  begin(s);
}

// No open for 20 s and no HTTP status to explain it: find out which step fails.
void WsClient::diagnose() {
  IPAddress ip;
  if (!WiFi.hostByName(host_.c_str(), ip)) {
    tracker_.unreachable("dns");
  } else {
    NetworkClient tcp;
    const bool up = tcp.connect(ip, port_, 3000);
    tcp.stop();
    tracker_.unreachable(!up ? "connect" : secure_ ? "tls" : "handshake");
  }
  log_w("server unreachable: %s", tracker_.err().c_str());
}

void WsClient::drop() {
  if (open_) ws.disconnect();  // fires WStype_DISCONNECTED → closed() when the TCP socket is still up
  if (open_) closed();         // it was already down: run the link-down path here, once
}

void WsClient::loop(uint32_t now) {
  if (!started_) return;
  if (WiFi.status() != WL_CONNECTED) {
    if (open_) drop();
    tracker_.start(now);  // no Wi-Fi: "connecting", and the unreachable clock starts when Wi-Fi is back
    return;
  }
  ws.loop();
  if (!open_) {
    if (tracker_.needsDiagnosis(millis())) diagnose();
    return;
  }
  now = millis();  // events inside ws.loop() are stamped with millis(), later than the caller's `now`
  if ((int32_t)(now - lastPing_) >= (int32_t)kPingMs) {
    lastPing_ = now;
    ws.sendTXT("ping");
  }
  if (watchdog_.expired(now)) {
    log_w("ws silent for %u ms; reconnecting", (unsigned)kSilentMs);
    drop();
  }
}

bool WsClient::send(const std::string& text) {
  if (!open_) return false;
  return ws.sendTXT(text.c_str(), text.size());
}

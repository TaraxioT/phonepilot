#include "ota/Ota.h"
#include <Arduino.h>
#include <HTTPClient.h>
#include <NetworkClientSecure.h>
#include <Update.h>

namespace ota {
namespace {
struct UpdateSink : IOtaSink {
  bool begin(size_t size) override { return Update.begin(size ? size : UPDATE_SIZE_UNKNOWN, U_FLASH); }
  bool write(const uint8_t* d, size_t n) override { return Update.write(const_cast<uint8_t*>(d), n) == n; }
  bool commit() override { return Update.end(true); }  // sets the new partition as boot partition
  void abort() override { Update.abort(); }
};
}  // namespace

OtaResult run(const std::string& url, const std::string& sha, const Callbacks& cb) {
  auto event = [&](const char* kind, const char* detail) { if (cb.event) cb.event(kind, detail); };
  NetworkClientSecure tls;
  tls.useBuiltinCACertBundle();
  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(15000);
  // HTTP/1.0: no chunked transfer encoding, so the raw stream read through getStreamPtr() below is the image itself.
  http.useHTTP10(true);
  if (!http.begin(tls, url.c_str())) { event("error", "ota: bad url"); return OtaResult::DownloadFailed; }
  const int code = http.GET();
  if (code != HTTP_CODE_OK) {
    char d[48];
    snprintf(d, sizeof d, "ota: http %d", code);
    event("error", d);
    http.end();
    return OtaResult::DownloadFailed;
  }
  const int len = http.getSize();  // -1 when the server sends no Content-Length
  UpdateSink sink;
  OtaVerify v(sink, sha, len > 0 ? (size_t)len : 0);
  v.onProgress = [&](int pct) { char d[8]; snprintf(d, sizeof d, "%d", pct); event("ota_progress", d); };
  if (!v.begin()) { event("error", "ota: begin_failed (image too large?)"); http.end(); return OtaResult::BeginFailed; }
  event("ota_progress", "0");

  auto* s = http.getStreamPtr();
  static uint8_t buf[4096];
  uint32_t lastData = millis();
  OtaResult res = OtaResult::Ok;
  while (http.connected() && (len <= 0 || v.received() < (size_t)len)) {
    const size_t avail = s->available();
    if (avail) {
      const int n = s->readBytes(buf, avail < sizeof buf ? avail : sizeof buf);
      if (n > 0 && !v.write(buf, (size_t)n)) break;
      lastData = millis();
    } else if (millis() - lastData > 15000) {
      res = v.fail(OtaResult::DownloadFailed);
      break;
    } else {
      delay(2);
    }
    if (cb.pump) cb.pump();
  }
  http.end();
  if (res == OtaResult::Ok) res = v.finish();
  if (res != OtaResult::Ok) {
    const std::string d = std::string("ota: ") + otaResultName(res);
    event("error", d.c_str());
  } else {
    event("ota_progress", "rebooting");
  }
  return res;
}
}  // namespace ota

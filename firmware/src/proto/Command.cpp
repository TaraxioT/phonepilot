#include "proto/Command.h"
#include <ArduinoJson.h>
#include <cmath>
#include <cstring>
#include "hid/Keymap.h"

namespace {
bool norm(JsonVariantConst v, float& out) {
  if (!v.is<double>()) return false;
  const double d = v.as<double>();
  if (!(d >= 0 && d <= 1)) return false;
  out = (float)d;
  return true;
}
/** Required or defaulted integer in [lo, hi]. Missing → default (if hasDefault). */
bool integer(JsonVariantConst v, long lo, long hi, long def, bool hasDefault, long& out) {
  if (v.isNull()) { if (!hasDefault) return false; out = def; return true; }
  if (!v.is<double>()) return false;
  const double d = v.as<double>();
  if (d != std::floor(d) || d < lo || d > hi) return false;
  out = (long)d;
  return true;
}
bool positive(JsonVariantConst v, float& out) {
  if (!v.is<double>()) return false;
  const double d = v.as<double>();
  if (!(d > 0) || std::isinf(d)) return false;
  out = (float)d;
  return true;
}
bool str(JsonVariantConst v, const char*& out) {
  if (!v.is<const char*>()) return false;
  out = v.as<const char*>();
  return out != nullptr;
}
bool typeable(const char* s, size_t n) {
  for (size_t i = 0; i < n; i++) {
    const unsigned char c = (unsigned char)s[i];
    if (!(c == '\n' || (c >= 0x20 && c <= 0x7E))) return false;
  }
  return true;
}
/** https:// URL with a non-empty host (zod .url().startsWith("https://")). */
bool httpsUrl(const char* s) {
  if (strncmp(s, "https://", 8) != 0) return false;
  const char* host = s + 8;
  const size_t hostLen = strcspn(host, "/?#");
  if (hostLen == 0) return false;
  for (const char* p = s; *p; p++) if ((unsigned char)*p <= 0x20 || (unsigned char)*p >= 0x7F) return false;
  return true;
}
bool sha256Hex(const char* s) {
  if (strlen(s) != 64) return false;
  for (const char* p = s; *p; p++) if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f'))) return false;
  return true;
}

bool parseCmd(JsonObjectConst c, Command& out) {
  const char* op;
  if (!str(c["op"], op)) return false;
  long n;
  if (!strcmp(op, "tap") || !strcmp(op, "long_press")) {
    const bool tap = op[0] == 't';
    out.op = tap ? Op::Tap : Op::LongPress;
    if (!norm(c["x"], out.x) || !norm(c["y"], out.y)) return false;
    if (!integer(c["holdMs"], tap ? 20 : 300, tap ? 2000 : 5000, tap ? 60 : 800, true, n)) return false;
    out.holdMs = (uint16_t)n;
    return true;
  }
  if (!strcmp(op, "swipe")) {
    out.op = Op::Swipe;
    if (!norm(c["x1"], out.x) || !norm(c["y1"], out.y) || !norm(c["x2"], out.x2) || !norm(c["y2"], out.y2)) return false;
    if (!integer(c["durationMs"], 50, 3000, 300, true, n)) return false;
    out.durationMs = (uint16_t)n;
    if (!integer(c["steps"], 2, 100, 20, true, n)) return false;
    out.steps = (uint8_t)n;
    return true;
  }
  if (!strcmp(op, "type")) {
    out.op = Op::Type;
    const char* t;
    if (!str(c["text"], t)) return false;
    const size_t len = strlen(t);  // all-ASCII is checked below, so bytes == characters
    if (len < 1 || len > 512 || !typeable(t, len)) return false;
    out.text.assign(t, len);
    if (!integer(c["charDelayMs"], 5, 200, 25, true, n)) return false;
    out.charDelayMs = (uint8_t)n;
    return true;
  }
  if (!strcmp(op, "key")) {
    out.op = Op::Key;
    const char* k;
    if (!str(c["key"], k)) return false;
    uint8_t charMods = 0;
    if (!keymap::keyName(k, out.keyUsage, charMods)) return false;
    uint8_t mods = 0;
    JsonVariantConst m = c["mods"];
    if (!m.isNull()) {
      if (!m.is<JsonArrayConst>()) return false;
      JsonArrayConst arr = m.as<JsonArrayConst>();
      if (arr.size() > 4) return false;
      for (JsonVariantConst e : arr) {
        const char* name;
        if (!str(e, name)) return false;
        const uint8_t bit = keymap::modsMask(&name, 1);
        if (bit == keymap::MODS_INVALID) return false;
        mods |= bit;
      }
    }
    out.keyMods = mods | charMods;
    return true;
  }
  if (!strcmp(op, "consumer")) {
    out.op = Op::Consumer;
    const char* u;
    return str(c["usage"], u) && keymap::consumerUsage(u, out.consumer);
  }
  if (!strcmp(op, "release_all")) { out.op = Op::ReleaseAll; return true; }
  if (!strcmp(op, "status")) { out.op = Op::Status; return true; }
  if (!strcmp(op, "set_mode")) {
    out.op = Op::SetMode;
    const char* m;
    return str(c["mode"], m) && parseMode(m, out.mode);
  }
  if (!strcmp(op, "set_rel_calibration")) {
    out.op = Op::SetRelCalibration;
    return positive(c["countsPerUnitX"], out.cpuX) && positive(c["countsPerUnitY"], out.cpuY);
  }
  if (!strcmp(op, "ota")) {
    out.op = Op::Ota;
    const char *u, *h;
    if (!str(c["url"], u) || !str(c["sha256"], h) || !httpsUrl(u) || !sha256Hex(h)) return false;
    out.url = u;
    out.sha256 = h;
    return true;
  }
  return false;
}
}  // namespace

ParseResult parseEnvelope(const char* json, size_t len, Command& out, std::string& id) {
  id.clear();
  JsonDocument doc;
  if (deserializeJson(doc, json, len) || !doc.is<JsonObjectConst>()) return ParseResult::NoId;
  JsonObjectConst root = doc.as<JsonObjectConst>();
  const char* idStr;
  if (!str(root["id"], idStr)) return ParseResult::NoId;
  id = idStr;
  const char* t;
  if (!str(root["t"], t) || strcmp(t, "cmd") != 0) return ParseResult::BadCommand;
  if (id.size() != 26) return ParseResult::BadCommand;
  if (!root["cmd"].is<JsonObjectConst>()) return ParseResult::BadCommand;
  out = Command();
  return parseCmd(root["cmd"].as<JsonObjectConst>(), out) ? ParseResult::Ok : ParseResult::BadCommand;
}

std::string ackJson(const Ack& a) {
  JsonDocument doc;
  doc["t"] = "ack";
  doc["id"] = a.id;
  doc["ok"] = a.ok;
  if (!a.ok) doc["err"] = a.err ? a.err : "internal";
  doc["durMs"] = a.durMs;
  std::string s;
  serializeJson(doc, s);
  return s;
}

std::string helloJson(const char* fw, const std::string& rigId, const std::string& mac, PointerMode mode, bool bleConnected,
                      uint32_t freeHeap) {
  JsonDocument doc;
  doc["t"] = "hello";
  doc["role"] = "bridge";
  doc["fw"] = fw;
  doc["rigId"] = rigId;
  doc["mac"] = mac;
  doc["mode"] = modeName(mode);
  doc["bleConnected"] = bleConnected;
  doc["freeHeap"] = freeHeap;
  std::string s;
  serializeJson(doc, s);
  return s;
}

std::string eventJson(const char* kind, const char* detail) {
  JsonDocument doc;
  doc["t"] = "evt";
  doc["kind"] = kind;
  if (detail) doc["detail"] = detail;
  std::string s;
  serializeJson(doc, s);
  return s;
}

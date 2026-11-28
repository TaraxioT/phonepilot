#include "proto/Command.h"
#include <ArduinoJson.h>
#include <cmath>
#include <cstring>
#include <initializer_list>
#include "bond/PhoneBonds.h"
#include "hid/Keymap.h"

namespace {
bool norm(JsonVariantConst v, float& out) {
  if (!v.is<double>()) return false;
  const double d = v.as<double>();
  if (!(d >= 0 && d <= 1)) return false;
  out = (float)d;
  return true;
}
/** Required or defaulted integer in [lo, hi]. Missing → default (if hasDefault); a present null is rejected first by
 *  anyNull(). */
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
/** Printable ASCII (0x20–0x7E) of at most maxLen chars (z.string().max(n).regex(/^[\x20-\x7E]*$/)). */
bool printable(JsonVariantConst v, size_t maxLen, std::string& out) {
  const char* s;
  if (!str(v, s)) return false;
  const size_t n = strlen(s);
  if (n > maxLen) return false;
  for (size_t i = 0; i < n; i++) if ((unsigned char)s[i] < 0x20 || (unsigned char)s[i] > 0x7E) return false;
  out.assign(s, n);
  return true;
}
/** True when the object has the key at all (null counts as present: zod .nullable() without .optional()). */
bool hasKey(JsonObjectConst o, const char* key) {
  for (JsonPairConst kv : o) if (kv.key() == key) return true;
  return false;
}
/** True when any of these optional fields is present as JSON null. zod's .optional() and .default() accept a field
 *  only when it is absent, never null, so such a command is BadCommand. (select_phone's phoneId is .nullable().) */
bool anyNull(JsonObjectConst o, std::initializer_list<const char*> keys) {
  for (const char* k : keys) if (o[k].isNull() && hasKey(o, k)) return true;
  return false;
}
bool optPin(JsonObjectConst c, const char* key, std::optional<uint8_t>& out) {
  JsonVariantConst v = c[key];
  if (v.isNull()) return true;
  long n;
  if (!integer(v, 0, 48, 0, false, n)) return false;
  out = (uint8_t)n;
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
    if (anyNull(c, {"holdMs"})) return false;
    if (!norm(c["x"], out.x) || !norm(c["y"], out.y)) return false;
    if (!integer(c["holdMs"], tap ? 20 : 300, tap ? 2000 : 5000, tap ? 60 : 800, true, n)) return false;
    out.holdMs = (uint16_t)n;
    return true;
  }
  if (!strcmp(op, "swipe")) {
    out.op = Op::Swipe;
    if (anyNull(c, {"durationMs", "steps"})) return false;
    if (!norm(c["x1"], out.x) || !norm(c["y1"], out.y) || !norm(c["x2"], out.x2) || !norm(c["y2"], out.y2)) return false;
    if (!integer(c["durationMs"], 50, 3000, 300, true, n)) return false;
    out.durationMs = (uint16_t)n;
    if (!integer(c["steps"], 2, 100, 20, true, n)) return false;
    out.steps = (uint8_t)n;
    return true;
  }
  if (!strcmp(op, "type")) {
    out.op = Op::Type;
    if (anyNull(c, {"charDelayMs"})) return false;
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
    if (anyNull(c, {"mods"})) return false;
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
  if (!strcmp(op, "select_phone")) {
    out.op = Op::SelectPhone;
    if (!hasKey(c, "phoneId")) return false;
    if (anyNull(c, {"keep"})) return false;  // phoneId may be null (.nullable()); keep may not (.optional())
    // `keep` is optional in the contract (D-12). Deliberately lenient (F-37): a valid list is used, a malformed one is
    // ignored and the command still runs, where zod would reject it.
    if (c["keep"].is<JsonArrayConst>() && c["keep"].size() <= 16) {
      std::vector<std::string> keep;
      bool ok = true;
      for (JsonVariantConst k : c["keep"].as<JsonArrayConst>()) {
        const char* s;
        if (!str(k, s) || !bonds::validPhoneId(s)) { ok = false; break; }
        keep.push_back(s);
      }
      if (ok) { out.hasKeep = true; out.keep = std::move(keep); }
    }
    JsonVariantConst v = c["phoneId"];
    if (v.isNull()) { out.phoneNull = true; return true; }
    const char* s;
    if (!str(v, s) || !bonds::validPhoneId(s)) return false;
    out.phoneId = s;
    return true;
  }
  if (!strcmp(op, "ui")) {
    out.op = Op::Ui;
    if (anyNull(c, {"phoneId", "task", "step"})) return false;
    if (!printable(c["phone"], 24, out.uiPhone)) return false;
    if (!c["phoneId"].isNull()) {  // optional; same rule as select_phone's phoneId (1–40 UTF-16 units)
      const char* pid;
      if (!str(c["phoneId"], pid) || !bonds::validPhoneId(pid)) return false;
      out.uiPhoneId = pid;
      out.uiHasPhoneId = true;
    }
    const char* r;
    if (!str(c["run"], r)) return false;
    if (!strcmp(r, "idle")) out.uiRun = UiRun::Idle;
    else if (!strcmp(r, "working")) out.uiRun = UiRun::Working;
    else if (!strcmp(r, "done")) out.uiRun = UiRun::Done;
    else if (!strcmp(r, "failed")) out.uiRun = UiRun::Failed;
    else return false;
    if (!c["task"].isNull()) {
      if (!printable(c["task"], 64, out.uiTask)) return false;
      out.uiHasTask = true;
    }
    if (!c["step"].isNull()) {
      long n;
      if (!integer(c["step"], 0, 999, 0, false, n)) return false;
      out.uiStep = (int16_t)n;
    }
    return true;
  }
  if (!strcmp(op, "set_hw")) {
    out.op = Op::SetHw;
    if (anyNull(c, {"screen", "flip", "sda", "scl", "i2cAddr", "led", "ledPin"})) return false;
    JsonVariantConst s = c["screen"];
    if (!s.isNull()) { if (!s.is<bool>()) return false; out.hw.screen = s.as<bool>(); }
    JsonVariantConst f = c["flip"];  // fw 0.3.6 (F-57)
    if (!f.isNull()) { if (!f.is<bool>()) return false; out.hw.flip = f.as<bool>(); }
    if (!optPin(c, "sda", out.hw.sda) || !optPin(c, "scl", out.hw.scl) || !optPin(c, "ledPin", out.hw.ledPin)) return false;
    JsonVariantConst a = c["i2cAddr"];
    if (!a.isNull()) {
      long n;
      if (!integer(a, 0x3c, 0x3d, 0, false, n)) return false;
      out.hw.addr = (uint8_t)n;
    }
    JsonVariantConst l = c["led"];
    if (!l.isNull()) {
      const char* m;
      if (!str(l, m)) return false;
      if (!strcmp(m, "ws2812")) out.hw.ws2812 = true;
      else if (!strcmp(m, "none")) out.hw.ws2812 = false;
      else return false;
    }
    return true;
  }
  if (!strcmp(op, "set_secret")) {  // fw 0.3.5 (F-56): phoneId 1..40, text 0..64 printable ASCII ("" = forget)
    out.op = Op::SetSecret;
    const char* pid;
    if (!str(c["phoneId"], pid) || !bonds::validPhoneId(pid)) return false;
    out.phoneId = pid;
    return printable(c["text"], 64, out.text);
  }
  if (!strcmp(op, "type_secret")) {  // fw 0.3.5 (F-56): enter default true, charDelayMs 5..200 default 60
    out.op = Op::TypeSecret;
    if (anyNull(c, {"enter", "charDelayMs"})) return false;
    const char* pid;
    if (!str(c["phoneId"], pid) || !bonds::validPhoneId(pid)) return false;
    out.phoneId = pid;
    JsonVariantConst e = c["enter"];
    if (!e.isNull()) { if (!e.is<bool>()) return false; out.enter = e.as<bool>(); }
    if (!integer(c["charDelayMs"], 5, 200, 60, true, n)) return false;
    out.charDelayMs = (uint8_t)n;
    return true;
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

std::string helloJson(const Hello& h) {
  JsonDocument doc;
  doc["t"] = "hello";
  doc["role"] = "bridge";
  doc["fw"] = h.fw;
  doc["rigId"] = h.rigId;
  doc["mac"] = h.mac;
  doc["mode"] = modeName(h.mode);
  doc["bleConnected"] = h.bleConnected;
  doc["freeHeap"] = h.freeHeap;
  doc["name"] = h.name;
  JsonDocument hwDoc;
  deserializeJson(hwDoc, hw::reportJson(h.hw));
  doc["hw"] = hwDoc.as<JsonVariantConst>();
  JsonArray ph = doc["phones"].to<JsonArray>();
  for (size_t i = 0; i < h.phones.size() && i < 16; i++) ph.add(h.phones[i]);
  if (h.hasActivePhone) doc["activePhone"] = h.activePhone;
  else doc["activePhone"] = nullptr;
  if (!h.peerPhone.empty()) doc["peerPhone"] = h.peerPhone;
  if (h.hasSecrets) {
    JsonArray sec = doc["secrets"].to<JsonArray>();
    for (size_t i = 0; i < h.secrets.size() && i < 16; i++) sec.add(h.secrets[i]);
  }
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

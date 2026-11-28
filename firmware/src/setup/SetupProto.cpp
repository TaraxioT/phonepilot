#include "setup/SetupProto.h"
#include <ArduinoJson.h>
#include <algorithm>
#include <cstring>
#include "bond/PhoneBonds.h"

namespace bridgesetup {
namespace {

bool str(JsonVariantConst v, size_t minBytes, size_t maxBytes, std::string& out) {
  if (!v.is<const char*>()) return false;
  const char* s = v.as<const char*>();
  const size_t n = strlen(s);
  if (n < minBytes || n > maxBytes) return false;
  out.assign(s, n);
  return true;
}

// z.string().url().startsWith("https://").max(120): an https origin with a non-empty host, no whitespace.
bool httpsOrigin(const std::string& o) {
  static const char kScheme[] = "https://";
  if (o.size() > 120 || o.compare(0, sizeof kScheme - 1, kScheme) != 0) return false;
  const std::string rest = o.substr(sizeof kScheme - 1);
  for (unsigned char c : rest)
    if (c <= ' ' || c == 0x7f || c == '\\') return false;
  const size_t end = rest.find_first_of("/?#");
  std::string host = rest.substr(0, end);
  if (host.empty()) return false;
  const size_t colon = host.rfind(':');
  if (colon != std::string::npos && host.find(']') == std::string::npos) {
    const std::string port = host.substr(colon + 1);
    host = host.substr(0, colon);
    if (port.empty() || port.size() > 5 || !std::all_of(port.begin(), port.end(), ::isdigit) || std::stoi(port) > 65535) return false;
  }
  return !host.empty() && host.find('@') == std::string::npos;
}

int clampRssi(int r) { return std::max(-127, std::min(0, r)); }

// Reads a char buffer and counts what the JSON parser consumed, so trailing text can be refused.
struct CountingReader {
  const char* p;
  const char* end;
  size_t used = 0;
  int read() {
    if (p + used >= end) return -1;
    return (unsigned char)p[used++];
  }
  size_t readBytes(char* buf, size_t n) {
    size_t k = 0;
    while (k < n && p + used < end) buf[k++] = p[used++];
    return k;
  }
};

Parse parseObject(const JsonDocument& d, bool serial, Command& out) {
  if (!d.is<JsonObjectConst>()) return Parse::Invalid;
  JsonObjectConst o = d.as<JsonObjectConst>();
  if (!o["op"].is<const char*>()) return Parse::Invalid;
  const std::string op = o["op"].as<const char*>();
  Command c;
  if (op == "scan_wifi") {
    c.op = Op::ScanWifi;
  } else if (op == "reboot") {
    c.op = Op::Reboot;
  } else if (op == "forget") {
    c.op = Op::Forget;
  } else if (op == "set_wifi") {
    c.op = Op::SetWifi;
    if (!str(o["ssid"], 1, 32, c.ssid)) return Parse::Invalid;
    if (!o["password"].isNull() && !str(o["password"], 0, 63, c.password)) return Parse::Invalid;
  } else if (op == "set_server") {
    c.op = Op::SetServer;
    if (!str(o["origin"], 1, 120, c.origin) || !httpsOrigin(c.origin)) return Parse::Invalid;
    if (!str(o["rigId"], 1, 64, c.rigId) || !str(o["bridgeToken"], 1, 128, c.bridgeToken)) return Parse::Invalid;
  } else if (op == "claim" && !serial) {  // Bluetooth only: it names the Bluetooth peer
    c.op = Op::Claim;
    if (!o["phoneId"].is<const char*>()) return Parse::Invalid;
    c.phoneId = o["phoneId"].as<const char*>();
    if (!bonds::validPhoneId(c.phoneId)) return Parse::Invalid;
  } else if (op == "status" && serial) {
    c.op = Op::Status;
  } else if (op == "pair" && serial) {
    c.op = Op::Pair;
  } else {
    return Parse::Invalid;
  }
  out = c;
  return Parse::Ok;
}

bool isSpace(char ch) { return ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'; }

}  // namespace

const char* opName(Op op) {
  switch (op) {
    case Op::ScanWifi: return "scan_wifi";
    case Op::SetWifi: return "set_wifi";
    case Op::SetServer: return "set_server";
    case Op::Reboot: return "reboot";
    case Op::Forget: return "forget";
    case Op::Claim: return "claim";
    case Op::Status: return "status";
    case Op::Pair: return "pair";
  }
  return "";
}

Parse parseCommand(const char* json, size_t len, Command& out) {
  JsonDocument d;
  if (len == 0 || deserializeJson(d, json, len)) return Parse::BadJson;
  return parseObject(d, false, out);
}

Parse parseSerialCommand(const char* json, size_t len, Command& out) {
  JsonDocument d;
  CountingReader r{json, json + len};
  if (len == 0 || deserializeJson(d, r)) return Parse::BadJson;
  for (size_t i = r.used; i < len; i++)
    if (!isSpace(json[i])) return Parse::BadJson;  // e.g. `{"op":"status"}x` or two values on one line
  return parseObject(d, true, out);
}

SerialLine parseSerialLine(const std::string& line, bool truncated, Command& out) {
  static const char kWord[] = "setup";
  size_t b = 0;
  while (b < line.size() && isSpace(line[b])) b++;
  if (line.compare(b, sizeof kWord - 1, kWord) != 0) return SerialLine::NotSetup;
  const size_t after = b + sizeof kWord - 1;
  if (after < line.size() && !isSpace(line[after])) return SerialLine::NotSetup;  // e.g. "setupx", "setup-ok"
  if (truncated) return SerialLine::BadJson;  // the JSON was cut at kSerialLineMax
  const size_t j = after < line.size() ? after + 1 : after;
  switch (parseSerialCommand(line.data() + j, line.size() - j, out)) {
    case Parse::Ok: return SerialLine::Ok;
    case Parse::Invalid: return SerialLine::Invalid;
    default: return SerialLine::BadJson;
  }
}

std::string serialOkLine(Op op) { return std::string("setup-ok ") + opName(op); }
std::string serialErrLine(SerialLine why) {
  return why == SerialLine::Invalid ? "setup-err invalid" : "setup-err bad_json";
}
std::string serialBusyLine() { return "setup-err busy"; }
std::string serialNetworksLine(const std::string& networksJson) { return "setup-networks " + networksJson; }

const char* wifiStateName(WifiState s) {
  switch (s) {
    case WifiState::Connecting: return "connecting";
    case WifiState::Connected: return "connected";
    case WifiState::Failed: return "failed";
    default: return "unset";
  }
}
const char* serverStateName(ServerState s) {
  switch (s) {
    case ServerState::Connecting: return "connecting";
    case ServerState::Online: return "online";
    case ServerState::AuthFailed: return "auth_failed";
    case ServerState::Unreachable: return "unreachable";
    default: return "unset";
  }
}

bool validUtf8(const std::string& s) {
  size_t i = 0;
  while (i < s.size()) {
    const unsigned char c = s[i];
    size_t n;
    uint32_t cp;
    if (c < 0x80) { i++; continue; }
    if ((c & 0xE0) == 0xC0) { n = 1; cp = c & 0x1F; }
    else if ((c & 0xF0) == 0xE0) { n = 2; cp = c & 0x0F; }
    else if ((c & 0xF8) == 0xF0) { n = 3; cp = c & 0x07; }
    else return false;
    if (i + n >= s.size()) return false;  // truncated sequence
    for (size_t k = 1; k <= n; k++) {
      if (i + k >= s.size()) return false;
      const unsigned char cc = s[i + k];
      if ((cc & 0xC0) != 0x80) return false;
      cp = (cp << 6) | (cc & 0x3F);
    }
    if ((n == 1 && cp < 0x80) || (n == 2 && cp < 0x800) || (n == 3 && cp < 0x10000) || cp > 0x10FFFF ||
        (cp >= 0xD800 && cp <= 0xDFFF))
      return false;
    i += n + 1;
  }
  return true;
}

static void fillStatus(JsonDocument& d, const Status& s, bool withRssi) {
  d["fw"] = s.fw;
  d["mode"] = modeName(s.mode);
  d["wifi"] = wifiStateName(s.wifi);
  if (!s.ssid.empty() && s.ssid.size() <= 32 && validUtf8(s.ssid)) d["ssid"] = s.ssid;
  if (!s.ip.empty()) d["ip"] = s.ip;
  if (withRssi && s.hasRssi) d["rssi"] = clampRssi(s.rssi);
  d["server"] = serverStateName(s.server);
  if (!s.rigId.empty()) d["rigId"] = s.rigId;
  if (!s.err.empty()) d["err"] = s.err;
  d["bleConnected"] = s.bleConnected;
  if (!s.phoneId.empty()) d["phoneId"] = s.phoneId;
}

std::string statusJson(const Status& s, bool withRssi) {
  JsonDocument d;
  fillStatus(d, s, withRssi);
  std::string out;
  serializeJson(d, out);
  return out;
}

std::string serialStatusJson(const Status& s, const std::string& name, bool pairing, bool withRssi) {
  JsonDocument d;
  fillStatus(d, s, withRssi);
  if (!name.empty() && name.size() <= 32 && validUtf8(name)) d["name"] = name;
  d["pairing"] = pairing;
  std::string out;
  serializeJson(d, out);
  return out;
}

std::string serialStatusLine(const Status& s, const std::string& name, bool pairing) {
  return "setup-status " + serialStatusJson(s, name, pairing);
}

std::string networksJson(std::vector<RawNetwork> scan) {
  std::vector<RawNetwork> nets;
  std::stable_sort(scan.begin(), scan.end(), [](const RawNetwork& a, const RawNetwork& b) { return a.rssi > b.rssi; });
  for (const auto& n : scan) {
    if (n.ssid.empty() || n.ssid.size() > 32 || !validUtf8(n.ssid)) continue;
    if (std::any_of(nets.begin(), nets.end(), [&](const RawNetwork& k) { return k.ssid == n.ssid; })) continue;
    nets.push_back(n);
    if (nets.size() == kMaxNetworks) break;
  }
  while (true) {
    JsonDocument d;
    JsonArray a = d["networks"].to<JsonArray>();
    for (const auto& n : nets) {
      JsonObject e = a.add<JsonObject>();
      e["ssid"] = n.ssid;
      e["rssi"] = clampRssi(n.rssi);
      e["secure"] = n.secure;
    }
    if (measureJson(d) <= kMaxValueBytes || nets.empty()) {
      std::string out;
      serializeJson(d, out);
      return out;
    }
    nets.pop_back();  // the weakest goes first
  }
}

std::string wifiReasonErr(uint8_t reason) {
  switch (reason) {
    case 2:    // AUTH_EXPIRE
    case 15:   // 4WAY_HANDSHAKE_TIMEOUT
    case 202:  // AUTH_FAIL
    case 204:  // HANDSHAKE_TIMEOUT
      return "wrong_password";
    case 201:  // NO_AP_FOUND
    case 210:  // NO_AP_FOUND_W_COMPATIBLE_SECURITY
    case 211:  // NO_AP_FOUND_IN_AUTHMODE_THRESHOLD
    case 212:  // NO_AP_FOUND_IN_RSSI_THRESHOLD
      return "no_ap";
    case 200:  // BEACON_TIMEOUT
      return "lost";
    case 203:  // ASSOC_FAIL
      return "assoc_failed";
    default:
      return "wifi_" + std::to_string(reason);
  }
}

std::string closeReasonErr(const char* reason) {
  if (!reason) return "";
  const char* p = strstr(reason, "HTTP ");
  if (!p) return "";
  const int code = atoi(p + 5);
  if (code <= 0) return "";
  if (code == 401 || code == 403) return "auth_failed";
  return "http_" + std::to_string(code);
}

void ServerTracker::start(uint32_t now) {
  state_ = ServerState::Connecting;
  err_.clear();
  since_ = now;
  diagnosed_ = false;
}

void ServerTracker::opened() {
  state_ = ServerState::Online;
  err_.clear();
  diagnosed_ = false;
}

void ServerTracker::closed(bool wasOpen, const char* reason, uint32_t now) {
  if (state_ == ServerState::Unset) return;
  if (wasOpen || state_ == ServerState::Online) {
    state_ = ServerState::Connecting;
    err_.clear();
    since_ = now;
    diagnosed_ = false;
    return;
  }
  const std::string e = closeReasonErr(reason);
  if (e == "auth_failed") {
    state_ = ServerState::AuthFailed;
    err_ = e;
    diagnosed_ = true;
  } else if (!e.empty()) {
    state_ = ServerState::Unreachable;
    err_ = e;
    diagnosed_ = true;
  }
}

bool ServerTracker::needsDiagnosis(uint32_t now) {
  if (state_ != ServerState::Connecting || diagnosed_) return false;
  if ((int32_t)(now - since_) <= (int32_t)kUnreachableAfterMs) return false;
  diagnosed_ = true;
  return true;
}

void ServerTracker::unreachable(const std::string& err) {
  if (state_ == ServerState::Online || state_ == ServerState::Unset) return;
  state_ = ServerState::Unreachable;
  err_ = err;
}

}  // namespace bridgesetup

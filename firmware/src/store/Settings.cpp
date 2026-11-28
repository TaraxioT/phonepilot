#include "store/Settings.h"
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>

const char* modeName(PointerMode m) {
  switch (m) {
    case PointerMode::Touch: return "touch";
    case PointerMode::AbsMouse: return "abs_mouse";
    default: return "rel_mouse";
  }
}
bool parseMode(const char* s, PointerMode& out) {
  if (!s) return false;
  if (!strcmp(s, "touch")) { out = PointerMode::Touch; return true; }
  if (!strcmp(s, "abs_mouse")) { out = PointerMode::AbsMouse; return true; }
  if (!strcmp(s, "rel_mouse")) { out = PointerMode::RelMouse; return true; }
  return false;
}
char modeSuffix(PointerMode m) {
  switch (m) {
    case PointerMode::Touch: return 'T';
    case PointerMode::AbsMouse: return 'A';
    default: return 'R';
  }
}
std::string bleBaseName(const uint8_t mac[6]) {
  char buf[32];
  snprintf(buf, sizeof buf, "%s %02X%02X", kBleNamePrefix, mac[4], mac[5]);
  return buf;
}
std::string bleName(const uint8_t mac[6], PointerMode m) { return bleBaseName(mac) + "-" + modeSuffix(m); }
std::string bleHelloName(const std::string& name) {
  const size_t n = name.size();
  return n > 2 && name[n - 2] == '-' ? name.substr(0, n - 2) : name;
}
std::string bleSelfName(const std::string& name) {
  const std::string prefix = std::string(kBleNamePrefix) + " ";
  if (name.compare(0, prefix.size(), prefix) == 0) return name.substr(prefix.size());
  const size_t dash = name.find('-');  // Clicker-XXXX-<M>
  return dash == std::string::npos ? name : name.substr(dash + 1);
}
std::string bleHostName(const std::string& name) {
  const std::string prefix = std::string(kBleNamePrefix) + " ";
  std::string h = bleHelloName(name);
  if (h.compare(0, prefix.size(), prefix) == 0) h = "phonepilot-" + h.substr(prefix.size());
  for (char& c : h) c = c == ' ' ? '-' : (char)tolower((unsigned char)c);
  return h;
}
void modeAddress(const uint8_t mac[6], PointerMode m, uint8_t out[6]) {
  // Reverse into NimBLE order, then mix the mode into the top octet; the two top bits mark a static random address.
  for (int i = 0; i < 6; i++) out[i] = mac[5 - i];
  out[5] = (uint8_t)((out[5] ^ (uint8_t)(0x11 * ((uint8_t)m + 1))) | 0xC0);
}

static bool parsePositive(const std::string& s, float& out) {
  char* end = nullptr;
  const float v = strtof(s.c_str(), &end);
  if (end == s.c_str() || !(v > 0)) return false;
  out = v;
  return true;
}

void Settings::load() {
  std::string v;
  mode_ = PointerMode::RelMouse;
  if (kv_.get("mode", v)) parseMode(v.c_str(), mode_);
  cpuX_ = cpuY_ = kDefaultCountsPerUnit;
  if (kv_.get("cpuX", v)) parsePositive(v, cpuX_);
  if (kv_.get("cpuY", v)) parsePositive(v, cpuY_);
  srv_.clear(); rig_.clear(); tok_.clear();
  secure_ = true;
  kv_.get("rig", rig_);
  kv_.get("tok", tok_);
  if (kv_.get("srv", v)) {
    std::string r = rig_, t = tok_;
    setServer(v, r, t);
  }
}

bool Settings::setMode(PointerMode m) {
  if (!kv_.put("mode", modeName(m))) return false;
  mode_ = m;
  return true;
}

bool Settings::setRelCalibration(float x, float y) {
  if (!(x > 0) || !(y > 0)) return false;
  char bx[24], by[24];
  snprintf(bx, sizeof bx, "%.4f", (double)x);
  snprintf(by, sizeof by, "%.4f", (double)y);
  if (!kv_.put("cpuX", bx) || !kv_.put("cpuY", by)) return false;
  cpuX_ = x; cpuY_ = y;
  return true;
}

bool Settings::setServer(const std::string& origin, const std::string& rig, const std::string& tok) {
  std::string host = origin;
  bool secure = true;
  const size_t scheme = host.find("://");
  if (scheme != std::string::npos) {
    const std::string s = host.substr(0, scheme);
    secure = !(s == "http" || s == "ws");
    host = host.substr(scheme + 3);
  }
  const size_t slash = host.find('/');
  if (slash != std::string::npos) host.resize(slash);
  if (host.empty() || rig.empty() || tok.empty()) return false;
  const std::string stored = std::string(secure ? "https://" : "http://") + host;
  if (!kv_.put("srv", stored) || !kv_.put("rig", rig) || !kv_.put("tok", tok)) return false;
  srv_ = host; rig_ = rig; tok_ = tok; secure_ = secure;
  return true;
}

void Settings::clearServer() {
  kv_.erase("srv"); kv_.erase("rig"); kv_.erase("tok");
  srv_.clear(); rig_.clear(); tok_.clear();
}

#include "bond/PhoneBonds.h"
#include <ArduinoJson.h>
#include <algorithm>

namespace bonds {

bool admit(const LinkPolicy& p, const Addr& id) {
  switch (p.kind) {
    case Filter::Any: return true;
    case Filter::Only: return std::find(p.allow.begin(), p.allow.end(), id) != p.allow.end();
    case Filter::NewFor: return std::find(p.deny.begin(), p.deny.end(), id) == p.deny.end();
  }
  return false;
}

bool validPhoneId(const std::string& s) {
  size_t units = 0, i = 0;
  while (i < s.size()) {
    const unsigned char c = s[i];
    size_t n;
    uint32_t cp;
    if (c < 0x80) { n = 0; cp = c; }
    else if ((c & 0xE0) == 0xC0) { n = 1; cp = c & 0x1F; }
    else if ((c & 0xF0) == 0xE0) { n = 2; cp = c & 0x0F; }
    else if ((c & 0xF8) == 0xF0) { n = 3; cp = c & 0x07; }
    else return false;
    if (i + n >= s.size()) return false;  // truncated sequence
    for (size_t k = 1; k <= n; k++) {
      const unsigned char cc = s[i + k];
      if ((cc & 0xC0) != 0x80) return false;
      cp = (cp << 6) | (cc & 0x3F);
    }
    if ((n == 1 && cp < 0x80) || (n == 2 && cp < 0x800) || (n == 3 && cp < 0x10000) || cp > 0x10FFFF ||
        (cp >= 0xD800 && cp <= 0xDFFF))
      return false;
    units += cp >= 0x10000 ? 2 : 1;
    i += n + 1;
  }
  return units >= 1 && units <= kMaxPhoneIdUnits;
}

static bool validMac(const std::string& m) {
  if (m.size() != 17) return false;
  for (size_t i = 0; i < 17; i++) {
    const char c = m[i];
    if (i % 3 == 2) { if (c != ':') return false; }
    else if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
  }
  return true;
}
static bool validMode(char m) { return m == 'T' || m == 'A' || m == 'R'; }

void PhoneBonds::load(const std::string& json) {
  entries_.clear();
  active_.reset();
  seq_ = 0;
  JsonDocument d;
  if (json.empty() || deserializeJson(d, json) || !d.is<JsonObjectConst>()) return;
  JsonObjectConst o = d.as<JsonObjectConst>();
  if (o["sel"].is<const char*>() && validPhoneId(o["sel"].as<const char*>())) active_ = std::string(o["sel"].as<const char*>());
  if (!o["b"].is<JsonArrayConst>()) return;
  for (JsonVariantConst v : o["b"].as<JsonArrayConst>()) {
    if (!v["p"].is<const char*>() || !v["m"].is<const char*>() || !v["a"].is<const char*>()) continue;
    Entry e;
    e.phone = v["p"].as<const char*>();
    const std::string m = v["m"].as<const char*>();
    e.addr.mac = v["a"].as<const char*>();
    e.addr.type = v["t"].as<uint8_t>();
    e.seq = v["s"].as<uint32_t>();
    if (!validPhoneId(e.phone) || m.size() != 1 || !validMode(m[0]) || !validMac(e.addr.mac) || e.addr.type > 1) continue;
    e.mode = m[0];
    // Keep the invariants even for a hand-edited value: one entry per identity and per phone, per mode.
    const bool dup = std::any_of(entries_.begin(), entries_.end(), [&](const Entry& k) {
      return k.mode == e.mode && (k.addr == e.addr || k.phone == e.phone);
    });
    if (dup || entries_.size() >= kMaxEntries) continue;
    seq_ = std::max(seq_, e.seq);
    entries_.push_back(e);
  }
}

std::string PhoneBonds::save() const {
  JsonDocument d;
  if (active_) d["sel"] = *active_;
  JsonArray a = d["b"].to<JsonArray>();
  for (const Entry& e : entries_) {
    JsonObject o = a.add<JsonObject>();
    o["p"] = e.phone;
    o["m"] = std::string(1, e.mode);
    o["a"] = e.addr.mac;
    o["t"] = e.addr.type;
    o["s"] = e.seq;
  }
  std::string out;
  serializeJson(d, out);
  return out;
}

uint32_t PhoneBonds::nextSeq() { return ++seq_; }

bool PhoneBonds::claim(const std::string& phone, char mode, const Addr& addr) {
  if (!validPhoneId(phone) || !validMode(mode) || !validMac(addr.mac) || addr.type > 1) return false;
  for (Entry& e : entries_) {
    if (e.mode == mode && e.addr == addr && e.phone == phone) { e.seq = nextSeq(); return false; }  // already so
  }
  const std::string prevOwner = phoneFor(mode, addr);
  if (!prevOwner.empty() && active_ && *active_ == prevOwner) active_ = phone;
  entries_.erase(std::remove_if(entries_.begin(), entries_.end(),
                                [&](const Entry& e) { return e.mode == mode && (e.addr == addr || e.phone == phone); }),
                 entries_.end());
  while (entries_.size() >= kMaxEntries) {
    auto oldest = std::min_element(entries_.begin(), entries_.end(), [](const Entry& a, const Entry& b) { return a.seq < b.seq; });
    entries_.erase(oldest);
  }
  entries_.push_back(Entry{phone, mode, addr, nextSeq()});
  return true;
}

bool PhoneBonds::touch(char mode, const Addr& addr) {
  for (Entry& e : entries_)
    if (e.mode == mode && e.addr == addr) { e.seq = nextSeq(); return true; }
  return false;
}

std::string PhoneBonds::phoneFor(char mode, const Addr& addr) const {
  for (const Entry& e : entries_)
    if (e.mode == mode && e.addr == addr) return e.phone;
  return "";
}

std::vector<std::string> PhoneBonds::phones() const {
  std::vector<const Entry*> byRecent;
  for (const Entry& e : entries_) byRecent.push_back(&e);
  std::sort(byRecent.begin(), byRecent.end(), [](const Entry* a, const Entry* b) { return a->seq > b->seq; });
  std::vector<std::string> out;
  for (const Entry* e : byRecent)
    if (std::find(out.begin(), out.end(), e->phone) == out.end()) out.push_back(e->phone);
  return out;
}

bool PhoneBonds::retain(const std::function<bool(const Addr&)>& bonded) {
  const size_t before = entries_.size();
  entries_.erase(std::remove_if(entries_.begin(), entries_.end(), [&](const Entry& e) { return !bonded(e.addr); }),
                 entries_.end());
  return entries_.size() != before;
}

bool PhoneBonds::keepOnly(const std::vector<std::string>& phones) {
  const size_t before = entries_.size();
  entries_.erase(std::remove_if(entries_.begin(), entries_.end(),
                                [&](const Entry& e) { return std::find(phones.begin(), phones.end(), e.phone) == phones.end(); }),
                 entries_.end());
  return entries_.size() != before;
}

LinkPolicy PhoneBonds::policy(char mode, bool attach) const {
  LinkPolicy p;
  auto ownedHere = [&] {
    std::vector<Addr> v;
    for (const Entry& e : entries_)
      if (e.mode == mode) v.push_back(e.addr);
    return v;
  };
  p.owned = ownedHere();
  if (attach) {
    p.kind = Filter::NewFor;
    p.deny = p.owned;
    return p;
  }
  if (!active_) return p;  // Any
  for (const Entry& e : entries_)
    if (e.mode == mode && e.phone == *active_) p.allow.push_back(e.addr);
  if (!p.allow.empty()) {
    p.kind = Filter::Only;
    return p;
  }
  p.kind = Filter::NewFor;
  p.target = *active_;
  p.deny = p.owned;
  return p;
}

}  // namespace bonds

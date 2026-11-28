#include "store/Secrets.h"
#include <ArduinoJson.h>
#include <algorithm>
#include "bond/PhoneBonds.h"

namespace secrets {

bool validCode(const std::string& code) {
  if (code.size() > kMaxLen) return false;
  for (unsigned char c : code) if (c < 0x20 || c > 0x7E) return false;
  return true;
}

void wipe(std::string& s) {
  std::fill(s.begin(), s.end(), '\0');
  s.clear();
}

bool mayType(const std::string& target, const std::string& peerPhone, const std::optional<std::string>& active) {
  if (!peerPhone.empty()) return peerPhone == target;
  return !active || *active == target;
}

std::string Store::slotKey(size_t slot) { return "sc" + std::to_string(slot); }

void Store::load() {
  for (Slot& s : slots_) { wipe(s.code); s.phone.clear(); }
  for (size_t i = 0; i < kMaxPhones; i++) {
    std::string raw;
    if (!kv_.get(slotKey(i).c_str(), raw)) continue;
    JsonDocument d;
    const bool bad = deserializeJson(d, raw) || !d["p"].is<const char*>() || !d["c"].is<const char*>();
    wipe(raw);
    if (bad) continue;
    const std::string phone = d["p"].as<const char*>();
    std::string code = d["c"].as<const char*>();
    const bool dup = has(phone);
    if (!bonds::validPhoneId(phone) || code.empty() || !validCode(code) || dup) { wipe(code); continue; }
    slots_[i].phone = phone;
    slots_[i].code = std::move(code);
  }
}

bool Store::erase(size_t slot) {
  const std::string key = slotKey(slot);
  kv_.erase(key.c_str());
  std::string left;
  if (kv_.get(key.c_str(), left)) { wipe(left); return false; }  // still there: the erase failed
  wipe(slots_[slot].code);
  slots_[slot].phone.clear();
  return true;
}

SetResult Store::set(const std::string& phone, const std::string& code) {
  if (!bonds::validPhoneId(phone) || !validCode(code)) return SetResult::SaveFailed;  // the parser already checked
  size_t at = kMaxPhones, free = kMaxPhones;
  for (size_t i = 0; i < kMaxPhones; i++) {
    if (slots_[i].phone == phone) at = i;
    else if (slots_[i].phone.empty() && free == kMaxPhones) free = i;
  }
  if (code.empty()) {  // forget
    if (at == kMaxPhones) return SetResult::Ok;
    return erase(at) ? SetResult::Ok : SetResult::SaveFailed;
  }
  if (at != kMaxPhones && slots_[at].code == code) return SetResult::Ok;
  const size_t slot = at != kMaxPhones ? at : free;
  if (slot == kMaxPhones) return SetResult::Full;  // refuse a 17th phone; never evict another phone's code
  JsonDocument d;
  d["p"] = phone;
  d["c"] = code;
  std::string raw;
  serializeJson(d, raw);
  const bool ok = kv_.put(slotKey(slot).c_str(), raw);
  wipe(raw);
  if (!ok) return SetResult::SaveFailed;
  wipe(slots_[slot].code);
  slots_[slot].phone = phone;
  slots_[slot].code = code;
  return SetResult::Ok;
}

bool Store::has(const std::string& phone) const {
  for (const Slot& s : slots_) if (!s.phone.empty() && s.phone == phone) return true;
  return false;
}

bool Store::get(const std::string& phone, std::string& out) const {
  for (const Slot& s : slots_)
    if (!s.phone.empty() && s.phone == phone) { out = s.code; return true; }
  return false;
}

std::vector<std::string> Store::phones() const {
  std::vector<std::string> out;
  for (const Slot& s : slots_) if (!s.phone.empty()) out.push_back(s.phone);
  return out;
}

size_t Store::size() const { return phones().size(); }

bool Store::keepOnly(const std::vector<std::string>& keep) {
  bool changed = false;
  for (size_t i = 0; i < kMaxPhones; i++) {
    if (slots_[i].phone.empty() || std::find(keep.begin(), keep.end(), slots_[i].phone) != keep.end()) continue;
    changed |= erase(i);
  }
  return changed;
}

bool Store::eraseAll() {
  bool ok = true;
  for (size_t i = 0; i < kMaxPhones; i++) {
    // Erase every key, also slots this boot thought free (an unreadable record still holds bytes).
    if (slots_[i].phone.empty()) { const std::string k = slotKey(i); kv_.erase(k.c_str()); continue; }
    ok &= erase(i);
  }
  return ok;
}

}  // namespace secrets

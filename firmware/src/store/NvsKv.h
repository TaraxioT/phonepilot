// IKv over Arduino Preferences (NVS namespace "pb"). Device only.
#pragma once
#include <Preferences.h>
#include "store/Settings.h"

class NvsKv : public IKv {
 public:
  bool begin() { return prefs_.begin("pb", false); }
  bool get(const char* key, std::string& out) override {
    if (!prefs_.isKey(key)) return false;
    out = prefs_.getString(key).c_str();
    return true;
  }
  bool put(const char* key, const std::string& v) override { return prefs_.putString(key, v.c_str()) == v.size(); }
  void erase(const char* key) override { if (prefs_.isKey(key)) prefs_.remove(key); }
  void clear() { prefs_.clear(); }
 private:
  Preferences prefs_;
};

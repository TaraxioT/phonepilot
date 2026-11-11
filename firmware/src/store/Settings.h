// Persistent bridge settings (NVS namespace "pb": mode, cpuX, cpuY, srv, rig, tok) behind a key-value interface.
#pragma once
#include <string>
#include "store/PointerMode.h"

struct IKv {
  virtual ~IKv() = default;
  virtual bool get(const char* key, std::string& out) = 0;
  virtual bool put(const char* key, const std::string& value) = 0;
  virtual void erase(const char* key) = 0;
};

class Settings {
 public:
  static constexpr float kDefaultCountsPerUnit = 1000.f;  // replaced by X1 calibration in rel_mouse mode

  explicit Settings(IKv& kv) : kv_(kv) {}
  void load();

  /** Defaults to rel_mouse until spikes S1/S5 say otherwise; set per rig with `set_mode`. */
  PointerMode mode() const { return mode_; }
  bool setMode(PointerMode m);

  float cpuX() const { return cpuX_; }
  float cpuY() const { return cpuY_; }
  bool setRelCalibration(float x, float y);

  /** Server host[:port] without scheme; `secure()` is false only for an explicit ws:// or http:// origin. */
  const std::string& srv() const { return srv_; }
  bool secure() const { return secure_; }
  const std::string& rig() const { return rig_; }
  const std::string& tok() const { return tok_; }
  bool provisioned() const { return !srv_.empty() && !rig_.empty() && !tok_.empty(); }
  /** Accepts a bare host or an origin with http(s)/ws(s) scheme; a trailing path or slash is dropped. */
  bool setServer(const std::string& origin, const std::string& rig, const std::string& tok);
  void clearServer();

 private:
  IKv& kv_;
  PointerMode mode_ = PointerMode::RelMouse;
  float cpuX_ = kDefaultCountsPerUnit, cpuY_ = kDefaultCountsPerUnit;
  std::string srv_, rig_, tok_;
  bool secure_ = true;
};

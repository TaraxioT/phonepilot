#include "net/StatusJson.h"
#include <ArduinoJson.h>

namespace statuspage {

std::string json(const Snapshot& s) {
  JsonDocument d;
  d["name"] = s.name;
  d["fw"] = s.fw;
  d["mode"] = s.mode;
  JsonObject w = d["wifi"].to<JsonObject>();
  w["connected"] = s.wifi;
  w["ssid"] = s.ssid;
  w["ip"] = s.ip;
  w["rssi"] = s.rssi;
  w["host"] = s.host.empty() ? std::string() : s.host + ".local";
  JsonObject sv = d["server"].to<JsonObject>();
  sv["state"] = s.server;
  sv["host"] = s.serverHost;
  sv["rig"] = s.rig;
  sv["reconnects"] = s.reconnects;
  JsonObject b = d["bluetooth"].to<JsonObject>();
  b["connected"] = s.ble;
  b["peer"] = s.peer;
  b["phone"] = s.peerPhone;
  b["selectedPhone"] = s.activePhone;
  b["pairing"] = s.pairing;
  b["pairingLeftS"] = s.pairingLeftS;
  JsonDocument hw;
  if (deserializeJson(hw, s.hwJson) == DeserializationError::Ok) d["hw"] = hw;
  else d["hw"] = nullptr;
  JsonObject sys = d["system"].to<JsonObject>();
  sys["upS"] = s.upS;
  sys["heap"] = s.heap;
  sys["minHeap"] = s.minHeap;
  sys["psram"] = s.psram;
  std::string out;
  serializeJson(d, out);
  return out;
}

}  // namespace statuspage

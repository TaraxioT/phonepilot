// The local status page's data (F-54): a read-only snapshot of the Clicker as JSON, served at /status.json on the home
// network by StatusPage. Pure and host-testable. It never carries the bridge token or Wi-Fi password.
#pragma once
#include <cstdint>
#include <string>

namespace statuspage {

struct Snapshot {
  std::string name;        // live Bluetooth name, e.g. "Phonepilot Keyboard F429-A"
  std::string fw;          // FW_VERSION
  std::string mode;        // pointer mode: touch | abs_mouse | rel_mouse
  bool wifi = false;
  std::string ssid, ip, host;  // host: the mDNS name without ".local", e.g. "phonepilot-f429"
  int rssi = 0;
  std::string server;      // unset | connecting | online | failed
  std::string serverHost, rig;
  uint32_t reconnects = 0;
  bool ble = false;        // a phone is the connected Bluetooth HID peer
  std::string peer;        // its address, "" when none
  std::string peerPhone;   // the phone id that peer's bond belongs to, "" when none
  std::string activePhone; // the selected phone id (select_phone), "" when none
  bool pairing = false;
  uint32_t pairingLeftS = 0;
  std::string hwJson;      // ClickerHw object text (hw::reportJson)
  uint32_t upS = 0, heap = 0, minHeap = 0, psram = 0;
};

/** The snapshot as one JSON object; hw is embedded as an object (null when hwJson is not valid JSON). */
std::string json(const Snapshot& s);

}  // namespace statuspage

// Local status page (F-54): http://<host>.local/ (and the Clicker's IP) on the home network shows whether the Clicker
// is on Wi-Fi, online with the server and connected to a phone. GET / is a small self-refreshing page, GET
// /status.json the data (net/StatusJson). Read-only; runs only while joined to Wi-Fi and the setup portal is closed
// (the portal owns port 80). Device only.
#pragma once
#include <functional>
#include <string>

namespace statuspage {
/** `host`: the mDNS name without ".local". `snapshot` returns the /status.json body; called from loop(). */
void begin(const std::string& host, std::function<std::string()> snapshot);
/** Starts or stops the server as Wi-Fi and the portal come and go, and serves pending requests. */
void loop(bool wifiUp, bool portalActive);
}  // namespace statuspage

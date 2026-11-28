#include "net/StatusPage.h"
#include <Arduino.h>
#include <ESPmDNS.h>
#include <WebServer.h>
#include <WiFi.h>

namespace statuspage {
namespace {

// Self-refreshing page: polls /status.json every 2 s and writes values with textContent only (no HTML from data).
const char kPage[] PROGMEM = R"HTML(<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Phonepilot Keyboard status</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#14171c;--mute:#5b6472;--line:#e3e6eb;--ok:#14a05a;--warn:#c98a04;--bad:#d93844}
@media (prefers-color-scheme:dark){:root{--bg:#0f1216;--card:#181c22;--ink:#e8ebf0;--mute:#9aa3b1;--line:#262c35}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.45 system-ui,-apple-system,sans-serif}
main{max-width:560px;margin:0 auto;padding:20px 16px}h1{font-size:20px;margin:0 0 4px}
#sub{color:var(--mute);margin:0 0 16px}#banner{padding:12px 14px;border-radius:10px;font-weight:600;margin-bottom:16px;color:#fff;background:var(--mute)}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;overflow:hidden}
.row{display:flex;gap:12px;padding:11px 14px;border-top:1px solid var(--line);align-items:baseline}.row:first-child{border-top:0}
.k{width:120px;flex:none;color:var(--mute)}.v{flex:1;min-width:0;overflow-wrap:anywhere}
.dot{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:7px;background:var(--mute)}
.ok{background:var(--ok)}.warn{background:var(--warn)}.bad{background:var(--bad)}
small{color:var(--mute)}
</style></head><body><main>
<h1 id="name">Phonepilot Keyboard</h1><p id="sub">Loading…</p><div id="banner">Checking…</div>
<div class="card" id="rows"></div>
<p><small>Refreshes every 2 seconds. <a href="/status.json">status.json</a></small></p>
</main><script>
const $=id=>document.getElementById(id);
function row(k,v,cls,note){const r=document.createElement('div');r.className='row';
const a=document.createElement('div');a.className='k';a.textContent=k;const b=document.createElement('div');b.className='v';
if(cls){const d=document.createElement('span');d.className='dot '+cls;b.appendChild(d)}
b.appendChild(document.createTextNode(v));if(note){const s=document.createElement('small');s.textContent='  '+note;b.appendChild(s)}
r.append(a,b);return r}
function up(s){const d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return (d?d+'d ':'')+(d||h?h+'h ':'')+m+'m '+(s%60)+'s'}
async function tick(){try{const r=await fetch('/status.json',{cache:'no-store'});const s=await r.json();
$('sub').textContent=s.name+' · Firmware '+s.fw+' · '+(s.wifi.host||s.wifi.ip);
const online=s.server.state==='online',phone=s.bluetooth.connected;
const b=$('banner');
if(online&&phone){b.textContent='Online and connected to a phone';b.style.background='var(--ok)'}
else if(online){b.textContent='Online, waiting for a phone';b.style.background='var(--warn)'}
else{b.textContent='Not online with the server ('+s.server.state+')';b.style.background='var(--bad)'}
const sv={online:'ok',connecting:'warn',failed:'bad',unset:'bad'}[s.server.state]||'warn';
const rs=s.wifi.rssi,sig=rs>-60?'strong':rs>-72?'good':'weak';
const hw=s.hw||{};const rows=[
row('Wi-Fi',s.wifi.connected?s.wifi.ssid:'not connected',s.wifi.connected?'ok':'bad',s.wifi.connected?s.wifi.ip+' · '+rs+' dBm ('+sig+')':''),
row('Server',s.server.state,sv,s.server.host+(s.server.reconnects?' · '+s.server.reconnects+' reconnects':'')),
row('Phone',phone?(s.bluetooth.phone||'connected'):'none connected',phone?'ok':'warn',phone?s.bluetooth.peer:''),
row('Selected phone',s.bluetooth.selectedPhone||'none'),
row('Pairing mode',s.bluetooth.pairing?'on ('+s.bluetooth.pairingLeftS+' s left)':'off',s.bluetooth.pairing?'warn':''),
row('Pointer mode',s.mode),
row('Hardware',(hw.screen?'screen':'no screen')+' · LED '+(hw.led==='ws2812'?'on GPIO'+hw.ledPin:'none')),
row('Rig',s.server.rig||'—'),
row('Uptime',up(s.system.upS)),
row('Memory',Math.round(s.system.heap/1024)+' KB free',null,'lowest '+Math.round(s.system.minHeap/1024)+' KB')];
$('rows').replaceChildren(...rows)}
catch(e){$('banner').textContent='Phonepilot Keyboard not reachable';$('banner').style.background='var(--bad)'}}
tick();setInterval(tick,2000);
</script></body></html>)HTML";

WebServer server(80);
std::string mdnsHost;
std::function<std::string()> snap;
bool running = false, mdnsUp = false;

void start() {
  server.begin();
  if (!mdnsUp && MDNS.begin(mdnsHost.c_str())) {
    MDNS.addService("http", "tcp", 80);
    mdnsUp = true;
  }
  running = true;
  log_i("status page: http://%s.local/ and http://%s/", mdnsHost.c_str(), WiFi.localIP().toString().c_str());
}

void stop() {
  server.stop();
  if (mdnsUp) { MDNS.end(); mdnsUp = false; }
  running = false;
  log_i("status page stopped");
}

}  // namespace

void begin(const std::string& host, std::function<std::string()> snapshot) {
  mdnsHost = host;
  snap = std::move(snapshot);
  server.on("/", HTTP_GET, [] { server.send_P(200, "text/html; charset=utf-8", kPage); });
  server.on("/status.json", HTTP_GET, [] {
    server.sendHeader("Cache-Control", "no-store");
    server.send(200, "application/json", snap ? snap().c_str() : "{}");
  });
  server.onNotFound([] { server.send(404, "text/plain", "Not found. Try / or /status.json"); });
}

void loop(bool wifiUp, bool portalActive) {
  const bool want = wifiUp && !portalActive;
  if (want && !running) start();
  else if (!want && running) stop();
  if (running) server.handleClient();
}

}  // namespace statuspage

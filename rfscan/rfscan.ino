#include <WiFi.h>
#include "esp_wifi.h"
#include <BLEDevice.h>
#include <BLEScan.h>

// Amazon devices found on the LAN (ARP)
static const uint8_t TGT[][6] = {{0x34,0x25,0xbe,0x87,0xa7,0xee},{0xac,0xcc,0xfc,0xed,0xc8,0xe1}};
static const char* TGTN[] = {"amazon_.13","amazon_.8"};
#define NT 2

volatile uint32_t pk, by, tgtPk[NT], tgtBy[NT]; volatile int32_t nfSum, rssiSum, tgtRssi[NT]; volatile uint32_t nfN;
volatile uint32_t retry, mgmt, data;
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

void IRAM_ATTR cb(void* buf, wifi_promiscuous_pkt_type_t t) {
  auto* p = (wifi_promiscuous_pkt_t*)buf;
  const uint8_t* f = p->payload; uint16_t len = p->rx_ctrl.sig_len;
  portENTER_CRITICAL_ISR(&mux);
  pk++; by += len; nfSum += p->rx_ctrl.noise_floor; rssiSum += p->rx_ctrl.rssi; nfN++;
  if (t == WIFI_PKT_MGMT) mgmt++; else if (t == WIFI_PKT_DATA) data++;
  if (len >= 16) {
    if (f[1] & 0x08) retry++;
    for (int i = 0; i < NT; i++) if (memcmp(f + 10, TGT[i], 6) == 0) { tgtPk[i]++; tgtBy[i] += len; tgtRssi[i] = p->rx_ctrl.rssi; }
  }
  portEXIT_CRITICAL_ISR(&mux);
}

void sweep(int rounds, int dwell) {
  Serial.println("#SWEEP ch pkts kB retry% data mgmt avgRSSI noisefloor | targets(pkts,kB,rssi)");
  for (int r = 0; r < rounds; r++) for (int ch = 1; ch <= 13; ch++) {
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    portENTER_CRITICAL(&mux); pk=by=nfSum=rssiSum=nfN=retry=mgmt=data=0; for(int i=0;i<NT;i++){tgtPk[i]=tgtBy[i]=0;tgtRssi[i]=0;} portEXIT_CRITICAL(&mux);
    delay(dwell);
    portENTER_CRITICAL(&mux);
    uint32_t P=pk,B=by,R=retry,D=data,M=mgmt,N=nfN; int32_t NF=nfSum,RS=rssiSum; uint32_t TP[NT],TB[NT]; int32_t TR[NT];
    for(int i=0;i<NT;i++){TP[i]=tgtPk[i];TB[i]=tgtBy[i];TR[i]=tgtRssi[i];}
    portEXIT_CRITICAL(&mux);
    Serial.printf("R%d ch%2d %5u %6.1f %5.1f %5u %4u %5d %5d |", r, ch, P, B/1024.0, P?100.0*R/P:0, D, M, N?RS/(int)N:0, N?NF/(int)N:0);
    for(int i=0;i<NT;i++) Serial.printf(" %s=%u,%.1f,%d", TGTN[i], TP[i], TB[i]/1024.0, TR[i]);
    Serial.println();
  }
}

void setup() {
  Serial.begin(115200); delay(1500);
  WiFi.mode(WIFI_STA); WiFi.disconnect();
  Serial.println("#APSCAN");
  int n = WiFi.scanNetworks(false, true, false, 300);
  for (int i = 0; i < n; i++) Serial.printf("AP ch%2d rssi%4d %s %s\n", WiFi.channel(i), WiFi.RSSI(i), WiFi.BSSIDstr(i).c_str(), WiFi.SSID(i).length()?"(named)":"(hidden)");
  wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT | WIFI_PROMIS_FILTER_MASK_DATA | WIFI_PROMIS_FILTER_MASK_CTRL};
  esp_wifi_set_promiscuous_filter(&flt);
  esp_wifi_set_promiscuous_rx_cb(cb);
  esp_wifi_set_promiscuous(true);
  sweep(2, 1500);
  esp_wifi_set_promiscuous(false);
  Serial.println("#BLE");
  BLEDevice::init("");
  BLEScan* s = BLEDevice::getScan(); s->setActiveScan(false); s->setInterval(100); s->setWindow(99);
  BLEScanResults* res = s->start(8, false);
  int strong = 0; for (int i = 0; i < res->getCount(); i++) if (res->getDevice(i).getRSSI() > -70) strong++;
  Serial.printf("BLE devices=%d strong(>-70dBm)=%d\n", res->getCount(), strong);
  esp_wifi_set_promiscuous(true);
  Serial.println("#FOCUS");
}

void loop() { sweep(1, 1000); }

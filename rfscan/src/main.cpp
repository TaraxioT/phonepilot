#include <Arduino.h>
#include <WiFi.h>
#include "esp_wifi.h"

static const uint8_t TGT[][6] = {{0x34,0x25,0xbe,0x87,0xa7,0xee},{0xac,0xcc,0xfc,0xed,0xc8,0xe1}};
static const char* TGTN[] = {".13",".8"};
#define NT 2
struct C { uint32_t up, upB, upRetry, dn, dnB, dnRetry; int32_t rssiSum; uint32_t rssiN; };
volatile C c[NT]; volatile uint32_t pk, by, retry; volatile int32_t nfSum; volatile uint32_t nfN;
portMUX_TYPE mux = portMUX_INITIALIZER_UNLOCKED;

void IRAM_ATTR cb(void* buf, wifi_promiscuous_pkt_type_t t) {
  auto* p = (wifi_promiscuous_pkt_t*)buf; const uint8_t* f = p->payload; uint16_t len = p->rx_ctrl.sig_len;
  portENTER_CRITICAL_ISR(&mux);
  pk++; by += len; nfSum += p->rx_ctrl.noise_floor; nfN++;
  bool rt = len >= 2 && (f[1] & 0x08); if (rt) retry++;
  if (len >= 16) for (int i = 0; i < NT; i++) {
    if (memcmp(f + 10, TGT[i], 6) == 0) { c[i].up++; c[i].upB += len; if (rt) c[i].upRetry++; c[i].rssiSum += p->rx_ctrl.rssi; c[i].rssiN++; }
    else if (memcmp(f + 4, TGT[i], 6) == 0 && t != WIFI_PKT_CTRL) { c[i].dn++; c[i].dnB += len; if (rt) c[i].dnRetry++; }
  }
  portEXIT_CRITICAL_ISR(&mux);
}
void reset() { portENTER_CRITICAL(&mux); pk=by=retry=nfSum=nfN=0; memset((void*)c,0,sizeof(c)); portEXIT_CRITICAL(&mux); }
void report(int ch, int ms) {
  portENTER_CRITICAL(&mux); C s[NT]; memcpy(s,(const void*)c,sizeof(s)); uint32_t P=pk,B=by,R=retry,N=nfN; int32_t NF=nfSum; portEXIT_CRITICAL(&mux);
  Serial.printf("ch%2d %4dms all:%4u pk %6.1fkB/s retry%5.1f%% nf%4d |", ch, ms, P, B/1.024/ms, P?100.0*R/P:0, N?NF/(int)N:0);
  for (int i=0;i<NT;i++) Serial.printf(" %s up:%u(%.1fkB/s,rt%.0f%%,rssi%d) dn:%u(%.1fkB/s,rt%.0f%%)", TGTN[i],
    s[i].up, s[i].upB/1.024/ms, s[i].up?100.0*s[i].upRetry/s[i].up:0, s[i].rssiN?s[i].rssiSum/(int)s[i].rssiN:0,
    s[i].dn, s[i].dnB/1.024/ms, s[i].dn?100.0*s[i].dnRetry/s[i].dn:0);
  Serial.println();
}
void setup() {
  Serial.begin(115200); delay(1500);
  WiFi.mode(WIFI_STA); WiFi.disconnect();
  int n = WiFi.scanNetworks(false, true, false, 300);
  for (int i = 0; i < n; i++) Serial.printf("AP ch%2d rssi%4d %s\n", WiFi.channel(i), WiFi.RSSI(i), WiFi.BSSIDstr(i).c_str());
  wifi_promiscuous_filter_t flt = {.filter_mask = WIFI_PROMIS_FILTER_MASK_MGMT|WIFI_PROMIS_FILTER_MASK_DATA|WIFI_PROMIS_FILTER_MASK_CTRL};
  esp_wifi_set_promiscuous_filter(&flt); esp_wifi_set_promiscuous_rx_cb(cb); esp_wifi_set_promiscuous(true);
  Serial.println("#SWEEP");
  for (int ch = 1; ch <= 13; ch++) { esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE); reset(); delay(1500); report(ch, 1500); }
  Serial.println("#FOCUS");
}
void loop() {
  static int ch = 0;
  if (!ch) { ch = WiFi.channel(0) ? WiFi.channel(0) : 11; }
  esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE); reset(); delay(3000); report(ch, 3000);
}

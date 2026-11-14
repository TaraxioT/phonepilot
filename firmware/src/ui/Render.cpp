#include "ui/Render.h"
#include <clib/u8g2.h>
#include <algorithm>
#include <cmath>
#include <cstdio>

namespace ui {
namespace {

constexpr int W = 72, H = 40;
const uint8_t* const kFont = u8g2_font_t0_16b_tr;       // 8×16 bold: the one text face
const uint8_t* const kDigits = u8g2_font_logisoso22_tn;  // big step number
constexpr int kBase = 25;                                // text baseline for a vertically centred line
constexpr uint32_t kMarqueePauseMs = 1200, kMarqueeGap = 18, kMarqueePxPerS = 28;

/** Draws with a scene offset (slide transitions, burn-in shift). Coordinates may be negative; U8g2 clips. */
struct P {
  u8g2_t* u;
  int ox, oy;
  int cx0 = 0, cx1 = W;  // horizontal clip of this layer (slide transitions); text and the echo clip inside it
  void clip(int x0, int y0, int x1, int y1) const {
    x0 = std::max(x0, cx0); x1 = std::min(x1, cx1);
    y0 = std::max(0, y0); y1 = std::min(H, y1);
    if (x1 <= x0 || y1 <= y0) { x0 = x1 = y0 = y1 = 0; }
    u8g2_SetClipWindow(u, (u8g2_uint_t)x0, (u8g2_uint_t)y0, (u8g2_uint_t)x1, (u8g2_uint_t)y1);
  }
  void unclip() const { u8g2_SetClipWindow(u, (u8g2_uint_t)cx0, 0, (u8g2_uint_t)cx1, H); }
  static u8g2_uint_t c(int v) { return (u8g2_uint_t)v; }
  void px(int x, int y) const { if (in(x, y)) u8g2_DrawPixel(u, c(x + ox), c(y + oy)); }
  bool in(int x, int y) const { return x + ox >= 0 && x + ox < W && y + oy >= 0 && y + oy < H; }
  void box(int x, int y, int w, int h) const {
    int x0 = std::max(0, x + ox), y0 = std::max(0, y + oy), x1 = std::min(W, x + ox + w), y1 = std::min(H, y + oy + h);
    if (x1 > x0 && y1 > y0) u8g2_DrawBox(u, c(x0), c(y0), c(x1 - x0), c(y1 - y0));
  }
  void frame(int x, int y, int w, int h) const { box(x, y, w, 1); box(x, y + h - 1, w, 1); box(x, y, 1, h); box(x + w - 1, y, 1, h); }
  /** Bresenham line, clipped per pixel (safe for any offset). */
  void line(int x0, int y0, int x1, int y1) const {
    int dx = std::abs(x1 - x0), sx = x0 < x1 ? 1 : -1, dy = -std::abs(y1 - y0), sy = y0 < y1 ? 1 : -1, e = dx + dy;
    for (;;) {
      px(x0, y0);
      if (x0 == x1 && y0 == y1) break;
      const int e2 = 2 * e;
      if (e2 >= dy) { e += dy; x0 += sx; }
      if (e2 <= dx) { e += dx; y0 += sy; }
    }
  }
  void thick(int x0, int y0, int x1, int y1, int t = 2) const {
    // Widen across the line's minor axis so diagonals stay t pixels thick.
    const bool steep = std::abs(y1 - y0) > std::abs(x1 - x0);
    for (int k = 0; k < t; k++) {
      const int o = k - (t - 1) / 2;
      if (steep) line(x0 + o, y0, x1 + o, y1); else line(x0, y0 + o, x1, y1 + o);
    }
  }
  void circle(int cx, int cy, int r) const {  // midpoint circle, per-pixel clip
    int x = r, y = 0, err = 1 - r;
    while (x >= y) {
      px(cx + x, cy + y); px(cx + y, cy + x); px(cx - y, cy + x); px(cx - x, cy + y);
      px(cx - x, cy - y); px(cx - y, cy - x); px(cx + y, cy - x); px(cx + x, cy - y);
      y++;
      if (err < 0) err += 2 * y + 1; else { x--; err += 2 * (y - x) + 1; }
    }
  }
  void disc(int cx, int cy, int r) const {
    for (int y = -r; y <= r; y++) {
      const int w = (int)std::floor(std::sqrt((double)(r * r - y * y)) + 0.35);
      box(cx - w, cy + y, 2 * w + 1, 1);
    }
  }
  /** Arc from angle a0 to a1 in degrees (0 = right, counter-clockwise), `t` px thick inward. */
  void arc(int cx, int cy, int r, int a0, int a1, int t = 2) const {
    for (int k = 0; k < t; k++) {
      const int rr = r - k;
      if (rr <= 0) break;
      const int steps = std::max(8, rr * 4);
      int lx = 1 << 30, ly = 0;
      for (int i = 0; i <= steps; i++) {
        const double a = (a0 + (a1 - a0) * (double)i / steps) * 3.14159265358979 / 180.0;
        const int x = cx + (int)std::lround(rr * std::cos(a)), y = cy - (int)std::lround(rr * std::sin(a));
        if (x != lx || y != ly) px(x, y);
        lx = x; ly = y;
      }
    }
  }
  void rframe(int x, int y, int w, int h, int r) const {
    box(x + r, y, w - 2 * r, 1); box(x + r, y + h - 1, w - 2 * r, 1);
    box(x, y + r, 1, h - 2 * r); box(x + w - 1, y + r, 1, h - 2 * r);
    arc(x + r, y + r, r, 90, 180, 1); arc(x + w - 1 - r, y + r, r, 0, 90, 1);
    arc(x + r, y + h - 1 - r, r, 180, 270, 1); arc(x + w - 1 - r, y + h - 1 - r, r, 270, 360, 1);
  }
  void color(int c) const { u8g2_SetDrawColor(u, (uint8_t)c); }
};

// ── text ──────────────────────────────────────────────────────────────────────────────────────────────────────────
/** One line of text in [x, x+w): centred (or left) when it fits, else a marquee clipped to the box. */
void text(const P& p, const std::string& s, int x, int w, int base, uint32_t t, bool center, const uint8_t* font = kFont) {
  u8g2_SetFont(p.u, font);
  u8g2_SetFontMode(p.u, 1);
  int tw = 0;
  for (char ch : s) tw += u8g2_GetGlyphWidth(p.u, (uint8_t)ch);
  if (std::min(W, x + p.ox + w) <= std::max(0, x + p.ox)) return;
  p.clip(x + p.ox, 0, x + p.ox + w, H);
  const int y = base + p.oy;
  auto drawAt = [&](int at) {
    // Glyph by glyph: glyphs entirely off screen are skipped; one that starts just left of x = 0 relies on U8g2's
    // wrap-around clipping (8-bit coordinates, display narrower than 128 px).
    for (char ch : s) {
      const int adv = u8g2_GetGlyphWidth(p.u, (uint8_t)ch);  // advance (delta x), not the ink width
      if (at < W && at + adv > 0) u8g2_DrawGlyph(p.u, (u8g2_uint_t)at, (u8g2_uint_t)y, (uint8_t)ch);
      at += adv;
    }
  };
  if (tw <= w) {
    drawAt(x + p.ox + (center ? (w - tw) / 2 : 0));
  } else {
    const int off = marqueeOffset(tw, w, t);
    drawAt(x + p.ox - off);
    drawAt(x + p.ox - off + tw + (int)kMarqueeGap);
  }
  p.unclip();
}

// ── glyphs (2 px strokes) ─────────────────────────────────────────────────────────────────────────────────────────
void bluetooth(const P& p, int cx, int top, int h) {
  const int r = (int)std::lround(h * 0.27), q = h / 4;
  p.thick(cx, top, cx, top + h, 2);
  p.thick(cx, top, cx + r, top + q, 2);
  p.thick(cx + r, top + q, cx - r, top + h - q, 2);
  p.thick(cx, top + h, cx + r, top + h - q, 2);
  p.thick(cx + r, top + h - q, cx - r, top + q, 2);
}
/** Wi-Fi fan: dot + `lit` of 3 arcs (the rest dotted), base at (cx, by). */
void wifi(const P& p, int cx, int by, int lit, int scale = 6) {
  p.disc(cx, by - 1, 2);
  for (int i = 1; i <= 3; i++) {
    const int r = scale * i + 2;
    if (i <= lit) p.arc(cx, by, r, 45, 135, 2);
    else
      for (int a = 48; a <= 132; a += 12) p.px(cx + (int)std::lround(r * std::cos(a * 3.14159265 / 180)), by - (int)std::lround(r * std::sin(a * 3.14159265 / 180)));
  }
}
void cloud(const P& p, int x, int y) {  // 20×13
  p.disc(x + 6, y + 8, 4);
  p.disc(x + 11, y + 5, 5);
  p.disc(x + 15, y + 8, 4);
  p.box(x + 5, y + 8, 11, 5);
}
void phone(const P& p, int x, int y, int w, int h) {
  p.rframe(x, y, w, h, 3);
  p.rframe(x + 1, y + 1, w - 2, h - 2, 2);
  p.box(x + w / 2 - 2, y + 3, 4, 1);  // speaker
  p.box(x + w / 2 - 2, y + h - 4, 4, 1);  // home bar
}
void check(const P& p, int cx, int cy, int s) {
  p.thick(cx - s, cy, cx - s / 3, cy + (2 * s) / 3, 3);
  p.thick(cx - s / 3, cy + (2 * s) / 3, cx + s, cy - (2 * s) / 3, 3);
}
void cross(const P& p, int cx, int cy, int s) {
  p.thick(cx - s, cy - s, cx + s, cy + s, 3);
  p.thick(cx - s, cy + s, cx + s, cy - s, 3);
}
void arrow(const P& p, int x, int cy, int len) {
  p.box(x, cy - 1, len - 3, 3);
  for (int i = 0; i < 6; i++) p.box(x + len - 7 + i, cy - 5 + i, 1, 11 - 2 * i);
}
void download(const P& p, int x, int y) {  // 16×18: arrow into a tray
  p.box(x + 7, y, 3, 9);
  for (int i = 0; i < 5; i++) p.box(x + 3 + i, y + 7 + i, 11 - 2 * i, 1);
  p.box(x, y + 13, 2, 5); p.box(x + 15, y + 13, 2, 5); p.box(x, y + 16, 17, 2);
}
/** Small round X badge, punched out of what is under it. */
void badgeX(const P& p, int cx, int cy) {
  p.color(0); p.disc(cx, cy, 5); p.color(1);
  p.disc(cx, cy, 4);
  p.color(0); p.line(cx - 2, cy - 2, cx + 2, cy + 2); p.line(cx - 2, cy + 2, cx + 2, cy - 2); p.color(1);
}
/** Status dot: filled when ok, ring when not. */
void dot(const P& p, int cx, int cy, bool ok) {
  if (ok) p.disc(cx, cy, 2); else p.circle(cx, cy, 2);
}

float ease(float t) { t = std::min(1.f, std::max(0.f, t)); return 1 - (1 - t) * (1 - t) * (1 - t); }

// ── tap echo (phone outline 18×35 with the screen at (3,6) 14×26) ──────────────────────────────────────────────────
void echo(const P& p, const Frame& f, uint32_t now) {
  constexpr int PX = 0, PY = 2, PW = 18, PH = 35, SX = 3, SY = 6, SW = 13, SH = 25;
  phone(p, PX, PY, PW, PH);
  auto mx = [&](float v) { return PX + SX + (int)std::lround(v * SW); };
  auto my = [&](float v) { return PY + SY + (int)std::lround(v * SH); };
  p.clip(PX + SX + p.ox, PY + SY + p.oy, PX + SX + SW + 1 + p.ox, PY + SY + SH + 1 + p.oy);
  for (const Action& a : f.actions) {
    const uint32_t age = now - a.at;
    switch (a.kind) {
      case Act::Tap:
      case Act::Press: {
        const int x = mx(a.x), y = my(a.y);
        if (age <= a.durMs) p.disc(x, y, a.kind == Act::Press ? 2 : 1);  // finger down
        const int r = 2 + (int)(age / 90);
        if (r <= 8) p.circle(x, y, r);
        if (r >= 5 && r <= 10) p.circle(x, y, r - 3);
        break;
      }
      case Act::Swipe: {
        const float prog = a.durMs ? std::min(1.f, (float)age / (float)a.durMs) : 1.f;
        const int x0 = mx(a.x), y0 = my(a.y);
        const int x1 = x0 + (int)std::lround((mx(a.x2) - x0) * prog), y1 = y0 + (int)std::lround((my(a.y2) - y0) * prog);
        const int fade = (int)((age > a.durMs ? age - a.durMs : 0) / 150);  // the streak shortens after the finger lifts
        const float tail = std::min(1.f, 0.25f * fade);
        p.thick(x0 + (int)std::lround((x1 - x0) * tail), y0 + (int)std::lround((y1 - y0) * tail), x1, y1, 2);
        if (age <= a.durMs) p.disc(x1, y1, 2);
        break;
      }
      case Act::Type: {
        // A text field filling up, with a blinking caret, over a keyboard of dots.
        const float prog = a.durMs ? std::min(1.f, (float)age / (float)a.durMs) : 1.f;
        const int bx = PX + SX + 1, by = PY + SY + 8, bw = SW - 1;
        p.frame(bx, by, bw, 5);
        const int fill = (int)std::lround((bw - 3) * prog);
        p.box(bx + 1, by + 2, fill, 1);
        if (((now / 250) % 2) == 0) p.box(bx + 1 + fill, by + 1, 1, 3);
        for (int r = 0; r < 3; r++)
          for (int k = 0; k < 6; k++) p.px(PX + SX + 1 + k * 2 + (r == 1), PY + SY + SH - 9 + r * 3);
        break;
      }
      case Act::Key: {
        if (age < 300) p.box(PX + SX + 3, PY + SY + SH - 4, SW - 6, 3);
        break;
      }
    }
  }
  p.unclip();
}

// ── scenes ────────────────────────────────────────────────────────────────────────────────────────────────────────
void scene(const P& p, const View& v, const Frame& f, uint32_t now) {
  const uint32_t t = now - v.since;
  switch (v.scene) {
    case Scene::Off:
      break;
    case Scene::Starting: {
      // The Clicker's own live Bluetooth name suffix (e.g. "3B9D-T") revealed by a wipe, then the tap mark lands; with
      // no name known yet, just the wipe and the mark (no fixed wordmark).
      const int wipe = 2 + (int)std::lround(ease((float)t / 700.f) * W);
      if (!v.text.empty()) text(p, v.text, 0, 60, 22, 0, true);
      p.color(0); p.box(wipe, 0, W, H); p.color(1);
      if (wipe < W) p.box(wipe - 2, 4, 2, 24);
      if (t > 700) {
        const int r = std::min(4, (int)((t - 700) / 60));
        p.disc(64, 16, std::max(1, r / 2 + 1));
        if (r >= 3) p.circle(64, 16, r + 1);
        const int ul = (int)std::lround(ease((float)(t - 700) / 400.f) * 56);
        p.box(2, 27, ul, 2);
      }
      break;
    }
    case Scene::NotSetUp:
    case Scene::Pair: {
      // Bluetooth in a disc that pulses (ring on for half of each 1.2 s beat).
      const bool beat = (t % 1200) < 600;
      p.disc(11, 19, 11);
      p.color(0); bluetooth(p, 11, 9, 20); p.color(1);
      if (beat) p.circle(11, 19, 13);
      text(p, v.text, 26, 45, kBase, t, false);
      break;
    }
    case Scene::Pairing: {
      // Pairing mode: Bluetooth mark, "PAIR", the Clicker's own name suffix (what the phone lists), and a bar that
      // empties over the 120 s (the motion; the LED breathes blue).
      bluetooth(p, 8, 3, 24);
      if (v.text.empty()) {
        text(p, "PAIR", 20, 52, 21, t, false);
      } else {
        text(p, "PAIR", 20, 52, 13, t, false);
        text(p, v.text, 20, 52, 29, t, false);
      }
      p.frame(1, 33, 70, 7);
      const int left = std::max(0, std::min(1000, v.value));
      p.box(3, 35, (int)std::lround(66.0 * left / 1000.0), 3);
      break;
    }
    case Scene::WifiConn: {
      wifi(p, 12, 29, (int)((t / 400) % 4));
      text(p, "WI-FI", 28, 43, kBase, t, false);
      break;
    }
    case Scene::ServerConn: {
      cloud(p, 0, 11);
      const int lit = (int)((t / 350) % 4);
      for (int i = 0; i < 3; i++) dot(p, 4 + i * 6, 31, i < lit);
      text(p, "SERVER", 23, 48, kBase, t, false);
      break;
    }
    case Scene::Attaching: {
      // The selected phone is not connected yet: phone ··· Bluetooth, the dots travelling, Bluetooth blinking. No
      // name: there is no live peer to name (F-48).
      phone(p, 10, 2, 16, 35);
      for (int i = 0; i < 3; i++) if ((int)((t / 200) % 4) > i) p.box(30 + i * 4, 19, 2, 2);
      if ((t % 1000) < 650) bluetooth(p, 52, 8, 22);
      break;
    }
    case Scene::Ready: {
      if (!v.text.empty()) {
        text(p, v.text, 1, 69, 20, t, true);
        dot(p, 26, 32, v.wifiOk);
        dot(p, 35, 32, v.serverOk);
        dot(p, 44, 32, v.bleOk);
      } else {
        // Connected, but the peer is not the phone the hub named (or no name came): phone — Bluetooth, glyphs only.
        phone(p, 10, 2, 16, 35);
        p.box(30, 18, 11, 2);
        bluetooth(p, 52, 4, 20);
        dot(p, 44, 33, v.wifiOk);
        dot(p, 52, 33, v.serverOk);
        dot(p, 60, 33, v.bleOk);
      }
      break;
    }
    case Scene::Working: {
      echo(p, f, now);
      if (v.value >= 0) {
        char n[8];
        snprintf(n, sizeof n, "%d", v.value);
        text(p, n, 20, 51, 30, 0, true, kDigits);
      } else {
        const int a = (int)((t / 4) % 360);
        p.arc(45, 19, 9, a, a + 250, 2);
      }
      for (int i = 0; i < 3; i++) {
        if ((int)((t / 250) % 3) == i) p.box(38 + i * 6, 35, 3, 3); else p.px(39 + i * 6, 36);
      }
      break;
    }
    case Scene::Done:
    case Scene::Failed: {
      // Stamp: lands big and settles in 200 ms.
      const float k = 1.f + 0.8f * (1.f - ease((float)t / 200.f));
      const int s = (int)std::lround(8 * k);
      if (v.scene == Scene::Done) check(p, 11, 21, s); else cross(p, 10, 20, (int)std::lround(7 * k));
      text(p, v.scene == Scene::Done ? "DONE" : "FAILED", v.scene == Scene::Done ? 26 : 23, v.scene == Scene::Done ? 45 : 48,
           kBase, t, false);
      break;
    }
    case Scene::Switching: {
      const float k = ease((float)t / 350.f);
      arrow(p, (int)std::lround(-6 + 7 * k), 19, 17);
      const int x = 22 + (int)std::lround((1 - k) * 50);
      if (v.text.empty()) phone(p, x + 12, 2, 16, 35);  // the next phone, unnamed until it is the live peer
      else text(p, v.text, x, 70 - x + 1, kBase, t > 350 ? t - 350 : 0, false);
      break;
    }
    case Scene::Updating: {
      download(p, 1, 3);
      char pct[8];
      snprintf(pct, sizeof pct, "%d%%", std::max(0, std::min(100, v.value)));
      text(p, pct, 22, 49, 18, 0, true);
      p.frame(1, 28, 69, 9);
      const int fill = (int)std::lround(65.0 * std::max(0, std::min(100, v.value)) / 100.0);
      p.box(3, 30, fill, 5);
      break;
    }
    case Scene::Error: {
      switch (v.err) {
        case ErrKind::Wifi: wifi(p, 12, 29, 3, 5); badgeX(p, 18, 27); break;
        case ErrKind::Server: cloud(p, 0, 11); badgeX(p, 17, 25); break;
        default: download(p, 1, 9); badgeX(p, 15, 12); break;
      }
      text(p, v.text, v.err == ErrKind::Wifi ? 28 : 23, v.err == ErrKind::Wifi ? 43 : 48, kBase, t, false);
      break;
    }
    case Scene::Status: {
      // The live phone name on top (nothing when there is none), then Wi-Fi, server, Bluetooth: icon, struck through
      // when down. Without a name the icons sit in the middle.
      const int dy = v.text.empty() ? -8 : 0;
      if (!v.text.empty()) text(p, v.text, 1, 69, 14, t, true);
      wifi(p, 12, 36 + dy, 3, 3);
      cloud(p, 26, 22 + dy);
      bluetooth(p, 59, 21 + dy, 14);
      const bool ok[3] = {v.wifiOk, v.serverOk, v.bleOk};
      const int cx[3] = {12, 36, 59};
      for (int i = 0; i < 3; i++)
        if (!ok[i]) {
          p.color(0); p.thick(cx[i] - 9, 37 + dy, cx[i] + 9, 21 + dy, 4);
          p.color(1); p.thick(cx[i] - 9, 37 + dy, cx[i] + 9, 21 + dy, 2);
        }
      break;
    }
    case Scene::Reset: {
      text(p, "RESET", 1, 69, 18, 0, true);
      const int left = std::max(0, std::min(5, v.value));
      p.frame(1, 26, 69, 9);
      p.box(3, 28, (int)std::lround(65.0 * left / 5.0), 5);
      break;
    }
  }
}

}  // namespace

int marqueeOffset(int textW, int boxW, uint32_t t) {
  if (textW <= boxW) return 0;
  const uint32_t travel = (uint32_t)textW + kMarqueeGap;
  const uint32_t scrollMs = travel * 1000 / kMarqueePxPerS;
  const uint32_t ph = t % (kMarqueePauseMs + scrollMs);
  if (ph < kMarqueePauseMs) return 0;
  return (int)((ph - kMarqueePauseMs) * kMarqueePxPerS / 1000);
}

int textWidth(u8g2_t* u, const std::string& s) {
  u8g2_SetFont(u, kFont);
  int w = 0;
  for (char ch : s) w += u8g2_GetGlyphWidth(u, (uint8_t)ch);
  return w;
}

void render(u8g2_t* u, const Frame& f, uint32_t now) {
  u8g2_ClearBuffer(u);
  u8g2_SetMaxClipWindow(u);
  u8g2_SetDrawColor(u, 1);
  if (f.cur.scene == Scene::Off) return;
  const P base{u, f.dx, f.dy};
  if (f.slide >= 1.f) {
    scene(base, f.cur, f, now);
  } else {
    // The new scene slides in from the right over the old one, with a 1 px edge.
    scene(base, f.prev, f, now);
    const int edge = (int)std::lround((1.f - ease(f.slide)) * W);
    base.color(0);
    u8g2_DrawBox(u, (u8g2_uint_t)std::min(W - 1, std::max(0, edge)), 0, (u8g2_uint_t)(W - std::min(W - 1, std::max(0, edge))), H);
    base.color(1);
    if (edge > 0 && edge < W) u8g2_DrawVLine(u, (u8g2_uint_t)edge, 0, H);
    P moved{u, f.dx + edge + 2, f.dy};
    moved.cx0 = std::min(W, edge + 1);
    if (moved.cx0 < W) {
      moved.unclip();
      scene(moved, f.cur, f, now);
      u8g2_SetMaxClipWindow(u);
    }
  }
  if (f.invert) {
    u8g2_SetDrawColor(u, 2);
    u8g2_DrawBox(u, 0, 0, W, H);
    u8g2_SetDrawColor(u, 1);
  }
}

}  // namespace ui

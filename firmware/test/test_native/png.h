// Minimal self-contained PNG writer for the screen renders: 1-bit palette images (two colours: lit / dark), zlib
// "stored" (uncompressed) deflate blocks, CRC-32 and Adler-32 computed here. ~13 KB per 432×240 image; no dependencies.
#pragma once
#include <algorithm>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

namespace png {

inline uint32_t crc32(const uint8_t* p, size_t n, uint32_t c = 0) {
  static uint32_t table[256];
  static bool init = false;
  if (!init) {
    for (uint32_t i = 0; i < 256; i++) {
      uint32_t k = i;
      for (int j = 0; j < 8; j++) k = (k & 1) ? 0xEDB88320u ^ (k >> 1) : k >> 1;
      table[i] = k;
    }
    init = true;
  }
  c ^= 0xFFFFFFFFu;
  for (size_t i = 0; i < n; i++) c = table[(c ^ p[i]) & 0xFF] ^ (c >> 8);
  return c ^ 0xFFFFFFFFu;
}

inline void be32(std::vector<uint8_t>& o, uint32_t v) {
  o.push_back(v >> 24); o.push_back(v >> 16); o.push_back(v >> 8); o.push_back(v);
}

inline void chunk(std::vector<uint8_t>& out, const char* type, const std::vector<uint8_t>& data) {
  be32(out, (uint32_t)data.size());
  std::vector<uint8_t> td(type, type + 4);
  td.insert(td.end(), data.begin(), data.end());
  out.insert(out.end(), td.begin(), td.end());
  be32(out, crc32(td.data(), td.size()));
}

/** Encodes a two-colour image: `on[y*w+x]` picks palette entry 1 (`lit`) or 0 (`dark`), each RGB. */
inline std::vector<uint8_t> encode(int w, int h, const std::vector<bool>& on, const uint8_t dark[3], const uint8_t lit[3]) {
  const int rowBytes = (w + 7) / 8;
  std::vector<uint8_t> raw;  // filter byte 0 + packed row, MSB = leftmost pixel
  raw.reserve((size_t)(rowBytes + 1) * h);
  for (int y = 0; y < h; y++) {
    raw.push_back(0);
    for (int b = 0; b < rowBytes; b++) {
      uint8_t v = 0;
      for (int k = 0; k < 8; k++) {
        const int x = b * 8 + k;
        if (x < w && on[(size_t)y * w + x]) v |= (uint8_t)(0x80 >> k);
      }
      raw.push_back(v);
    }
  }
  std::vector<uint8_t> z = {0x78, 0x01};
  size_t pos = 0;
  do {
    const size_t n = std::min<size_t>(65535, raw.size() - pos);
    const bool last = pos + n == raw.size();
    z.push_back(last ? 1 : 0);
    z.push_back(n & 0xFF); z.push_back(n >> 8);
    z.push_back(~n & 0xFF); z.push_back((~n >> 8) & 0xFF);
    z.insert(z.end(), raw.begin() + pos, raw.begin() + pos + n);
    pos += n;
  } while (pos < raw.size());
  uint32_t a = 1, b = 0;
  for (uint8_t v : raw) { a = (a + v) % 65521; b = (b + a) % 65521; }
  be32(z, (b << 16) | a);

  std::vector<uint8_t> out = {0x89, 'P', 'N', 'G', '\r', '\n', 0x1A, '\n'};
  std::vector<uint8_t> ihdr;
  be32(ihdr, (uint32_t)w); be32(ihdr, (uint32_t)h);
  ihdr.insert(ihdr.end(), {1, 3, 0, 0, 0});  // 1-bit, palette, deflate, no filter, no interlace
  chunk(out, "IHDR", ihdr);
  chunk(out, "PLTE", {dark[0], dark[1], dark[2], lit[0], lit[1], lit[2]});
  chunk(out, "IDAT", z);
  chunk(out, "IEND", {});
  return out;
}

inline bool write(const std::string& path, int w, int h, const std::vector<bool>& on, const uint8_t dark[3], const uint8_t lit[3]) {
  const std::vector<uint8_t> data = encode(w, h, on, dark, lit);
  FILE* f = fopen(path.c_str(), "wb");
  if (!f) return false;
  const bool ok = fwrite(data.data(), 1, data.size(), f) == data.size();
  fclose(f);
  return ok;
}

}  // namespace png

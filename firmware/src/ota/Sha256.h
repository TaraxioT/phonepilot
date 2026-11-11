// Portable SHA-256 (FIPS 180-4), used on the device and in host tests so both check the same code.
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>

namespace sha256 {
class Ctx {
 public:
  Ctx();
  void update(const uint8_t* data, size_t len);
  void final(uint8_t out[32]);
 private:
  void block(const uint8_t* p);
  uint32_t h_[8];
  uint8_t buf_[64];
  size_t bufLen_ = 0;
  uint64_t total_ = 0;
};
std::string toHex(const uint8_t digest[32]);
std::string hex(const uint8_t* data, size_t len);
}  // namespace sha256

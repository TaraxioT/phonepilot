// Streams an OTA image into a sink while hashing it; commits only when the SHA-256 and length match.
#pragma once
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include "ota/Sha256.h"

/** The flash side of OTA (Arduino `Update` on the device, a fake in tests). */
struct IOtaSink {
  virtual ~IOtaSink() = default;
  virtual bool begin(size_t size) = 0;  // size 0 = unknown
  virtual bool write(const uint8_t* data, size_t len) = 0;
  /** Marks the new partition bootable. Called only after verification. */
  virtual bool commit() = 0;
  /** Discards the partially written image; the running firmware stays the boot partition. */
  virtual void abort() = 0;
};

enum class OtaResult : uint8_t { Ok, ShaMismatch, SizeMismatch, WriteFailed, BeginFailed, CommitFailed, DownloadFailed };
const char* otaResultName(OtaResult r);

class OtaVerify {
 public:
  OtaVerify(IOtaSink& sink, std::string expectedSha256, size_t expectedSize)
      : sink_(sink), expected_(std::move(expectedSha256)), size_(expectedSize) {}
  bool begin();
  /** False once the stream has failed (write error or more bytes than expected); stop feeding then. */
  bool write(const uint8_t* data, size_t len);
  /** Verifies, then commits or aborts. Call once at the end of the stream. */
  OtaResult finish();
  /** Fail from outside (network error): aborts the sink. */
  OtaResult fail(OtaResult why);
  size_t received() const { return received_; }

  /** Called at 10, 20 … 100 percent when the size is known. */
  std::function<void(int)> onProgress;

 private:
  IOtaSink& sink_;
  std::string expected_;
  size_t size_, received_ = 0;
  sha256::Ctx sha_;
  int lastPct_ = 0;
  OtaResult error_ = OtaResult::Ok;
  bool done_ = false;
};

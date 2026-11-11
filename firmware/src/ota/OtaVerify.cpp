#include "ota/OtaVerify.h"

const char* otaResultName(OtaResult r) {
  switch (r) {
    case OtaResult::Ok: return "ok";
    case OtaResult::ShaMismatch: return "sha256_mismatch";
    case OtaResult::SizeMismatch: return "size_mismatch";
    case OtaResult::WriteFailed: return "write_failed";
    case OtaResult::BeginFailed: return "begin_failed";
    case OtaResult::CommitFailed: return "commit_failed";
    default: return "download_failed";
  }
}

bool OtaVerify::begin() {
  if (!sink_.begin(size_)) { error_ = OtaResult::BeginFailed; return false; }
  return true;
}

bool OtaVerify::write(const uint8_t* data, size_t len) {
  if (error_ != OtaResult::Ok || done_) return false;
  if (size_ && received_ + len > size_) { error_ = OtaResult::SizeMismatch; return false; }
  if (!sink_.write(data, len)) { error_ = OtaResult::WriteFailed; return false; }
  sha_.update(data, len);
  received_ += len;
  if (size_ && onProgress) {
    const int pct = (int)(received_ * 10 / size_) * 10;
    while (lastPct_ < pct) { lastPct_ += 10; onProgress(lastPct_); }
  }
  return true;
}

OtaResult OtaVerify::fail(OtaResult why) {
  if (!done_) { done_ = true; sink_.abort(); }
  return why;
}

OtaResult OtaVerify::finish() {
  if (done_) return OtaResult::DownloadFailed;
  if (error_ != OtaResult::Ok) return fail(error_);
  if (size_ && received_ != size_) return fail(OtaResult::SizeMismatch);
  uint8_t d[32];
  sha_.final(d);
  if (sha256::toHex(d) != expected_) return fail(OtaResult::ShaMismatch);
  done_ = true;
  if (!sink_.commit()) { sink_.abort(); return OtaResult::CommitFailed; }
  return OtaResult::Ok;
}

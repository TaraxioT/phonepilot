// F5: OTA image is hashed while streaming; the new partition is only committed when SHA-256 matches.
#include <unity.h>
#include <cstring>
#include <string>
#include <vector>
#include "ota/OtaVerify.h"
#include "ota/Rollback.h"
#include "ota/Sha256.h"

namespace {
struct FakeSink : IOtaSink {
  std::vector<uint8_t> written;
  bool began = false, committed = false, aborted = false, failWrites = false;
  size_t beganSize = 0;
  bool begin(size_t size) override { began = true; beganSize = size; return true; }
  bool write(const uint8_t* d, size_t n) override { if (failWrites) return false; written.insert(written.end(), d, d + n); return true; }
  bool commit() override { committed = true; return true; }
  void abort() override { aborted = true; }
};
std::vector<uint8_t> image(size_t n) { std::vector<uint8_t> v(n); for (size_t i = 0; i < n; i++) v[i] = (uint8_t)(i * 31 + 7); return v; }
std::string hexOf(const std::vector<uint8_t>& v) { return sha256::hex(v.data(), v.size()); }
/** Feeds the image to the verifier in uneven chunks, like a network stream. */
OtaResult stream(OtaVerify& o, const std::vector<uint8_t>& img) {
  size_t off = 0, step = 1;
  while (off < img.size()) { size_t n = std::min(step, img.size() - off); if (!o.write(img.data() + off, n)) break; off += n; step = step * 3 % 4093 + 1; }
  return o.finish();
}
}  // namespace

static void test_sha256_known_vectors() {
  TEST_ASSERT_EQUAL_STRING("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", sha256::hex((const uint8_t*)"", 0).c_str());
  TEST_ASSERT_EQUAL_STRING("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", sha256::hex((const uint8_t*)"abc", 3).c_str());
  const char* two = "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";  // 448 bits: padding spills into a 2nd block
  TEST_ASSERT_EQUAL_STRING("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1", sha256::hex((const uint8_t*)two, strlen(two)).c_str());
  std::string million(1000000, 'a');
  TEST_ASSERT_EQUAL_STRING("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
                           sha256::hex((const uint8_t*)million.data(), million.size()).c_str());
}
static void test_ota_rejects_sha_mismatch() {
  FakeSink sink; auto img = image(100000);
  OtaVerify o(sink, std::string(64, 'a'), img.size());
  TEST_ASSERT_TRUE(o.begin());
  TEST_ASSERT_EQUAL((int)OtaResult::ShaMismatch, (int)stream(o, img));
  TEST_ASSERT_FALSE(sink.committed);
  TEST_ASSERT_TRUE(sink.aborted);
}
static void test_ota_commits_on_match() {
  FakeSink sink; auto img = image(100000);
  OtaVerify o(sink, hexOf(img), img.size());
  TEST_ASSERT_TRUE(o.begin());
  TEST_ASSERT_EQUAL((int)OtaResult::Ok, (int)stream(o, img));
  TEST_ASSERT_TRUE(sink.committed);
  TEST_ASSERT_FALSE(sink.aborted);
  TEST_ASSERT_TRUE(sink.written == img);
  TEST_ASSERT_EQUAL(img.size(), sink.beganSize);
}
static void test_ota_rejects_short_stream() {
  FakeSink sink; auto img = image(5000);
  OtaVerify o(sink, hexOf(img), img.size() + 10);
  o.begin();
  TEST_ASSERT_EQUAL((int)OtaResult::SizeMismatch, (int)stream(o, img));
  TEST_ASSERT_FALSE(sink.committed); TEST_ASSERT_TRUE(sink.aborted);
}
static void test_ota_rejects_extra_bytes() {
  FakeSink sink; auto img = image(5000);
  OtaVerify o(sink, hexOf(img), img.size() - 1);
  o.begin();
  TEST_ASSERT_NOT_EQUAL((int)OtaResult::Ok, (int)stream(o, img));
  TEST_ASSERT_FALSE(sink.committed); TEST_ASSERT_TRUE(sink.aborted);
}
static void test_ota_write_error_aborts() {
  FakeSink sink; sink.failWrites = true; auto img = image(5000);
  OtaVerify o(sink, hexOf(img), img.size());
  o.begin();
  TEST_ASSERT_EQUAL((int)OtaResult::WriteFailed, (int)stream(o, img));
  TEST_ASSERT_FALSE(sink.committed); TEST_ASSERT_TRUE(sink.aborted);
}
static void test_ota_unknown_length_still_verified() {
  FakeSink sink; auto img = image(7777);
  OtaVerify o(sink, hexOf(img), 0);  // no Content-Length (chunked)
  o.begin();
  TEST_ASSERT_EQUAL((int)OtaResult::Ok, (int)stream(o, img));
  TEST_ASSERT_TRUE(sink.committed);
}
static void test_ota_progress_steps() {
  FakeSink sink; auto img = image(100000);
  std::vector<int> seen;
  OtaVerify o(sink, hexOf(img), img.size());
  o.onProgress = [&](int pct) { seen.push_back(pct); };
  o.begin();
  stream(o, img);
  TEST_ASSERT_EQUAL(10, seen.size());  // 10, 20 … 100
  TEST_ASSERT_EQUAL(10, seen.front()); TEST_ASSERT_EQUAL(100, seen.back());
}

// F-24: an OTA image pending verification is kept on the first WebSocket open, rolled back after 5 minutes without one.
static void test_rollback_marks_valid_on_first_open() {
  ota::RollbackGuard g;
  g.begin(true);
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(false, 1000));
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::MarkValid, (int)g.step(true, 60000));
  TEST_ASSERT_FALSE(g.pending());
  // decided once: a later drop and the deadline change nothing
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(false, ota::RollbackGuard::kDeadlineMs + 1));
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(true, ota::RollbackGuard::kDeadlineMs + 2));
}
static void test_rollback_after_deadline_without_open() {
  ota::RollbackGuard g;
  g.begin(true);
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(false, ota::RollbackGuard::kDeadlineMs - 1));
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::RollBack, (int)g.step(false, ota::RollbackGuard::kDeadlineMs));
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(true, ota::RollbackGuard::kDeadlineMs + 1));
  TEST_ASSERT_EQUAL(300000u, ota::RollbackGuard::kDeadlineMs);
}
static void test_rollback_ignores_usb_images() {
  ota::RollbackGuard g;
  g.begin(false);  // any state but PENDING_VERIFY
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(false, ota::RollbackGuard::kDeadlineMs * 10));
  TEST_ASSERT_EQUAL((int)ota::RollbackStep::None, (int)g.step(true, 1000));
}

void run_ota_tests() {
  RUN_TEST(test_sha256_known_vectors);
  RUN_TEST(test_ota_rejects_sha_mismatch);
  RUN_TEST(test_ota_commits_on_match);
  RUN_TEST(test_ota_rejects_short_stream);
  RUN_TEST(test_ota_rejects_extra_bytes);
  RUN_TEST(test_ota_write_error_aborts);
  RUN_TEST(test_ota_unknown_length_still_verified);
  RUN_TEST(test_ota_progress_steps);
  RUN_TEST(test_rollback_marks_valid_on_first_open);
  RUN_TEST(test_rollback_after_deadline_without_open);
  RUN_TEST(test_rollback_ignores_usb_images);
}

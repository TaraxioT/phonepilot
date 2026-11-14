// fw 0.3.0 fix 5 (a)(b): bond ↔ phone bookkeeping (setup claim, select_phone, LRU of 16, policy for NimBLE).
#include <unity.h>
#include <string>
#include "bond/PhoneBonds.h"

using namespace bonds;

namespace {
Addr A(int n, uint8_t type = 1) {
  char m[18];
  snprintf(m, sizeof m, "4c:%02x:00:00:00:%02x", n / 256, n % 256);
  return Addr{m, type};
}
}  // namespace

static void test_bond_claim_and_lookup() {
  PhoneBonds b;
  TEST_ASSERT_TRUE(b.claim("ph_01", 'T', A(1)));
  TEST_ASSERT_FALSE(b.claim("ph_01", 'T', A(1)));  // same again: no change to persist
  TEST_ASSERT_EQUAL_STRING("ph_01", b.phoneFor('T', A(1)).c_str());
  TEST_ASSERT_EQUAL_STRING("", b.phoneFor('A', A(1)).c_str());       // bonds are per mode
  TEST_ASSERT_EQUAL_STRING("", b.phoneFor('T', A(1, 0)).c_str());    // type is part of the identity
  // The same identity claimed by another phone moves to it.
  TEST_ASSERT_TRUE(b.claim("ph_02", 'T', A(1)));
  TEST_ASSERT_EQUAL_STRING("ph_02", b.phoneFor('T', A(1)).c_str());
  TEST_ASSERT_EQUAL(1, b.entries().size());
  // A phone that re-pairs with a new identity replaces its old one in that mode, keeps the other mode's.
  TEST_ASSERT_TRUE(b.claim("ph_02", 'A', A(9)));
  TEST_ASSERT_TRUE(b.claim("ph_02", 'T', A(2)));
  TEST_ASSERT_EQUAL_STRING("", b.phoneFor('T', A(1)).c_str());
  TEST_ASSERT_EQUAL_STRING("ph_02", b.phoneFor('T', A(2)).c_str());
  TEST_ASSERT_EQUAL_STRING("ph_02", b.phoneFor('A', A(9)).c_str());
  TEST_ASSERT_EQUAL(1, b.phones().size());
}
static void test_bond_rejects_bad_input() {
  PhoneBonds b;
  TEST_ASSERT_FALSE(b.claim("", 'T', A(1)));
  TEST_ASSERT_FALSE(b.claim(std::string(41, 'p'), 'T', A(1)));
  TEST_ASSERT_TRUE(b.claim(std::string(40, 'p'), 'T', A(1)));
  TEST_ASSERT_FALSE(b.claim("ph", 'X', A(2)));
  TEST_ASSERT_FALSE(b.claim("ph", 'T', Addr{"zz:00:00:00:00:00", 1}));
  TEST_ASSERT_FALSE(b.claim("ph", 'T', Addr{"4c:00:00:00:00:01", 3}));
  TEST_ASSERT_TRUE(validPhoneId("ph_01JCF8Z5Q7H3K9M2N4P6R8T0VW"));
  TEST_ASSERT_TRUE(validPhoneId("J\xC3\xBCrgen"));        // UTF-8 counts code units, not bytes
  std::string emoji;
  for (int i = 0; i < 20; i++) emoji += "\xF0\x9F\x98\x80";  // 20 × surrogate pair = 40 units
  TEST_ASSERT_TRUE(validPhoneId(emoji));
  TEST_ASSERT_FALSE(validPhoneId(emoji + "x"));
  TEST_ASSERT_FALSE(validPhoneId("\xC3"));  // truncated
}
static void test_bond_lru_eviction_at_16() {
  PhoneBonds b;
  for (int i = 0; i < 16; i++) TEST_ASSERT_TRUE(b.claim("ph_" + std::to_string(i), 'T', A(i)));
  TEST_ASSERT_EQUAL(16, b.entries().size());
  b.touch('T', A(0));  // ph_0 used recently: ph_1 is now the oldest
  TEST_ASSERT_TRUE(b.claim("ph_new", 'T', A(100)));
  TEST_ASSERT_EQUAL(16, b.entries().size());
  TEST_ASSERT_EQUAL_STRING("ph_0", b.phoneFor('T', A(0)).c_str());
  TEST_ASSERT_EQUAL_STRING("", b.phoneFor('T', A(1)).c_str());
  TEST_ASSERT_EQUAL_STRING("ph_new", b.phones()[0].c_str());  // most recent first
  TEST_ASSERT_EQUAL(16, b.phones().size());
}
static void test_bond_save_load_roundtrip() {
  PhoneBonds b;
  b.claim("ph_01", 'T', A(1));
  b.claim("ph_02", 'A', A(2, 0));
  b.select(std::string("ph_02"));
  const std::string s = b.save();
  PhoneBonds c;
  c.load(s);
  TEST_ASSERT_EQUAL_STRING(s.c_str(), c.save().c_str());
  TEST_ASSERT_TRUE(c.active().has_value());
  TEST_ASSERT_EQUAL_STRING("ph_02", c.active()->c_str());
  TEST_ASSERT_EQUAL_STRING("ph_02", c.phoneFor('A', A(2, 0)).c_str());
  // New claims after a reload are still newer than the loaded ones.
  c.claim("ph_03", 'T', A(3));
  TEST_ASSERT_EQUAL_STRING("ph_03", c.phones()[0].c_str());
  // null selection persists as absent
  c.select(std::nullopt);
  PhoneBonds d;
  d.load(c.save());
  TEST_ASSERT_FALSE(d.active().has_value());
  // Damaged values load as empty.
  PhoneBonds e;
  e.load("{not json");
  TEST_ASSERT_EQUAL(0, e.entries().size());
  e.load(R"({"sel":"","b":[{"p":"ph","m":"Q","a":"4c:00:00:00:00:01","t":1,"s":1},{"p":"ok","m":"T","a":"4c:00:00:00:00:02","t":1,"s":2},{"p":"dup","m":"T","a":"4c:00:00:00:00:02","t":1,"s":3}]})");
  TEST_ASSERT_EQUAL(1, e.entries().size());
  TEST_ASSERT_FALSE(e.active().has_value());
}
static void test_bond_retain_drops_lost_bonds() {
  PhoneBonds b;
  b.claim("ph_01", 'T', A(1));
  b.claim("ph_02", 'T', A(2));
  TEST_ASSERT_TRUE(b.retain([](const Addr& a) { return a.mac.back() == '1'; }));
  TEST_ASSERT_EQUAL(1, b.entries().size());
  TEST_ASSERT_FALSE(b.retain([](const Addr&) { return true; }));
}
static void test_bond_policy_and_gate() {
  PhoneBonds b;
  b.claim("ph_iqoo", 'T', A(1));
  b.claim("ph_pixel", 'T', A(2));
  b.claim("ph_iphone", 'A', A(3));
  // No selection: no filter.
  LinkPolicy p = b.policy('T', false);
  TEST_ASSERT_EQUAL((int)Filter::Any, (int)p.kind);
  TEST_ASSERT_TRUE(admit(p, A(1)) && admit(p, A(77)));
  // A known phone: white list of its bond in this mode only.
  b.select(std::string("ph_pixel"));
  p = b.policy('T', false);
  TEST_ASSERT_EQUAL((int)Filter::Only, (int)p.kind);
  TEST_ASSERT_EQUAL(1, p.allow.size());
  TEST_ASSERT_TRUE(admit(p, A(2)));
  TEST_ASSERT_FALSE(admit(p, A(1)));   // the other Android phone is dropped
  TEST_ASSERT_FALSE(admit(p, A(77)));  // and so is a stranger
  // The selected phone has no bond in this mode: open to identities nobody owns here, recorded for it.
  p = b.policy('A', false);
  TEST_ASSERT_EQUAL((int)Filter::NewFor, (int)p.kind);
  TEST_ASSERT_EQUAL_STRING("ph_pixel", p.target.c_str());
  TEST_ASSERT_FALSE(admit(p, A(3)));  // the iPhone that owns its bond
  TEST_ASSERT_TRUE(admit(p, A(50)));  // a new bond (e.g. an iPhone pairing in Settings)
  // An unknown phone id: same, open for its first bond.
  b.select(std::string("ph_new"));
  p = b.policy('T', false);
  TEST_ASSERT_EQUAL((int)Filter::NewFor, (int)p.kind);
  TEST_ASSERT_EQUAL_STRING("ph_new", p.target.c_str());
  TEST_ASSERT_EQUAL(2, p.deny.size());
  // After the new bond is recorded the policy narrows to it.
  b.claim("ph_new", 'T', A(50));
  p = b.policy('T', false);
  TEST_ASSERT_EQUAL((int)Filter::Only, (int)p.kind);
  TEST_ASSERT_TRUE(admit(p, A(50)));
  // Pairing mode (B single click, fw 0.3.2): the same policy, flagged; what it admits does not change (the gate is
  // what keeps the others as setup-only, test_links).
  p = b.policy('T', true);
  TEST_ASSERT_EQUAL((int)Filter::Only, (int)p.kind);
  TEST_ASSERT_TRUE(p.pairing);
  TEST_ASSERT_TRUE(admit(p, A(50)));
  TEST_ASSERT_FALSE(admit(p, A(1)));
  TEST_ASSERT_FALSE(admit(p, A(99)));
}

static void test_bond_claim_moves_selection_with_the_handset() {
  // "Clear phones" on the server: the same iQOO comes back as ph_new while the Clicker still selects ph_old.
  PhoneBonds b;
  b.claim("ph_old", 'T', A(1));
  b.claim("ph_other", 'T', A(2));
  b.select(std::string("ph_old"));
  TEST_ASSERT_TRUE(b.claim("ph_new", 'T', A(1)));
  TEST_ASSERT_EQUAL_STRING("ph_new", b.active()->c_str());
  LinkPolicy p = b.policy('T', false);
  TEST_ASSERT_EQUAL((int)Filter::Only, (int)p.kind);
  TEST_ASSERT_TRUE(admit(p, A(1)));  // the link that claimed is not dropped
  // A claim for an identity the selected phone did not own leaves the selection alone.
  b.claim("ph_third", 'T', A(2));
  TEST_ASSERT_EQUAL_STRING("ph_new", b.active()->c_str());
}
static void test_bond_keep_only_server_phones() {
  PhoneBonds b;
  b.claim("ph_old_iqoo", 'T', A(1));
  b.claim("ph_old_iphone", 'A', A(2));
  b.claim("ph_live", 'T', A(3));
  TEST_ASSERT_TRUE(b.keepOnly({"ph_live", "ph_new_iphone"}));
  TEST_ASSERT_EQUAL(1, b.entries().size());
  // The re-added iPhone (Settings pairing, no claim) is admitted again and recorded for its new id.
  b.select(std::string("ph_new_iphone"));
  LinkPolicy p = b.policy('A', false);
  TEST_ASSERT_EQUAL((int)Filter::NewFor, (int)p.kind);
  TEST_ASSERT_TRUE(admit(p, A(2)));
  TEST_ASSERT_FALSE(b.keepOnly({"ph_live"}));
}

static void test_bond_filter_cycle_until_verified() {
  FilterCycle c;
  TEST_ASSERT_FALSE(c.filtered(0));  // not wanted: open
  c.start(1000, true);
  TEST_ASSERT_TRUE(c.filtered(1000));
  TEST_ASSERT_TRUE(c.filtered(1000 + FilterCycle::kFilteredMs - 1));
  TEST_ASSERT_FALSE(c.filtered(1000 + FilterCycle::kFilteredMs));  // open window: the gate alone decides
  TEST_ASSERT_TRUE(c.filtered(1000 + FilterCycle::kFilteredMs + FilterCycle::kOpenMs));
  c.verified();  // an allowed phone came in through the filter: stay filtered from now on
  TEST_ASSERT_TRUE(c.filtered(1000 + FilterCycle::kFilteredMs));
  c.start(5000, false);
  TEST_ASSERT_FALSE(c.filtered(5000));
  TEST_ASSERT_TRUE(c.isVerified());
}

void run_bond_tests() {
  RUN_TEST(test_bond_filter_cycle_until_verified);
  RUN_TEST(test_bond_claim_moves_selection_with_the_handset);
  RUN_TEST(test_bond_keep_only_server_phones);
  RUN_TEST(test_bond_claim_and_lookup);
  RUN_TEST(test_bond_rejects_bad_input);
  RUN_TEST(test_bond_lru_eviction_at_16);
  RUN_TEST(test_bond_save_load_roundtrip);
  RUN_TEST(test_bond_retain_drops_lost_bonds);
  RUN_TEST(test_bond_policy_and_gate);
}

// fw 0.3.1 (LEDGER F-47): the Clicker stays findable while a phone is connected. The gate after encryption (HID peer
// / setup-only / drop), advertising by link count, and the setup-only link's 120 s.
#include <unity.h>
#include <string>
#include "bond/Links.h"

using namespace bonds;

namespace {
Addr A(int n) {
  char m[18];
  snprintf(m, sizeof m, "5d:00:00:00:00:%02x", n);
  return Addr{m, 1};
}
// Phone "ph_a" owns A(1), "ph_b" owns A(2) in mode T; A(9) is a brand-new phone.
PhoneBonds twoPhones() {
  PhoneBonds b;
  b.claim("ph_a", 'T', A(1));
  b.claim("ph_b", 'T', A(2));
  return b;
}
LinkPolicy policyFor(const std::optional<std::string>& sel, bool pairing = false) {
  PhoneBonds b = twoPhones();
  b.select(sel);
  return b.policy('T', pairing);
}
FilterCycle cycle(bool wanted, bool verified) {
  FilterCycle c;
  c.start(1000, wanted);
  if (verified) c.verified();
  return c;
}
}  // namespace

// ── the gate ──────────────────────────────────────────────────────────────────────────────────────────────────────
static void test_links_gate_admitted_becomes_hid_peer() {
  const LinkPolicy only = policyFor(std::string("ph_a"));
  TEST_ASSERT_EQUAL(Filter::Only, only.kind);
  TEST_ASSERT_EQUAL(2, only.owned.size());
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(only, A(1), true));
  const LinkPolicy any = policyFor(std::nullopt);
  TEST_ASSERT_EQUAL(Filter::Any, any.kind);
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(any, A(2), true));
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(any, A(9), true));
}
static void test_links_gate_known_other_phone_is_dropped() {
  const LinkPolicy only = policyFor(std::string("ph_a"));
  TEST_ASSERT_EQUAL(Verdict::Drop, gate(only, A(2), true));
  TEST_ASSERT_EQUAL(Verdict::Drop, gate(only, A(2), false));
}
static void test_links_gate_new_phone_is_setup_only() {
  const LinkPolicy only = policyFor(std::string("ph_a"));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(only, A(9), true));   // not admitted, no phone owns it
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(only, A(9), false));
}
static void test_links_gate_new_for_unchanged() {
  // select_phone for a phone with no bond here: identities nobody owns are admitted (recorded for the target).
  const LinkPolicy newFor = policyFor(std::string("ph_c"));
  TEST_ASSERT_EQUAL(Filter::NewFor, newFor.kind);
  TEST_ASSERT_EQUAL_STRING("ph_c", newFor.target.c_str());
  TEST_ASSERT_EQUAL(Verdict::Drop, gate(newFor, A(1), true));
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(newFor, A(9), true));
  TEST_ASSERT_FALSE(admit(newFor, A(1)));
  TEST_ASSERT_TRUE(admit(newFor, A(9)));
}
static void test_links_gate_pairing_never_drops() {
  // Pairing mode (fw 0.3.2, F-50) keeps the selection's policy (what it admits is unchanged) ...
  const LinkPolicy only = policyFor(std::string("ph_a"));
  const LinkPolicy pairing = policyFor(std::string("ph_a"), true);
  TEST_ASSERT_EQUAL(Filter::Only, pairing.kind);
  TEST_ASSERT_TRUE(pairing.pairing);
  TEST_ASSERT_FALSE(only.pairing);
  TEST_ASSERT_TRUE(admit(pairing, A(1)));
  TEST_ASSERT_FALSE(admit(pairing, A(2)));
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(pairing, A(1), true));  // the selected phone is still the HID peer
  // ... but a link it does not admit is setup-only, never dropped: owned by another phone id (an iPhone that still
  // holds its bond after the phone reset) or brand-new, HID slot free or not.
  TEST_ASSERT_EQUAL(Verdict::Drop, gate(only, A(2), true));     // outside pairing mode: dropped
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(pairing, A(2), true));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(pairing, A(2), false));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(pairing, A(9), true));
  // Under NewFor and Any as well.
  const LinkPolicy newFor = policyFor(std::string("ph_c"), true);
  TEST_ASSERT_EQUAL(Filter::NewFor, newFor.kind);
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(newFor, A(1), true));
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(newFor, A(9), true));
  const LinkPolicy any = policyFor(std::nullopt, true);
  TEST_ASSERT_EQUAL(Filter::Any, any.kind);
  TEST_ASSERT_EQUAL(Verdict::Hid, gate(any, A(2), true));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(any, A(9), false));
}
static void test_links_gate_second_link_when_hid_slot_taken() {
  // Admitted but another link is the HID peer: setup-only, never a second HID peer.
  const LinkPolicy any = policyFor(std::nullopt);
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(any, A(2), false));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(any, A(9), false));
  const LinkPolicy pairing = policyFor(std::string("ph_a"), true);
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(pairing, A(1), false));
  TEST_ASSERT_EQUAL(Verdict::Setup, gate(pairing, A(9), false));
}

// ── advertising ───────────────────────────────────────────────────────────────────────────────────────────────────
static void test_links_adv_plan_matrix() {
  const uint32_t inFiltered = 1000 + 5000;                                  // first 20 s window
  const uint32_t inOpen = 1000 + FilterCycle::kFilteredMs + 1000;           // the 8 s open window
  const LinkPolicy policies[] = {policyFor(std::nullopt), policyFor(std::string("ph_a")), policyFor(std::nullopt, true),
                                  policyFor(std::string("ph_a"), true)};
  for (const LinkPolicy& p : policies) {
    for (int verified = 0; verified < 2; verified++) {
      const FilterCycle c = cycle(wantsFilter(p), verified);
      const bool only = p.kind == Filter::Only && !p.pairing;  // pairing mode advertises openly
      // No link: advertise; filtered only for Only, and (unverified) only inside the filtered window.
      AdvPlan a = planAdvertising(0, c, inFiltered);
      TEST_ASSERT_TRUE(a.advertise);
      TEST_ASSERT_EQUAL(only, a.filtered);
      a = planAdvertising(0, c, inOpen);
      TEST_ASSERT_TRUE(a.advertise);
      TEST_ASSERT_EQUAL(only && verified, a.filtered);
      // One link: keep advertising, never filtered (the free slot must accept a new phone).
      for (uint32_t t : {inFiltered, inOpen}) {
        a = planAdvertising(1, c, t);
        TEST_ASSERT_TRUE(a.advertise);
        TEST_ASSERT_FALSE(a.filtered);
        // Both slots used: off.
        a = planAdvertising(2, c, t);
        TEST_ASSERT_FALSE(a.advertise);
        TEST_ASSERT_FALSE(a.filtered);
        TEST_ASSERT_FALSE(planAdvertising(3, c, t).advertise);
      }
    }
  }
  // Only with no identity to list (white list impossible) never filters.
  LinkPolicy empty;
  empty.kind = Filter::Only;
  TEST_ASSERT_FALSE(wantsFilter(empty));
  TEST_ASSERT_TRUE(wantsFilter(policyFor(std::string("ph_a"))));
  TEST_ASSERT_FALSE(wantsFilter(policyFor(std::string("ph_a"), true)));  // pairing mode: no white list
}

// ── the link table ────────────────────────────────────────────────────────────────────────────────────────────────
static void test_links_table_two_slots() {
  LinkTable t;
  TEST_ASSERT_TRUE(t.connected(1, "p1", true));
  TEST_ASSERT_TRUE(t.connected(2, "p2", false));
  TEST_ASSERT_FALSE(t.connected(3, "p3", false));  // third connection refused, not tracked
  TEST_ASSERT_EQUAL(2, t.count());
  TEST_ASSERT_TRUE(t.find(1)->viaFilter);
  TEST_ASSERT_NULL(t.hid());
  // The refused one encrypting anyway is dropped and never tracked.
  TEST_ASSERT_EQUAL(Verdict::Drop, t.encrypted(3, "p3", A(9), policyFor(std::nullopt), 0));
  TEST_ASSERT_EQUAL(2, t.count());
}
static void test_links_table_second_phone_attaches_while_first_connected() {
  // The live bug: ph_a is the HID peer (Only ph_a); a brand-new phone connects, claims, and select_phone moves to it.
  PhoneBonds b = twoPhones();
  b.select(std::string("ph_a"));
  LinkTable t;
  t.connected(1, "pa", false);
  TEST_ASSERT_EQUAL(Verdict::Hid, t.encrypted(1, "pa", A(1), b.policy('T', false), 100));
  const uint32_t g0 = t.generation();
  TEST_ASSERT_EQUAL(1, t.hid()->handle);
  TEST_ASSERT_TRUE(planAdvertising(t.count(), cycle(true, true), 200).advertise);  // still findable
  t.connected(2, "pn", false);
  TEST_ASSERT_FALSE(planAdvertising(t.count(), cycle(true, true), 300).advertise);  // both slots used
  TEST_ASSERT_EQUAL(Verdict::Setup, t.encrypted(2, "pn", A(9), b.policy('T', false), 1000));
  TEST_ASSERT_EQUAL(1, t.hid()->handle);  // reports still go to ph_a only
  TEST_ASSERT_EQUAL(Role::Setup, t.find(2)->role);
  TEST_ASSERT_EQUAL(g0, t.generation());
  // claim: the new phone is now owned but not selected; the policy change keeps its setup link.
  b.claim("ph_n", 'T', A(9));
  Reconciled r = t.reconcile(b.policy('T', false));
  TEST_ASSERT_TRUE(r.drop.empty());
  TEST_ASSERT_TRUE(r.promoted.empty());
  TEST_ASSERT_EQUAL(Role::Setup, t.find(2)->role);
  TEST_ASSERT_EQUAL(1, t.hid()->handle);
  // select_phone ph_n: ph_a is dropped, the setup link becomes the HID peer.
  b.select(std::string("ph_n"));
  r = t.reconcile(b.policy('T', false));
  TEST_ASSERT_EQUAL(1, r.drop.size());
  TEST_ASSERT_EQUAL(1, r.drop[0]);
  TEST_ASSERT_EQUAL(1, r.promoted.size());
  TEST_ASSERT_EQUAL(2, r.promoted[0]);
  TEST_ASSERT_EQUAL(2, t.hid()->handle);
  TEST_ASSERT_EQUAL(Role::Dropping, t.find(1)->role);
  TEST_ASSERT_NOT_EQUAL(g0, t.generation());
  // Its timer is gone: no expiry long after.
  TEST_ASSERT_TRUE(t.expire(1000 + kSetupLinkMs * 3).empty());
  // ph_a's disconnect does not touch the HID peer.
  const uint32_t g1 = t.generation();
  TEST_ASSERT_FALSE(t.disconnected(1));
  TEST_ASSERT_EQUAL(g1, t.generation());
  TEST_ASSERT_EQUAL(1, t.count());
}
static void test_links_table_known_phone_dropped_while_connected() {
  PhoneBonds b = twoPhones();
  b.select(std::string("ph_a"));
  LinkTable t;
  t.connected(1, "pa", false);
  t.encrypted(1, "pa", A(1), b.policy('T', false), 0);
  t.connected(2, "pb", false);
  TEST_ASSERT_EQUAL(Verdict::Drop, t.encrypted(2, "pb", A(2), b.policy('T', false), 0));
  TEST_ASSERT_EQUAL(Role::Dropping, t.find(2)->role);
  TEST_ASSERT_EQUAL(Verdict::Drop, t.encrypted(2, "pb", A(2), b.policy('T', false), 0));  // stays dropped
  TEST_ASSERT_EQUAL(2, t.count());  // holds its slot until NimBLE reports it gone
  t.disconnected(2);
  TEST_ASSERT_EQUAL(1, t.count());
}
static void test_links_table_setup_timeout() {
  const LinkPolicy only = policyFor(std::string("ph_a"));
  LinkTable t;
  t.connected(1, "pa", false);
  t.encrypted(1, "pa", A(1), only, 0);
  t.connected(2, "pn", false);
  t.encrypted(2, "pn", A(9), only, 5000);
  TEST_ASSERT_TRUE(t.expire(5000 + kSetupLinkMs - 1).empty());
  // Re-encrypting does not restart the clock.
  t.encrypted(2, "pn", A(9), only, 60000);
  TEST_ASSERT_EQUAL(5000, t.find(2)->since);
  const std::vector<uint16_t> e = t.expire(5000 + kSetupLinkMs);
  TEST_ASSERT_EQUAL(1, e.size());
  TEST_ASSERT_EQUAL(2, e[0]);
  TEST_ASSERT_EQUAL(Role::Dropping, t.find(2)->role);
  TEST_ASSERT_TRUE(t.expire(5000 + kSetupLinkMs * 2).empty());  // reported once
  TEST_ASSERT_EQUAL(1, t.hid()->handle);
  // Survives millis() wrap.
  LinkTable w;
  w.connected(7, "x", false);
  w.encrypted(7, "x", A(9), only, 0xFFFFFF00u);
  TEST_ASSERT_TRUE(w.expire(0x100u).empty());
  TEST_ASSERT_EQUAL(1, w.expire(0xFFFFFF00u + kSetupLinkMs).size());
}
static void test_links_table_setup_promoted_when_hid_peer_leaves() {
  // Policy Any: a second phone is setup-only while the first is the HID peer, and takes the slot when it frees.
  const LinkPolicy any = policyFor(std::nullopt);
  LinkTable t;
  t.connected(1, "pa", false);
  t.encrypted(1, "pa", A(1), any, 0);
  t.connected(2, "pb", false);
  TEST_ASSERT_EQUAL(Verdict::Setup, t.encrypted(2, "pb", A(2), any, 0));
  TEST_ASSERT_TRUE(t.disconnected(1));
  const Reconciled r = t.reconcile(any);
  TEST_ASSERT_EQUAL(1, r.promoted.size());
  TEST_ASSERT_EQUAL(2, t.hid()->handle);
  // Under Only ph_a a new phone's setup link is not promoted when ph_a leaves: it waits to be selected.
  const LinkPolicy only = policyFor(std::string("ph_a"));
  LinkTable u;
  u.connected(1, "pa", false);
  u.encrypted(1, "pa", A(1), only, 0);
  u.connected(2, "pn", false);
  u.encrypted(2, "pn", A(9), only, 0);
  u.disconnected(1);
  TEST_ASSERT_TRUE(u.reconcile(only).promoted.empty());
  TEST_ASSERT_NULL(u.hid());
  TEST_ASSERT_EQUAL(1, u.expire(kSetupLinkMs).size());
}
static void test_links_table_pairing_keeps_current_and_takes_an_old_bond() {
  // ph_a is connected and served. The owner clicks B: pairing mode. ph_b's handset, whose identity A(2) the Clicker
  // still maps to ph_b (the server reset its phones; the handset now has a new phone id), pairs while ph_a stays.
  PhoneBonds b = twoPhones();
  b.select(std::string("ph_a"));
  LinkTable t;
  t.connected(1, "pa", false);
  TEST_ASSERT_EQUAL(Verdict::Hid, t.encrypted(1, "pa", A(1), b.policy('T', false), 0));
  Reconciled r = t.reconcile(b.policy('T', true));
  TEST_ASSERT_TRUE(r.drop.empty());  // pairing mode never drops the current phone
  TEST_ASSERT_EQUAL(1, t.hid()->handle);
  const AdvPlan a = planAdvertising(t.count(), cycle(wantsFilter(b.policy('T', true)), false), 0);
  TEST_ASSERT_TRUE(a.advertise);
  TEST_ASSERT_FALSE(a.filtered);
  t.connected(2, "pb", false);
  TEST_ASSERT_EQUAL(Verdict::Setup, t.encrypted(2, "pb", A(2), b.policy('T', true), 1000));
  TEST_ASSERT_EQUAL(Role::Setup, t.find(2)->role);
  TEST_ASSERT_EQUAL(1, t.hid()->handle);
  // It claims under its new id: pairing mode ends; the setup link stays (owned, not selected yet) ...
  b.claim("ph_b2", 'T', A(2));
  r = t.reconcile(b.policy('T', false));
  TEST_ASSERT_TRUE(r.drop.empty() && r.promoted.empty());
  TEST_ASSERT_EQUAL(Role::Setup, t.find(2)->role);
  // ... until select_phone moves the Clicker to it: ph_a is dropped, the new link becomes the HID peer.
  b.select(std::string("ph_b2"));
  r = t.reconcile(b.policy('T', false));
  TEST_ASSERT_EQUAL(1, r.drop.size());
  TEST_ASSERT_EQUAL(1, r.promoted.size());
  TEST_ASSERT_EQUAL(2, t.hid()->handle);
  // Without pairing mode the same handset would have been dropped by the gate.
  LinkTable u;
  u.connected(1, "pa", false);
  u.encrypted(1, "pa", A(1), policyFor(std::string("ph_a")), 0);
  u.connected(2, "pb", false);
  TEST_ASSERT_EQUAL(Verdict::Drop, u.encrypted(2, "pb", A(2), policyFor(std::string("ph_a")), 0));
}
static void test_links_pairing_window() {
  PairingWindow w;
  TEST_ASSERT_FALSE(w.on());
  TEST_ASSERT_FALSE(w.expired(5000));
  TEST_ASSERT_TRUE(w.toggle(1000));  // click: on
  TEST_ASSERT_EQUAL(1000 + PairingWindow::kMs, w.until());
  TEST_ASSERT_EQUAL(PairingWindow::kMs, w.leftMs(1000));
  TEST_ASSERT_EQUAL(60000, w.leftMs(1000 + 60000));
  TEST_ASSERT_FALSE(w.expired(1000 + PairingWindow::kMs - 1));
  TEST_ASSERT_TRUE(w.expired(1000 + PairingWindow::kMs));  // reported once
  TEST_ASSERT_FALSE(w.on());
  TEST_ASSERT_FALSE(w.expired(1000 + PairingWindow::kMs + 1));
  TEST_ASSERT_EQUAL(0, w.leftMs(1000 + PairingWindow::kMs + 1));
  // Second click ends it early; no timeout is reported afterwards.
  w.toggle(200000);
  TEST_ASSERT_FALSE(w.toggle(210000));
  TEST_ASSERT_FALSE(w.expired(200000 + PairingWindow::kMs));
  // A claim (end) as well; a new click starts a fresh 120 s.
  w.start(300000);
  w.end();
  TEST_ASSERT_FALSE(w.on());
  TEST_ASSERT_TRUE(w.toggle(400000));
  TEST_ASSERT_EQUAL(PairingWindow::kMs, w.leftMs(400000));
  // Across the millis() wrap.
  PairingWindow x;
  x.start(0xFFFFFF00u);
  TEST_ASSERT_FALSE(x.expired(0x100u));
  TEST_ASSERT_TRUE(x.leftMs(0x100u) > 0);
  TEST_ASSERT_TRUE(x.expired(0xFFFFFF00u + PairingWindow::kMs));
}

void run_links_tests() {
  RUN_TEST(test_links_gate_admitted_becomes_hid_peer);
  RUN_TEST(test_links_gate_known_other_phone_is_dropped);
  RUN_TEST(test_links_gate_new_phone_is_setup_only);
  RUN_TEST(test_links_gate_new_for_unchanged);
  RUN_TEST(test_links_gate_pairing_never_drops);
  RUN_TEST(test_links_gate_second_link_when_hid_slot_taken);
  RUN_TEST(test_links_adv_plan_matrix);
  RUN_TEST(test_links_table_two_slots);
  RUN_TEST(test_links_table_second_phone_attaches_while_first_connected);
  RUN_TEST(test_links_table_known_phone_dropped_while_connected);
  RUN_TEST(test_links_table_setup_timeout);
  RUN_TEST(test_links_table_setup_promoted_when_hid_peer_leaves);
  RUN_TEST(test_links_table_pairing_keeps_current_and_takes_an_old_bond);
  RUN_TEST(test_links_pairing_window);
}

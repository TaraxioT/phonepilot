// Which BLE links the Clicker keeps and what each may do (fw 0.3.1, LEDGER F-47). Pure, host-tested; BleHid applies
// the decisions to NimBLE.
//
// At most two links: the HID peer (the phone tasks type on) and one setup-only link (a phone that is attaching while
// another phone is connected). A link that encrypts is either the HID peer, a setup-only link, or dropped:
// - the policy admits it and no other link is the HID peer → the HID peer;
// - the policy admits it but another link is the HID peer → setup-only;
// - the policy does not admit it and some phone owns its identity here (a known phone that is not selected) → dropped;
// - the policy does not admit it and no phone owns it (a brand-new phone) → setup-only;
// - pairing mode (B single click, fw 0.3.2, F-50): the policy does not admit it, whoever owns it → setup-only (never
//   dropped), so a phone whose identity an old phone id still owns can re-pair and `claim`.
// A setup-only link may use the setup service (status, networks, control incl. `claim`) but gets no HID reports. It
// is dropped 120 s after it encrypted unless it became the HID peer first (a policy change admits it while the HID
// slot is free, e.g. select_phone for the phone it claimed, which also drops the old HID peer).
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>
#include "bond/PhoneBonds.h"

namespace bonds {

constexpr size_t kMaxLinks = 2;              // the HID peer + one setup link (NimBLE is built for 3)
constexpr uint32_t kSetupLinkMs = 120000;    // a setup-only link must become the HID peer within this
constexpr uint16_t kNoHandle = 0xFFFF;       // BLE_HS_CONN_HANDLE_NONE

enum class Verdict : uint8_t { Hid, Setup, Drop };

/** The gate after encryption (see the file comment). `hidSlotFree`: no other link is the HID peer. */
Verdict gate(const LinkPolicy& p, const Addr& id, bool hidSlotFree);

/** Does this policy want the white list filter at all (F-36)? Only, with identities to list, and not pairing. */
bool wantsFilter(const LinkPolicy& p);

/**
 * Pairing mode's 120 s window (B single click, fw 0.3.2, F-50): a click opens it, a second click or a `claim` closes
 * it early, and expired() reports the timeout exactly once. Wrap-safe (signed millis differences).
 */
class PairingWindow {
 public:
  static constexpr uint32_t kMs = 120000;
  void start(uint32_t now) { on_ = true; until_ = now + kMs; }
  void end() { on_ = false; }
  /** A click: off → on (for kMs), on → off. Returns the new state. */
  bool toggle(uint32_t now) {
    if (on_) end(); else start(now);
    return on_;
  }
  bool on() const { return on_; }
  uint32_t until() const { return until_; }
  uint32_t leftMs(uint32_t now) const {
    if (!on_) return 0;
    const int32_t d = (int32_t)(until_ - now);
    return d > 0 ? (uint32_t)d : 0;
  }
  /** True once, on the first call at or after the deadline; the window is then off. */
  bool expired(uint32_t now) {
    if (!on_ || (int32_t)(now - until_) < 0) return false;
    on_ = false;
    return true;
  }

 private:
  bool on_ = false;
  uint32_t until_ = 0;
};

struct AdvPlan {
  bool advertise = false;
  bool filtered = false;  // connect-white-list-only
  bool operator==(const AdvPlan& o) const { return advertise == o.advertise && filtered == o.filtered; }
};

/**
 * Advertising for `links` open connections: none at kMaxLinks; with one link open and unfiltered (the free slot is
 * for a new phone, which the white list would refuse); with none, filtered as the F-36 cycle says.
 */
AdvPlan planAdvertising(size_t links, const FilterCycle& cycle, uint32_t now);

enum class Role : uint8_t {
  Pending,   // connected, not encrypted yet (meets the gate when it encrypts)
  Hid,       // the HID peer: gets the reports, counts as "connected" for tasks
  Setup,     // setup-only: setup service only, timed out after kSetupLinkMs
  Dropping,  // disconnect requested; still holds a connection slot until NimBLE reports it gone
};

struct Link {
  uint16_t handle = kNoHandle;
  std::string peer;  // the address it connected from, as NimBLE prints it
  Addr id;           // identity address (after encryption)
  Role role = Role::Pending;
  uint32_t since = 0;      // Setup: when it became setup-only
  bool viaFilter = false;  // it connected while advertising was white-list filtered (F-36 verification)
};

struct Reconciled {
  std::vector<uint16_t> drop;      // disconnect these (HID peers the policy no longer admits)
  std::vector<uint16_t> promoted;  // setup links that just became the HID peer
};

/** The open links (≤ kMaxLinks) and their roles. Not thread-safe: BleHid holds its mutex around every call. */
class LinkTable {
 public:
  /** A connection came up. False when every slot is taken (the caller disconnects it; it is not tracked). */
  bool connected(uint16_t h, const std::string& peer, bool viaFilter);
  /** The link encrypted: runs the gate and applies its verdict (Drop → Dropping). Unknown handle → Drop. */
  Verdict encrypted(uint16_t h, const std::string& peer, const Addr& id, const LinkPolicy& p, uint32_t now);
  /** The connection is gone. True when it was the HID peer. */
  bool disconnected(uint16_t h);
  /** Marks a link as being dropped (no longer the HID peer). */
  void dropping(uint16_t h);
  /**
   * After a policy change or a disconnect: an HID peer the policy no longer admits is dropped; then, if no link is
   * the HID peer, an admitted setup link becomes it. Setup links the policy does not admit stay until they time out
   * (a phone that just claimed is owned but not selected yet; select_phone is what makes it the HID peer).
   */
  Reconciled reconcile(const LinkPolicy& p);
  /** Setup links whose 120 s are up; they are marked Dropping. */
  std::vector<uint16_t> expire(uint32_t now);

  const Link* hid() const;
  const Link* find(uint16_t h) const;
  size_t count() const { return links_.size(); }
  const std::vector<Link>& links() const { return links_; }
  /** Changes whenever the HID peer changes (another link, or none). */
  uint32_t generation() const { return gen_; }

 private:
  Link* get(uint16_t h);
  void setRole(Link& l, Role r);
  std::vector<Link> links_;
  uint32_t gen_ = 0;
};

}  // namespace bonds

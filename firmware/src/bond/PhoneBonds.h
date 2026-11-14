// Which Bluetooth bond belongs to which phone, and which phone the Clicker serves (fw 0.3.0, fix 5 (a)(b)).
// Host-testable bookkeeping only; BleHid applies the resulting LinkPolicy to NimBLE (white list + advertising filter
// policy + a gate after encryption). Persisted as one JSON value in NVS (key "bonds").
//
// Entries are keyed by (mode, identity address): each mode advertises as its own device (F-5), so a phone that bonds
// in two modes has two entries. A phone has at most one entry per mode (re-pairing replaces it). At most 16 entries;
// the least recently used one is evicted.
#pragma once
#include <cstddef>
#include <cstdint>
#include <functional>
#include <optional>
#include <string>
#include <vector>

namespace bonds {

constexpr size_t kMaxEntries = 16;
constexpr size_t kMaxPhoneIdUnits = 40;  // contract: z.string().min(1).max(40) (UTF-16 code units)

/** Identity address as NimBLE prints it ("aa:bb:cc:dd:ee:ff") plus its type (0 public, 1 random static). */
struct Addr {
  std::string mac;
  uint8_t type = 0;
  bool operator==(const Addr& o) const { return type == o.type && mac == o.mac; }
};

struct Entry {
  std::string phone;
  char mode = 'T';  // modeSuffix(): T, A or R
  Addr addr;
  uint32_t seq = 0;  // larger = used more recently
};

enum class Filter : uint8_t {
  Any,     // no filter: every bond and new bonds (select_phone null, no selection stored)
  Only,    // only `allow` (the selected phone's bond in this mode): white list + filter policy
  NewFor,  // the selected phone has no bond in this mode yet: only identities no phone owns here
};

struct LinkPolicy {
  Filter kind = Filter::Any;
  /** NewFor: the phone the next unowned identity is recorded for. */
  std::string target;
  std::vector<Addr> allow;  // Only
  std::vector<Addr> deny;   // NewFor: identities owned by any phone in this mode
  /** Every kind: identities owned by any phone in this mode. A link the policy does not admit is dropped when its
   *  identity is in here (a known phone that is not selected) and kept as a setup-only link otherwise (F-47). */
  std::vector<Addr> owned;
  /** Pairing mode (B single click, fw 0.3.2, F-50): advertising is open (no white list) and the gate never drops a
   *  link: one the policy does not admit is kept as setup-only even when another phone id owns its identity, so a
   *  handset with an old bond can come back and `claim`. What the policy admits is unchanged. */
  bool pairing = false;
};

/**
 * Connect-white-list-only advertising relies on the controller resolving each phone's private address with the IRK
 * from its bond. Until an allowed phone has been seen to connect through the filter (this boot), advertising
 * alternates: 20 s filtered, 8 s open (the gate still drops everyone else), so a resolving-list problem can delay a
 * connection but never lock the selected phone out. F-36.
 */
class FilterCycle {
 public:
  static constexpr uint32_t kFilteredMs = 20000, kOpenMs = 8000;
  void start(uint32_t now, bool wanted) { wanted_ = wanted; since_ = now; }
  void verified() { verified_ = true; }
  bool isVerified() const { return verified_; }
  bool filtered(uint32_t now) const {
    if (!wanted_) return false;
    if (verified_) return true;
    return (now - since_) % (kFilteredMs + kOpenMs) < kFilteredMs;
  }

 private:
  bool wanted_ = false, verified_ = false;
  uint32_t since_ = 0;
};

/** The gate after encryption: may this identity stay connected under `p`? */
bool admit(const LinkPolicy& p, const Addr& id);

/** True for 1..40 UTF-16 code units of valid UTF-8 (the contract's phone id rule). */
bool validPhoneId(const std::string& s);

class PhoneBonds {
 public:
  /** Loads the stored JSON; anything unreadable leaves an empty map with no selection. */
  void load(const std::string& json);
  std::string save() const;

  /**
   * Records `addr` as `phone`'s bond in `mode`: replaces whatever phone owned that identity in this mode and the
   * phone's previous identity in this mode. If the selected phone owned that identity, the selection follows it to
   * `phone` (the same handset came back under a new phone id, e.g. after the server's "clear phones"). Returns true
   * when the map or the selection changed (the caller persists and reports).
   */
  bool claim(const std::string& phone, char mode, const Addr& addr);
  /** Marks the entry as just used (LRU). Returns true when it exists. */
  bool touch(char mode, const Addr& addr);
  /** Phone id owning this identity in this mode, "" when none. */
  std::string phoneFor(char mode, const Addr& addr) const;
  /** Distinct phone ids with a bond in any mode, most recently used first (≤ 16). */
  std::vector<std::string> phones() const;
  /** Drops entries whose bond NimBLE no longer holds. Returns true when something was dropped. */
  bool retain(const std::function<bool(const Addr&)>& bonded);
  /** Drops entries of phones not in `phones` (the server's current list; see select_phone `keep`, F-37). */
  bool keepOnly(const std::vector<std::string>& phones);

  /** select_phone: a phone id, or nullopt for "no filter". */
  void select(const std::optional<std::string>& phone) { active_ = phone; }
  const std::optional<std::string>& active() const { return active_; }

  /** The policy for `mode` (from the selection); `pairing` sets LinkPolicy::pairing and changes nothing else. */
  LinkPolicy policy(char mode, bool pairing) const;

  const std::vector<Entry>& entries() const { return entries_; }

 private:
  uint32_t nextSeq();
  std::vector<Entry> entries_;
  std::optional<std::string> active_;
  uint32_t seq_ = 0;
};

}  // namespace bonds

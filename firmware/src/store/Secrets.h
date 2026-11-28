// Unlock codes kept on the Clicker (fw 0.3.5, LEDGER F-56): one code per phone id, set with the hub's `set_secret`
// and typed with `type_secret`. Host-testable: the store sits on the same IKv as Settings (NVS namespace "pb" on the
// board, a map in the tests).
//
// Storage: one NVS string per phone, keys "sc0".."sc15" (kMaxPhones slots, the bond limit), each value the JSON
// {"p":"<phoneId>","c":"<code>"}. One key per phone keeps every write small (an NVS string holds at most 4000 bytes;
// 16 phones with 40-unit ids and 64-character codes would not fit in one), and a change rewrites only that phone's
// record. NVS is not encrypted on these builds: someone holding the Clicker with a flash reader can read the codes.
//
// Nothing here logs, prints or returns a code except get(), which the executor calls to type it.
#pragma once
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>
#include "store/Settings.h"

namespace secrets {

constexpr size_t kMaxPhones = 16;  // same limit as bonds (bonds::kMaxEntries)
constexpr size_t kMaxLen = 64;     // contract: z.string().max(64).regex(/^[\x20-\x7E]*$/)

enum class SetResult : uint8_t {
  Ok,          // stored (or forgotten), or already so
  Full,        // a 17th phone: refused, nothing evicted (ack internal)
  SaveFailed,  // the NVS write or erase failed; the store is unchanged (ack internal)
};

/** 0..64 printable ASCII characters (0x20..0x7E). "" is valid: it means "forget". */
bool validCode(const std::string& code);

/** Overwrites the characters with zeros, then empties the string. */
void wipe(std::string& s);

/**
 * May the Clicker type `target`'s code into the connected HID peer now? (type_secret, F-56)
 *  - the peer's phone id is known (its bond maps to a phone in this mode): only when it is `target`;
 *  - it is unknown (e.g. an iPhone paired in Settings under no filter, before any claim): only when select_phone picked
 *    `target`, or picked nothing (no filter).
 * `peerPhone` = "" when unknown; `active` = the select_phone choice (nullopt = no filter).
 */
bool mayType(const std::string& target, const std::string& peerPhone, const std::optional<std::string>& active);

class Store {
 public:
  explicit Store(IKv& kv) : kv_(kv) {}
  /** Reads every slot. Unreadable, invalid or duplicate records are ignored (and their slot treated as free). */
  void load();
  /** Stores `code` for `phone`; "" forgets it. The memory copy changes only after the NVS write succeeded. */
  SetResult set(const std::string& phone, const std::string& code);
  bool has(const std::string& phone) const;
  /** The stored code (for typing only). false when there is none. */
  bool get(const std::string& phone, std::string& out) const;
  /** Phone ids with a stored code, in slot order (≤ 16). Never the codes. */
  std::vector<std::string> phones() const;
  size_t size() const;
  /** Forgets the codes of phones not in `keep` (select_phone `keep`). Returns true when something was forgotten. */
  bool keepOnly(const std::vector<std::string>& keep);
  /** Forgets every code (setup `forget`, B held 10 s). Returns false when some record could not be erased. */
  bool eraseAll();

  static std::string slotKey(size_t slot);  // "sc0".."sc15"

 private:
  struct Slot { std::string phone, code; };
  bool erase(size_t slot);
  IKv& kv_;
  Slot slots_[kMaxPhones];
};

}  // namespace secrets

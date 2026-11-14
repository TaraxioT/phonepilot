#include "bond/Links.h"
#include <algorithm>

namespace bonds {

Verdict gate(const LinkPolicy& p, const Addr& id, bool hidSlotFree) {
  if (admit(p, id)) return hidSlotFree ? Verdict::Hid : Verdict::Setup;
  if (p.pairing) return Verdict::Setup;  // pairing mode never drops: owned elsewhere or unknown, it may claim
  const bool known = std::find(p.owned.begin(), p.owned.end(), id) != p.owned.end();
  return known ? Verdict::Drop : Verdict::Setup;
}

bool wantsFilter(const LinkPolicy& p) { return p.kind == Filter::Only && !p.allow.empty() && !p.pairing; }

AdvPlan planAdvertising(size_t links, const FilterCycle& cycle, uint32_t now) {
  AdvPlan a;
  if (links >= kMaxLinks) return a;
  a.advertise = true;
  a.filtered = links == 0 && cycle.filtered(now);
  return a;
}

Link* LinkTable::get(uint16_t h) {
  for (Link& l : links_)
    if (l.handle == h) return &l;
  return nullptr;
}

const Link* LinkTable::find(uint16_t h) const {
  for (const Link& l : links_)
    if (l.handle == h) return &l;
  return nullptr;
}

const Link* LinkTable::hid() const {
  for (const Link& l : links_)
    if (l.role == Role::Hid) return &l;
  return nullptr;
}

void LinkTable::setRole(Link& l, Role r) {
  if ((l.role == Role::Hid) != (r == Role::Hid)) gen_++;
  l.role = r;
}

bool LinkTable::connected(uint16_t h, const std::string& peer, bool viaFilter) {
  if (Link* l = get(h)) {  // a handle NimBLE reuses before we saw its disconnect: start over
    setRole(*l, Role::Pending);
    *l = Link{h, peer, Addr{}, Role::Pending, 0, viaFilter};
    return true;
  }
  if (links_.size() >= kMaxLinks) return false;
  links_.push_back(Link{h, peer, Addr{}, Role::Pending, 0, viaFilter});
  return true;
}

Verdict LinkTable::encrypted(uint16_t h, const std::string& peer, const Addr& id, const LinkPolicy& p, uint32_t now) {
  Link* l = get(h);
  if (!l) return Verdict::Drop;  // a connection over the limit (refused in connected()) that encrypted anyway
  if (l->role == Role::Dropping) return Verdict::Drop;  // already on its way out
  const bool slotFree = std::none_of(links_.begin(), links_.end(),
                                     [&](const Link& o) { return o.handle != h && o.role == Role::Hid; });
  const Verdict v = gate(p, id, slotFree);
  const bool wasSetup = l->role == Role::Setup && l->id == id;
  l->peer = peer;
  l->id = id;
  switch (v) {
    case Verdict::Hid: setRole(*l, Role::Hid); break;
    case Verdict::Setup:
      if (!wasSetup) l->since = now;  // re-encrypting does not restart the clock
      setRole(*l, Role::Setup);
      break;
    case Verdict::Drop: setRole(*l, Role::Dropping); break;
  }
  return v;
}

bool LinkTable::disconnected(uint16_t h) {
  auto it = std::find_if(links_.begin(), links_.end(), [&](const Link& l) { return l.handle == h; });
  if (it == links_.end()) return false;
  const bool wasHid = it->role == Role::Hid;
  if (wasHid) gen_++;
  links_.erase(it);
  return wasHid;
}

void LinkTable::dropping(uint16_t h) {
  if (Link* l = get(h)) setRole(*l, Role::Dropping);
}

Reconciled LinkTable::reconcile(const LinkPolicy& p) {
  Reconciled r;
  for (Link& l : links_) {
    if (l.role == Role::Hid && !admit(p, l.id)) {
      setRole(l, Role::Dropping);
      r.drop.push_back(l.handle);
    }
  }
  if (hid()) return r;
  for (Link& l : links_) {
    if (l.role == Role::Setup && admit(p, l.id)) {
      setRole(l, Role::Hid);
      r.promoted.push_back(l.handle);
      break;
    }
  }
  return r;
}

std::vector<uint16_t> LinkTable::expire(uint32_t now) {
  std::vector<uint16_t> out;
  for (Link& l : links_) {
    if (l.role == Role::Setup && (int32_t)(now - l.since) >= (int32_t)kSetupLinkMs) {
      setRole(l, Role::Dropping);
      out.push_back(l.handle);
    }
  }
  return out;
}

}  // namespace bonds

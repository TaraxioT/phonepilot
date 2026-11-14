#include "ui/Model.h"
#include <algorithm>

namespace ui {

const char* sceneName(Scene s) {
  switch (s) {
    case Scene::Off: return "off";
    case Scene::Starting: return "starting";
    case Scene::NotSetUp: return "not_set_up";
    case Scene::Pair: return "pair";
    case Scene::Pairing: return "pairing";
    case Scene::WifiConn: return "connecting_wifi";
    case Scene::ServerConn: return "connecting_server";
    case Scene::Attaching: return "attaching";
    case Scene::Ready: return "ready";
    case Scene::Working: return "working";
    case Scene::Done: return "done";
    case Scene::Failed: return "failed";
    case Scene::Switching: return "switching";
    case Scene::Updating: return "updating";
    case Scene::Error: return "error";
    case Scene::Status: return "status";
    case Scene::Reset: return "reset";
  }
  return "?";
}

Action actionFor(const Command& c, uint32_t now) {
  Action a;
  a.at = now;
  switch (c.op) {
    case Op::Tap: a.kind = Act::Tap; a.x = c.x; a.y = c.y; a.durMs = c.holdMs; break;
    case Op::LongPress: a.kind = Act::Press; a.x = c.x; a.y = c.y; a.durMs = c.holdMs; break;
    case Op::Swipe: a.kind = Act::Swipe; a.x = c.x; a.y = c.y; a.x2 = c.x2; a.y2 = c.y2; a.durMs = c.durationMs; break;
    case Op::Type:  // F-16: a character takes max(charDelayMs, 30 ms)
      a.kind = Act::Type;
      a.stepMs = std::max<uint32_t>(c.charDelayMs, 30);
      a.durMs = (uint32_t)c.text.size() * a.stepMs;
      break;
    default: a.kind = Act::Key; a.durMs = 60; break;
  }
  return a;
}

void Model::setLocal(const Local& l, uint32_t now) {
  if (l != local_) lastActivity_ = now;
  local_ = l;
}

void Model::setHub(const Command& ui, uint32_t now) {
  // The served phone is identified by its id when the hub sends one (fw ≥ 0.3.2 hubs), else by its name. A change
  // between two phones plays the switching slide; its name is drawn only if the new phone is the live peer.
  const std::string key = ui.uiHasPhoneId ? ui.uiPhoneId : ui.uiPhone;
  if (!switchKey_.empty() && !key.empty() && key != switchKey_) switchAt_ = now ? now : 1;
  if (!key.empty()) switchKey_ = key;
  const std::string id = ui.uiHasPhoneId ? ui.uiPhoneId : std::string();
  const bool changed = ui.uiPhone != phone_ || id != phoneId_ || ui.uiRun != run_ || ui.uiStep != step_;
  if ((ui.uiRun == UiRun::Done || ui.uiRun == UiRun::Failed) && ui.uiRun != run_) {
    stampAt_ = now ? now : 1;
    stampRun_ = ui.uiRun;
  }
  if (ui.uiRun == UiRun::Working) stampAt_ = 0;
  phone_ = ui.uiPhone;
  phoneId_ = id;
  run_ = ui.uiRun;
  step_ = ui.uiStep;
  if (ui.uiHasTask) task_ = ui.uiTask;
  if (changed) lastActivity_ = now;
}

std::string Model::liveName() const {
  // Live or nothing: no peer, a peer no phone id owns (setup-only links are never the peer), a ui without phoneId, or
  // a ui naming a phone that is not the one connected → no name.
  if (!local_.ble || local_.peerPhone.empty() || phoneId_.empty() || phoneId_ != local_.peerPhone) return std::string();
  return phone_;
}

void Model::action(const Action& a, uint32_t now) {
  actions_.push_back(a);
  while (actions_.size() > 3) actions_.pop_front();
  lastActivity_ = now;
}

void Model::button(ButtonEvent e, uint32_t now) {
  lastActivity_ = now;
  if (e == ButtonEvent::Double) statusAt_ = now ? now : 1;
  if (e == ButtonEvent::Single) statusAt_ = 0;  // pairing mode toggles: show it, not a status card
}

void Model::holding(uint32_t heldMs, uint32_t now) {
  if (heldMs != holdMs_ && heldMs) lastActivity_ = now;
  holdMs_ = heldMs;
}

void Model::otaFailed(uint32_t now) {
  otaFailAt_ = now ? now : 1;
  lastActivity_ = now;
}

View Model::pick(uint32_t now) const {
  View v;
  auto within = [&](uint32_t at, uint32_t ms) { return at && now - at < ms; };
  const std::string name = liveName();
  if (now - boot_ < kStartMs) { v.scene = Scene::Starting; v.text = local_.selfName; return v; }  // live name or none
  if (holdMs_ >= kResetShowMs) {
    v.scene = Scene::Reset;
    const uint32_t left = holdMs_ >= ButtonLogic::kForgetMs ? 0 : ButtonLogic::kForgetMs - holdMs_;
    v.value = (int)((left + 999) / 1000);
    return v;
  }
  if (local_.otaPct >= 0) { v.scene = Scene::Updating; v.value = local_.otaPct; return v; }
  if (within(statusAt_, kStatusMs)) {
    v.scene = Scene::Status;
    v.text = name;
    v.wifiOk = local_.wifi == Wifi::Up;
    v.serverOk = local_.server == Server::Online;
    v.bleOk = local_.ble;
    return v;
  }
  if (local_.pairing) {
    v.scene = Scene::Pairing;
    v.text = local_.selfName;
    const int32_t left = (int32_t)(local_.pairUntil - now);
    v.value = left <= 0 ? 0 : left >= (int32_t)kPairMs ? 1000 : (int)((int64_t)left * 1000 / kPairMs);
    return v;
  }
  if (within(otaFailAt_, kErrorHoldMs)) { v.scene = Scene::Error; v.err = ErrKind::Update; v.text = "UPDATE"; return v; }
  if (local_.wifi == Wifi::Failed) { v.scene = Scene::Error; v.err = ErrKind::Wifi; v.text = "WI-FI"; return v; }
  if (local_.provisioned && local_.server == Server::Failed) {
    v.scene = Scene::Error; v.err = ErrKind::Server; v.text = "SERVER"; return v;
  }
  if (!local_.provisioned) {
    if (local_.wifi == Wifi::Connecting) { v.scene = Scene::WifiConn; return v; }
    v.scene = Scene::NotSetUp;
    v.text = local_.ble ? "SETUP" : "PAIR";
    return v;
  }
  if (local_.wifi != Wifi::Up) { v.scene = Scene::WifiConn; return v; }
  if (local_.server != Server::Online) { v.scene = Scene::ServerConn; return v; }
  if (within(switchAt_, kSwitchMs)) { v.scene = Scene::Switching; v.text = name; return v; }
  if (!local_.ble) {
    // Nothing connected: never a name (there is no live peer to name).
    if (local_.phoneSelected) { v.scene = Scene::Attaching; return v; }
    v.scene = Scene::Pair;
    v.text = "PAIR";
    return v;
  }
  if (run_ == UiRun::Working) { v.scene = Scene::Working; v.value = step_; v.text = name; return v; }
  if (within(stampAt_, kStampMs)) { v.scene = stampRun_ == UiRun::Done ? Scene::Done : Scene::Failed; return v; }
  v.scene = Scene::Ready;
  v.text = name;
  v.wifiOk = true;
  v.serverOk = true;
  v.bleOk = true;
  return v;
}

bool Model::keepsAwake(Scene s) const {
  switch (s) {
    case Scene::Starting: case Scene::Working: case Scene::Updating: case Scene::Reset: case Scene::Status:
    case Scene::Done: case Scene::Failed: case Scene::Switching: case Scene::Pairing:
      return true;
    default:
      return false;
  }
}

Frame Model::frame(uint32_t now) {
  View v = pick(now);
  if (first_ || !v.sameAs(cur_)) {
    prev_ = first_ ? View{} : cur_;
    v.since = now;
    changedAt_ = now;
    lastActivity_ = now;
    first_ = false;
  } else {
    v.since = cur_.since;
  }
  cur_ = v;

  Frame f;
  f.cur = cur_;
  f.prev = prev_;
  f.awake = cur_;
  // Slide between scenes; the logo wipe and the very first frame come in without one.
  const uint32_t age = now - changedAt_;
  const bool slides = prev_.scene != Scene::Off && cur_.scene != Scene::Starting && prev_.scene != Scene::Starting;
  f.slide = (!slides || age >= kSlideMs) ? 1.f : (float)age / (float)kSlideMs;

  if (cur_.scene == Scene::Done || cur_.scene == Scene::Failed) {
    const uint32_t t = now - cur_.since;
    f.invert = t < 120 || (t >= 240 && t < 360);  // two inverse flashes as the stamp lands
  }

  if (keepsAwake(cur_.scene)) lastActivity_ = now;
  const uint32_t idle = now - lastActivity_;
  f.burn = idle >= kSleepMs ? Burn::Sleep : idle >= kDimMs ? Burn::Dim : Burn::Normal;
  static const int8_t kShift[4][2] = {{0, 0}, {1, 0}, {1, 1}, {0, 1}};
  const uint32_t k = (now / kShiftMs) % 4;
  f.dx = kShift[k][0];
  f.dy = kShift[k][1];

  while (!actions_.empty() && now - actions_.front().at > actions_.front().durMs + kEchoMs) actions_.pop_front();
  f.actions = actions_;

  if (f.burn == Burn::Sleep) {
    f.cur.scene = Scene::Off;
    f.slide = 1;
    f.invert = false;
    f.animating = false;
    return f;
  }
  switch (cur_.scene) {
    case Scene::Ready: case Scene::Error: case Scene::Status:
      // Static unless a long name scrolls; Render decides that per frame (marquee), so keep ticking at a low rate.
      f.animating = f.slide < 1;
      break;
    default:
      f.animating = true;
      break;
  }
  return f;
}

}  // namespace ui

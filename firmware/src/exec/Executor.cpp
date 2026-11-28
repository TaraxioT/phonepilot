#include "exec/Executor.h"
#include <algorithm>
#include <cstring>
#include "hid/Gestures.h"
#include "hid/Keymap.h"

void Executor::submit(const char* json, AckSink sink) { submit(json, strlen(json), std::move(sink)); }

void Executor::submit(const char* json, size_t len, AckSink sink) {
  Item it;
  const ParseResult r = parseEnvelope(json, len, it.cmd, it.id);
  it.sink = std::move(sink);
  if (r == ParseResult::NoId) return;
  if (r == ParseResult::BadCommand) { ack(it, false, "bad_command", 0); return; }

  if (Seen* s = seen(it.id)) {  // duplicate: re-ack, never re-execute
    if (s->done) { if (it.sink) it.sink(s->ack); }
    else s->waiters.push_back(it.sink);
    return;
  }

  if (it.cmd.op == Op::ReleaseAll) {  // kill switch: preempt everything
    releaseAll();
    if (running_) { running_ = false; scrub(); ack(cur_, false, "paused", now_ - startMs_); }
    while (!queue_.empty()) { Item q = std::move(queue_.front()); queue_.pop_front(); ack(q, false, "paused", 0); }
    remember(it.id);
    ack(it, true, nullptr, 0);
    return;
  }

  if (it.cmd.op == Op::Ui) {  // display state only: never waits behind a gesture or takes a queue slot (F-40)
    if (hooks_.ui) hooks_.ui(it.cmd);
    remember(it.id);
    ack(it, true, nullptr, 0);
    return;
  }

  if (queue_.size() >= kQueueMax) { ack(it, false, "busy", 0); return; }
  remember(it.id);
  queue_.push_back(std::move(it));
}

void Executor::onLinkDown() {
  releaseAll();
  if (running_) { forget(cur_.id); running_ = false; scrub(); }
  for (auto& q : queue_) forget(q.id);
  queue_.clear();
}

void Executor::onBleChange(bool connected) {
  releaseAll();
  if (!connected && running_ && needsBle(cur_.cmd.op)) finish(false, "ble_disconnected", now_);
}

void Executor::loop(uint32_t nowMs) {
  now_ = nowMs;
  if (!running_) {
    if (queue_.empty()) return;
    Item it = std::move(queue_.front());
    queue_.pop_front();
    start(std::move(it), nowMs);
    if (!running_) return;
  }
  // Due time keeps both the schedule and each op's intended gap from the previous op (survives loop stalls).
  if (next_ < ops_.size()) {  // at most one report per loop() call
    const TimedOp& t = ops_[next_];
    const uint32_t gap = next_ == 0 ? 0 : t.at - ops_[next_ - 1].at;
    // The first report of a command also keeps the minimum spacing from the previous command's last report.
    const uint32_t due = std::max(startMs_ + t.at, lastSentMs_ + (next_ == 0 ? (sentAny_ ? kReportGapMs : 0) : gap));
    if ((int32_t)(nowMs - due) < 0) return;
    send(t.op);
    lastSentMs_ = nowMs;
    sentAny_ = true;
    next_++;
  }
  if (next_ >= ops_.size()) finish(true, nullptr, nowMs);
}

bool Executor::needsBle(Op op) const {
  switch (op) {
    case Op::Tap: case Op::LongPress: case Op::Swipe: case Op::Type: case Op::Key: case Op::Consumer:
    case Op::TypeSecret: return true;
    default: return false;
  }
}

void Executor::start(Item&& it, uint32_t now) {
  cur_ = std::move(it);
  const Command& c = cur_.cmd;
  startMs_ = now;
  switch (c.op) {
    case Op::Status:
      ack(cur_, true, nullptr, 0);
      if (hooks_.status) hooks_.status();
      return;
    case Op::Ota:
      ack(cur_, true, nullptr, 0);
      if (hooks_.ota) hooks_.ota(c.url, c.sha256);
      return;
    case Op::SetMode: {
      const bool change = c.mode != settings_.mode();
      if (change && !settings_.setMode(c.mode)) { ack(cur_, false, "internal", 0); return; }
      ack(cur_, true, nullptr, 0);
      if (change && hooks_.restart) hooks_.restart(c.mode);
      return;
    }
    case Op::SetRelCalibration:
      if (settings_.mode() != PointerMode::RelMouse) { ack(cur_, false, "unsupported_in_mode", 0); return; }
      if (!settings_.setRelCalibration(c.cpuX, c.cpuY)) { ack(cur_, false, "internal", 0); return; }
      ack(cur_, true, nullptr, 0);
      return;
    case Op::SelectPhone:
      if (hooks_.selectPhone && !hooks_.selectPhone(c)) { ack(cur_, false, "internal", 0); return; }
      ack(cur_, true, nullptr, 0);
      return;
    case Op::SetHw: {
      const hw::SetResult r = hooks_.setHw ? hooks_.setHw(c.hw) : hw::SetResult::Ok;
      if (r == hw::SetResult::Rejected) ack(cur_, false, "bad_command", 0);
      else if (r == hw::SetResult::SaveFailed) ack(cur_, false, "internal", 0);
      else ack(cur_, true, nullptr, 0);
      return;
    }
    case Op::SetSecret: {  // F-56: ack after the NVS write; the caller sends a fresh hello
      const secrets::SetResult r = hooks_.setSecret ? hooks_.setSecret(c.phoneId, c.text) : secrets::SetResult::SaveFailed;
      secrets::wipe(cur_.cmd.text);
      ack(cur_, r == secrets::SetResult::Ok, "internal", 0);
      return;
    }
    case Op::ReleaseAll:  // handled in submit
    case Op::Ui:
      return;
    default: break;
  }
  if (c.op == Op::TypeSecret) {  // F-56: no code → bad_command; no link → ble_disconnected; another phone → bad_command
    std::string code;
    if (!hooks_.secret || !hooks_.secret(c.phoneId, code) || code.empty()) {
      secrets::wipe(code);
      ack(cur_, false, "bad_command", 0);
      return;
    }
    if (!hid_.connected()) { secrets::wipe(code); ack(cur_, false, "ble_disconnected", 0); return; }
    if (hooks_.secretPeer && !hooks_.secretPeer(c.phoneId)) { secrets::wipe(code); ack(cur_, false, "bad_command", 0); return; }
    ops_.clear();
    lastAt_ = 0;
    typeOps(code, c.charDelayMs, c.enter);
    secrets::wipe(code);
  } else {
    if (!hid_.connected()) { ack(cur_, false, "ble_disconnected", 0); return; }
    build(c);
  }
  if (ops_.empty()) { ack(cur_, true, nullptr, 0); return; }
  if (hooks_.action) hooks_.action(c);
  running_ = true;
  next_ = 0;
}

void Executor::finish(bool ok, const char* err, uint32_t now) {
  if (!running_) return;
  running_ = false;
  scrub();
  if (!ok) releaseAll();
  ack(cur_, ok, err, now - startMs_);
}

void Executor::ack(const Item& it, bool ok, const char* err, uint32_t durMs) {
  Ack a{it.id, ok, ok ? nullptr : err, durMs};
  if (Seen* s = seen(it.id)) {
    s->done = true;
    s->ack = a;
    std::vector<AckSink> w;
    w.swap(s->waiters);
    if (it.sink) it.sink(a);
    for (auto& f : w) if (f) f(a);
    return;
  }
  if (it.sink) it.sink(a);
}

void Executor::releaseAll() { hid_.releaseAll(); }

void Executor::scrub() {
  std::fill(ops_.begin(), ops_.end(), TimedOp{0, HidOp{HidOp::Key, 0, 0, 0, 0, 0, 0}});
  ops_.clear();
  next_ = 0;
}

Executor::Seen* Executor::seen(const std::string& id) {
  for (auto& s : seen_) if (s.id == id) return &s;
  return nullptr;
}

void Executor::remember(const std::string& id) {
  if (seen_.size() >= kDedupMax) {
    // Evict the oldest finished entry; unfinished ones (≤ 1 running + 8 queued) always leave room.
    auto it = std::find_if(seen_.begin(), seen_.end(), [](const Seen& s) { return s.done; });
    if (it != seen_.end()) seen_.erase(it); else seen_.pop_front();
  }
  seen_.push_back(Seen{id, false, Ack{id, false, nullptr, 0}, {}});
}

void Executor::forget(const std::string& id) {
  seen_.erase(std::remove_if(seen_.begin(), seen_.end(), [&](const Seen& s) { return s.id == id && !s.done; }), seen_.end());
}

// ---- Gesture schedules ----

void Executor::after(uint32_t delay, HidOp op) {
  const uint32_t at = ops_.empty() ? 0 : lastAt_ + std::max(delay, kReportGapMs);
  ops_.push_back({at, op});
  lastAt_ = at;
}

void Executor::build(const Command& c) {
  ops_.clear();
  lastAt_ = 0;
  const PointerMode mode = settings_.mode();
  auto touch = [](bool down, float x, float y) { return HidOp{HidOp::Touch, (uint8_t)down, 0, gestures::toLogical(x), gestures::toLogical(y), 0, 0}; };
  auto abs = [](uint8_t b, float x, float y) { return HidOp{HidOp::Abs, b, 0, gestures::toLogical(x), gestures::toLogical(y), 0, 0}; };
  auto rel = [](uint8_t b, int8_t dx, int8_t dy) { return HidOp{HidOp::Rel, b, 0, 0, 0, dx, dy}; };
  auto key = [](uint8_t usage, uint8_t mods) { return HidOp{HidOp::Key, usage, mods, 0, 0, 0, 0}; };
  auto relMove = [&](float fx, float fy, float tx, float ty, uint8_t buttons, uint32_t stepDelay) {
    for (auto& s : gestures::relPath(fx, fy, tx, ty, settings_.cpuX(), settings_.cpuY())) after(stepDelay, rel(buttons, s.dx, s.dy));
  };

  switch (c.op) {
    case Op::Tap:
    case Op::LongPress:
      if (mode == PointerMode::Touch) {
        after(0, touch(true, c.x, c.y));
        after(c.holdMs, touch(false, c.x, c.y));
      } else if (mode == PointerMode::AbsMouse) {
        after(0, abs(0, c.x, c.y));
        after(0, abs(1, c.x, c.y));
        after(c.holdMs, abs(0, c.x, c.y));
      } else {
        for (auto& s : gestures::homeTopLeft()) after(0, rel(0, s.dx, s.dy));
        relMove(0, 0, c.x, c.y, 0, 0);
        after(0, rel(1, 0, 0));
        after(c.holdMs, rel(0, 0, 0));
      }
      break;
    case Op::Swipe: {
      // Fewer points if the duration cannot fit `steps` reports at the minimum spacing.
      const uint32_t maxSteps = c.durationMs / kReportGapMs + 1;
      const uint8_t steps = (uint8_t)std::max<uint32_t>(2, std::min<uint32_t>(c.steps, maxSteps));
      const uint32_t interval = c.durationMs / (steps - 1);
      const auto path = gestures::swipePath(c.x, c.y, c.x2, c.y2, steps);
      if (mode == PointerMode::Touch) {
        for (size_t i = 0; i < path.size(); i++) after(i ? interval : 0, touch(true, path[i].x, path[i].y));
        after(0, touch(false, c.x2, c.y2));
      } else if (mode == PointerMode::AbsMouse) {
        after(0, abs(0, c.x, c.y));
        for (size_t i = 0; i < path.size(); i++) after(i ? interval : 0, abs(1, path[i].x, path[i].y));
        after(0, abs(0, c.x2, c.y2));
      } else {
        for (auto& s : gestures::homeTopLeft()) after(0, rel(0, s.dx, s.dy));
        relMove(0, 0, c.x, c.y, 0, 0);
        after(0, rel(1, 0, 0));
        const auto moves = gestures::relPath(c.x, c.y, c.x2, c.y2, settings_.cpuX(), settings_.cpuY());
        const uint32_t d = moves.empty() ? 0 : c.durationMs / (uint32_t)moves.size();
        for (auto& s : moves) after(d, rel(1, s.dx, s.dy));
        after(0, rel(0, 0, 0));
      }
      break;
    }
    case Op::Type:
      typeOps(c.text, c.charDelayMs, false);
      break;
    case Op::Key:
      if (c.keyMods) after(0, key(0, c.keyMods));  // modifiers first: some hosts miss same-report combos
      after(0, key(c.keyUsage, c.keyMods));
      after(0, key(0, 0));
      break;
    case Op::Consumer:
      after(0, HidOp{HidOp::Consumer, 0, 0, c.consumer, 0, 0, 0});
      after(0, HidOp{HidOp::Consumer, 0, 0, 0, 0, 0, 0});
      break;
    default: break;
  }
}

void Executor::typeOps(const std::string& text, uint8_t charDelayMs, bool enter) {
  auto key = [](uint8_t usage, uint8_t mods) { return HidOp{HidOp::Key, usage, mods, 0, 0, 0, 0}; };
  for (size_t i = 0; i < text.size(); i++) {
    uint8_t usage = 0, mods = 0;
    keymap::asciiToHid(text[i], usage, mods);  // validated by the parser (type) or the store (type_secret)
    after(i ? charDelayMs : 0, key(usage, mods));
    after(0, key(0, 0));
  }
  if (enter) {
    uint8_t usage = 0;
    keymap::namedKey("ENTER", usage);
    after(text.empty() ? 0 : charDelayMs, key(usage, 0));
    after(0, key(0, 0));
  }
}

void Executor::send(const HidOp& o) {
  switch (o.kind) {
    case HidOp::Key: hid_.key(o.a, o.mods); break;
    case HidOp::Consumer: hid_.consumer(o.x); break;
    case HidOp::Touch: hid_.touch(o.a != 0, o.x, o.y); break;
    case HidOp::Abs: hid_.absMouse(o.a, o.x, o.y); break;
    case HidOp::Rel: hid_.relMouse(o.a, o.dx, o.dy); break;
  }
}

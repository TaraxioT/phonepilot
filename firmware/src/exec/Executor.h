// Runs device commands one at a time against IHid: FIFO of 8, dedup ring of 32 ids, non-blocking timing.
// Every report is at least kReportGapMs after the previous one; holds and swipe durations are kept even if
// loop() stalls. Safety: link down, BLE drop and release_all always end with releaseAll().
#pragma once
#include <cstdint>
#include <deque>
#include <functional>
#include <string>
#include <vector>
#include "hid/IHid.h"
#include "proto/Command.h"
#include "store/Secrets.h"
#include "store/Settings.h"

using AckSink = std::function<void(const Ack&)>;

struct ExecHooks {
  /** set_mode to a different mode: settings already persisted; restart the board after ~200 ms. */
  std::function<void(PointerMode)> restart;
  /** status: send a fresh BridgeHello. */
  std::function<void()> status;
  /** ota: already acked; start the verified download (F5). */
  std::function<void(const std::string& url, const std::string& sha256)> ota;
  // ── fw 0.3.0 ──
  /** select_phone: persist the choice and apply it (drop other links, filter advertising). false → ack internal. */
  std::function<bool(const Command&)> selectPhone;
  /** ui: hub state for the screen and LEDs. Runs at once (not queued behind gestures), acked ok. */
  std::function<void(const Command&)> ui;
  /** set_hw: validate and store. Rejected → ack bad_command; SaveFailed (NVS write) → ack internal. */
  std::function<hw::SetResult(const hw::Patch&)> setHw;
  /** A HID command is starting (tap echo on the screen). Called only when it will actually run. For type_secret the
   *  Command carries no characters (the code is never put in it). */
  std::function<void(const Command&)> action;
  // ── fw 0.3.5 (F-56): unlock codes ──
  /** set_secret: store (text "" = forget). Ok → ack ok; Full / SaveFailed → ack internal. Must not log the code. */
  std::function<secrets::SetResult(const std::string& phoneId, const std::string& code)> setSecret;
  /** type_secret: the stored code of `phoneId`; false = none (ack bad_command). */
  std::function<bool(const std::string& phoneId, std::string& code)> secret;
  /** type_secret: may `phoneId`'s code go to the connected HID peer (secrets::mayType)? false → ack bad_command. */
  std::function<bool(const std::string& phoneId)> secretPeer;
};

class Executor {
 public:
  static constexpr uint32_t kReportGapMs = 15;
  static constexpr size_t kQueueMax = 8;
  static constexpr size_t kDedupMax = 32;

  Executor(IHid& hid, Settings& settings, ExecHooks hooks = {}) : hid_(hid), settings_(settings), hooks_(std::move(hooks)) {}

  /** One text frame from the Worker. Bad, busy and duplicate commands are acked right away. */
  void submit(const char* json, size_t len, AckSink sink);
  void submit(const char* json, AckSink sink);
  /** WebSocket gone: release everything, drop the running and queued commands without acks, forget their ids. */
  void onLinkDown();
  /** BLE link change: on drop, fail the running command with ble_disconnected; on (re)connect, release all. */
  void onBleChange(bool connected);
  void loop(uint32_t nowMs);
  bool idle() const { return !running_ && queue_.empty(); }

 private:
  struct HidOp {
    enum Kind : uint8_t { Key, Consumer, Touch, Abs, Rel } kind;
    uint8_t a;      // key usage / buttons / touch down
    uint8_t mods;
    uint16_t x, y;  // logical, or usage for Consumer
    int8_t dx, dy;
  };
  struct TimedOp { uint32_t at; HidOp op; };
  struct Item { std::string id; Command cmd; AckSink sink; };
  struct Seen { std::string id; bool done; Ack ack; std::vector<AckSink> waiters; };

  void start(Item&& it, uint32_t now);
  void finish(bool ok, const char* err, uint32_t now);
  void ack(const Item& it, bool ok, const char* err, uint32_t durMs);
  void releaseAll();
  Seen* seen(const std::string& id);
  void remember(const std::string& id);
  void forget(const std::string& id);
  bool needsBle(Op op) const;
  void build(const Command& c);
  /** Key down/up per character (F-16 timing), then ENTER when `enter`. Shared by type and type_secret. */
  void typeOps(const std::string& text, uint8_t charDelayMs, bool enter);
  /** Zeroes and drops the scheduled reports (they may hold a code's key usages). */
  void scrub();
  void after(uint32_t delay, HidOp op);
  void send(const HidOp& op);

  IHid& hid_;
  Settings& settings_;
  ExecHooks hooks_;
  std::deque<Item> queue_;
  std::deque<Seen> seen_;
  bool running_ = false;
  Item cur_;
  std::vector<TimedOp> ops_;
  size_t next_ = 0;
  uint32_t startMs_ = 0, lastSentMs_ = 0, lastAt_ = 0;
  uint32_t now_ = 0;
  bool sentAny_ = false;
};

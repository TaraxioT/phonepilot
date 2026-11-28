// Unattended phones: the bring-up, i.e. making a phone usable with nobody there (screen on, unlocked, its screen reaching
// the hub), and the explicit unlock. The state machines only; DeviceHub supplies the host (sockets, the Clicker, waits),
// runs one at a time per hub, and stops them between steps (Stop, or past the deadline). The key sequences are data in
// @phonepilot/core (packages/core/src/bringUp.ts); none has been tried on hardware yet.
//
// The unlock code is never typed where it could land in the wrong place:
//   - "reported state" (Android, caps.wake, socket open, a `state` received): the hub types only when the phone says its
//     screen is on and it is locked. The app's wake answer ok + locked = its PIN prompt is up and focused ("type now").
//     Otherwise (the app said no or didn't answer) the hub presses the wake key, waits for the screen to come on, brings
//     the prompt up itself (UNLOCK_PROMPT) and types only if the phone still says lit and locked. A phone that is not
//     locked after the wake gets no keys at all. A screen that stays dark fails (wontWake); a black frame is not success.
//   - "caller sees it" (an explicit Unlock while the phone shares its screen but reports no state: an iPhone, an Android
//     app without caps.wake): wake key, UNLOCK_PROMPT, the code with ENTER per the stored bit, on the caller's word.
//   - "blind" (the phone's socket is offline): wake key, UNLOCK_PROMPT (starts with the go-home key, no SPACE), then the
//     code only when it needs no ENTER (canTypeBlind), always with enter:false. Otherwise the unlocking step is skipped
//     and, if the bring-up then fails, its sentence says the code is only typed when the lock screen can be seen.
//
// Bring-up paths (overall deadline BRING_UP_TIMING.deadlineMs):
//   online, reported state: already on and unlocked → checking only. Else waking (wake_req wake:true, answer within
//     wakeReplyMs; ok:false / no answer → the wake key) → if locked: unlocking (not secure: the swipe; secure: one
//     type_secret, needs a saved code; then locked → false within unlockedMs, else phone_locked) → checking.
//   online, no state (iPhone sharing; Android without caps.wake): waking (wake key) → checking. No code is typed.
//   offline, iPhone: needs the learned share point (else phone_offline) → waking → unlocking (blind rule: UNLOCK_PROMPT
//     waits for the keypad behind Face ID; no code when the app said "shown" meanwhile, i.e. Face ID opened it; after the
//     code, wait up to iosUnlockSettleMs for the unlock to finish) → opening_app (skipped in the first round when the app
//     said "shown" since the wake: it came back to the front by itself with its sheet up; else Spotlight; wait for
//     share-prompt "shown" or the phone coming online, up to sharePromptMs) → online: no tap;
//     "shown": starting_share: wait sheetSettleMs for the sheet (online meanwhile: no tap), check online once more, tap
//     the point, wait for the hello
//     up to shareHelloMs; an iPhone whose hands the hub manages and hasn't left on gets "Phonepilot Hands On" before
//     the tap instead, and the tap comes in the second round); neither: no tap → a second round from opening_app → still offline: phone_offline (no "shown"
//     in the last round: sharePromptMissing, else shareDidNotStart) → checking → home key.
//   offline, Android: waking → unlocking (blind rule) → wait for the phone's socket up to androidSocketMs → checking.
//     Still offline → phone_offline.
//
// The stop after failures (UNLOCK_STOP_AFTER, packages/core/src/bringUp.ts): the hub counts, per phone and in its durable
// storage, unlock tries not followed by evidence that the phone opened. A try: every type_secret (DeviceHub.typeSecret
// counts it), and on an offline iPhone the blind app-opening (Spotlight + the name + ENTER, which a passcode prompt that
// takes letters would take as a wrong code), counted only when no code was typed before it in the same bring-up. Evidence:
// the phone reports locked:false, or its socket comes online after being offline (without caps.wake; a phone with
// caps.wake has to say locked:false). Once stopped, until the code is saved again (or forgotten), or that evidence: no
// type_secret and no blind app-opening for that phone; a bring-up still does the harmless steps (the wake key, wake_req,
// waiting for the phone, the check frame) and fails with phone_locked (TEXT.stoppedTrying / stoppedOpening) when the
// phone is still not usable; an explicit Unlock fails at once. Whether the stop holds is read when a bring-up starts, so
// its own try never cuts its own later steps short (a code that worked still gets the app opened).
import { type BringUpStep, type DeviceCommandInput, HubError, type Platform } from "@phonepilot/contracts";
import {
  ANDROID_DISMISS, BRING_UP_TIMING, canTypeBlind, GO_HOME, openAppSequence, type Sequence, UNLOCK_PROMPT, WAKE,
} from "@phonepilot/core";
import { type ScreenInfo, TEXT } from "./unattended.js";

export type BringUpTiming = { -readonly [K in keyof typeof BRING_UP_TIMING]: number };

/** What the phone said to wake_req (WakeResponse without the envelope). */
export interface WakeAnswer { ok: boolean; screenOn: boolean; locked: boolean }

export interface BringUpHost {
  phone: { id: string; name: string; platform: Platform };
  now(): number;
  /** Sleeps (the hub scales sequence pauses in tests). */
  sleep(ms: number): Promise<void>;
  setStep(step: BringUpStep): void;
  /** The phone's socket is open. */
  online(): boolean;
  /** The phone's reported screen (only while online with caps.wake and after it said so). */
  screen(): ScreenInfo | null;
  /** The phone answers wake_req. */
  hasWake(): boolean;
  /** Sends wake_req (wake: true); the phone's answer, or null when none came within ms. */
  wakeReq(ms: number): Promise<WakeAnswer | null>;
  /** Runs a key sequence through the Clicker (each command acked before the next; a refused ack throws). */
  run(seq: Sequence): Promise<void>;
  send(cmd: DeviceCommandInput): Promise<void>;
  /** The Clicker holds an unlock code for this phone. */
  codeSaved(): boolean;
  /** The stored ENTER bit: false = a 4- or 6-digit code (no ENTER), true = ENTER needed, null = not known. */
  unlockEnter(): boolean | null;
  /**
   * Types the unlock code once: counts as a try of the stop after failures and against UNLOCK_MAX_ATTEMPTS; throws
   * phone_locked when the stop holds or the limit is used up.
   */
  typeSecret(enter: boolean): Promise<void>;
  /** The stop after failures holds for this phone (UNLOCK_STOP_AFTER tries in a row without evidence it opened). */
  unlockStopped(): boolean;
  /** Counts a try that typed no code (the blind app-opening on an offline iPhone) toward the stop after failures. */
  countTry(): void;
  /** Waits until cond() is true (re-checked whenever the phone says something), at most ms; true when it became true. */
  waitFor(cond: () => boolean, ms: number): Promise<boolean>;
  /** The app said share-prompt "shown" at or after `since`. */
  sharePromptSince(since: number): boolean;
  sharePoint(): { x: number; y: number } | null;
  /**
   * iPhone, right before the Start Sharing tap (its app said "shown", so it is open): when the hub manages this iPhone's
   * hands and hasn't left them on, runs "Phonepilot Hands On" (the tap needs the pointer) and answers true: the phone is
   * on the home screen now, the sheet gone. False: nothing done. Absent: the pointer is assumed to work.
   */
  handsOn?(): Promise<boolean>;
  /** One live frame: proves the screen reaches the hub (and, on a phone that reports state, that it is lit); throws otherwise. */
  check(): Promise<void>;
}

export interface BringUpOptions { unlock: boolean }

interface Clock {
  /** ms, cut to what is left of the deadline; throws timeout when nothing is. */
  left(ms: number): number;
  step(s: BringUpStep): void;
}

function clock(h: BringUpHost, timing: BringUpTiming): Clock {
  const deadline = h.now() + timing.deadlineMs;
  const left = (ms: number): number => {
    const rest = deadline - h.now();
    if (rest <= 0) throw new HubError("timeout", TEXT.tookTooLong(h.phone.name));
    return Math.min(ms, rest);
  };
  return { left, step: (s) => { left(1); h.setStep(s); } };
}

/** True when the phone reports its state now (socket open, caps.wake, a state received). */
const reportsState = (h: BringUpHost): boolean => h.online() && h.hasWake() && h.screen() !== null;

/**
 * Reported state: wakes the phone. The app's answer counts when it says ok with the screen on; then `promptReady` =
 * it is locked (the app brought its code prompt up and focused it). Otherwise the wake key, and the phone must report
 * its screen on within screenOnMs, else wontWake.
 */
async function wakeReported(h: BringUpHost, c: Clock, timing: BringUpTiming): Promise<{ promptReady: boolean }> {
  const ans = await h.wakeReq(c.left(timing.wakeReplyMs));
  if (ans?.ok && ans.screenOn) return { promptReady: ans.locked };
  await h.run(WAKE[h.phone.platform]);
  if (!(await h.waitFor(() => h.screen()?.screenOn === true, c.left(timing.screenOnMs)))) {
    throw new HubError("phone_offline", TEXT.wontWake(h.phone.name));
  }
  return { promptReady: false };
}

/**
 * Reported state, after wakeReported: nothing when the phone is not locked. Not secure: the swipe. Secure: the code,
 * typed only while the phone says lit and locked (UNLOCK_PROMPT first unless the app said its prompt is up), then
 * locked → false within unlockedMs.
 */
async function unlockReported(h: BringUpHost, c: Clock, timing: BringUpTiming, promptReady: boolean): Promise<void> {
  const { name, platform } = h.phone;
  const st = h.screen();
  if (!st?.locked) return;
  c.step("unlocking");
  const unlocked = () => h.waitFor(() => h.screen()?.locked === false, c.left(timing.unlockedMs));
  if (st.secure === false) {
    await h.run(ANDROID_DISMISS);
    if (!(await unlocked())) throw new HubError("phone_locked", TEXT.stillLocked(name));
    return;
  }
  if (!h.codeSaved()) throw new HubError("phone_locked", TEXT.noCode(name));
  if (h.unlockStopped()) throw stoppedError(h);
  if (!promptReady) await h.run(UNLOCK_PROMPT[platform]);
  const now = h.screen();
  if (now && !now.locked) return;
  // Never on a dark screen, nor once the phone stopped reporting.
  if (!now?.screenOn) throw new HubError("phone_offline", TEXT.wontWake(name));
  await h.typeSecret(h.unlockEnter() ?? true);
  if (!(await unlocked())) throw new HubError("phone_locked", TEXT.codeFailed(name));
}

/** The stop after failures holds: phone_locked with what happened and what to do. */
function stoppedError(h: BringUpHost): HubError {
  const { name } = h.phone;
  return new HubError("phone_locked", h.codeSaved() ? TEXT.stoppedTrying(name) : TEXT.stoppedOpening(name));
}

/** The person-facing part of a HubError (its message without the "code: " prefix). */
function detailOf(e: HubError): string {
  const prefix = `${e.code}: `;
  return e.message.startsWith(prefix) ? e.message.slice(prefix.length) : e.message;
}

export async function runBringUp(h: BringUpHost, opts: BringUpOptions, timing: BringUpTiming = { ...BRING_UP_TIMING }): Promise<void> {
  const c = clock(h, timing);
  const { platform, name } = h.phone;

  if (h.online()) {
    if (reportsState(h)) {
      const st = h.screen()!;
      if (!st.screenOn || st.locked) {
        c.step("waking");
        const { promptReady } = await wakeReported(h, c, timing);
        if (h.screen()?.locked) {
          if (!opts.unlock) throw new HubError("phone_locked", TEXT.stillLocked(name));
          await unlockReported(h, c, timing, promptReady);
        }
      }
      c.step("checking");
      await h.check();
      return;
    }
    c.step("waking");
    await h.run(WAKE[platform]);
    c.step("checking");
    await h.check();
    return;
  }

  // Blind: the phone's socket is offline, so nothing says what is on its screen.
  const point = platform === "ios" ? h.sharePoint() : null;
  if (platform === "ios" && !point) throw new HubError("phone_offline", TEXT.shareNotLearned(name));
  // The stop after failures, as it stands when this bring-up starts: it holds back the code and the blind app-opening.
  const held = h.unlockStopped();
  const wantsCode = opts.unlock && h.codeSaved();
  const typeBlind = wantsCode && canTypeBlind(h.unlockEnter()) && !held;
  try {
    c.step("waking");
    await h.run(WAKE[platform]);
    // iPhone: from here on, the app's "shown" (it came to the front and brought its sharing sheet up) means the phone is
    // open. It comes when the app was in front at the lock: after Face ID or the code, iOS brings it back.
    const since = h.now();
    let typed = false;
    if (typeBlind) {
      c.step("unlocking");
      await h.run(UNLOCK_PROMPT[platform]);
      // Face ID opened it while the keypad was awaited and the app said so: no code (nothing to type into).
      if (!(platform === "ios" && (h.online() || h.sharePromptSince(since)))) {
        await h.typeSecret(false);
        typed = true;
        // Nothing more until the unlock is over: keys sent while the keypad fades out can be lost.
        if (platform === "ios") await h.waitFor(() => h.online() || h.sharePromptSince(since), c.left(timing.iosUnlockSettleMs));
      }
    }
    if (platform === "ios") {
      // Nothing but the app-opening brings an offline iPhone online.
      if (held) throw stoppedError(h);
      await shareIphone(h, c, timing, point!, typed || h.sharePromptSince(since), since);
    } else if (!(await h.waitFor(() => h.online(), c.left(timing.androidSocketMs)))) {
      throw held && wantsCode && canTypeBlind(h.unlockEnter()) ? stoppedError(h) : new HubError("phone_offline", TEXT.phoneOffline);
    }
    c.step("checking");
    await h.check();
    if (platform === "ios") await h.run(GO_HOME.ios);
  } catch (e) {
    // The code was left untyped because it needs ENTER: say so, so the person (or the AI) knows to use Unlock.
    if (wantsCode && !typeBlind && !held && e instanceof HubError && e.code !== "paused") {
      throw new HubError(e.code, `${detailOf(e)} ${TEXT.codeNeedsScreen(name)}`);
    }
    throw e;
  }
}

/**
 * iPhone offline: open the Phonepilot app and tap Start Broadcast only once its sheet is up, in at most two rounds. The first
 * app-opening counts as a try of the stop after failures unless this bring-up typed the code (or saw the phone open)
 * before it (`typed`). A "shown" since `since` (the wake) counts in the first round: the app came to the front by itself
 * after the unlock with its sheet up, so it is not opened again (Spotlight over the sheet would not bring a new "shown").
 */
async function shareIphone(h: BringUpHost, c: Clock, timing: BringUpTiming, point: { x: number; y: number }, typed: boolean,
  since: number): Promise<void> {
  const { name } = h.phone;
  let shown = false;
  for (let round = 0; round < 2 && !h.online(); round++) {
    c.step("opening_app");
    const opened = round === 0 ? since : h.now();
    if (!(round === 0 && h.sharePromptSince(since))) {
      if (round === 0 && !typed) h.countTry();
      await h.run(openAppSequence());
    }
    await h.waitFor(() => h.online() || h.sharePromptSince(opened), c.left(timing.sharePromptMs));
    // Online already: it is sharing, and a tap could hit Stop.
    if (h.online()) return;
    shown = h.sharePromptSince(opened);
    if (!shown) continue;
    c.step("starting_share");
    // "shown" comes as the app presses iOS's picker, before the sheet has slid in: give it sheetSettleMs. The phone coming
    // online meanwhile means it is sharing already (no tap). Checked once more right before the tap.
    if (await h.waitFor(() => h.online(), c.left(timing.sheetSettleMs))) return;
    if (h.online()) return;
    // The tap is a pointer command: with AssistiveTouch off iOS ignores it. Hands on leaves the app (the sheet closes):
    // the next round opens it again and taps.
    if (h.handsOn && (await h.handsOn())) {
      shown = false;
      continue;
    }
    await h.send({ op: "tap", x: point.x, y: point.y });
    await h.waitFor(() => h.online(), c.left(timing.shareHelloMs));
  }
  if (!h.online()) throw new HubError("phone_offline", shown ? TEXT.shareDidNotStart(name) : TEXT.sharePromptMissing(name));
}

/**
 * POST …/unlock: the unlock code, typed only where it lands in the code prompt (see the top of this file). Reported
 * state: wake, then nothing more when the phone is not locked. No state but sharing: on the caller's word, ENTER per the
 * stored bit. Offline: only a code that needs no ENTER, blind; otherwise phone_locked (codeNeedsScreen).
 * The caller checked the firmware, the saved code and (without reported state) the attempt limit.
 */
export async function runUnlock(h: BringUpHost, timing: BringUpTiming = { ...BRING_UP_TIMING }): Promise<void> {
  const c = clock(h, timing);
  const { platform, name } = h.phone;
  if (h.unlockStopped()) throw stoppedError(h);
  if (reportsState(h)) {
    const { promptReady } = await wakeReported(h, c, timing);
    await unlockReported(h, c, timing, promptReady);
    return;
  }
  const online = h.online();
  if (!online && !canTypeBlind(h.unlockEnter())) throw new HubError("phone_locked", TEXT.codeNeedsScreen(name));
  await h.run(WAKE[platform]);
  await h.run(UNLOCK_PROMPT[platform]);
  await h.typeSecret(online ? (h.unlockEnter() ?? true) : false);
}

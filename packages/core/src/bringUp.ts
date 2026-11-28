// Unattended phones ("unattended", 2026-11-25): the key sequences the hub sends through the Clicker to make a phone
// usable with nobody there (wake it, bring up the unlock prompt, open PhoneBridge, go home, lock it), as DATA, so they
// can be tuned in one place after trying them on the real phones. Pure: no I/O; the hub (cloud/src/hub/bringUp.ts) runs
// them with runSequence.
//
// First hardware test, iPhone 16 Pro on iOS 27 with fw 0.3.6 in abs_mouse mode (2026-11-26): the iPhone's wake key (on a
// lit phone), openAppSequence, GO_HOME, the share sheet's point and the offline bring-up were tried and are marked
// "measured" below; the bring-up ran 3 times in 11.5-12.7 s. The same night the iPhone's lock screen was measured
// (waking it dark, the keypad, Face ID, the code from the Keyboard, the unlock animation): UNLOCK_PROMPT.ios and
// BRING_UP_TIMING.iosUnlockSettleMs. Still UNVERIFIED: everything on Android. Other "assumption" comments are platform
// knowledge still to check on real phones. 2026-11-29 (iOS 27): running a Shortcut by keys through Safari's shortcuts://
// link, and switching AssistiveTouch with two Shortcuts ("hands", iosRunShortcutSequence / IOS_HANDS).
import { type DeviceCommandInput, type Platform, SYSTEM_KEYS, TYPE_CHUNK_MAX } from "@phonepilot/contracts";

/** One step of a sequence: a device command for the Clicker, or a pause. */
export type SeqStep = { cmd: DeviceCommandInput } | { waitMs: number };
export type Sequence = readonly SeqStep[];

/** The iPhone app's name as Spotlight finds it. */
export const IOS_APP_NAME = "Phonepilot";

/**
 * A key that wakes the screen and does nothing inside an app.
 * Assumption (unverified): any non-media key from an external keyboard wakes an Android phone; any key wakes an iPhone.
 * RIGHT moves focus at most (no text is typed, nothing is opened).
 */
export const WAKE_KEY: DeviceCommandInput = { op: "key", key: "RIGHT", mods: [] };

/** Swipe up from near the bottom: dismisses a lock screen with no PIN, or reveals the PIN pad (Android). */
export const SWIPE_UP: DeviceCommandInput = { op: "swipe", x1: 0.5, y1: 0.85, x2: 0.5, y2: 0.25, durationMs: 250, steps: 20 };

const cmd = (c: DeviceCommandInput): SeqStep => ({ cmd: c });
const wait = (ms: number): SeqStep => ({ waitMs: ms });
const keys = (platform: Platform, action: "home" | "search"): SeqStep[] => (SYSTEM_KEYS[platform][action] ?? []).map(cmd);

/**
 * Wake the screen. iPhone (measured, iOS 27, 2026-11-26): RIGHT on a dark locked iPhone lights its lock screen within
 * ~0.4 s (padlock closed, no Face ID try, no keypad); a lock screen lit by a key goes dark again after ~5-6 s. Android
 * (assumption, unverified): the screen needs ~700 ms to come on before the next key counts.
 */
export const WAKE: Record<Platform, Sequence> = {
  android: [cmd(WAKE_KEY), wait(700)],
  ios: [cmd(WAKE_KEY), wait(700)],
};

/**
 * The platform's go-home key. On every path where the hub cannot see the screen (the phone's socket is offline, or the
 * phone reports no state), it is pressed before anything that types, so no app's text field has focus when the code
 * goes in. Assumptions (unverified on hardware):
 * - iPhone, GUI+H: on an unlocked phone it goes to the home screen (and nothing typed there lands in a text field); on
 *   the lock screen and on the passcode keypad it does nothing (measured, iOS 27).
 * - Android, consumer HOME: on an unlocked phone it goes to the launcher; on the lock screen it does nothing (some skins
 *   bring up the PIN entry).
 */
/**
 * iPhone: after the ESC that asks to leave the lock screen, until the passcode keypad takes digits. Face ID tries first;
 * measured (iOS 27, nobody looking): the keypad is up 2.6-3.0 s after the ESC and stays ~8 s, so 4 s leaves margin both
 * ways.
 */
export const IOS_KEYPAD_WAIT_MS = 4_000;

export const HOME_KEY: Record<Platform, DeviceCommandInput> = {
  ios: SYSTEM_KEYS.ios.home![0]!,
  android: SYSTEM_KEYS.android.home![0]!,
};

/**
 * From a lit lock screen to the code prompt, so type_secret lands in the PIN / passcode field. Used where the hub has no
 * word from the phone that its prompt is up: the blind paths (socket offline), an explicit Unlock on a phone that
 * reports no state (the caller sees the lock screen), and an Android phone whose app did not bring the prompt up
 * itself. Each starts with the go-home key (HOME_KEY), so on an unlocked phone nothing typed afterwards lands in an app.
 * No SPACE anywhere: on a blind path SPACE could press a focused button.
 * - iPhone (measured, iPhone 16 Pro, iOS 27, 2026-11-26): GUI+H does NOT bring the passcode keypad up on the lock screen
 *   (nothing happens). ESC (like SPACE and ENTER) asks to leave the lock screen: Face ID tries at once (padlock and a
 *   face glyph in the Dynamic Island); when it knows the face the phone opens in ~1 s, otherwise "Enter Passcode" with
 *   its keypad is up ~2.6-3.0 s after the ESC and stays lit ~8 s. On the keypad, RIGHT, GUI+H and ESC change nothing
 *   (no Cancel); once it has gone dark, a key brings back the lock screen, not the keypad. Hence: GUI+H (home, on an
 *   unlocked phone), ESC, IOS_KEYPAD_WAIT_MS, then a second ESC, which closes Spotlight when GUI+H left the phone in it
 *   (the first ESC only cleared its query) and does nothing on the keypad or the home screen. Letters typed on the
 *   home screen go nowhere (measured), so on a phone that was in fact unlocked the code is typed into nothing.
 *   Hardware-keyboard digits do go into the keypad (measured: a 6-digit code typed this way opened it).
 * - Android (assumption, unverified): HOME (nothing on the lock screen), then a swipe up from near the bottom reveals the
 *   PIN pad. Risk on an unlocked phone: the swipe on the home screen may open the app drawer, whose search box can take
 *   the typed digits (nothing is opened without ENTER, and blind typing never sends ENTER).
 * When the Android app (caps.wake) answers wake_req with ok + locked, its prompt is up and focused and the hub types
 * without this sequence (cloud/src/hub/bringUp.ts).
 */
export const UNLOCK_PROMPT: Record<Platform, Sequence> = {
  android: [cmd(HOME_KEY.android), wait(600), cmd(SWIPE_UP), wait(600)],
  ios: [cmd(HOME_KEY.ios), wait(600), cmd({ op: "key", key: "ESC", mods: [] }), wait(IOS_KEYPAD_WAIT_MS),
    cmd({ op: "key", key: "ESC", mods: [] }), wait(300)],
};

/**
 * Android with caps.wake, a lock screen with no PIN (secure false): the app's wake asked the system to dismiss the lock
 * screen; the swipe finishes it on skins that still show it (unverified).
 */
export const ANDROID_DISMISS: Sequence = [cmd(SWIPE_UP), wait(600)];

/** Closes Spotlight when it is open (iPhone): the first ESC clears its query, the second closes it. */
export const IOS_CLOSE_SEARCH: Sequence = [cmd({ op: "key", key: "ESC", mods: [] }), wait(300), cmd({ op: "key", key: "ESC", mods: [] }), wait(400)];

/**
 * iPhone: open an app with Spotlight. GUI+H (home, so Spotlight opens over the home screen), ESC twice, GUI+SPACE, type the
 * name, ENTER. The same keys performAction's open_app uses on iOS (SYSTEM_KEYS.ios.search), with a home key first.
 * Measured on an iPhone 16 Pro, iOS 27 (2026-11-26, live frames every ~0.3 s):
 * - GUI+SPACE toggles Spotlight: pressed while Spotlight is already open it CLOSES it, and the name then goes nowhere
 *   (a learn-share failed exactly so). GUI+H does not close Spotlight. ESC clears its query, a second ESC closes it; on
 *   the home screen ESC does nothing. Hence ESC, ESC before GUI+SPACE.
 * - Spotlight is up ~0.3 s after GUI+SPACE reaches the phone (600 ms is enough); it shows the last query selected, which
 *   the typed name replaces. Its top hit is the app ~0.6 s after typing (800 ms is enough); ENTER brings the app to the
 *   front within ~0.5 s (the app's share-prompt report arrives ~0.7 s after ENTER).
 */
export function openAppSequence(name: string = IOS_APP_NAME): Sequence {
  return [...keys("ios", "home"), wait(600), ...IOS_CLOSE_SEARCH, ...keys("ios", "search"), wait(600),
    cmd({ op: "type", text: name, charDelayMs: 25 }), wait(800), cmd({ op: "key", key: "ENTER", mods: [] })];
}

/**
 * Back to the home screen (screen sharing keeps going in the background). iPhone (measured on iOS 27): GUI+H from an app
 * opened through Spotlight lands on Spotlight again (with the query), not on the home screen, and GUI+H does not close
 * Spotlight; ESC, ESC does. GUI+H also closes iOS's screen sharing sheet without stopping the broadcast.
 */
export const GO_HOME: Record<Platform, Sequence> = {
  android: [...keys("android", "home"), wait(500)],
  ios: [...keys("ios", "home"), wait(500), ...IOS_CLOSE_SEARCH],
};

/** The iPhone Shortcuts that switch AssistiveTouch (the Keyboard's pointer) on and off; the owner makes both (docs/setup.md). */
export const IOS_HANDS = { on: "Phonepilot Hands On", off: "Phonepilot Hands Off" } as const;

/** Pauses of iosRunShortcutSequence, in ms (measured on an iPhone 16 Pro, iOS 27, 2026-11-29; see there). */
export const IOS_SHORTCUT_TIMING = {
  /** Safari is in front, its page loaded enough for GUI+L, ~2.5 s after ENTER on Spotlight's top hit. */
  safariOpenMs: 2_500,
  /** After GUI+L, before typing: the address bar has focus with its text selected. */
  addressFocusMs: 500,
  /** After typing the link, before ENTER. */
  beforeEnterMs: 400,
  /** Safari's "Open this page in 'Shortcuts'?" is up ~2 s after ENTER, its Open button the default; sometimes later. */
  confirmMs: 2_000,
  /** The confirm ENTER is pressed CONFIRM_TRIES times this far apart: a dialog that comes up late (seen on the iPhone
   *  2026-11-29: up only after the one ENTER, so the run went home with the dialog open and the Shortcut never ran) still
   *  gets one. A spare ENTER is harmless: on the Shortcuts library (measured) and on Safari's page it does nothing. */
  confirmRetryMs: 1_500,
  /** The shortcut runs (Shortcuts comes to the front) within ~2.5 s of the confirm. */
  runMs: 2_500,
} as const;

/** The shortcuts:// link that runs the shortcut `name` (percent-encoded, so it is plain ASCII the Keyboard can type). */
export const shortcutLink = (name: string): string => `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;

/**
 * iPhone: run the Shortcut `name` with keys only, through Safari's shortcuts:// link, ending on the home screen (~13 s).
 * Measured on an iPhone 16 Pro, iOS 27 (2026-11-29), with "Phonepilot Hands On" / "Phonepilot Hands Off":
 * - Spotlight is NOT safe for shortcuts: it ranks the shortcut run last first (typing "Phonepilot Hands On" ran Hands
 *   Off), and a short query can make a contact the top hit (ENTER would call it). Typing the link into Spotlight only
 *   offers a web search.
 * - Reliable: GUI+H, Spotlight "Safari" + ENTER (openAppSequence: Safari in front ~2.5 s later), GUI+L (address bar),
 *   type the link, ENTER; Safari asks "Open this page in 'Shortcuts'?" with Open as the default (~2 s); ENTER; Shortcuts
 *   comes to the front and runs it (~2.5 s). Then GO_HOME.ios.
 * - Hands: AssistiveTouch decides whether iOS follows the Keyboard's pointer (every tap, long press and swipe); keys
 *   work without it. With it on and the Keyboard away, iOS shows its round floating button, so the hub turns it on only
 *   while Phonepilot works (IOS_HANDS) and off afterwards (cloud/src/hub/DeviceHub.ts). This sequence is keys only, so
 *   it works with AssistiveTouch off.
 * Run only on an iPhone known to be unlocked: on a passcode prompt that takes letters, every ENTER would be a wrong code.
 */
/** How many times the confirm ENTER is pressed (IOS_SHORTCUT_TIMING.confirmRetryMs apart). */
export const CONFIRM_TRIES = 3;

export function iosRunShortcutSequence(name: string): Sequence {
  const t = IOS_SHORTCUT_TIMING;
  const link = shortcutLink(name);
  const typed: SeqStep[] = [];
  for (let i = 0; i < link.length; i += TYPE_CHUNK_MAX) typed.push(cmd({ op: "type", text: link.slice(i, i + TYPE_CHUNK_MAX), charDelayMs: 25 }));
  const enter = cmd({ op: "key", key: "ENTER", mods: [] });
  return [...openAppSequence("Safari"), wait(t.safariOpenMs), cmd({ op: "key", key: "l", mods: ["GUI"] }), wait(t.addressFocusMs),
    ...typed, wait(t.beforeEnterMs), enter, wait(t.confirmMs),
    ...Array.from({ length: CONFIRM_TRIES }, (_, i) => (i === 0 ? [enter] : [wait(t.confirmRetryMs), enter])).flat(),
    wait(t.runMs), ...GO_HOME.ios];
}

/**
 * Lock the phone. Android: the power button (consumer POWER, fw ≥ UNLOCK_FW; assumption, unverified). iPhone (measured,
 * iOS 27): consumer POWER does nothing; CTRL+GUI+Q (the keyboard's Lock Screen shortcut) locks it at once, and the
 * broadcast ends with the lock (the phone goes offline). A key afterwards lights the lock screen; unlocking needs the code.
 */
export const LOCK: Record<Platform, Sequence> = {
  android: [cmd({ op: "consumer", usage: "POWER" })],
  ios: [cmd({ op: "key", key: "q", mods: ["CTRL", "GUI"] })],
};

/**
 * iPhone, learn-share: close iOS's broadcast sheet without stopping the broadcast, when the go-home key (which closes it:
 * measured on iOS 27) left it up. Measured on an iPhone 16 Pro, iOS 27 (2026-11-26): the sheet is a card in the middle
 * of the screen (y 0.39-0.62) over a dimmed backdrop; a tap on the backdrop below it (0.5, 0.85) closes it and sharing
 * goes on. A tap near the top (0.5, 0.06, the status bar) does NOT close it. SHEET_SWIPE_DOWN if it is still there.
 * Only sent while the sheet is seen on screen: on the home screen the same point may be an app icon.
 */
export const SHEET_OUTSIDE_TAP: DeviceCommandInput = { op: "tap", x: 0.5, y: 0.85, holdMs: 60 };
export const SHEET_SWIPE_DOWN: DeviceCommandInput = { op: "swipe", x1: 0.5, y1: 0.45, x2: 0.5, y2: 0.95, durationMs: 300, steps: 20 };

/** Text on screen the learn-share steps look for (case-insensitive, contained in an OCR box). */
export const SHARE_TEXT = {
  /** PhoneBridge's own button while sharing is on (the iPhone lane adds it with exactly this title). */
  stopSharing: "Stop sharing",
  /**
   * iOS's sheet while a broadcast runs: its title, and its button (Start … sits in the same place when no broadcast
   * runs). iOS 27 says "Screen Sharing" / "Stop Sharing" / "Start Sharing" (measured); older iOS "Screen Broadcast" /
   * "Stop Broadcast". "Stop Sharing" contains PhoneBridge's own "Stop sharing", so the sheet's button only counts below
   * the sheet's title (sheetStop in cloud/src/hub/DeviceHub.ts).
   */
  sheetTitle: ["Screen Sharing", "Screen Broadcast"],
  sheetStop: ["Stop Sharing", "Stop Broadcast"],
} as const;

/**
 * Where iOS 27 puts Start Sharing on an iPhone 16 Pro (centre of the button, 0..1 of the screen; measured 2026-11-26 from
 * the shared picture and a tap that started sharing). For reference and tests: each phone's own point is learned
 * (learn-share) and stored, since the card's place depends on the screen and the iOS version.
 */
export const IOS27_START_SHARING = { x: 0.5, y: 0.587 } as const;

/** Timings of a bring-up, in ms (the hub's tests scale them down). */
export const BRING_UP_TIMING = {
  /** The whole bring-up. */
  deadlineMs: 60_000,
  /**
   * Android: wait for the app's wake answer. The app answers within 0.5-1.5 s typically and ~3.5 s at worst (it gives
   * up after 3 s when it could not wake), so this leaves room for that.
   */
  wakeReplyMs: 5_000,
  /** Android: after the wake key (the app said no, or did not answer), wait for the phone to report its screen on. */
  screenOnMs: 2_000,
  /** Android with state: wait for locked → false after typing the code. */
  unlockedMs: 6_000,
  /**
   * iPhone, after typing the unlock code: nothing is sent until the unlock is over (keys sent while the keypad fades out
   * can be lost). Measured (iOS 27): the keypad fades and the app or home screen behind it is fully there ~1 s after the
   * last digit. When the app was in front at the lock, it comes back and brings its sharing sheet up by itself ("shown"
   * ~1.5 s after the code); the wait ends early on that, or on the phone coming online.
   */
  iosUnlockSettleMs: 2_000,
  /** iPhone: wait for the app's POST /app/share-prompt {state:"shown"} after opening it. */
  sharePromptMs: 8_000,
  /**
   * iPhone: after share-prompt "shown", before tapping Start Sharing. The app posts "shown" as it presses iOS's
   * broadcast picker, before the sheet has finished sliding in. Measured (iOS 27): 1.2 s was enough in 3 of 3 bring-ups.
   */
  sheetSettleMs: 1_200,
  /**
   * iPhone: wait for the phone's hello after tapping Start Sharing (iOS counts down 3 s). Measured (iOS 27): the hello
   * came ~4 s after the tap.
   */
  shareHelloMs: 12_000,
  /** Android: wait for the phone's socket after unlocking (its accessibility service starts after a restart). */
  androidSocketMs: 20_000,
  /** The automatic bring-up (a task needs the screen) runs at most once per phone in this time. */
  autoCooldownMs: 60_000,
  /** After the Stop sharing tap, before reading iOS's sheet. */
  sheetOpenMs: 1_000,
  /** After opening PhoneBridge with Spotlight, before reading its screen (learn-share). */
  appOpenMs: 1_500,
} as const;

/**
 * The stop after failures: after this many unlock tries in a row on one phone with no evidence that it opened, the hub
 * types no more unlock code and opens no app blind on that phone, whoever asks, until the code is saved again (or
 * forgotten), or the phone shows it is open (it reports locked:false, or its socket comes online after being offline).
 *
 * Why a stop and not only a rate: a phone counts CONSECUTIVE wrong codes and answers them with growing lock-outs; after
 * ten an iPhone disables itself, and one set to erase its data does so. UNLOCK_MAX_ATTEMPTS (3 per 15 minutes) is a
 * rate: with a saved code that is wrong (the owner changed it on the phone and forgot to save the new one), the hub's
 * automatic bring-up would reach ten wrong codes in under an hour on a phone nobody is watching.
 *
 * What counts as a try: every type_secret sent; and, on an offline iPhone, the blind "open the app" (Spotlight, the name,
 * ENTER: on a phone that is in fact at a passcode prompt that takes letters, that is a wrong code), counted only when no
 * code was typed before it in the same bring-up, so one bring-up is one try. Worst case before the stop: two bring-ups,
 * each a typed code plus two app-opening rounds = 6 wrong entries, under the phones' long lock-outs and well under ten.
 * Two (not one) so that one try that failed for a passing reason (the prompt wasn't up yet) is retried once.
 */
export const UNLOCK_STOP_AFTER = 2;

/**
 * Keep-awake: wake_req with wake:false and keepAwakeS at most once per everyMs per phone, while someone uses it (it only
 * moves the deadline; never sent to a phone that reports itself locked or dark, nor after the owner locked it).
 */
export const KEEP_AWAKE = { keepAwakeS: 120, everyMs: 45_000 } as const;

/**
 * Whether the unlock code may be typed where the hub cannot see the screen (the phone's socket is offline): only a code
 * that needs no ENTER (the stored bit says a 4- or 6-digit code: unlockEnter false), and then always with enter:false,
 * after UNLOCK_PROMPT (which starts with the go-home key). If the phone turns out to be unlocked already, the digits land
 * on the home screen (or, on Android, maybe the app drawer's search box) and nothing is opened or sent. A code that needs
 * ENTER is never typed blind: an ENTER on the wrong screen could open or send something. null / undefined = not known.
 */
export function canTypeBlind(unlockEnter: boolean | null | undefined): boolean {
  return unlockEnter === false;
}

/**
 * Whether ENTER must follow the unlock code. Phones accept an all-digit code of length 4 or 6 as soon as the last digit
 * is in (assumption, unverified on every skin), and an ENTER after that would land on the home screen; any other code
 * (longer PIN, letters) needs ENTER.
 */
export function needsEnter(passcode: string): boolean {
  return !/^(\d{4}|\d{6})$/.test(passcode);
}

/** Runs a sequence: each command through `send` (in order, each after the previous one's ack), each pause through `sleep`. */
export async function runSequence(seq: Sequence, send: (cmd: DeviceCommandInput) => Promise<void>, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (const step of seq) {
    if ("cmd" in step) await send(step.cmd);
    else if (step.waitMs > 0) await sleep(step.waitMs);
  }
}

/** The commands of a sequence, without the pauses (for tests and logs). */
export const commandsOf = (seq: Sequence): DeviceCommandInput[] => seq.flatMap((s) => ("cmd" in s ? [s.cmd] : []));

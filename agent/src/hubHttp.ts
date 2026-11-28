// HubClient over the Worker's /internal/rigs/:rigId/* routes. Errors keep the "<code>: <detail>" form (InternalApi).
// Every answer may carry USER_ACTIONS_HEADER (what the person did on the phone by hand since the last request): it is
// parsed on every response, error answers included, and handed to onUserActions.
import {
  type CommandInput, DeviceAck, type Frame, type FrameOptions, type HubClient, HubError, hubErrorCode, InternalFrameResponse, LaunchAppResponse,
  RigStatus, SaveScreenshotResponse, type TreeOptions, TreeSnapshot, USER_ACTIONS_HEADER, type WaitTextInput, type WaitTextResult,
} from "@phonepilot/contracts";
import { BRING_UP_TIMING } from "@phonepilot/core";
import { z } from "zod";
import { HTTP_TIMEOUT_MS, type InternalApi } from "./internalApi.js";
import { type OwnerAction, parseUserActionsHeader } from "./userActions.js";

/**
 * The hub as the agent uses it: the contract's HubClient plus the bring-up routes (POST /internal/rigs/:rigId/wake and
 * /unlock). Both answer with RigStatus or throw "<code>: <detail>" (phone_locked, phone_offline, bridge_offline,
 * needs_clicker, …). Optional so test hubs and older hubs without them still fit.
 */
export interface AgentHub extends HubClient {
  wake?(opts?: { runId?: string }): Promise<RigStatus>;
  unlock?(opts?: { runId?: string }): Promise<RigStatus>;
}

/** A bring-up (screen on, unlock, screen sharing started) can take up to a minute on the hub; the HTTP call allows more. */
export const WAKE_HTTP_TIMEOUT_MS = 80_000;
/** Typing the unlock code: wake the screen, bring up the prompt, type. */
export const UNLOCK_HTTP_TIMEOUT_MS = 45_000;

/**
 * A task's request (it carries a runId) to the frame, tree, wait, screenshot, launch or commands route may first wake and
 * unlock the phone on the hub (a bring-up, at most BRING_UP_TIMING.deadlineMs, 60 s): those calls allow this much on top
 * of their usual time. 65 s.
 */
export const AUTO_WAKE_HTTP_MS = BRING_UP_TIMING.deadlineMs + 5_000;
/** The HTTP timeout of a request that may wake the phone first: the usual 30 s plus the wake's 65 s, 95 s. */
export const TASK_HTTP_TIMEOUT_MS = HTTP_TIMEOUT_MS + AUTO_WAKE_HTTP_MS;

/** WaitRequest defaults (contracts/src/phone.ts), used to size the HTTP timeout of a phone-side wait. */
const WAIT_DEFAULT_TIMEOUT_MS = 10_000;
const WAIT_DEFAULT_MAX_SETTLE_MS = 1500;

const WaitTextResultBody = z.object({ hit: z.boolean(), tree: TreeSnapshot });

/**
 * A phone-side wait may legitimately take timeoutMs + maxSettleMs; the HTTP call allows that plus the usual timeout of a
 * request that may wake the phone first (TASK_HTTP_TIMEOUT_MS). At most 60 + 5 + 95 = 160 s.
 */
export function waitHttpTimeoutMs(req: Pick<WaitTextInput, "timeoutMs" | "maxSettleMs">): number {
  return (req.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS) + (req.maxSettleMs ?? WAIT_DEFAULT_MAX_SETTLE_MS) + TASK_HTTP_TIMEOUT_MS;
}

export interface HttpHubOptions {
  /** The person's own actions on the phone, from USER_ACTIONS_HEADER (never called with an empty list). */
  onUserActions?: (actions: OwnerAction[]) => void;
}

export class HttpHubClient implements AgentHub {
  private readonly base: string;

  constructor(private readonly api: InternalApi, rigId: string, private readonly runId?: string, private readonly opts: HttpHubOptions = {}) {
    this.base = `/internal/rigs/${encodeURIComponent(rigId)}`;
  }

  /** One rig route: the call, with the answer's user-actions header read on the way. */
  private call(method: "GET" | "POST", path: string, body?: unknown, timeoutMs?: number): Promise<unknown> {
    return this.api.call(method, `${this.base}${path}`, body, timeoutMs, undefined, (h) => {
      const actions = parseUserActionsHeader(h.get(USER_ACTIONS_HEADER));
      if (actions.length) this.opts.onUserActions?.(actions);
    });
  }

  private withRun<T extends object>(x: T): T & { runId?: string } {
    return this.runId !== undefined && !("runId" in x && x.runId !== undefined) ? { ...x, runId: this.runId } : x;
  }

  async sendCommand(input: z.input<typeof CommandInput>): Promise<DeviceAck> {
    return DeviceAck.parse(await this.call("POST", "/commands", this.withRun(input), TASK_HTTP_TIMEOUT_MS));
  }

  async getFrame(opts: Partial<FrameOptions> & { runId?: string }): Promise<Frame> {
    const { frame, jpegB64 } = InternalFrameResponse.parse(await this.call("POST", "/frame", this.withRun(opts), TASK_HTTP_TIMEOUT_MS));
    return { ...frame, jpeg: new Uint8Array(Buffer.from(jpegB64, "base64")) };
  }

  /** Throws "unsupported_on_platform: …" when the phone has no accessibility event source. */
  async getTree(opts: Partial<TreeOptions> & { runId?: string } = {}): Promise<TreeSnapshot> {
    return TreeSnapshot.parse(await this.call("POST", "/tree", this.withRun(opts), TASK_HTTP_TIMEOUT_MS));
  }

  async waitText(req: WaitTextInput): Promise<WaitTextResult> {
    return WaitTextResultBody.parse(await this.call("POST", "/wait", this.withRun(req), waitHttpTimeoutMs(req)));
  }

  async saveScreenshot(opts: { runId?: string } = {}): Promise<{ name: string }> {
    return SaveScreenshotResponse.parse(await this.call("POST", "/screenshot", this.withRun(opts), TASK_HTTP_TIMEOUT_MS));
  }

  /**
   * Opens an app on the phone (caps.launch). A Worker that predates the route answers "not_found: POST /internal/…":
   * that is reported as unsupported_on_platform, so callers fall back to the UI flow instead of "no such app".
   */
  async launchApp(input: { name: string; runId?: string }): Promise<{ pkg: string; label: string }> {
    try {
      return LaunchAppResponse.parse(await this.call("POST", "/launch", this.withRun(input), TASK_HTTP_TIMEOUT_MS));
    } catch (e) {
      if (hubErrorCode(e) === "not_found" && e instanceof Error && /^not_found: POST \/internal\//.test(e.message)) {
        throw new HubError("unsupported_on_platform", "the Worker has no launch route yet");
      }
      throw e;
    }
  }

  async setClipboard(text: string): Promise<void> {
    await this.call("POST", "/clipboard", { text });
  }

  async status(): Promise<RigStatus> {
    return RigStatus.parse(await this.call("GET", "/status"));
  }

  /** Bring-up: screen on, unlocked where the phone reports its state, screen sharing started. Up to about a minute. */
  async wake(opts: { runId?: string } = {}): Promise<RigStatus> {
    return RigStatus.parse(await this.call("POST", "/wake", this.withRun(opts), WAKE_HTTP_TIMEOUT_MS));
  }

  /** Types the phone's unlock code now (a lock screen is on view). phone_locked when no code is saved or it failed. */
  async unlock(opts: { runId?: string } = {}): Promise<RigStatus> {
    return RigStatus.parse(await this.call("POST", "/unlock", this.withRun(opts), UNLOCK_HTTP_TIMEOUT_MS));
  }
}

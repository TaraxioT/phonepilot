// HubClient over the Worker's /internal/rigs/:rigId/* routes. Errors keep the "<code>: <detail>" form (InternalApi).
import {
  type CommandInput, DeviceAck, type Frame, type FrameOptions, type HubClient, HubError, hubErrorCode, InternalFrameResponse, LaunchAppResponse,
  RigStatus, SaveScreenshotResponse, type TreeOptions, TreeSnapshot, type WaitTextInput, type WaitTextResult,
} from "@esp-auto/contracts";
import { z } from "zod";
import { HTTP_TIMEOUT_MS, type InternalApi } from "./internalApi.js";

/** WaitRequest defaults (contracts/src/phone.ts), used to size the HTTP timeout of a phone-side wait. */
const WAIT_DEFAULT_TIMEOUT_MS = 10_000;
const WAIT_DEFAULT_MAX_SETTLE_MS = 1500;

const WaitTextResultBody = z.object({ hit: z.boolean(), tree: TreeSnapshot });

/** A phone-side wait may legitimately take timeoutMs + maxSettleMs; the HTTP call allows that plus the usual timeout. */
export function waitHttpTimeoutMs(req: Pick<WaitTextInput, "timeoutMs" | "maxSettleMs">): number {
  return (req.timeoutMs ?? WAIT_DEFAULT_TIMEOUT_MS) + (req.maxSettleMs ?? WAIT_DEFAULT_MAX_SETTLE_MS) + HTTP_TIMEOUT_MS;
}

export class HttpHubClient implements HubClient {
  private readonly base: string;

  constructor(private readonly api: InternalApi, rigId: string, private readonly runId?: string) {
    this.base = `/internal/rigs/${encodeURIComponent(rigId)}`;
  }

  private withRun<T extends object>(x: T): T & { runId?: string } {
    return this.runId !== undefined && !("runId" in x && x.runId !== undefined) ? { ...x, runId: this.runId } : x;
  }

  async sendCommand(input: z.input<typeof CommandInput>): Promise<DeviceAck> {
    return DeviceAck.parse(await this.api.call("POST", `${this.base}/commands`, this.withRun(input)));
  }

  async getFrame(opts: Partial<FrameOptions> & { runId?: string }): Promise<Frame> {
    const { frame, jpegB64 } = InternalFrameResponse.parse(await this.api.call("POST", `${this.base}/frame`, this.withRun(opts)));
    return { ...frame, jpeg: new Uint8Array(Buffer.from(jpegB64, "base64")) };
  }

  /** Throws "unsupported_on_platform: …" when the phone has no accessibility event source. */
  async getTree(opts: Partial<TreeOptions> & { runId?: string } = {}): Promise<TreeSnapshot> {
    return TreeSnapshot.parse(await this.api.call("POST", `${this.base}/tree`, this.withRun(opts)));
  }

  async waitText(req: WaitTextInput): Promise<WaitTextResult> {
    return WaitTextResultBody.parse(await this.api.call("POST", `${this.base}/wait`, this.withRun(req), waitHttpTimeoutMs(req)));
  }

  async saveScreenshot(opts: { runId?: string } = {}): Promise<{ name: string }> {
    return SaveScreenshotResponse.parse(await this.api.call("POST", `${this.base}/screenshot`, this.withRun(opts)));
  }

  /**
   * Opens an app on the phone (caps.launch). A Worker that predates the route answers "not_found: POST /internal/…":
   * that is reported as unsupported_on_platform, so callers fall back to the UI flow instead of "no such app".
   */
  async launchApp(input: { name: string; runId?: string }): Promise<{ pkg: string; label: string }> {
    try {
      return LaunchAppResponse.parse(await this.api.call("POST", `${this.base}/launch`, this.withRun(input)));
    } catch (e) {
      if (hubErrorCode(e) === "not_found" && e instanceof Error && /^not_found: POST \/internal\//.test(e.message)) {
        throw new HubError("unsupported_on_platform", "the Worker has no launch route yet");
      }
      throw e;
    }
  }

  async setClipboard(text: string): Promise<void> {
    await this.api.call("POST", `${this.base}/clipboard`, { text });
  }

  async status(): Promise<RigStatus> {
    return RigStatus.parse(await this.api.call("GET", `${this.base}/status`));
  }
}

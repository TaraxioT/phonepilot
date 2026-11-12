// HubClient over the Worker's /internal/rigs/:rigId/* routes. Errors keep the "<code>: <detail>" form (InternalApi).
import { type CommandInput, DeviceAck, type Frame, type FrameOptions, type HubClient, InternalFrameResponse, RigStatus } from "@esp-auto/contracts";
import type { z } from "zod";
import type { InternalApi } from "./internalApi.js";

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

  async setClipboard(text: string): Promise<void> {
    await this.api.call("POST", `${this.base}/clipboard`, { text });
  }

  async status(): Promise<RigStatus> {
    return RigStatus.parse(await this.api.call("GET", `${this.base}/status`));
  }
}

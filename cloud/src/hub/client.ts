// Lane C. How the rest of the Worker (lanes R and A) reaches a rig's DeviceHub.
import type { CommandInput, DeviceAck, Frame, FrameOptions, HubClient } from "@esp-auto/contracts";
import type { Env } from "../env.js";
import type { DeviceHub } from "./DeviceHub.js";

export function hubFor(env: Env, rigId: string): DurableObjectStub<DeviceHub> {
  return env.DEVICE_HUB.getByName(rigId);
}

/** HubClient over DO RPC. Errors arrive as "<code>: <detail>"; read them with hubErrorCode(e). */
export class DoHubClient implements HubClient {
  constructor(private readonly hub: DurableObjectStub<DeviceHub>, private readonly runId?: string) {}

  static forRig(env: Env, rigId: string, runId?: string): DoHubClient {
    return new DoHubClient(hubFor(env, rigId), runId);
  }

  async sendCommand(input: CommandInput | { cmd: unknown; runId?: string }): Promise<DeviceAck> {
    return this.hub.sendCommand({ runId: this.runId, ...input });
  }

  async getFrame(opts: Partial<FrameOptions> & { runId?: string } = {}): Promise<Frame> {
    return (await this.hub.getFrame({ runId: this.runId, ...opts })) as Frame;
  }

  async setClipboard(text: string): Promise<void> {
    await this.hub.setClipboard(text);
  }
}

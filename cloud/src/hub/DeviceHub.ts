// Lane C. One per rig: holds the bridge, phone and UI WebSockets; serializes commands.
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env.js";
import { notImplemented } from "../env.js";

export class DeviceHub extends DurableObject<Env> {
  override async fetch(_req: Request): Promise<Response> {
    return notImplemented("DeviceHub.fetch");
  }
}

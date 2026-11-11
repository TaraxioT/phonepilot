// Lane C. WS /ws/bridge?rig=ID and /ws/phone?rig=ID → DeviceHub.
import { type Handler, notImplemented } from "../env.js";

export const handleWs: Handler = async (req) => notImplemented(`ws ${new URL(req.url).pathname}`);

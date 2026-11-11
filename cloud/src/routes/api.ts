// Lane C. Public /api/* (Cloudflare Access) except /api/recipes*.
import { type Handler, notImplemented } from "../env.js";

export const handleApi: Handler = async (req) => notImplemented(`${req.method} ${new URL(req.url).pathname}`);

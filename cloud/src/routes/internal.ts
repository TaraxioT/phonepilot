// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { type Handler, notImplemented } from "../env.js";

export const handleInternal: Handler = async (req) => notImplemented(`${req.method} ${new URL(req.url).pathname}`);

// Lane R. /api/recipes*, /hooks/*, /internal/recipes.
import { type Handler, notImplemented } from "../env.js";

export const handleRecipes: Handler = async (req) => notImplemented(`${req.method} ${new URL(req.url).pathname}`);

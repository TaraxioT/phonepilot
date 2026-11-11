// Lane C. /internal/* (INTERNAL_TOKEN) except /internal/recipes.
import { HubError } from "@esp-auto/contracts";
import { requireInternal } from "../auth.js";
import type { Handler } from "../env.js";

export const handleInternal: Handler = async (req, env) => {
  await requireInternal(req, env);
  const { pathname } = new URL(req.url);
  throw new HubError("not_implemented", `${req.method} ${pathname}`);
};

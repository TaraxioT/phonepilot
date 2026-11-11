// Types the test-only `env` and `exports` from "cloudflare:workers".
import type { Env } from "../src/env.js";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("../src/index.js");
    }
  }
}

declare module "cloudflare:workers" {
  interface ProvidedEnv extends Env {}
}

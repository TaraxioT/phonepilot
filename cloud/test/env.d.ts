// Types the test-only `env` and `exports` from "cloudflare:workers".
import type { Env as EspEnv } from "../src/env.js";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("../src/index.js");
    }
    interface Env extends EspEnv {}
  }
}

declare module "cloudflare:workers" {
  interface ProvidedEnv extends EspEnv {}
}

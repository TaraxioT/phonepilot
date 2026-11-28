// The runner's build id, sent in `hello` and as the Agent SDK client app.
import pkg from "../package.json" with { type: "json" };

export const RUNNER_VERSION = `phonepilot-runner/${pkg.version}`;

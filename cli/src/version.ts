// The CLI's version: injected by scripts/build.mjs into the npm bundle, "dev" when run from a checkout.
declare const __VERSION__: string;
export const VERSION = typeof __VERSION__ === "string" ? __VERSION__ : "dev";

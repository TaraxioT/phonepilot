#!/usr/bin/env node
// web/dist is git-ignored build output, but wrangler.jsonc serves it as the Worker's assets, so `wrangler dev` and the
// vitest pool fail without it. Writes a minimal placeholder ../web/dist/index.html only when there is none; a real
// `pnpm --filter @phonepilot/web build` is never touched. `pnpm deploy` always builds the website first.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");
const index = join(dist, "index.html");
if (!existsSync(index)) {
  mkdirSync(dist, { recursive: true });
  writeFileSync(index, `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Phonepilot</title>
  </head>
  <body>
    <p>Phonepilot: the website isn't built yet. Run <code>pnpm --filter @phonepilot/web build</code>.</p>
  </body>
</html>
`);
  console.log(`ensure-web-dist: wrote a placeholder ${index}`);
}

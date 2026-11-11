#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const src = fileURLToPath(new URL("../src/fakeBridge.ts", import.meta.url));
process.exit(spawnSync(process.execPath, ["--import", "tsx", src, ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1);

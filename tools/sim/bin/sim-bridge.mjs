#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
// Resolve tsx from this package so the CLI works from any working directory.
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const src = fileURLToPath(new URL("../src/fakeBridge.ts", import.meta.url));
process.exit(spawnSync(process.execPath, ["--import", tsx, src, ...process.argv.slice(2)], { stdio: "inherit" }).status ?? 1);

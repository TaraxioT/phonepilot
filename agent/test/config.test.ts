import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { DEFAULT_HUB_BASE_URL, loadConfig, parseEnvFile } from "../src/config.js";
import { KeepAwake } from "../src/keepAwake.js";

const HOME = "/Users/me";
const ENV_FILE = `${HOME}/.config/esp-auto/runner.env`;
const TOKEN_FILE = `${HOME}/.config/esp-auto/internal-token`;

const files = (map: Record<string, string>) => (p: string) => map[p];
const load = (env: NodeJS.ProcessEnv, fs: Record<string, string> = {}) =>
  loadConfig({ env, home: HOME, readFile: files(fs), defaultWorkspace: "/repo/agent/workspace" });

describe("parseEnvFile", () => {
  it("reads KEY=VALUE lines and skips comments, blanks and junk", () => {
    expect(parseEnvFile([
      "# runner settings",
      "",
      "HUB_BASE_URL=https://hub.example.dev",
      "  export AGENT_MODEL = claude-opus-5-5  ",
      "REQUIRE_APPROVALS=1 # inline comment",
      'QUOTED="a # b"',
      "SINGLE='x y'",
      "EMPTY=",
      "not a line",
      "#INTERNAL_TOKEN=commented-out",
    ].join("\n"))).toEqual({
      HUB_BASE_URL: "https://hub.example.dev", AGENT_MODEL: "claude-opus-5-5", REQUIRE_APPROVALS: "1", QUOTED: "a # b", SINGLE: "x y", EMPTY: "",
    });
  });
});

describe("loadConfig", () => {
  it("defaults HUB_BASE_URL to the deployed Worker and reads the token file (trimmed)", () => {
    const r = load({}, { [TOKEN_FILE]: "tok_from_file\n" });
    expect(r).toMatchObject({ ok: true, config: { hubBaseUrl: DEFAULT_HUB_BASE_URL, internalToken: "tok_from_file", tokenSource: TOKEN_FILE,
      workspace: "/repo/agent/workspace", apiKeyIgnored: false } });
    expect(r.ok && r.config.envFile).toBeUndefined();
  });

  it("the env file supplies values; the real environment wins over it", () => {
    const r = load({ HUB_BASE_URL: "https://env.example.dev/", AGENT_MODEL: "from-env" },
      { [ENV_FILE]: "HUB_BASE_URL=https://file.example.dev\nAGENT_MODEL=from-file\nREQUIRE_APPROVALS=1\nINTERNAL_TOKEN=tok_file\n" });
    expect(r).toMatchObject({ ok: true, config: { hubBaseUrl: "https://env.example.dev", internalToken: "tok_file", envFile: ENV_FILE } });
    if (!r.ok) throw new Error(r.error);
    expect(r.config.env.AGENT_MODEL).toBe("from-env");
    expect(r.config.env.REQUIRE_APPROVALS).toBe("1");
    expect(r.config.tokenSource).toBe(`INTERNAL_TOKEN (${ENV_FILE})`);
  });

  it("INTERNAL_TOKEN in the environment beats the env file and the token file", () => {
    const r = load({ INTERNAL_TOKEN: "tok_env" }, { [ENV_FILE]: "INTERNAL_TOKEN=tok_file", [TOKEN_FILE]: "tok_tf" });
    expect(r).toMatchObject({ ok: true, config: { internalToken: "tok_env", tokenSource: "INTERNAL_TOKEN (environment)" } });
  });

  it("INTERNAL_TOKEN_FILE points elsewhere (~ expands)", () => {
    const r = load({}, { [ENV_FILE]: "INTERNAL_TOKEN_FILE=~/secrets/hub-token", [`${HOME}/secrets/hub-token`]: "  tok_other \n" });
    expect(r).toMatchObject({ ok: true, config: { internalToken: "tok_other", tokenSource: `${HOME}/secrets/hub-token` } });
  });

  it("a missing or empty token is a clear error that never contains a token", () => {
    const missing = load({});
    expect(missing).toMatchObject({ ok: false });
    expect(!missing.ok && missing.error).toContain("INTERNAL_TOKEN is not set");
    expect(!missing.ok && missing.error).toContain("(missing)");
    const empty = load({}, { [TOKEN_FILE]: "  \n" });
    expect(!empty.ok && empty.error).toContain("(empty)");
  });

  it("rejects a HUB_BASE_URL that is not http(s)", () => {
    expect(load({ HUB_BASE_URL: "hub.example.dev", INTERNAL_TOKEN: "t" })).toMatchObject({ ok: false });
  });

  it("AGENT_WORKSPACE overrides the default workspace", () => {
    expect(load({ AGENT_WORKSPACE: "~/ws", INTERNAL_TOKEN: "t" })).toMatchObject({ ok: true, config: { workspace: `${HOME}/ws` } });
  });

  it("flags ANTHROPIC_API_KEY (env or file) as ignored", () => {
    expect(load({ ANTHROPIC_API_KEY: "sk-1", INTERNAL_TOKEN: "t" })).toMatchObject({ ok: true, config: { apiKeyIgnored: true } });
    expect(load({ INTERNAL_TOKEN: "t" }, { [ENV_FILE]: "ANTHROPIC_API_KEY=sk-1" })).toMatchObject({ ok: true, config: { apiKeyIgnored: true } });
  });
});

describe("KeepAwake", () => {
  const fakeSpawn = () => {
    const calls: { cmd: string; args: string[]; child: EventEmitter & { killed: boolean; kill(): boolean } }[] = [];
    const spawn = (cmd: string, args: string[]) => {
      const child = Object.assign(new EventEmitter(), { killed: false, kill() { child.killed = true; return true; } });
      calls.push({ cmd, args, child });
      return child as never;
    };
    return { calls, spawn };
  };

  it("runs caffeinate -i -w <pid> on macOS while runs are active, once, and kills it when none are", () => {
    const { calls, spawn } = fakeSpawn();
    const k = new KeepAwake({ platform: "darwin", pid: 4242, spawn });
    k.update(1);
    k.update(2);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ cmd: "caffeinate", args: ["-i", "-w", "4242"] });
    expect(k.active).toBe(true);
    k.update(0);
    expect(calls[0]!.child.killed).toBe(true);
    expect(k.active).toBe(false);
  });

  it("does nothing off macOS, and stops trying when caffeinate is missing", () => {
    const linux = fakeSpawn();
    new KeepAwake({ platform: "linux", spawn: linux.spawn }).update(1);
    expect(linux.calls).toHaveLength(0);

    const mac = fakeSpawn();
    const k = new KeepAwake({ platform: "darwin", spawn: mac.spawn });
    k.update(1);
    mac.calls[0]!.child.emit("error", Object.assign(new Error("spawn caffeinate ENOENT"), { code: "ENOENT" }));
    expect(k.active).toBe(false);
    k.update(0);
    k.update(1);
    expect(mac.calls).toHaveLength(1);
  });
});

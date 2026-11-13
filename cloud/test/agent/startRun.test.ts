import type { StartAgentRun } from "@esp-auto/contracts";
import { hubErrorCode } from "@esp-auto/contracts";
import { describe, expect, it, vi } from "vitest";
import { agentEnvVars } from "../../src/agent/AgentContainer.js";
import { startAgentRun } from "../../src/agent/startRun.js";
import type { Env } from "../../src/env.js";

const input: StartAgentRun = { runId: "run_01", rigId: "rig_42", kind: "agent", prompt: "Open Settings", platform: "ios" };

function fakeEnv(respond: (req: Request) => Response) {
  const requests: Request[] = [];
  const tracked: unknown[] = [];
  const getByName = vi.fn((_name: string) => ({
    fetch: async (req: Request) => {
      requests.push(req);
      return respond(req);
    },
    trackRun: async (run: unknown) => void tracked.push(run),
  }));
  const env = { AGENT: { getByName } } as unknown as Env;
  return { env, getByName, requests, tracked };
}

describe("startAgentRun", () => {
  it("posts to the container for the rig's DO name", async () => {
    const { env, getByName, requests, tracked } = fakeEnv(() => Response.json({ runId: "run_01" }, { status: 202 }));
    await startAgentRun(env, input);
    expect(tracked).toEqual([{ runId: "run_01", rigId: "rig_42" }]); // the DO watchdog takes over
    expect(getByName).toHaveBeenCalledWith("rig_42");
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.method).toBe("POST");
    expect(new URL(req.url).pathname).toBe("/runs");
    expect(await req.json()).toEqual(input);
  });

  it("a busy container rejects with busy", async () => {
    const { env } = fakeEnv(() => Response.json({ error: "busy", detail: "run run_00 is active" }, { status: 409 }));
    const err = await startAgentRun(env, input).catch((e: unknown) => e);
    expect(hubErrorCode(err)).toBe("busy");
  });

  it("any other failure rejects with internal", async () => {
    const { env } = fakeEnv(() => new Response("container exploded", { status: 500 }));
    const err = await startAgentRun(env, input).catch((e: unknown) => e);
    expect(hubErrorCode(err)).toBe("internal");
    expect((err as Error).message).toContain("500");
  });
});

describe("AgentContainer", () => {
  it("passes exactly the three container env vars", () => {
    const env = { ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", ACCESS_AUD: "nope" } as unknown as Env;
    expect(agentEnvVars(env)).toEqual({ ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test" });
  });

  it("adds REQUIRE_APPROVALS only when it is set", () => {
    const env = { ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", REQUIRE_APPROVALS: "1" } as unknown as Env;
    expect(agentEnvVars(env)).toEqual({ ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", REQUIRE_APPROVALS: "1" });
  });

  it("adds AGENT_MODEL only when it is set", () => {
    const env = { ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", AGENT_MODEL: "claude-opus-5-5" } as unknown as Env;
    expect(agentEnvVars(env)).toEqual({ ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", AGENT_MODEL: "claude-opus-5-5" });
  });

  it("adds ANTHROPIC_WORKSPACE_ID when the secret is set", () => {
    const env = { ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", ANTHROPIC_WORKSPACE_ID: "wrkspc_01abc" } as unknown as Env;
    expect(agentEnvVars(env)).toEqual({ ANTHROPIC_API_KEY: "k", INTERNAL_TOKEN: "t", HUB_BASE_URL: "https://hub.test", ANTHROPIC_WORKSPACE_ID: "wrkspc_01abc" });
  });
});

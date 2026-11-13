// Spike S2 Worker: POST /spike → SpikeContainer → Agent SDK. Throwaway; never imported.
import { Container, getContainer } from "@cloudflare/containers";

interface Env {
  SPIKE: DurableObjectNamespace<SpikeContainer>;
  ANTHROPIC_API_KEY: string;
  ANTHROPIC_WORKSPACE_ID?: string;
  SPIKE_TOKEN: string;
}

export class SpikeContainer extends Container<Env> {
  override defaultPort = 8080;
  override sleepAfter = "10m";
  constructor(ctx: DurableObjectState<Env>, env: Env) {
    super(ctx, env);
    this.envVars = { ANTHROPIC_API_KEY: env.ANTHROPIC_API_KEY };
    // The spike's container passes its env straight to Claude Code, which sends ANTHROPIC_CUSTOM_HEADERS.
    if (env.ANTHROPIC_WORKSPACE_ID) this.envVars.ANTHROPIC_CUSTOM_HEADERS = `anthropic-workspace-id: ${env.ANTHROPIC_WORKSPACE_ID}`;
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (req.headers.get("authorization") !== `Bearer ${env.SPIKE_TOKEN}`) return new Response("unauthorized", { status: 401 });
    const stub = getContainer(env.SPIKE, "s2");
    if (req.method === "POST" && url.pathname === "/spike") {
      const t0 = Date.now();
      const r = await stub.fetch(new Request("http://container/run", { method: "POST" }));
      const body = (await r.json()) as Record<string, unknown>;
      return Response.json({ status: r.status, workerTotalMs: Date.now() - t0, ...body });
    }
    if (req.method === "POST" && url.pathname === "/spike/diag") {
      const r = await stub.fetch(new Request("http://container/diag", { method: "POST" }));
      return new Response(r.body, { status: r.status, headers: { "content-type": "application/json" } });
    }
    if (req.method === "GET" && url.pathname === "/spike/keyinfo") {
      // Fingerprints only (first 12 hex of SHA-256), to compare with a local key without revealing either.
      const fp = async (v?: string) => v ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v))), (x) => x.toString(16).padStart(2, "0")).join("").slice(0, 12) : null;
      return Response.json({ key: await fp(env.ANTHROPIC_API_KEY), keyLen: env.ANTHROPIC_API_KEY?.length, workspace: await fp(env.ANTHROPIC_WORKSPACE_ID) });
    }
    if (req.method === "POST" && url.pathname === "/spike/destroy") {
      await stub.destroy();
      return Response.json({ destroyed: true });
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

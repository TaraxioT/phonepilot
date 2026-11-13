// HTTP surface of the agent container. Reached only through the rig's AgentContainer DO.
//   POST /runs (StartAgentRun) → 202, runs in the background · POST /runs/:runId/cancel → 204 · GET /healthz → 200
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StartAgentRun } from "@esp-auto/contracts";

export interface AgentServerDeps {
  /** Runs one agent session to completion. Must emit its own `done` event; rejections are only logged. */
  startRun(input: StartAgentRun, signal: AbortSignal): Promise<void>;
}

const MAX_BODY = 64 * 1024;

function send(res: ServerResponse, status: number, body?: unknown): void {
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export type AgentServer = Server & {
  /** Aborts every active run with `reason` and waits up to waitMs for them to post their done events. */
  stopAll(reason: unknown, waitMs: number): Promise<void>;
};

export function createAgentServer(deps: AgentServerDeps): AgentServer {
  // One rig per container, one run per rig (spec D9). Keyed by runId so a retried POST is idempotent.
  const active = new Map<string, AbortController>();
  const running = new Map<string, Promise<void>>();

  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://agent");
    try {
      if (req.method === "GET" && pathname === "/healthz") return send(res, 200, { ok: true, activeRuns: active.size, runIds: [...active.keys()] });

      if (req.method === "POST" && pathname === "/runs") {
        let raw: unknown;
        try {
          raw = await readJson(req);
        } catch (e) {
          return send(res, 400, { error: "bad_request", detail: e instanceof Error ? e.message : "invalid JSON" });
        }
        const parsed = StartAgentRun.safeParse(raw);
        if (!parsed.success) return send(res, 400, { error: "bad_request", detail: parsed.error.message });
        const input = parsed.data;
        if (active.has(input.runId)) return send(res, 202, { runId: input.runId });
        if (active.size > 0) return send(res, 409, { error: "busy", detail: `run ${[...active.keys()][0]} is active` });
        const ctl = new AbortController();
        active.set(input.runId, ctl);
        running.set(input.runId, deps.startRun(input, ctl.signal)
          .catch((e) => console.error("run", input.runId, "crashed", e))
          .finally(() => {
            active.delete(input.runId);
            running.delete(input.runId);
          }));
        return send(res, 202, { runId: input.runId });
      }

      const cancel = /^\/runs\/([^/]+)\/cancel$/.exec(pathname);
      if (req.method === "POST" && cancel) {
        active.get(decodeURIComponent(cancel[1]!))?.abort();
        return send(res, 204);
      }

      return send(res, 404, { error: "not_found" });
    } catch (e) {
      console.error("agent server", e);
      if (!res.headersSent) send(res, 500, { error: "internal" });
    }
  });

  return Object.assign(server, {
    async stopAll(reason: unknown, waitMs: number): Promise<void> {
      for (const ctl of active.values()) ctl.abort(reason);
      await Promise.race([Promise.allSettled([...running.values()]), new Promise((r) => setTimeout(r, waitMs))]);
    },
  });
}

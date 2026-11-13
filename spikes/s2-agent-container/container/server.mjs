// Spike S2: Agent SDK inside a Cloudflare Container, calling an in-process MCP tool that returns an image.
// Throwaway code; never imported.
import http from "node:http";
import { createSdkMcpServer, query, tool } from "@anthropic-ai/claude-agent-sdk";

// 16x16 solid red PNG.
const RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGO4IyJCEmIY1TCqYfhqAAACcQQQFwFJQgAAAABJRU5ErkJggg==";
const bootAt = Date.now();
let handled = 0;

function makeServer(calls) {
  return createSdkMcpServer({
    name: "spike",
    tools: [
      tool("ping_image", "Returns a small test image.", {}, async () => {
        calls.push(Date.now());
        return { content: [{ type: "image", data: RED_PNG, mimeType: "image/png" }, { type: "text", text: "pong" }] };
      }, { annotations: { readOnlyHint: true } }),
    ],
  });
}

async function runSpike(prompt) {
  const t0 = Date.now();
  const calls = [];
  let initAt = null;
  let result = null;
  const texts = [];
  for await (const m of query({
    prompt,
    options: {
      model: "claude-opus-5-5",
      tools: [],
      mcpServers: { spike: makeServer(calls) },
      allowedTools: ["mcp__spike__ping_image"],
      permissionMode: "dontAsk",
      settingSources: [],
      cwd: "/home/node/workspace",
      maxTurns: 5,
      effort: "low",
      stderr: (s) => process.stderr.write(s),
    },
  })) {
    if (m.type === "system" && m.subtype === "init" && initAt === null) initAt = Date.now();
    if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") texts.push(b.text);
    if (m.type === "result") result = m;
  }
  return {
    ok: result?.subtype === "success",
    resultText: result && "result" in result ? result.result : null,
    subtype: result?.subtype,
    toolCalls: calls.length,
    assistantText: texts,
    sdkInitMs: initAt === null ? null : initAt - t0,
    firstToolCallMs: calls[0] ? calls[0] - t0 : null,
    sdkDurationMs: result?.duration_ms,
    sdkApiMs: result?.duration_api_ms,
    turns: result?.num_turns,
    costUsd: result?.total_cost_usd,
    handlerMs: Date.now() - t0,
  };
}

http.createServer(async (req, res) => {
  const send = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  try {
    if (req.method === "GET" && req.url === "/healthz") return send(200, { ok: true, uptimeMs: Date.now() - bootAt });
    if (req.method === "POST" && req.url === "/run") {
      const arrivedUptimeMs = Date.now() - bootAt;
      handled += 1;
      const prompt = "Call the ping_image tool exactly once. Then answer in one short sentence: what colour is the image, and what text did the tool return?";
      const out = await runSpike(prompt);
      return send(200, { ...out, arrivedUptimeMs, handled, node: process.version, arch: process.arch });
    }
    if (req.method === "POST" && req.url === "/diag") {
      // Env var NAMES only, plus two one-token calls straight to the API (with and without the workspace header).
      const ws = (process.env.ANTHROPIC_CUSTOM_HEADERS ?? "").split(":")[1]?.trim();
      const call = async (h) => {
        try {
          const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": process.env.ANTHROPIC_API_KEY ?? "", "anthropic-version": "2023-06-01", "content-type": "application/json", ...h },
            body: JSON.stringify({ model: "claude-opus-5-5", max_tokens: 1, messages: [{ role: "user", content: "hi" }] }) });
          return { status: r.status, body: (await r.text()).slice(0, 300) };
        } catch (e) { return { error: String(e) }; }
      };
      const ip = await fetch("https://cloudflare.com/cdn-cgi/trace").then((r) => r.text()).catch((e) => String(e));
      return send(200, { envNames: Object.keys(process.env).sort(), keyLen: process.env.ANTHROPIC_API_KEY?.length, wsSet: Boolean(ws),
        noHeader: await call({}), withHeader: ws ? await call({ "anthropic-workspace-id": ws }) : null,
        trace: ip.split("\n").filter((l) => /^(loc|colo|warp|gateway)=/.test(l)) });
    }
    send(404, { error: "not_found" });
  } catch (e) {
    send(500, { error: String(e?.stack ?? e) });
  }
}).listen(8080, () => console.log("spike listening on 8080"));

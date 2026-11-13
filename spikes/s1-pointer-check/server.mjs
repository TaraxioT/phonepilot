#!/usr/bin/env node
// S1 page server (--host 0.0.0.0 serves phones on the LAN directly): GET / → page.html; POST /ev (JSON array of events) → stored; GET /events; POST /reset.
import { createServer } from "node:http";
import { readFileSync, appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { port: { type: "string", default: "8798" }, host: { type: "string", default: "127.0.0.1" }, log: { type: "string" } } });
const page = new URL("./page.html", import.meta.url);
let events = [];
createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname !== "/events") console.log(new Date().toISOString(), req.method, url.pathname, req.socket.remoteAddress, req.headers["user-agent"]?.slice(0, 40) ?? "");
  if (req.method === "GET" && url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(readFileSync(page));
  }
  if (req.method === "POST" && url.pathname === "/ev") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      try {
        const batch = JSON.parse(body);
        const rx = Date.now();
        for (const e of batch) { e.rx = rx; events.push(e); }
        if (values.log) appendFileSync(values.log, batch.map((e) => JSON.stringify(e)).join("\n") + "\n");
      } catch {}
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === "GET" && url.pathname === "/events") {
    const since = Number(url.searchParams.get("since") ?? 0);
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(events.filter((e) => e.rx >= since)));
  }
  if (req.method === "POST" && url.pathname === "/reset") { events = []; res.writeHead(204).end(); return; }
  res.writeHead(404).end();
}).listen(Number(values.port), values.host, () => console.log(`s1 page on http://${values.host}:${values.port}`));

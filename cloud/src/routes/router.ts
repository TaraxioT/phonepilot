// Lane C. Tiny method + path matcher shared by api.ts, internal.ts and ws.ts.
import { HubError } from "@esp-auto/contracts";

export type Params = Record<string, string>;

/** Matches "/api/rigs/:rigId/stop" style patterns; params are URL-decoded. */
export function match(pattern: string, pathname: string): Params | null {
  const p = pattern.split("/");
  const s = pathname.split("/");
  if (p.length !== s.length) return null;
  const out: Params = {};
  for (let i = 0; i < p.length; i++) {
    const seg = p[i]!;
    if (seg.startsWith(":")) {
      if (!s[i]) return null;
      try { out[seg.slice(1)] = decodeURIComponent(s[i]!); } catch { return null; }
    } else if (seg !== s[i]) return null;
  }
  return out;
}

/** Parses a JSON body with a zod schema; bad JSON or a schema miss is bad_request (400). */
interface Schema<T> {
  safeParse(x: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } };
}

export async function body<T>(req: Request, schema: Schema<T>): Promise<T> {
  let raw: unknown;
  try { raw = await req.json(); } catch { throw new HubError("bad_request", "body is not JSON"); }
  return validate(raw, schema);
}

/** Like body(), but an empty body counts as {} (POST /api/rigs with no fields). */
export async function optionalBody<T>(req: Request, schema: Schema<T>): Promise<T> {
  const text = await req.text();
  let raw: unknown = {};
  if (text.trim()) {
    try { raw = JSON.parse(text); } catch { throw new HubError("bad_request", "body is not JSON"); }
  }
  return validate(raw, schema);
}

function validate<T>(raw: unknown, schema: Schema<T>): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HubError("bad_request", parsed.error.issues.map((i) => `${i.path.map(String).join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

export const json = (data: unknown, status = 200): Response => Response.json(data, { status });
export const noContent = (): Response => new Response(null, { status: 204 });
/** 409 with an ApiError body (HubErrorCode has no generic conflict code). */
export const conflict = (detail: string): Response => Response.json({ error: "conflict", detail }, { status: 409 });

// The Worker's /internal/* API as seen from the local runner (Bearer INTERNAL_TOKEN).
// Failures throw Error("<code>: <detail>") so callers read them with hubErrorCode(e), as over DO RPC.
import {
  ApiError, ApprovalStatusResponse, type CreateApprovalRequest, CreateApprovalResponse, type RunEvent, type SaveRecipeRequest, SaveRecipeResponse,
} from "@phonepilot/contracts";

/** No Worker call may hang a run: each one gives up after this (the long-poll adds its wait on top). */
export const HTTP_TIMEOUT_MS = 30_000;

export class InternalApi {
  private readonly base: string;

  constructor(base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = HTTP_TIMEOUT_MS) {
    this.base = base.replace(/\/+$/, "");
  }

  /**
   * `signal` (the run's cancel) ends the call at once, alongside the timeout. `onHeaders` sees the headers of every answer,
   * an error answer included (the hub client reads USER_ACTIONS_HEADER there).
   */
  async call(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = this.timeoutMs, signal?: AbortSignal,
    onHeaders?: (headers: Headers) => void): Promise<unknown> {
    const timeout = AbortSignal.timeout(timeoutMs);
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (e) {
      if (signal?.aborted && !timeout.aborted) throw new Error(`internal: ${method} ${path.split("?")[0]} was cancelled`);
      if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
        throw new Error(`internal: ${method} ${path.split("?")[0]} got no answer within ${timeoutMs / 1000} s`);
      }
      throw e;
    }
    try {
      onHeaders?.(res.headers);
    } catch {
      // reading a header never fails the call
    }
    const text = await res.text();
    if (!res.ok) throw new Error(errorMessage(res.status, text));
    return text ? JSON.parse(text) : undefined;
  }

  async postEvent(runId: string, event: RunEvent): Promise<void> {
    await this.call("POST", `/internal/runs/${encodeURIComponent(runId)}/events`, event);
  }

  async saveRecipe(req: SaveRecipeRequest): Promise<SaveRecipeResponse> {
    return SaveRecipeResponse.parse(await this.call("POST", "/internal/recipes", req));
  }

  async createApproval(req: CreateApprovalRequest): Promise<CreateApprovalResponse> {
    return CreateApprovalResponse.parse(await this.call("POST", "/internal/approvals", req));
  }

  /** Long-polls: returns early when decided, else the current status after waitMs. `signal` ends the poll at once. */
  async waitApproval(approvalId: string, waitMs: number, signal?: AbortSignal): Promise<ApprovalStatusResponse> {
    return ApprovalStatusResponse.parse(await this.call("GET", `/internal/approvals/${encodeURIComponent(approvalId)}?waitMs=${waitMs}`,
      undefined, waitMs + this.timeoutMs, signal));
  }
}

function errorMessage(status: number, text: string): string {
  let parsed: ApiError | null = null;
  try {
    const r = ApiError.safeParse(JSON.parse(text));
    if (r.success) parsed = r.data;
  } catch {
    // not JSON
  }
  if (!parsed) return `internal: HTTP ${status} ${text.slice(0, 200)}`;
  const { error, detail } = parsed;
  if (!detail) return error;
  return detail === error || detail.startsWith(`${error}:`) ? detail : `${error}: ${detail}`;
}

// The Worker's /internal/* API as seen from the container (Bearer INTERNAL_TOKEN).
// Failures throw Error("<code>: <detail>") so callers read them with hubErrorCode(e), as over DO RPC.
import {
  ApiError, ApprovalStatusResponse, type CreateApprovalRequest, CreateApprovalResponse, type RunEvent, type SaveRecipeRequest, SaveRecipeResponse,
} from "@esp-auto/contracts";

export class InternalApi {
  private readonly base: string;

  constructor(base: string, private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {
    this.base = base.replace(/\/+$/, "");
  }

  async call(method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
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

  /** Long-polls: returns early when decided, else the current status after waitMs. */
  async waitApproval(approvalId: string, waitMs: number): Promise<ApprovalStatusResponse> {
    return ApprovalStatusResponse.parse(await this.call("GET", `/internal/approvals/${encodeURIComponent(approvalId)}?waitMs=${waitMs}`));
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

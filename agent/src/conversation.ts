// One chat per phone. The apps show a phone's tasks as one conversation, so a new task continues the AI session of the
// task before it on that phone (Agent SDK `resume`): the AI sees the earlier messages, what it did and what it answered,
// and "send it to Anna too" or "try again" mean something.
//
// A chat starts fresh when the last task on the phone ended longer ago than AGENT_CHAT_MINUTES (default 60; 0 turns
// chats off), or when its context has grown past CHAT_CONTEXT_LIMIT tokens (a long chat costs every later turn, and its
// old screens say little about the phone now). Repair runs are the system's, not the user's, and never join a chat.
//
// The link (phone → session id) is kept in a small JSON file so a runner restart keeps the chat; the transcripts
// themselves are Claude Code's own session files.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { StartAgentRun } from "@esp-auto/contracts";

export const DEFAULT_CHAT_MINUTES = 60;
/** Context size (tokens) past which the next task starts a fresh chat. */
export const CHAT_CONTEXT_LIMIT = 120_000;
export const DEFAULT_CHAT_FILE = join(homedir(), ".config", "esp-auto", "chats.json");

/** How long after a task the next one on that phone continues its chat; 0 = never. AGENT_CHAT_MINUTES overrides it. */
export function chatWindowMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.AGENT_CHAT_MINUTES?.trim();
  if (!v) return DEFAULT_CHAT_MINUTES * 60_000;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) {
    console.warn(`AGENT_CHAT_MINUTES=${JSON.stringify(v)} is not a number of minutes; using ${DEFAULT_CHAT_MINUTES}`);
    return DEFAULT_CHAT_MINUTES * 60_000;
  }
  return n * 60_000;
}

export interface ChatLink {
  sessionId: string;
  /** When the chat's last task ended. */
  endedAt: number;
  /** Tasks in the chat so far. */
  tasks: number;
  /** Tokens in the context at the end of the last task (its last model call's input). */
  contextTokens: number;
  /** The session's cost so far: the SDK reports a resumed session's cost for the whole chat, not per task. */
  costUsd: number;
  /**
   * The agent's rules (system prompt and tools, see rulesKey in runner.ts) the chat ran under. A chat from older rules is
   * not continued: its history holds answers the new rules would not give ("I have no web search"), and the model
   * repeats them.
   */
  rules?: string;
}

/** The chat key: the phone; a start from an older Worker (no phoneId) uses its Clicker hub and platform. */
export const chatKey = (input: Pick<StartAgentRun, "phoneId" | "rigId" | "platform">): string =>
  input.phoneId?.trim() || `${input.rigId}:${input.platform}`;

export class Chats {
  private links: Record<string, ChatLink>;

  constructor(
    /** null keeps the links in memory only (tests). */
    private readonly file: string | null = DEFAULT_CHAT_FILE,
    private readonly windowMs: number = chatWindowMs(),
    private readonly now: () => number = Date.now,
  ) {
    this.links = file ? load(file) : {};
  }

  /** The chat a new task continues, or undefined for a fresh one (with why, for the log). */
  continued(input: StartAgentRun, rules?: string): { link?: ChatLink; why: string } {
    if (input.kind !== "agent") return { why: "not a user task" };
    if (this.windowMs <= 0) return { why: "chats are off" };
    const link = this.links[chatKey(input)];
    if (!link) return { why: "no earlier task" };
    const idle = this.now() - link.endedAt;
    if (idle > this.windowMs) return { why: `last task ${Math.round(idle / 60_000)} min ago` };
    if (link.contextTokens > CHAT_CONTEXT_LIMIT) return { why: `chat context ${link.contextTokens} tokens` };
    if (rules !== undefined && link.rules !== rules) return { why: "the agent's rules changed since the last task" };
    return { link, why: "continuing" };
  }

  /** Records the task's session as the phone's chat (a fresh session restarts the count). */
  record(input: StartAgentRun, sessionId: string, contextTokens: number, costUsd = 0, rules?: string): ChatLink | undefined {
    if (input.kind !== "agent") return undefined;
    const key = chatKey(input);
    const prev = this.links[key];
    const link: ChatLink = { sessionId, endedAt: this.now(), tasks: prev?.sessionId === sessionId ? prev.tasks + 1 : 1, contextTokens, costUsd,
      ...(rules !== undefined ? { rules } : {}) };
    this.links[key] = link;
    this.save();
    return link;
  }

  /** Drops the phone's chat (its session could not be resumed). */
  forget(input: StartAgentRun): void {
    if (delete this.links[chatKey(input)]) this.save();
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.links, null, 2)}\n`, { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (e) {
      // A lost link only means the next task starts a fresh chat.
      console.warn(`chats: cannot save ${this.file}:`, e instanceof Error ? e.message : e);
    }
  }
}

function load(file: string): Record<string, ChatLink> {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    const out: Record<string, ChatLink> = {};
    if (raw && typeof raw === "object") {
      for (const [k, v] of Object.entries(raw as Record<string, Partial<ChatLink>>)) {
        if (typeof v?.sessionId === "string" && typeof v.endedAt === "number") {
          out[k] = { sessionId: v.sessionId, endedAt: v.endedAt, tasks: v.tasks ?? 1, contextTokens: v.contextTokens ?? 0, costUsd: v.costUsd ?? 0,
            ...(typeof v.rules === "string" ? { rules: v.rules } : {}) };
        }
      }
    }
    return out;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`chats: cannot read ${file}; starting fresh chats:`, e instanceof Error ? e.message : e);
    return {};
  }
}

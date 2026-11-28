// Pending: id → waiter + timer for replies on a WebSocket.
import { hubErrorCode } from "@phonepilot/contracts";
import { describe, expect, it } from "vitest";
import { Pending } from "../../src/hub/pending.js";
import { sleep } from "./sockets.js";

const ws = {} as WebSocket;

describe("Pending", () => {
  it("a reused id rejects the old waiter as superseded, and its timer no longer removes the new one", async () => {
    const pending = new Pending();
    const first = pending.wait("cmd_1", ws, 30, "timeout", "first");
    const firstErr = first.catch((e: unknown) => e);
    const second = pending.wait<string>("cmd_1", ws, 1000, "timeout", "second");
    const err = await firstErr;
    expect(hubErrorCode(err)).toBe("internal");
    expect((err as Error).message).toBe("internal: superseded");
    expect(pending.size).toBe(1);
    await sleep(60); // past the first waiter's timeout
    expect(pending.size).toBe(1);
    expect(pending.resolve("cmd_1", "ack")).toBe(true);
    await expect(second).resolves.toBe("ack");
    expect(pending.size).toBe(0);
  });
});

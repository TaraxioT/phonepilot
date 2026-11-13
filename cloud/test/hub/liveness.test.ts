// Lane C: phone liveness. A half-open phone socket must not keep reporting phone.online=true.
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { hubErrorCode, UiMessage } from "@esp-auto/contracts";
import { describe, expect, it } from "vitest";
import { hubFor } from "../../src/hub/client.js";
import type { DeviceHub } from "../../src/hub/DeviceHub.js";
import { createRig } from "../routes/helpers.js";
import { openPhone, openUi, sleep } from "./sockets.js";

async function rigWithPhone() {
  const rig = await createRig("ios");
  const phone = await openPhone(rig.rigId, rig.phoneToken);
  const hub = hubFor(env, rig.rigId);
  for (let i = 0; i < 100 && !(await hub.status()).phone.platform; i++) await sleep(10);
  return { rig, phone, hub };
}

async function rejection(p: Promise<unknown>): Promise<unknown> {
  try { await p; } catch (e) { return e; }
  throw new Error("expected a rejection");
}

const offlineStatus = (m: Record<string, unknown>) =>
  m.t === "status" && (m.status as { phone: { online: boolean } }).phone.online === false;

describe("phone liveness", () => {
  it("a frame timeout closes the phone socket with 4002, marks the phone offline and pushes status to the UI", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    const ui = await openUi(rig.rigId);
    await ui.next((m) => m.t === "status");
    expect((await hub.status()).phone.online).toBe(true);

    await runInDurableObject(hub, (h: DeviceHub) => { h.frameBaseMs = 100; });
    // The phone never answers the frame_req (half-open socket).
    expect(hubErrorCode(await rejection(hub.getFrame({ settleMs: 0 })))).toBe("phone_offline");

    expect(await phone.closed).toMatchObject({ code: 4002 });
    expect((await hub.status()).phone.online).toBe(false);
    UiMessage.parse(await ui.next(offlineStatus));

    // The next frame request fails fast instead of waiting on a dead socket.
    const started = Date.now();
    expect(hubErrorCode(await rejection(hub.getFrame({})))).toBe("phone_offline");
    expect(Date.now() - started).toBeLessThan(100);
  });

  it("the phone reconnecting after a frame timeout is online again", async () => {
    const { rig, hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.frameBaseMs = 50; });
    await rejection(hub.getFrame({ settleMs: 0 }));
    expect((await hub.status()).phone.online).toBe(false);
    await openPhone(rig.rigId, rig.phoneToken);
    for (let i = 0; i < 100 && !(await hub.status()).phone.online; i++) await sleep(10);
    expect((await hub.status()).phone.online).toBe(true);
  });

  it("schedules an alarm while a phone is connected", async () => {
    const { hub } = await rigWithPhone();
    const alarm = await runInDurableObject(hub, (_h: DeviceHub, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    expect(alarm! - Date.now()).toBeLessThanOrEqual(30_000);
  });

  it("a phone silent for the idle limit is closed with 4003 by the alarm and the UI sees it offline", async () => {
    const { rig, phone, hub } = await rigWithPhone();
    const ui = await openUi(rig.rigId);
    await ui.next((m) => m.t === "status");
    await runInDurableObject(hub, (h: DeviceHub) => { h.phoneIdleMs = 150; });
    await sleep(200);
    await runDurableObjectAlarm(hub);
    expect(await phone.closed).toMatchObject({ code: 4003 });
    expect((await hub.status()).phone.online).toBe(false);
    UiMessage.parse(await ui.next(offlineStatus));
  });

  it("status() reports a silent phone offline even before the alarm runs", async () => {
    const { phone, hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.phoneIdleMs = 100; });
    await sleep(150);
    expect((await hub.status()).phone.online).toBe(false);
    expect(await phone.closed).toMatchObject({ code: 4003 });
  });

  it("pings keep a quiet phone online", async () => {
    const { phone, hub } = await rigWithPhone();
    await runInDurableObject(hub, (h: DeviceHub) => { h.phoneIdleMs = 200; });
    for (let i = 0; i < 8; i++) { phone.ws.send("ping"); await sleep(50); }
    await runDurableObjectAlarm(hub);
    expect((await hub.status()).phone.online).toBe(true);
    phone.ws.close();
  });
});

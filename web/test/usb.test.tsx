// Attach Clicker over USB in the app: the sheet against the mock backend and the simulated USB Clicker.
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SimUsbPort } from "../src/mocks/usb";
import { setUsbOpener } from "../src/serial";
import { WORDS } from "../src/usbSetup";
import { BANNED, mock, renderApp, setWidth } from "./util";

/** first-run plus one linked phone with no Clicker (as the Add phone sheet leaves it). */
function linkedPhone(scenario: "first-run" = "first-run") {
  const m = mock(scenario);
  const t = Date.now();
  m.db.phones.push({ id: "ph_new", name: "iQOO", platform: "android", createdAt: t, clickerId: null, attachState: null, lastSeen: t, online: true,
    sharing: true, scene: "home", appVer: "0.3.0", setup: { linked: { state: "done", at: t }, screen: { state: "done", at: t }, permissions: { state: "done", at: t } } });
  return m;
}

const clickerCard = () => screen.getByRole("heading", { name: "Phonepilot Keyboard" }).closest("section")!;
const step = (sheet: HTMLElement, name: RegExp) => within(within(sheet).getByRole("list", { name: "Setup steps" })).getByRole("listitem", { name });

async function openAttach(user: ReturnType<typeof renderApp>["user"]) {
  await user.click(within(await screen.findByRole("region", { name: "Composer" })).getByRole("button", { name: "Attach Phonepilot Keyboard" }));
  return screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
}

describe("Attach Clicker over USB", () => {
  it("without Web Serial: no dead button, says which browsers can and how to finish on the phone", async () => {
    linkedPhone();
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await within(sheet).findByRole("button", { name: /Phonepilot Keyboard F429/ });
    expect(within(sheet).queryByRole("button", { name: "Set up over USB" })).not.toBeInTheDocument();
    expect(sheet).toHaveTextContent("This browser can't reach a Phonepilot Keyboard over USB. Use Chrome or Edge on a computer, or finish on the phone: open Phonepilot on iQOO and tap Attach Phonepilot Keyboard.");
  });

  it("a brand-new Clicker, start to finish: Wi-Fi and online here, the last tap on the phone", async () => {
    const m = linkedPhone();
    m.db.clickers = [];
    setUsbOpener(m.usb.open);
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    expect(await within(sheet).findByText("No Phonepilot Keyboard in your account yet.")).toBeInTheDocument();
    expect(sheet).toHaveTextContent("Or open Phonepilot on iQOO and tap Attach Phonepilot Keyboard.");
    await user.click(within(sheet).getByRole("button", { name: "Set up over USB" }));

    expect(await within(sheet).findByText("Phonepilot Keyboard 7E09")).toBeInTheDocument();
    const wifi = await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" });
    expect(within(wifi).getByRole("radio", { name: "Home" })).toBeChecked();
    expect(within(wifi).getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["Home", "Cafe", "Neighbour", "other"]);
    expect(step(sheet, /^Phonepilot Keyboard on Wi-Fi: waiting/)).toHaveTextContent("Choose the Wi-Fi network for the Phonepilot Keyboard");
    expect(step(sheet, /^Phonepilot Keyboard connected/)).toHaveTextContent("Finishes on iQOO");
    // Nothing is made in the account before Wi-Fi works.
    expect(m.posts("/api/phones/ph_new/clickers")).toHaveLength(0);

    const join = within(wifi).getByRole("button", { name: "Join" });
    expect(join).toBeDisabled();
    await user.type(within(wifi).getByLabelText("Wi-Fi password"), "wrongpassword");
    await user.click(join);
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Wrong Wi-Fi password. Check it and try again.");
    await user.clear(within(wifi).getByLabelText("Wi-Fi password"));
    await user.type(within(wifi).getByLabelText("Wi-Fi password"), "password1");
    await user.click(within(wifi).getByRole("button", { name: "Join" }));

    expect(await within(sheet).findByText("Finish on the phone: tap Pair.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(sheet).toHaveTextContent("The Phonepilot Keyboard is in pairing mode for 2 minutes.");
    expect(step(sheet, /^Phonepilot Keyboard on Wi-Fi: done/)).toHaveTextContent("Home");
    expect(step(sheet, /^Phonepilot Keyboard online: done/)).toBeInTheDocument();
    expect(step(sheet, /^Phonepilot Keyboard connected: waiting/)).toBeInTheDocument();
    expect(m.posts("/api/phones/ph_new/clickers")).toHaveLength(1);
    expect(m.posts("/api/phones/ph_new/setup-progress").map((c) => c.body)).toContainEqual({ step: "clicker_online", state: "done" });
    expect(m.db.phones[0]!.setup.clicker_wifi).toMatchObject({ state: "done", detail: "Home" });
    expect(sheet.textContent).not.toMatch(/password1|bt[0-9a-f]{8}/);
    expect(sheet.textContent).not.toMatch(BANNED);

    // The phone taps Pair: connected, Ready.
    act(() => m.sim.finishAttach("ph_new"));
    expect(await within(sheet).findByText("Ready. The AI can tap and type on this phone.")).toBeInTheDocument();
    expect(step(sheet, /^Ready: done/)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Ready"));
    expect(m.usb.current).not.toBeNull();
  });

  it("the simulated Keyboard names itself like its firmware: Phonepilot Keyboard XXXX on 0.3.7, Clicker-XXXX on a known 0.3.4 one", async () => {
    const m = mock();
    const statusOf = async () => {
      const link = await m.usb.open();
      await link.send({ op: "status" });
      await waitFor(() => expect(link.status).not.toBeNull());
      await link.close();
      return link.status!;
    };
    expect(await statusOf()).toMatchObject({ fw: "0.3.7", name: "Phonepilot Keyboard 7E09" });
    m.usb.setPlug("known");
    expect(await statusOf()).toMatchObject({ fw: "0.3.4", name: "Clicker-F429" });
  });

  it("the cable pulled mid-way: a plain message and Connect again", async () => {
    const m = linkedPhone();
    setUsbOpener(m.usb.open);
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));
    await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" });
    act(() => m.usb.unplug());
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("The Phonepilot Keyboard was unplugged. Plug it in again, then connect again.");
    await user.click(within(sheet).getByRole("button", { name: "Connect again" }));
    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" })).toBeInTheDocument();
  });

  it("the checklist shows what the phone already did, and the card offers USB as the other way forward", async () => {
    const m = linkedPhone();
    const t = Date.now();
    const p = m.db.phones[0]!;
    p.clickerId = "clk_f429";
    p.attachState = "pending";
    m.db.clickers[0]!.activePhoneId = p.id;
    m.db.clickers[0]!.online = false;
    p.setup = { ...p.setup, clicker_found: { state: "done", at: t, detail: "Phonepilot Keyboard F429" }, clicker_wifi: { state: "done", at: t, detail: "Home" } };
    setUsbOpener(m.usb.open);
    const { user } = renderApp("/phones/ph_new");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Finish on the phone: tap Pair."));
    await user.click(within(clickerCard()).getByRole("button", { name: "Set up over USB" }));
    const sheet = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    expect(within(sheet).getByRole("button", { name: "Choose the Phonepilot Keyboard" })).toBeInTheDocument();
    expect(step(sheet, /^Phonepilot Keyboard on Wi-Fi: done/)).toHaveTextContent("Home");
    expect(step(sheet, /^Phonepilot Keyboard online: waiting/)).toBeInTheDocument();

    // Progress the phone makes meanwhile shows up live.
    act(() => {
      p.setup = { ...p.setup, clicker_online: { state: "failed", at: Date.now() + 1, detail: "The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi." } };
      m.hubs.pushStatus("clk_f429");
    });
    await waitFor(() => expect(step(sheet, /^Phonepilot Keyboard online: failed/)).toHaveTextContent("The Phonepilot Keyboard can't reach Phonepilot. Check the Wi-Fi."));
  });

  it("an attached Clicker that is offline: the card offers Set up over USB", async () => {
    const m = mock();
    m.db.clickers[0]!.online = false;
    setUsbOpener(m.usb.open);
    renderApp("/phones/ph_iqoo");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("The Phonepilot Keyboard is offline."));
    expect(within(clickerCard()).getByRole("button", { name: "Set up over USB" })).toBeInTheDocument();
  });

  it("no Web Serial: the card keeps today's one line, with no USB button", async () => {
    const m = linkedPhone();
    const p = m.db.phones[0]!;
    p.clickerId = "clk_f429";
    p.attachState = "pending";
    m.db.clickers[0]!.activePhoneId = p.id;
    renderApp("/phones/ph_new");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("Finish on the phone: tap Pair."));
    expect(within(clickerCard()).queryByRole("button", { name: "Set up over USB" })).not.toBeInTheDocument();
  });

  it("a Keyboard on old firmware doesn't answer: Install Phonepilot firmware, a progress bar, then the setup carries on", async () => {
    const m = linkedPhone();
    // A slower port than the tests' default, so the progress can be seen; and a short wait for the first answer.
    const port = new SimUsbPort(m.db, m.hubs, m.sim, 0.2);
    port.setPlug("old");
    setUsbOpener({ ...port.opener, timing: { helloMs: 400, helloEveryMs: 100 } });
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));

    expect(await within(sheet).findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(WORDS.noFirmware);
    expect(sheet).not.toHaveTextContent("finish on the phone instead");
    expect(within(sheet).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Install Phonepilot firmware" }));

    const bar = await within(sheet).findByRole("progressbar", { name: "Installing the firmware" });
    expect(sheet).toHaveTextContent("Keep it plugged in and keep this page open.");
    await waitFor(() => expect(Number(bar.getAttribute("aria-valuenow"))).toBeGreaterThan(0));
    expect(sheet).toHaveTextContent(/\d+% · Keep it plugged in/);
    expect(sheet.textContent).not.toMatch(BANNED);

    // Restarted on the new firmware, it answers: the walk goes on to Wi-Fi.
    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" }, { timeout: 5000 })).toBeInTheDocument();
    expect(within(sheet).queryByRole("progressbar")).not.toBeInTheDocument();
    expect(within(sheet).getByText("Phonepilot Keyboard 7E09")).toBeInTheDocument();
    expect(port.installs).toEqual([{ linkClosed: true }]);
    expect(port.current?.status?.fw).toBe("0.3.7");
  });

  it("no firmware to install: the old message, and only Try again", async () => {
    const m = linkedPhone();
    m.usb.setPlug("old");
    setUsbOpener({ open: m.usb.open, timing: { helloMs: 200, helloEveryMs: 50 } });
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));
    expect(await within(sheet).findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(WORDS.needsUpdate("iQOO"));
    expect(within(sheet).queryByRole("button", { name: "Install Phonepilot firmware" })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("your Keyboard on older firmware: offers the update, and Update now installs it and carries on", async () => {
    const m = linkedPhone();
    const port = new SimUsbPort(m.db, m.hubs, m.sim, 0.2);
    port.setPlug("known");
    setUsbOpener(port.opener);
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));

    expect(await within(sheet).findByText("Update the Phonepilot Keyboard (0.3.4 → 0.3.7)?", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(sheet).toHaveTextContent(WORDS.updateKeeps);
    expect(within(sheet).getByRole("button", { name: "Not now" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Update now" }));
    expect(await within(sheet).findByRole("progressbar", { name: "Installing the firmware" })).toBeInTheDocument();

    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" }, { timeout: 5000 })).toBeInTheDocument();
    expect(within(sheet).queryByText(/Update the Phonepilot Keyboard/)).not.toBeInTheDocument();
    expect(port.installs).toEqual([{ linkClosed: true }]);
    expect(port.current?.status).toMatchObject({ fw: "0.3.7", rigId: "clk_f429" });
  });

  it("an erased Keyboard restarting in a loop drops its USB before answering: not 'unplugged', but the install", async () => {
    const m = linkedPhone();
    m.usb.setPlug("blank");
    setUsbOpener(m.usb.opener);
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));
    expect(await within(sheet).findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(WORDS.restarting);
    expect(sheet).not.toHaveTextContent("was unplugged");
    expect(sheet.textContent).not.toMatch(BANNED);
    await user.click(within(sheet).getByRole("button", { name: "Install Phonepilot firmware" }));
    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" }, { timeout: 5000 })).toBeInTheDocument();
    expect(m.usb.installs).toEqual([{ linkClosed: true }]);
  });

  it("from the Attach sheet: New or blank Keyboard? Install the firmware first, then Set up over USB on the same port", async () => {
    const m = linkedPhone();
    m.usb.setPlug("blank");
    setUsbOpener(m.usb.opener);
    const { user } = renderApp("/phones/ph_new");
    let sheet = await openAttach(user);
    // Next to Set up over USB (and on its first step): the install first.
    await within(sheet).findByRole("button", { name: "Set up over USB" });
    await user.click(within(sheet).getByRole("button", { name: "New or blank Keyboard? Install the firmware first" }));
    sheet = await screen.findByRole("dialog", { name: "Install or update firmware" });
    expect(await within(sheet).findByText(/This installs Phonepilot firmware 0\.3\.7\./)).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Choose the Phonepilot Keyboard" }));
    expect(await within(sheet).findByText("Firmware 0.3.7 installed.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(sheet.textContent).not.toMatch(BANNED);
    await user.click(within(sheet).getByRole("button", { name: "Set up over USB" }));
    sheet = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" }, { timeout: 3000 })).toBeInTheDocument();
    expect(m.usb.installs).toEqual([{ linkClosed: true }]);
  });

  it("the Keyboard card with no Keyboard offers Install or update firmware; done, it carries on to Set up over USB for this phone", async () => {
    const m = linkedPhone();
    const port = new SimUsbPort(m.db, m.hubs, m.sim, 0.2);
    port.setPlug("blank");
    setUsbOpener(port.opener);
    const { user } = renderApp("/phones/ph_new");
    await waitFor(() => expect(clickerCard()).toHaveTextContent("No Phonepilot Keyboard"));
    await user.click(within(clickerCard()).getByRole("button", { name: "Install or update firmware" }));
    let sheet = await screen.findByRole("dialog", { name: "Install or update firmware" });
    expect(sheet).toHaveTextContent("You don't need a phone for this.");
    await user.click(await within(sheet).findByRole("button", { name: "Choose the Phonepilot Keyboard" }));
    const bar = await within(sheet).findByRole("progressbar", { name: "Installing the firmware" });
    await waitFor(() => expect(Number(bar.getAttribute("aria-valuenow"))).toBeGreaterThan(0));
    expect(sheet).toHaveTextContent("Keep it plugged in and keep this page open.");
    expect(await within(sheet).findByText("Firmware 0.3.7 installed.", {}, { timeout: 5000 })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Set up over USB" }));
    sheet = await screen.findByRole("dialog", { name: "Attach Phonepilot Keyboard" });
    expect(await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" }, { timeout: 3000 })).toBeInTheDocument();
    expect(port.installs).toEqual([{ linkClosed: true }]);
  });

  it("Settings: Install or update firmware with no phone at all; done is just Done", async () => {
    const m = mock("first-run");
    m.usb.setPlug("blank");
    setUsbOpener(m.usb.opener);
    const { user } = renderApp("/settings");
    const card = (await screen.findByRole("heading", { name: "Phonepilot Keyboard" })).closest("section")!;
    await user.click(within(card).getByRole("button", { name: "Install or update firmware" }));
    const sheet = await screen.findByRole("dialog", { name: "Install or update firmware" });
    await user.click(await within(sheet).findByRole("button", { name: "Choose the Phonepilot Keyboard" }));
    expect(await within(sheet).findByText("Firmware 0.3.7 installed.", {}, { timeout: 3000 })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Set up over USB" })).not.toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Install or update firmware" })).not.toBeInTheDocument());
  });

  it("Install or update firmware: closing the port list says so and lets you choose again; a failure gives the BOOT-button way", async () => {
    const m = mock("first-run");
    setUsbOpener(m.usb.opener);
    let cancel = true;
    const pick = m.usb.firmware.pick;
    m.usb.firmware.pick = async () => {
      if (cancel) {
        cancel = false;
        const { UsbCancelled } = await import("../src/serial");
        throw new UsbCancelled();
      }
      return pick();
    };
    m.usb.failNextInstall = true;
    const { user } = renderApp("/settings");
    await user.click(within((await screen.findByRole("heading", { name: "Phonepilot Keyboard" })).closest("section")!).getByRole("button", { name: "Install or update firmware" }));
    const sheet = await screen.findByRole("dialog", { name: "Install or update firmware" });
    await user.click(await within(sheet).findByRole("button", { name: "Choose the Phonepilot Keyboard" }));
    expect(await within(sheet).findByText("No Phonepilot Keyboard was chosen.")).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: "Choose the Phonepilot Keyboard" }));
    expect(await within(sheet).findByRole("alert", {}, { timeout: 3000 })).toHaveTextContent(
      "The firmware couldn't be installed. Unplug the Phonepilot Keyboard, hold its BOOT button while you plug it back in, then try again.");
    await user.click(within(sheet).getByRole("button", { name: "Try again" }));
    expect(await within(sheet).findByText("Firmware 0.3.7 installed.", {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it("works at 390 px: the sheet and the Wi-Fi form", async () => {
    setWidth(390);
    const m = linkedPhone();
    setUsbOpener(m.usb.open);
    const { user } = renderApp("/phones/ph_new");
    const sheet = await openAttach(user);
    await user.click(await within(sheet).findByRole("button", { name: "Set up over USB" }));
    const wifi = await within(sheet).findByRole("form", { name: "Wi-Fi for the Phonepilot Keyboard" });
    expect(sheet.contains(document.activeElement)).toBe(true);
    await user.click(within(wifi).getByRole("radio", { name: "Cafe, open network" }));
    expect(within(wifi).queryByLabelText("Wi-Fi password")).not.toBeInTheDocument();
    expect(within(wifi).getByRole("button", { name: "Join" })).toBeEnabled();
  });
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BANNED, mock, path, renderApp, setWidth } from "./util";

describe("the app window", () => {
  it("first run: an empty window with one action, Add phone", async () => {
    mock("first-run");
    renderApp("/");
    expect(await screen.findByRole("heading", { name: "Add your first phone" })).toBeInTheDocument();
    expect(screen.getByText("Scan a code with the phone's camera. It takes about a minute.")).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(within(main).getAllByRole("button").map((b) => b.textContent)).toEqual(["Add phone"]);
  });

  it("a wide window opens the first phone; the sidebar has one row per phone with its Clicker line", async () => {
    mock();
    renderApp("/");
    expect(await screen.findByRole("heading", { level: 1, name: "iQOO" })).toBeInTheDocument();
    expect(path()).toBe("/phones/ph_iqoo");
    const phones = screen.getByRole("navigation", { name: "Your phones" });
    expect(within(phones).getByRole("link", { name: /^iQOO, Ready, Clicker F429/ })).toHaveAttribute("aria-current", "page");
    expect(within(phones).getByRole("link", { name: /^iPhone, Ready, Clicker on iQOO/ })).toBeInTheDocument();
    expect(within(phones).getByText("Clicker on iQOO")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Main" })).toHaveTextContent("RoutinesHistorySettings");
  });

  it("compact: / is the phone list and a phone pushes its conversation with a way back", async () => {
    setWidth(390);
    mock();
    const { user } = renderApp("/");
    const list = await screen.findByRole("navigation", { name: "Your phones" });
    await waitFor(() => expect(document.querySelector(".app")).toHaveAttribute("data-view", "list"));
    expect(path()).toBe("/");
    await user.click(within(list).getByRole("link", { name: /^iPhone/ }));
    expect(await screen.findByRole("heading", { level: 1, name: "iPhone" })).toBeInTheDocument();
    expect(document.querySelector(".app")).toHaveAttribute("data-view", "main");
    await user.click(screen.getByRole("button", { name: "All phones" }));
    expect(path()).toBe("/");
  });

  it("⌘K switches phone; Esc closes it", async () => {
    mock();
    const { user } = renderApp("/phones/ph_iqoo");
    await screen.findByRole("heading", { level: 1, name: "iQOO" });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox", { name: "Phone or command" });
    await user.type(input, "iph");
    expect(screen.getByRole("option", { name: /iPhone/ })).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { level: 1, name: "iPhone" })).toBeInTheDocument();
    expect(path()).toBe("/phones/ph_iphone");

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    await screen.findByRole("combobox", { name: "Phone or command" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Phone or command" })).not.toBeInTheDocument());
  });

  it("⌘N focuses the composer of the open phone, from anywhere", async () => {
    mock();
    renderApp("/history");
    await screen.findByRole("link", { name: /^iPhone/ });
    await act(async () => {
      fireEvent.keyDown(window, { key: "n", metaKey: true });
      await new Promise((r) => setTimeout(r, 20));
    });
    const box = await screen.findByRole("textbox", { name: "Tell the AI what to do on iQOO" });
    await waitFor(() => expect(box).toHaveFocus());
  });

  it("the right panel toggles and is remembered", async () => {
    mock();
    const { user } = renderApp("/phones/ph_iqoo");
    expect(await screen.findByRole("complementary", { name: "Phone panel" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Hide the phone panel" }));
    expect(screen.queryByRole("complementary", { name: "Phone panel" })).not.toBeInTheDocument();
    expect(localStorage.getItem("esp.panel")).toBe("false");
  });

  it("old rig, run and recipe links land on their new places", async () => {
    mock();
    renderApp("/recipes");
    expect(await screen.findByRole("heading", { name: "Routines" })).toBeInTheDocument();
    expect(path()).toBe("/routines");
  });

  it("old rig pages redirect home", async () => {
    mock();
    renderApp("/rigs/rig_01");
    await screen.findByRole("heading", { level: 1, name: "iQOO" });
    expect(path()).toBe("/phones/ph_iqoo");
  });

  it.each(["/phones/ph_iqoo", "/phones/ph_iphone", "/history", "/routines", "/routines/rcp_01", "/settings"])(
    "%s shows UI words only", async (at) => {
      mock();
      renderApp(at);
      await waitFor(() => expect(document.querySelector(".main-pane h1")).toBeTruthy());
      await new Promise((r) => setTimeout(r, 100));
      // The webhook example is code a developer copies; everything people read is checked.
      const text = [...document.querySelectorAll("body *:not(pre):not(script):not(style)")]
        .flatMap((el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent ?? ""))
        .join(" ");
      expect(text).not.toMatch(BANNED);
      expect(text).not.toMatch(/\b(ph|run|clk|rcp)_[0-9a-z]+\b/);
    });
});

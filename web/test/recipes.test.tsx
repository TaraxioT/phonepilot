import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mock, renderApp } from "./util";

describe("recipes", () => {
  it("lists recipes with their active version and schedule", async () => {
    mock();
    renderApp("/recipes");
    const row = await screen.findByRole("article", { name: "SMS myself" });
    expect(row).toHaveTextContent("v1 active");
    expect(row).toHaveTextContent("0 7 * * 1-5");
  });

  it("invalid JSON shows zod issue paths", async () => {
    const { calls } = mock();
    const { user } = renderApp("/recipes/new");
    const editor = await screen.findByLabelText("Routine JSON");
    await user.clear(editor);
    await user.click(editor);
    await user.paste('{"name":"Bad","platform":"ios","steps":[{"op":"tap","x":2,"y":0.5},{"op":"type"}]}');
    const problems = await screen.findByRole("list", { name: "Problems" });
    expect(problems).toHaveTextContent("steps.0.x");
    expect(problems).toHaveTextContent("steps.1.text");
    expect(screen.getByRole("button", { name: "Save routine" })).toBeDisabled();

    await user.clear(editor);
    await user.paste("{ not json");
    expect(await screen.findByRole("list", { name: "Problems" })).toHaveTextContent(/JSON/);

    await user.clear(editor);
    await user.paste('{"name":"Go home","platform":"ios","steps":[{"op":"system","action":"home"}]}');
    await waitFor(() => expect(screen.queryByRole("list", { name: "Problems" })).not.toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Save routine" }));
    expect(await screen.findByRole("heading", { name: "Go home" })).toBeInTheDocument();
    expect(calls.find((c) => c.method === "POST" && c.path === "/api/recipes")?.body).toMatchObject({ name: "Go home", platform: "ios" });
  });

  it("promote moves a draft to active", async () => {
    const { posts } = mock();
    const { user } = renderApp("/recipes/rcp_01");
    const versions = await screen.findByRole("list", { name: "Versions" });
    const v2 = within(versions).getByRole("listitem", { name: "Version 2" });
    expect(within(v2).getByText("Draft")).toBeInTheDocument();
    await user.click(within(v2).getByRole("button", { name: "Promote v2" }));
    await waitFor(() => expect(within(screen.getByRole("listitem", { name: "Version 2" })).getByText("Active")).toBeInTheDocument());
    expect(within(screen.getByRole("listitem", { name: "Version 1" })).getByText("Retired")).toBeInTheDocument();
    expect(posts("/api/recipes/rcp_01/versions/2/promote")).toHaveLength(1);
  });

  it("agent-created drafts are labeled 'proposed by agent'", async () => {
    mock();
    renderApp("/recipes/rcp_01");
    const versions = await screen.findByRole("list", { name: "Versions" });
    expect(within(within(versions).getByRole("listitem", { name: "Version 2" })).getByText("Proposed by agent")).toBeInTheDocument();
    expect(within(within(versions).getByRole("listitem", { name: "Version 1" })).queryByText("Proposed by agent")).not.toBeInTheDocument();
  });

  it("run dialog requires every declared param", async () => {
    const db = (await import("../src/mocks/db")).createMockDb();
    db.rigs[0]!.status = { ...db.rigs[0]!.status, activeRunId: null };
    const { posts } = mock(db);
    const { user } = renderApp("/recipes/rcp_01");
    await user.click(await screen.findByRole("button", { name: "Run…" }));
    const dialog = screen.getByRole("dialog", { name: "Run SMS myself" });
    const run = within(dialog).getByRole("button", { name: "Run v1" });
    await user.selectOptions(within(dialog).getByLabelText("Phone"), "rig_01");
    expect(run).toBeDisabled();
    await user.type(within(dialog).getByLabelText("text"), "Good morning");
    expect(run).toBeEnabled();
    await user.click(run);
    await waitFor(() => expect(posts("/api/recipes/rcp_01/run")).toHaveLength(1));
    expect(posts("/api/recipes/rcp_01/run")[0]!.body).toEqual({ rigId: "rig_01", params: { text: "Good morning" } });
    expect(await screen.findByRole("heading", { name: /SMS myself v1/ })).toBeInTheDocument();
  });

  it("schedules a cron and shows a webhook token once", async () => {
    const { calls } = mock();
    const { user } = renderApp("/recipes/rcp_01");
    const form = await screen.findByRole("form", { name: "Schedule" });
    const cron = within(form).getByLabelText("Cron (UTC)");
    await user.clear(cron);
    await user.type(cron, "30 6 * * *");
    await user.click(within(form).getByRole("button", { name: "Save schedule" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT" && c.path === "/api/recipes/rcp_01/schedule")?.body)
      .toEqual({ cron: "30 6 * * *", rigId: "rig_01", params: { text: "Good morning" } }));

    await user.click(screen.getByRole("button", { name: "Create webhook token" }));
    const reveal = await screen.findByRole("region", { name: "Webhook token" });
    const token = within(reveal).getByLabelText("Token").textContent!;
    expect(token).toMatch(/^wh_/);
    await user.click(within(reveal).getByRole("button", { name: "I saved it" }));
    expect(screen.queryByText(token)).not.toBeInTheDocument();
  });

  it("editor toggles a param secret and saves it", async () => {
    const { calls } = mock();
    const { user } = renderApp("/recipes/new");
    const editor = await screen.findByLabelText("Routine JSON");
    await user.clear(editor);
    await user.click(editor);
    await user.paste('{"name":"Unlock","platform":"ios","params":{"pin":{"description":"SIM PIN"}},"steps":[{"op":"type","text":"{{pin}}"}]}');
    const params = await screen.findByRole("list", { name: "Parameters" });
    const box = within(params).getByRole("checkbox", { name: "pin is secret" });
    expect(box).not.toBeChecked();
    await user.click(box);
    expect(within(screen.getByRole("list", { name: "Parameters" })).getByRole("checkbox", { name: "pin is secret" })).toBeChecked();
    expect(JSON.parse((editor as HTMLTextAreaElement).value).params.pin).toEqual({ description: "SIM PIN", secret: true });
    await user.click(screen.getByRole("button", { name: "Save routine" }));
    await waitFor(() => expect(calls.find((c) => c.method === "POST" && c.path === "/api/recipes")?.body)
      .toMatchObject({ params: { pin: { description: "SIM PIN", secret: true } } }));
  });

  it("secret params get password inputs in the run dialog and schedule", async () => {
    const db = (await import("../src/mocks/db")).createMockDb();
    const active = db.recipes[0]!.versions.find((v) => v.status === "active")!;
    active.recipe.params = { ...active.recipe.params, pin: { description: "SIM PIN", secret: true } };
    mock(db);
    const { user } = renderApp("/recipes/rcp_01");
    const steps = await screen.findByRole("region", { name: "Steps of v1" });
    expect(within(steps).getByText("secret")).toBeInTheDocument();

    const form = screen.getByRole("form", { name: "Schedule" });
    expect(within(form).getByLabelText("pin")).toHaveAttribute("type", "password");
    expect(within(form).getByLabelText("text")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Run…" }));
    const dialog = screen.getByRole("dialog", { name: "Run SMS myself" });
    const pin = within(dialog).getByLabelText("pin");
    expect(pin).toHaveAttribute("type", "password");
    expect(pin).toHaveAccessibleDescription(/SIM PIN/);
    await user.click(within(dialog).getByRole("button", { name: "Show pin" }));
    expect(pin).toHaveAttribute("type", "text");
  });
});

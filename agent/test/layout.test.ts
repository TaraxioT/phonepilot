import type { A11yNode, Frame } from "@phonepilot/contracts";
import { makeFrame } from "@phonepilot/core/testing";
import { describe, expect, it } from "vitest";
import { blankImage, blankNotice, diffLayouts, diffText, layoutLines, nodeBoxes, usefulNodes } from "../src/tools/layout.js";
import { describeFrame, describeTree } from "../src/tools/phoneServer.js";

const node = (over: Partial<A11yNode>): A11yNode => ({ id: "n", cls: "android.widget.TextView", clickable: false, editable: false,
  x: 0.1, y: 0.1, w: 0.2, h: 0.05, ...over });
const whatsapp: A11yNode[] = [
  node({ id: "1", cls: "android.widget.FrameLayout", x: 0, y: 0, w: 1, h: 1 }), // decorative container: no label
  node({ id: "2", text: "Search", cls: "android.widget.EditText", editable: true, clickable: true, x: 0.05, y: 0.06, w: 0.7, h: 0.05 }),
  node({ id: "3", text: "Mom", x: 0.2, y: 0.2, w: 0.3, h: 0.04, clickable: true }),
  node({ id: "4", text: "Mom", x: 0.2, y: 0.2, w: 0.3, h: 0.04 }), // same label and centre as 3
  node({ id: "5", desc: "Send", cls: "android.widget.ImageButton", clickable: true, x: 0.86, y: 0.9, w: 0.1, h: 0.05 }),
  node({ id: "6", text: "   ", x: 0.2, y: 0.5 }), // whitespace only
  node({ id: "7", text: "Off screen", x: 1.2, y: 0.5 }),
  node({ id: "8", text: "Zero", w: 0 }),
];
/** A real-sized black JPEG: well under 0.02 bytes per pixel. */
const blackJpeg = new Uint8Array(4000);
const frame = (over: Partial<Frame> = {}): Frame => ({ ...makeFrame({ w: 461, h: 1024 }), ...over });
const view = { w: 461, h: 1024 };

describe("layout list", () => {
  it("keeps labelled nodes and input fields, drops decorative, empty, off-screen and duplicate ones, in reading order", () => {
    expect(usefulNodes(whatsapp).map((n) => n.id)).toEqual(["2", "3", "5"]);
  });

  it("numbers nodes with label, class, flags and centre in px of the view", () => {
    const { lines, shown, total } = layoutLines(whatsapp, view, 8000);
    expect([shown, total]).toEqual([3, 3]);
    expect(lines).toEqual([
      '1. "Search" (EditText, clickable, editable) at px 184,87',
      '2. "Mom" (TextView, clickable) at px 161,225',
      '3. desc "Send" (ImageButton, clickable) at px 420,947',
    ]);
  });

  it("shows state flags, and unlabelled clickable checkable tiles as (no label)", () => {
    const gallery = [
      node({ id: "p1", desc: "Photo, 04:06", cls: "android.widget.CheckBox", clickable: true, checked: true, selected: true, x: 0, y: 0.3, w: 0.33, h: 0.15 }),
      node({ id: "p2", cls: "android.widget.FrameLayout", clickable: true, checked: false, x: 0.33, y: 0.3, w: 0.33, h: 0.15 }),
      node({ id: "f", text: "Caption", cls: "android.widget.EditText", editable: true, focused: true, x: 0, y: 0.9, w: 0.8, h: 0.05 }),
      node({ id: "b", text: "Next", cls: "android.widget.Button", clickable: true, disabled: true, x: 0.8, y: 0.9, w: 0.2, h: 0.05 }),
    ];
    expect(layoutLines(gallery, view, 8000).lines).toEqual([
      '1. desc "Photo, 04:06" (CheckBox, clickable, checked, selected) at px 76,384',
      "2. (no label) (FrameLayout, clickable, unchecked) at px 228,384",
      '3. "Caption" (EditText, editable, focused) at px 184,947',
      '4. "Next" (Button, clickable, disabled) at px 415,947',
    ]);
  });

  it("stays within its character budget and says how many nodes it left out", () => {
    const many = Array.from({ length: 400 }, (_, i) => node({ id: String(i), text: `Contact number ${i}`, y: i / 400, h: 0.002 }));
    const { lines, shown, total } = layoutLines(many, view, 4000);
    expect(lines.join("\n").length).toBeLessThanOrEqual(4000);
    expect(total).toBe(400);
    expect(shown).toBeLessThan(400);
    const text = describeFrame(frame({ a11y: many }), view, 4000);
    expect(text).toContain(`… ${400 - shown} more nodes not shown`);
  });

  it("gives the approval gate the layout's labels as boxes", () => {
    expect(nodeBoxes(whatsapp).map((b) => b.text)).toEqual(["Search", "Mom", "Mom", "Send", "Off screen", "Zero"]);
    expect(nodeBoxes(undefined)).toEqual([]);
  });
});

describe("blank and hidden screens", () => {
  it("a frame the phone marks hidden gets the plain notice and the layout", () => {
    const f = frame({ hidden: true, fg: "com.whatsapp", a11y: whatsapp });
    const text = describeFrame(f, view);
    expect(text.split("\n")[0]).toBe("com.whatsapp hides its screen from screen sharing; the image is black. Use the layout list to read and tap: "
      + "tap a node at its px centre, then check the layout again to confirm what happened.");
    expect(text).toContain("Foreground app: com.whatsapp");
    expect(text).toContain('3. desc "Send" (ImageButton, clickable)');
  });

  it("detects a black image without the hidden flag: no OCR and a near-empty JPEG", () => {
    expect(blankImage(frame({ jpeg: blackJpeg }))).toBe(true);
    expect(blankNotice(frame({ jpeg: blackJpeg, a11y: whatsapp }))).toMatch(/^The app in front hides its screen from screen sharing/);
    expect(blankNotice(frame({ jpeg: blackJpeg }))).toMatch(/^The image is black and there is no layout/);
    // A dark, locked or unshared screen is not a reason to stop: the notice points at wake_phone.
    expect(blankNotice(frame({ jpeg: blackJpeg }))).toContain("Call wake_phone");
  });

  it("a normal screenshot is not blank", () => {
    expect(blankImage(frame({ jpeg: new Uint8Array(60_000) }))).toBe(false); // real content
    expect(blankImage(frame({ jpeg: blackJpeg, ocr: [{ text: "Hi", conf: 1, x: 0, y: 0, w: 0.1, h: 0.1 }] }))).toBe(false);
    expect(blankImage(frame())).toBe(false); // test fakes carry a 4-byte JPEG
    expect(describeFrame(frame({ a11y: whatsapp }), view)).not.toContain("hides its screen");
  });

  it("no layout section when the phone sent no tree (iOS)", () => {
    expect(describeFrame(frame(), view)).not.toContain("Layout");
  });

  it("a screenshot of the view says so once; OCR boxes are in px of the view", () => {
    const t = describeFrame(frame({ ocr: [{ text: "Hi", conf: 1, x: 0.5, y: 0.25, w: 0.1, h: 0.05 }] }), view);
    expect(t.split("\n")).toEqual(["Screenshot of the 461×1024 px view.", "OCR boxes (px, top-left x/y):", '"Hi" x=231 y=256 w=46 h=51']);
    // A phone that rounds the other way is still the view; a different size is mapped into it.
    expect(describeFrame(frame({ w: 460 }), view)).toContain("Screenshot of the 461×1024 px view.");
    const big = describeFrame({ ...frame({ ocr: [{ text: "Hi", conf: 1, x: 0.5, y: 0.25, w: 0.1, h: 0.05 }] }), w: 922, h: 2048 }, view);
    expect(big).toContain("Screenshot 922×2048 px; every coordinate here is in the 461×1024 px view (the image scaled to it).");
    expect(big).toContain('"Hi" x=231 y=256');
  });
});

describe("layout diffs", () => {
  const img = { w: 1000, h: 2000 }; // the view, in these tests
  const base = [
    node({ id: "a", text: "Mom", x: 0.05, y: 0.05, w: 0.4, h: 0.04 }),
    node({ id: "b", text: "Hi", x: 0.1, y: 0.5, w: 0.2, h: 0.04 }),
    node({ id: "c", text: "Message", cls: "android.widget.EditText", editable: true, x: 0.05, y: 0.9, w: 0.7, h: 0.05 }),
    node({ id: "d", desc: "Send", cls: "android.widget.ImageButton", clickable: true, x: 0.85, y: 0.9, w: 0.1, h: 0.05 }),
    node({ id: "e", text: "Today", x: 0.4, y: 0.3, w: 0.2, h: 0.03 }),
    ...["Yesterday", "Photo", "Video call", "Menu"].map((t, i) => node({ id: `s${i}`, text: t, x: 0.1, y: 0.15 + i * 0.03, w: 0.3, h: 0.02 })),
  ];
  const snap = (nodes: A11yNode[], fg = "com.whatsapp") => ({ fg, ...img, nodes: usefulNodes(nodes) });
  const lines = (nodes: A11yNode[]) => {
    const d = diffLayouts(snap(base), snap(nodes));
    if (d.kind !== "diff") throw new Error(`expected a diff, got full (${d.kind === "full" ? d.reason : ""})`);
    return diffText(d, img, 4000).split("\n");
  };

  it("ids do not matter: the same nodes with new ids are unchanged", () => {
    expect(lines(base.map((n) => ({ ...n, id: `${n.id}2` })))).toEqual(["Layout unchanged since the last look (9 nodes)."]);
  });

  it("added, removed, text changed in place, and moved, each on one line with px centres", () => {
    const next = base.filter((n) => n.id !== "e").map((n) => (n.id === "c" ? { ...n, text: "hello" } : n.id === "d" ? { ...n, y: 0.85 } : n));
    next.push(node({ id: "f", text: "Delivered", x: 0.5, y: 0.6, w: 0.2, h: 0.03 }));
    expect(lines(next)).toEqual([
      "Layout changes since the last look (+ added, - removed, ~ changed; px centres; 6 unchanged nodes not repeated):",
      '~ desc "Send" (ImageButton, clickable) at px 900,1750, was 900,1850', // reading order of the new layout
      '~ "Message" → "hello" (EditText, editable) at px 400,1850',
      '+ "Delivered" (TextView) at px 600,1230',
      '- "Today" (TextView) was at px 500,630',
    ]);
  });

  it("a flag change shows the old flags", () => {
    const next = base.map((n) => (n.id === "d" ? { ...n, clickable: false } : n));
    expect(lines(next)).toContain('~ desc "Send" (ImageButton; was ImageButton, clickable) at px 900,1850');
  });

  it("a state change in place says what the node is now", () => {
    const tiles = [node({ id: "t1", desc: "Photo, 04:06", cls: "android.widget.CheckBox", clickable: true, checked: false, x: 0, y: 0.3, w: 0.3, h: 0.15 }),
      node({ id: "t2", cls: "android.widget.FrameLayout", clickable: true, checked: false, x: 0.3, y: 0.3, w: 0.3, h: 0.15 })];
    const before = [...base, ...tiles];
    const tick = (ids: string[], over: Partial<A11yNode>) => before.map((n) => (ids.includes(n.id) ? { ...n, ...over } : n));
    const diff = (nodes: A11yNode[]) => {
      const d = diffLayouts(snap(before), snap(nodes));
      if (d.kind !== "diff") throw new Error("expected a diff");
      return diffText(d, img, 4000).split("\n").slice(1);
    };
    expect(diff(tick(["t1"], { checked: true, selected: true }))).toEqual(['~ desc "Photo, 04:06" now checked, selected (at px 150,750)']);
    expect(diff(tick(["t2"], { checked: true }))).toEqual(["~ (no label) now checked (at px 450,750)"]);
    const unticked = diffLayouts(snap(tick(["t1"], { checked: true })), snap(before));
    if (unticked.kind !== "diff") throw new Error("expected a diff");
    expect(diffText(unticked, img, 4000)).toContain('~ desc "Photo, 04:06" now unchecked (at px 150,750)');
    expect(diff(tick(["c"], { focused: true }))).toEqual(['~ "Message" now focused (at px 400,1850)']);
    expect(diff(tick(["d"], { disabled: true }))).toEqual(['~ desc "Send" now disabled (at px 900,1850)']);
  });

  it("full list when there is no previous layout, the app changed, the size changed, or more than half changed", () => {
    expect(diffLayouts(undefined, snap(base))).toEqual({ kind: "full", reason: "first" });
    expect(diffLayouts(snap(base), snap(base, "com.android.settings"))).toEqual({ kind: "full", reason: "app" });
    expect(diffLayouts(snap(base), { ...snap(base), w: 2000, h: 1000 })).toEqual({ kind: "full", reason: "size" });
    const scrolled = base.map((n) => ({ ...n, text: n.text ? `${n.text}!` : n.text, y: n.y - 0.2 }));
    expect(diffLayouts(snap(base), snap(scrolled))).toEqual({ kind: "full", reason: "many" });
  });

  it("describeTree states the view once and reminds that pixels need screen", () => {
    const t = describeTree({ ts: 1, w: 1440, h: 2880, fg: "com.whatsapp", a11y: base, settled: true }, img, { prev: snap(base) });
    expect(t.split("\n")).toEqual([
      "Foreground app: com.whatsapp",
      "Layout of the 1000×2000 px view, read from the accessibility tree (no image).",
      "Layout unchanged since the last look (9 nodes).",
      "This is text from the accessibility tree, not a picture: it has no colours, images or unlabelled icons. Call screen when you need to see pixels.",
    ]);
  });
});

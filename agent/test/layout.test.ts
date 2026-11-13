import type { A11yNode, Frame } from "@esp-auto/contracts";
import { makeFrame } from "@esp-auto/core/testing";
import { describe, expect, it } from "vitest";
import { blankImage, blankNotice, layoutLines, nodeBoxes, usefulNodes } from "../src/tools/layout.js";
import { describeFrame } from "../src/tools/phoneServer.js";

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

describe("layout list", () => {
  it("keeps labelled nodes and input fields, drops decorative, empty, off-screen and duplicate ones, in reading order", () => {
    expect(usefulNodes(whatsapp).map((n) => n.id)).toEqual(["2", "3", "5"]);
  });

  it("numbers nodes with label, class, flags and centre as normalised x,y and image pixels", () => {
    const { lines, shown, total } = layoutLines(whatsapp, { w: 461, h: 1024 }, 8000);
    expect([shown, total]).toEqual([3, 3]);
    expect(lines).toEqual([
      '1. "Search" (EditText, clickable, editable) at 0.400,0.085 = px 184,87',
      '2. "Mom" (TextView, clickable) at 0.350,0.220 = px 161,225',
      '3. desc "Send" (ImageButton, clickable) at 0.910,0.925 = px 420,947',
    ]);
  });

  it("stays within its character budget and says how many nodes it left out", () => {
    const many = Array.from({ length: 400 }, (_, i) => node({ id: String(i), text: `Contact number ${i}`, y: i / 400, h: 0.002 }));
    const { lines, shown, total } = layoutLines(many, { w: 461, h: 1024 }, 4000);
    expect(lines.join("\n").length).toBeLessThanOrEqual(4000);
    expect(total).toBe(400);
    expect(shown).toBeLessThan(400);
    const text = describeFrame(frame({ a11y: many }), 4000);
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
    const text = describeFrame(f);
    expect(text.split("\n")[0]).toBe("com.whatsapp hides its screen from screen sharing; the image is black. Use the layout list to read and tap: "
      + "tap a node at its px centre, then check the layout again to confirm what happened.");
    expect(text).toContain("Foreground app: com.whatsapp");
    expect(text).toContain('3. desc "Send" (ImageButton, clickable)');
  });

  it("detects a black image without the hidden flag: no OCR and a near-empty JPEG", () => {
    expect(blankImage(frame({ jpeg: blackJpeg }))).toBe(true);
    expect(blankNotice(frame({ jpeg: blackJpeg, a11y: whatsapp }))).toMatch(/^The app in front hides its screen from screen sharing/);
    expect(blankNotice(frame({ jpeg: blackJpeg }))).toMatch(/^The image is black and there is no layout/);
  });

  it("a normal screenshot is not blank", () => {
    expect(blankImage(frame({ jpeg: new Uint8Array(60_000) }))).toBe(false); // real content
    expect(blankImage(frame({ jpeg: blackJpeg, ocr: [{ text: "Hi", conf: 1, x: 0, y: 0, w: 0.1, h: 0.1 }] }))).toBe(false);
    expect(blankImage(frame())).toBe(false); // test fakes carry a 4-byte JPEG
    expect(describeFrame(frame({ a11y: whatsapp }))).not.toContain("hides its screen");
  });

  it("no layout section when the phone sent no tree (iOS)", () => {
    expect(describeFrame(frame())).not.toContain("Layout");
  });
});

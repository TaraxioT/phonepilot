import { describe, expect, test } from "vitest";
import { approvalGate, findOnFrame, findText, normToPx, pxToNorm, renderParams, usefulNodes, viewSize } from "../src/index.js";
import { box, makeFrame, node } from "../src/testing.js";

describe("findText", () => {
  test("findText prefers exact over substring", () => expect(findText([box("Send later"), box("Send")], "send")!.text).toBe("Send"));

  test("case-insensitive with whitespace collapsed", () => {
    expect(findText([box("Wi-Fi   Settings ")], "wi-fi settings")!.text).toBe("Wi-Fi   Settings ");
  });

  test("ties break top-to-bottom, then left-to-right", () => {
    const ocr = [box("OK", 0.6, 0.5), box("OK", 0.1, 0.5), box("OK", 0.5, 0.2)];
    expect(findText(ocr, "ok", 1)).toBe(ocr[2]);
    expect(findText(ocr, "ok", 2)).toBe(ocr[1]);
    expect(findText(ocr, "ok", 3)).toBe(ocr[0]);
    expect(findText(ocr, "ok", 4)).toBeNull();
  });

  test("boxes on the same row within a small y jitter sort left-to-right", () => {
    const ocr = [box("Go", 0.7, 0.500), box("Go", 0.2, 0.503)];
    expect(findText(ocr, "go")).toBe(ocr[1]);
  });

  test("occurrence counts exact matches before substring matches", () => {
    const ocr = [box("Send now", 0.1, 0.1), box("Send", 0.1, 0.9)];
    expect(findText(ocr, "send", 1)).toBe(ocr[1]);
    expect(findText(ocr, "send", 2)).toBe(ocr[0]);
  });

  test("no match and blank query → null", () => {
    expect(findText([box("Mail")], "Settings")).toBeNull();
    expect(findText([box("Mail")], "   ")).toBeNull();
  });
});

// WhatsApp under Android's screen-share protection: the image is black and OCR is empty, but the accessibility tree
// still lists the nodes (docs/incidents/2026-11-14-whatsapp-black-screen.md).
describe("findOnFrame", () => {
  const whatsapp = (extra: Parameters<typeof makeFrame>[0] = {}) => makeFrame({
    hidden: true, fg: "com.whatsapp", ocr: [],
    a11y: [
      node(undefined, 0.85, 0.05, 0.08, 0.04, { desc: "Search", cls: "android.widget.ImageButton", clickable: true }),
      node("Alice Cooper", 0.2, 0.3, 0.5, 0.03),
      node("Alice", 0.2, 0.4, 0.3, 0.03),
      node("Alice", 0.2, 0.5, 0.3, 0.03),
      node("Send", 0.8, 0.9, 0, 0), // zero-size: not on screen
    ],
    ...extra,
  });

  test("hidden frame: matches accessibility node text, tapping the node's centre", () => {
    const m = findOnFrame(whatsapp(), "alice");
    expect(m).toMatchObject({ source: "a11y", text: "Alice", y: 0.4 });
    expect(m!.cx).toBeCloseTo(0.35);
    expect(m!.cy).toBeCloseTo(0.415);
  });

  test("matches a node's content description", () => {
    expect(findOnFrame(whatsapp(), "Search")).toMatchObject({ source: "a11y", text: "Search", x: 0.85 });
  });

  test("same rules as OCR: exact before substring, reading order, occurrence", () => {
    expect(findOnFrame(whatsapp(), "Alice", { occurrence: 2 })).toMatchObject({ y: 0.5 });
    expect(findOnFrame(whatsapp(), "Alice", { occurrence: 3 })).toMatchObject({ text: "Alice Cooper" });
    expect(findOnFrame(whatsapp(), "Alice", { occurrence: 4 })).toBeNull();
  });

  test("zero-size nodes are ignored", () => expect(findOnFrame(whatsapp(), "Send")).toBeNull());

  test("visible frame: OCR wins when both sources match", () => {
    const f = makeFrame({ ocr: [box("Alice", 0.6, 0.6)], a11y: [node("Alice", 0.2, 0.4)] });
    expect(findOnFrame(f, "Alice")).toMatchObject({ source: "ocr", x: 0.6 });
  });

  test("hidden frame: accessibility wins even if OCR read something", () => {
    const f = makeFrame({ hidden: true, ocr: [box("Alice", 0.6, 0.6)], a11y: [node("Alice", 0.2, 0.4)] });
    expect(findOnFrame(f, "Alice")).toMatchObject({ source: "a11y", x: 0.2 });
  });

  test("empty OCR on a visible frame: accessibility is used", () => {
    expect(findOnFrame(makeFrame({ a11y: [node("Alice", 0.2, 0.4)] }), "Alice")).toMatchObject({ source: "a11y" });
  });

  test("falls back to the other source when the preferred one has no match", () => {
    const f = makeFrame({ ocr: [box("Chats")], a11y: [node("Alice", 0.2, 0.4)] });
    expect(findOnFrame(f, "Alice")).toMatchObject({ source: "a11y" });
    const g = makeFrame({ hidden: true, ocr: [box("Alice", 0.6, 0.6)], a11y: [node("Chats")] });
    expect(findOnFrame(g, "Alice")).toMatchObject({ source: "ocr" });
  });

  test("no a11y list behaves like findText on OCR", () => {
    expect(findOnFrame(makeFrame({ ocr: [box("Send later"), box("Send")] }), "send")).toMatchObject({ source: "ocr", text: "Send" });
    expect(findOnFrame(makeFrame({}), "Send")).toBeNull();
  });

  test("where filters candidates in both sources", () => {
    const f = whatsapp();
    expect(findOnFrame(f, "Alice", { where: (b) => b.y > 0.45 })).toMatchObject({ y: 0.5 });
  });
});

describe("approvalGate", () => {
  test("approvalGate flags 'Send' within 0.08", () =>
    expect(approvalGate({ target: { x: 0.5, y: 0.9 }, ocr: [box("Send", 0.45, 0.88, 0.1, 0.04)] })).toEqual({ required: true, keyword: "send" }));

  test("approvalGate ignores 'Sender' (whole word only)", () =>
    expect(approvalGate({ target: { x: 0.5, y: 0.9 }, ocr: [box("Sender", 0.45, 0.88, 0.1, 0.04)] })).toEqual({ required: false }));

  test("box containing the target counts even when its center is far", () => {
    expect(approvalGate({ target: { x: 0.05, y: 0.5 }, ocr: [box("Delete account", 0, 0.45, 1, 0.1)] })).toEqual({ required: true, keyword: "delete" });
  });

  test("keyword far from the target is ignored", () => {
    expect(approvalGate({ target: { x: 0.1, y: 0.1 }, ocr: [box("Pay", 0.8, 0.8, 0.1, 0.04)] })).toEqual({ required: false });
  });

  test("case-insensitive and punctuation-delimited", () => {
    expect(approvalGate({ target: { x: 0.5, y: 0.5 }, ocr: [box("CONFIRM?", 0.45, 0.48, 0.1, 0.04)] })).toEqual({ required: true, keyword: "confirm" });
    expect(approvalGate({ target: { x: 0.5, y: 0.5 }, ocr: [box("Buy-now", 0.45, 0.48, 0.1, 0.04)] })).toEqual({ required: true, keyword: "buy" });
  });

  test("nearest box wins", () => {
    const ocr = [box("Post", 0.5, 0.52, 0.1, 0.04), box("Pay", 0.45, 0.48, 0.1, 0.04)];
    expect(approvalGate({ target: { x: 0.5, y: 0.5 }, ocr })).toEqual({ required: true, keyword: "pay" });
  });

  test("text alone (tap_text target) is checked", () => {
    expect(approvalGate({ target: null, text: "Place order", ocr: [] })).toEqual({ required: true, keyword: "order" });
    expect(approvalGate({ target: null, text: "Ordering info", ocr: [] })).toEqual({ required: false });
    expect(approvalGate({ target: null, ocr: [box("Send")] })).toEqual({ required: false });
  });
});

describe("coords", () => {
  test("pxToNorm and normToPx", () => {
    expect(pxToNorm({ x: 256, y: 512 }, { w: 512, h: 1024 })).toEqual({ x: 0.5, y: 0.5 });
    expect(pxToNorm({ x: -5, y: 2000 }, { w: 512, h: 1024 })).toEqual({ x: 0, y: 1 });
    expect(normToPx({ x: 0.5, y: 0.25 }, { w: 1080, h: 2340 })).toEqual({ x: 540, y: 585 });
  });

  test("viewSize scales the longest side to 1024, whatever it is measured in", () => {
    expect(viewSize({ w: 1440, h: 3200 })).toEqual({ w: 461, h: 1024 });
    expect(viewSize({ w: 461, h: 1024 })).toEqual({ w: 461, h: 1024 });
    expect(viewSize({ w: 1206, h: 2622 })).toEqual({ w: 471, h: 1024 });
    expect(viewSize({ w: 3200, h: 1440 })).toEqual({ w: 1024, h: 461 });
  });
});

describe("usefulNodes", () => {
  test("keeps unlabelled clickable checkable or selected nodes (gallery tiles), not other unlabelled ones", () => {
    const tile = node(undefined, 0.1, 0.3, 0.3, 0.15, { cls: "android.widget.FrameLayout", clickable: true, checked: false });
    const picked = node(undefined, 0.5, 0.3, 0.3, 0.15, { cls: "android.widget.FrameLayout", clickable: true, selected: true });
    const plain = node(undefined, 0.1, 0.6, 0.3, 0.15, { clickable: true });
    const box = node(undefined, 0.5, 0.6, 0.05, 0.05, { cls: "android.widget.CheckBox", checked: true });
    expect(usefulNodes([tile, picked, plain, box])).toEqual([tile, picked]);
  });
});

describe("renderParams", () => {
  test("substitutes {{name}}, with or without spaces", () => {
    expect(renderParams("Hi {{name}}, {{ name }}!", { name: "Ann" })).toBe("Hi Ann, Ann!");
  });
  test("leaves text without placeholders alone", () => expect(renderParams("plain {text}", {})).toBe("plain {text}"));
  test("renderParams throws on unknown param", () => expect(() => renderParams("{{who}}", { name: "x" })).toThrow(/unknown param: who/));
  test("does not resolve prototype keys", () => expect(() => renderParams("{{constructor}}", {})).toThrow(/unknown param/));
});

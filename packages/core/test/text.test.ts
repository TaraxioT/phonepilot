import { describe, expect, test } from "vitest";
import { approvalGate, findText, normToPx, pxToNorm, renderParams } from "../src/index.js";
import { box } from "../src/testing.js";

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
});

describe("renderParams", () => {
  test("substitutes {{name}}, with or without spaces", () => {
    expect(renderParams("Hi {{name}}, {{ name }}!", { name: "Ann" })).toBe("Hi Ann, Ann!");
  });
  test("leaves text without placeholders alone", () => expect(renderParams("plain {text}", {})).toBe("plain {text}"));
  test("renderParams throws on unknown param", () => expect(() => renderParams("{{who}}", { name: "x" })).toThrow(/unknown param: who/));
  test("does not resolve prototype keys", () => expect(() => renderParams("{{constructor}}", {})).toThrow(/unknown param/));
});
